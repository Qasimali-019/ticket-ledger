import crypto from 'node:crypto';
import prisma from '../config/prisma.js';
import nftService from './nftService.js';
import { eventTiming, moveRefusal } from './eventTiming.js';
import { notifyAdmins } from './notificationService.js';
import { sendEmailNotification } from './emailService.js';
import { walletAddressFor } from './walletService.js';
import { freeMoveRefusal } from './freeMoveRules.js';

/*
 * Ticket ownership moves (scope 6.8): peer-to-peer transfer invitations, gifts and resale all end here.
 *
 *   moveOwnership  1. takes a per-ticket lock: a TicketTransferRequest row in PROCESSING (a partial unique index
 *                     allows one open request per ticket, so two moves of one ticket can never run together)
 *                  2. re-checks the ticket (active, held by the sender, paid, event not started)
 *                  3. moves the NFT on-chain (sender's custodial signature, relayer submits, contract checks the
 *                     110% cap / invalidation / use) and reads the new owner back
 *                  4. only then updates PostgreSQL in one transaction: new holder, QR version +1 (the old QR and
 *                     manual code stop working), TicketTransferHistory with the tx hash, open listings closed
 * The database never shows a completed move before the chain transaction succeeded. Without a live chain
 * (development, or NFT_DEMO_MODE=on) the move is database-only and recorded as simulated. A ticket with only a demo
 * record keeps moving that way after the chain is live again; one with a real NFT never moves without the chain.
 * A crash between steps 3 and 4 leaves a PROCESSING row: `reconcileTransfers` finishes it from the chain's owner.
 */

export const INVITE_HOURS = Number(process.env.TRANSFER_INVITE_HOURS || 48);
const LOCK_MINUTES = 15;
const FRONTEND = () => (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, '');

export class TransferError extends Error {
  constructor(status, message, code = 'TRANSFER_REFUSED') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const isUniqueClash = (e) => e?.code === 'P2002';

/** Why this ticket cannot move now (null = it can). `ticket` needs order.status and event. */
export function transferRefusal(ticket, fromUserId, { untilEnd = false } = {}) {
  if (!ticket) return new TransferError(404, 'Ticket not found.', 'NOT_FOUND');
  if (ticket.userId !== fromUserId) return new TransferError(403, 'You do not hold this ticket.', 'NOT_HOLDER');
  if (ticket.status !== 'ACTIVE') return new TransferError(409, `This ticket is ${String(ticket.status).toLowerCase()} and can no longer be transferred.`, 'NOT_ACTIVE');
  if (!['SUCCESSFUL', 'PARTIALLY_REFUNDED'].includes(ticket.order?.status)) return new TransferError(409, 'Only paid tickets can be transferred.', 'UNPAID');
  if (ticket.nftInvalidatedAt) return new TransferError(409, 'This ticket\'s NFT is invalidated.', 'NFT_INVALIDATED');
  if (untilEnd) {
    // Gifts and group seats may still be claimed after the start (a group member at the gate), never after the end
    if (ticket.event?.status === 'CANCELLED' || eventTiming(ticket.event).ended) return new TransferError(410, `${ticket.event?.name || 'This event'} has ended or was cancelled.`, 'EVENT_ENDED');
  } else {
    const timing = moveRefusal(ticket.event, 'transferred');
    if (timing) return new TransferError(409, timing, 'EVENT_STARTED_OR_ENDED');
  }
  return null;
}

/** How the NFT moves for this ticket: 'chain' | 'simulated' | a TransferError when it cannot move yet. */
async function chainPlan(ticket) {
  await nftService.ready();
  if (nftService.isLive) {
    if (nftService.onThisChain(ticket)) return 'chain';
    if (ticket.mintStatus === 'WAIVED') return 'no-nft';
    if (ticket.mintStatus === 'MINTED' && ticket.mintSimulated === true) return 'simulated'; // demo record: no NFT to move
    return new TransferError(409, 'This ticket\'s NFT is still being issued on the blockchain. Try again in a few minutes.', 'NFT_PENDING');
  }
  if (nftService.mode === 'simulation') {
    // Moving a real NFT's ticket here would leave the chain with the old owner, and the gate would refuse it later
    if (ticket.mintStatus === 'MINTED' && ticket.mintSimulated === false && ticket.contractAddress) return new TransferError(503, 'This ticket has a real NFT, and the blockchain is paused right now. Try again when it is back.', 'CHAIN_PAUSED');
    return 'simulated';
  }
  return new TransferError(503, 'Ticket transfers are unavailable right now (blockchain service not configured).', 'CHAIN_UNAVAILABLE');
}

const ticketInclude = { order: { select: { status: true } }, event: { select: { id: true, name: true, status: true, date: true, time: true, startsAt: true, endsAt: true } }, seat: { include: { tier: true } } };

/**
 * Moves `ticketId` from `fromUserId` to `toUserId`. `requestId` = an existing PENDING invitation to complete;
 * otherwise a PROCESSING lock row is created. `onCommit(tx, result)` runs inside the final database transaction
 * (mark a gift claimed, a purchase completed, ...). Returns { txHash, simulated, toAddress, historyId }.
 */
export async function moveOwnership({ ticketId, fromUserId, toUserId, price = 0, transferType = 'DIRECT_TRANSFER', requestId = null, onCommit = null, allowListed = false, untilEnd = false }) {
  if (fromUserId === toUserId) throw new TransferError(400, 'The ticket already belongs to this account.', 'SAME_USER');
  // 1. Lock
  let lockId = requestId;
  if (requestId) {
    const { count } = await prisma.ticketTransferRequest.updateMany({ where: { id: requestId, status: 'PENDING', expiresAt: { gt: new Date() } }, data: { status: 'PROCESSING', respondedAt: new Date() } });
    if (!count) throw new TransferError(409, 'This transfer was already answered, cancelled or has expired.', 'REQUEST_CLOSED');
  } else {
    try {
      lockId = (await prisma.ticketTransferRequest.create({ data: { ticketId, fromUserId, toUserId, status: 'PROCESSING', expiresAt: new Date(Date.now() + LOCK_MINUTES * 60 * 1000), respondedAt: new Date() } })).id;
    } catch (e) {
      if (isUniqueClash(e)) throw new TransferError(409, 'Another transfer of this ticket is already in progress.', 'TRANSFER_IN_PROGRESS');
      throw e;
    }
  }
  const fail = async (error, extra = {}) => {
    await prisma.ticketTransferRequest.update({ where: { id: lockId }, data: { status: 'FAILED', error: String(error.message || error).slice(0, 500), ...extra } }).catch(() => {});
    throw error;
  };

  // 2. Re-check under the lock
  const ticket = await prisma.ticket.findUnique({ where: { id: ticketId }, include: ticketInclude });
  const refusal = transferRefusal(ticket, fromUserId, { untilEnd });
  if (refusal) return fail(refusal);
  if (!allowListed) {
    const busy = await prisma.resalePurchase.findFirst({ where: { listing: { ticketId }, status: { in: ['PENDING_PAYMENT', 'PAID', 'TRANSFERRING'] } }, select: { id: true } });
    if (busy) return fail(new TransferError(409, 'Someone is buying this ticket on resale right now.', 'RESALE_IN_PROGRESS'));
  }
  // Free moves (transfer invitations, gifts): limited per ticket and closed shortly before the event (freeMoveRules.js)
  if (transferType === 'DIRECT_TRANSFER') {
    const block = await freeMoveRefusal(ticket, fromUserId);
    if (block) return fail(new TransferError(409, block.message, block.code));
  }
  const plan = await chainPlan(ticket);
  if (plan instanceof TransferError) {
    // Not ready yet (NFT still minting): an invitation stays open so the recipient can accept a bit later
    if (requestId && plan.code === 'NFT_PENDING') {
      await prisma.ticketTransferRequest.update({ where: { id: requestId }, data: { status: 'PENDING', respondedAt: null } });
      throw plan;
    }
    return fail(plan);
  }

  // 3. Chain first
  let chain = { txHash: null, toAddress: null };
  if (plan === 'chain') {
    try {
      chain = await nftService.transferOnChain({ ticket, fromUserId, toUserId, price });
    } catch (e) {
      return fail(new TransferError(e.code === 'RELAYER_BUSY' ? 503 : 502, `The blockchain transfer did not go through: ${e.message}`, e.code || 'CHAIN_TRANSFER_FAILED'));
    }
    await prisma.ticketTransferRequest.update({ where: { id: lockId }, data: { txHash: chain.txHash } }).catch(() => {});
  } else if (plan !== 'no-nft') {
    chain.toAddress = null; // simulated: no wallet moves
  }

  // 4. Database, only after the chain confirmed
  const newNonce = crypto.randomUUID();
  try {
    const historyId = await prisma.$transaction(async (tx) => {
      const moved = await tx.ticket.updateMany({
        where: { id: ticketId, userId: fromUserId, status: 'ACTIVE' },
        data: {
          userId: toUserId, ownerWallet: chain.toAddress, qrNonce: newNonce, qrIssuedAt: new Date(), qrVersion: { increment: 1 }, manualCode: null,
          // The new owner was read back from the chain inside transferOnChain: that is a verification
          ...(plan === 'chain' ? { nftVerifiedAt: new Date(), nftVerifiedOwner: chain.toAddress } : {}),
        },
      });
      if (!moved.count) throw new TransferError(409, 'The ticket changed while it was being transferred.', 'DB_CONFLICT');
      if (transferType !== 'P2P_RESALE') await tx.resaleListing.updateMany({ where: { ticketId, status: { in: ['ACTIVE', 'PAUSED'] } }, data: { status: 'CANCELLED' } });
      const h = await tx.ticketTransferHistory.create({ data: { ticketId, fromUserId, toUserId, transferType, price, oldNonce: ticket.qrNonce, newNonce, txHash: chain.txHash } });
      await tx.ticketTransferRequest.update({ where: { id: lockId }, data: { status: 'COMPLETED', completedAt: new Date(), txHash: chain.txHash } });
      await tx.auditLog.create({ data: { userId: fromUserId, action: 'TICKET_OWNERSHIP_MOVED', targetType: 'Ticket', targetId: ticketId, details: { toUserId, transferType, price: Number(price), txHash: chain.txHash, onChain: plan === 'chain', simulated: plan === 'simulated', toWallet: chain.toAddress } } });
      if (onCommit) await onCommit(tx, { txHash: chain.txHash, toAddress: chain.toAddress });
      return h.id;
    });
    return { txHash: chain.txHash, simulated: plan === 'simulated', onChain: plan === 'chain', toAddress: chain.toAddress, historyId, ticket };
  } catch (e) {
    if (plan === 'chain' && chain.txHash) {
      // The chain moved but the database did not: never hide it. Admins are told; reconcileTransfers repairs it.
      await notifyAdmins({ type: 'ADMIN_TRANSFER_DB_CONFLICT', title: 'Ticket moved on-chain but not in the database', message: `Ticket ${ticketId.slice(0, 8)}: tx ${chain.txHash} moved the NFT to the recipient, but the database update failed (${e.message}). Reconciliation will retry.` }).catch(() => {});
      await prisma.ticketTransferRequest.update({ where: { id: lockId }, data: { status: 'PROCESSING', error: `DB step failed after chain transfer: ${String(e.message).slice(0, 300)}` } }).catch(() => {});
      throw e instanceof TransferError ? e : new TransferError(500, 'The transfer is recorded on the blockchain; your account will update shortly.', 'DB_PENDING');
    }
    return fail(e instanceof TransferError ? e : new TransferError(500, e.message, 'DB_FAILED'));
  }
}

// ---------------------------------------------------------------------------------------------- invitations

/** Sender invites a registered customer by email. The ticket stays with the sender until they accept. */
export async function requestTransfer(user, { ticketId, recipientEmail }) {
  const email = String(recipientEmail || '').trim().toLowerCase();
  const recipient = await prisma.user.findUnique({ where: { email }, select: { id: true, name: true, email: true, status: true } });
  if (!recipient || recipient.status !== 'ACTIVE') throw new TransferError(404, `No active TicketLedger account uses ${recipientEmail}. Both people need an account (or send it as a gift, which emails a claim link).`, 'RECIPIENT_NOT_FOUND');
  if (recipient.id === user.id) throw new TransferError(400, 'You already hold this ticket.', 'SAME_USER');
  const ticket = await prisma.ticket.findUnique({ where: { id: ticketId }, include: ticketInclude });
  const refusal = transferRefusal(ticket, user.id);
  if (refusal) throw refusal;
  const block = await freeMoveRefusal(ticket, user.id);
  if (block) throw new TransferError(409, block.message, block.code);
  let request;
  try {
    request = await prisma.ticketTransferRequest.create({ data: { ticketId, fromUserId: user.id, toUserId: recipient.id, expiresAt: new Date(Date.now() + INVITE_HOURS * 3600 * 1000) } });
  } catch (e) {
    if (isUniqueClash(e)) throw new TransferError(409, 'This ticket already has an open transfer. Cancel it first.', 'TRANSFER_IN_PROGRESS');
    throw e;
  }
  const what = `${ticket.event.name} · ${ticket.seat?.tier?.name || 'Ticket'}`;
  await prisma.notification.create({ data: { userId: recipient.id, type: 'TICKET_TRANSFER_OFFERED', title: `${user.name} wants to transfer you a ticket`, message: `${what}. Accept it in your ticket wallet within ${INVITE_HOURS} hours.`, link: '/wallet?transfers=1' } }).catch(() => {});
  sendEmailNotification({ to: recipient.email, subject: `[TicketLedger] ${user.name} is transferring you a ticket`, type: 'TICKET_TRANSFER', title: `${user.name} wants to transfer you a ticket`, message: `${what}. The ticket and its NFT move to your account once you accept.`, action: { label: 'Review the transfer', url: `${FRONTEND()}/wallet?transfers=1` } }).catch(() => {});
  await prisma.auditLog.create({ data: { userId: user.id, action: 'TICKET_TRANSFER_REQUESTED', targetType: 'Ticket', targetId: ticketId, details: { requestId: request.id, toUserId: recipient.id } } });
  return { id: request.id, status: request.status, expiresAt: request.expiresAt, recipient: { name: recipient.name, email: recipient.email } };
}

/** Recipient accepts: the NFT moves on-chain, then the ticket is theirs (new QR). */
export async function acceptTransfer(user, requestId) {
  const r = await prisma.ticketTransferRequest.findUnique({ where: { id: requestId } });
  if (!r || r.toUserId !== user.id) throw new TransferError(404, 'Transfer not found.', 'NOT_FOUND');
  if (r.status !== 'PENDING') throw new TransferError(409, `This transfer is ${r.status.toLowerCase()}.`, 'REQUEST_CLOSED');
  if (r.expiresAt <= new Date()) {
    await prisma.ticketTransferRequest.updateMany({ where: { id: r.id, status: 'PENDING' }, data: { status: 'EXPIRED' } });
    throw new TransferError(410, 'This transfer invitation has expired.', 'EXPIRED');
  }
  const out = await moveOwnership({ ticketId: r.ticketId, fromUserId: r.fromUserId, toUserId: r.toUserId, requestId: r.id });
  await prisma.notification.create({ data: { userId: r.fromUserId, type: 'TICKET_TRANSFER_COMPLETED', title: 'Ticket transferred', message: `${user.name} accepted your ticket for ${out.ticket.event.name}. Your QR for it no longer works.${out.txHash ? ` Blockchain tx ${out.txHash.slice(0, 12)}…` : ''}`, link: '/my-bookings' } }).catch(() => {});
  return { ticketId: r.ticketId, txHash: out.txHash, onChain: out.onChain, simulated: out.simulated };
}

export async function declineTransfer(user, requestId) {
  const { count } = await prisma.ticketTransferRequest.updateMany({ where: { id: requestId, toUserId: user.id, status: 'PENDING' }, data: { status: 'DECLINED', respondedAt: new Date() } });
  if (!count) throw new TransferError(409, 'Only an open invitation can be declined.', 'REQUEST_CLOSED');
  const r = await prisma.ticketTransferRequest.findUnique({ where: { id: requestId } });
  await prisma.notification.create({ data: { userId: r.fromUserId, type: 'TICKET_TRANSFER_DECLINED', title: 'Transfer declined', message: `${user.name} declined the ticket. It is still yours.`, link: '/wallet' } }).catch(() => {});
  return { declined: true };
}

export async function cancelTransfer(user, requestId) {
  const { count } = await prisma.ticketTransferRequest.updateMany({ where: { id: requestId, fromUserId: user.id, status: 'PENDING' }, data: { status: 'CANCELLED', respondedAt: new Date() } });
  if (!count) throw new TransferError(409, 'Only an open invitation can be cancelled.', 'REQUEST_CLOSED');
  return { cancelled: true };
}

export async function listTransfers(user) {
  const select = { id: true, status: true, expiresAt: true, createdAt: true, completedAt: true, txHash: true, error: true, ticketId: true,
    ticket: { select: { event: { select: { name: true, date: true, venue: true } }, seat: { select: { section: true, row: true, seatNumber: true, tier: { select: { name: true } } } } } },
    fromUser: { select: { name: true, email: true } }, toUser: { select: { name: true, email: true } } };
  const [incoming, outgoing] = await Promise.all([
    prisma.ticketTransferRequest.findMany({ where: { toUserId: user.id }, orderBy: { createdAt: 'desc' }, take: 50, select }),
    prisma.ticketTransferRequest.findMany({ where: { fromUserId: user.id }, orderBy: { createdAt: 'desc' }, take: 50, select }),
  ]);
  return { incoming, outgoing };
}

/**
 * Job: expires old invitations, and finishes or fails moves left PROCESSING by a crash, using the chain's owner as
 * the truth: on-chain owner = recipient -> complete the database; still the sender -> FAILED (nothing moved).
 */
export async function reconcileTransfers(now = new Date()) {
  const expired = await prisma.ticketTransferRequest.updateMany({ where: { status: 'PENDING', expiresAt: { lte: now } }, data: { status: 'EXPIRED' } });
  const stale = await prisma.ticketTransferRequest.findMany({ where: { status: 'PROCESSING', respondedAt: { lt: new Date(now.getTime() - LOCK_MINUTES * 60 * 1000) } }, take: 25 });
  const out = { expired: expired.count, completed: 0, failed: 0 };
  await nftService.ready();
  for (const r of stale) {
    const ticket = await prisma.ticket.findUnique({ where: { id: r.ticketId } });
    let owner = null;
    if (ticket && nftService.isLive && nftService.onThisChain(ticket)) {
      const s = await nftService.readTokenState(ticket.tokenId);
      if (!s.ok) continue; // chain unreachable: try again next pass
      owner = s.owner.toLowerCase();
    }
    const to = (await prisma.custodialWallet.findUnique({ where: { userId: r.toUserId }, select: { address: true } }))?.address?.toLowerCase();
    if (owner && to && owner === to && ticket.userId === r.fromUserId) {
      const newNonce = crypto.randomUUID();
      // A resale move is recorded as one (price from the buyer's purchase); the purchase itself is closed by resaleService
      const sale = await prisma.resalePurchase.findFirst({ where: { buyerId: r.toUserId, listing: { ticketId: r.ticketId }, status: { in: ['PAID', 'TRANSFERRING'] } }, select: { amount: true } });
      await prisma.$transaction(async (tx) => {
        const moved = await tx.ticket.updateMany({ where: { id: r.ticketId, userId: r.fromUserId }, data: { userId: r.toUserId, ownerWallet: to, qrNonce: newNonce, qrIssuedAt: new Date(), qrVersion: { increment: 1 }, manualCode: null } });
        if (!moved.count) return;
        await tx.ticketTransferHistory.create({ data: { ticketId: r.ticketId, fromUserId: r.fromUserId, toUserId: r.toUserId, transferType: sale ? 'P2P_RESALE' : 'DIRECT_TRANSFER', price: sale ? sale.amount : 0, oldNonce: ticket.qrNonce, newNonce, txHash: r.txHash } });
        await tx.ticketTransferRequest.update({ where: { id: r.id }, data: { status: 'COMPLETED', completedAt: new Date(), error: 'Completed by reconciliation from the on-chain owner' } });
        await tx.auditLog.create({ data: { action: 'TICKET_TRANSFER_RECONCILED', targetType: 'Ticket', targetId: r.ticketId, details: { requestId: r.id, txHash: r.txHash } } });
      });
      out.completed += 1;
    } else {
      await prisma.ticketTransferRequest.update({ where: { id: r.id }, data: { status: 'FAILED', error: r.error || 'Interrupted before the blockchain transfer; nothing moved' } });
      out.failed += 1;
    }
  }
  return out;
}

export { walletAddressFor };
