import prisma from '../config/prisma.js';
import paymentService, { PaymentError } from './paymentService.js';
import { moveOwnership, TransferError, transferRefusal } from './transferService.js';
import { closeOffers, offerNext, purchaseAccess } from './waitlistService.js';
import { moveRefusal } from './eventTiming.js';
import { notifyAdmins } from './notificationService.js';
import { breakdown, recordSellerProceeds } from './sellerPayoutService.js';

/*
 * Controlled resale purchases (scope 6.8), paid through the normal gateway (Safepay):
 *   start    waitlist priority check -> one ResalePurchase per listing at a time (partial unique index) -> the
 *            gateway payment for exactly the listing price
 *   confirm  the server verifies the payment with the gateway itself, then the NFT moves from the seller's
 *            custodial wallet to the buyer's at that price (the contract rejects any price above 110% of face
 *            value), then PostgreSQL: buyer holds the ticket, seller's QR dies, listing SOLD
 *   failure  paid but the transfer failed -> the buyer is refunded (or admins are told to), the listing reopens
 *   expiry   unpaid purchases expire after PAY_MINUTES; the waitlist moves on
 * Nothing here marks a purchase paid from the browser's word; a redirect only triggers the server's own check.
 */

export const PAY_MINUTES = Number(process.env.RESALE_PAY_MINUTES || 15);
export const RESALE_METHODS = ['SAFEPAY'];
// Paid purchases whose transfer keeps failing for a transient reason are retried this long, then refunded
const RETRY_PAID_MS = 2 * 3600 * 1000;
const RETRYABLE = new Set(['RELAYER_BUSY', 'NFT_PENDING', 'TRANSFER_IN_PROGRESS', 'DB_PENDING', 'RPC', 'READBACK_FAILED', 'CHAIN_UNAVAILABLE']);

export class ResaleError extends Error {
  constructor(status, message, code = 'RESALE_REFUSED') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const listingInclude = { ticket: { include: { order: { select: { status: true } }, event: true, seat: { include: { tier: true } } } }, seller: { select: { id: true, name: true } } };

/** Starts (or resumes) the buyer's purchase of a listing. Returns { purchaseId, paymentParams, amount }. */
export async function startPurchase(user, listingId, { paymentMethod = 'SAFEPAY' } = {}) {
  if (!RESALE_METHODS.includes(paymentMethod)) throw new ResaleError(400, 'Resale tickets are paid with Safepay.', 'PAYMENT_METHOD_UNAVAILABLE');
  const listing = await prisma.resaleListing.findUnique({ where: { id: listingId }, include: listingInclude });
  if (!listing) throw new ResaleError(404, 'Resale listing not found.', 'NOT_FOUND');
  if (listing.status !== 'ACTIVE') throw new ResaleError(409, 'This listing is no longer available.', 'LISTING_CLOSED');
  if (listing.sellerId === user.id) throw new ResaleError(400, 'You cannot buy your own listing.', 'OWN_LISTING');
  const ev = listing.ticket.event;
  if (ev.status !== 'PUBLISHED' || ev.postponedAt) throw new ResaleError(409, 'This event is no longer on sale.', 'EVENT_NOT_ON_SALE');
  const timing = moveRefusal(ev, 'bought on resale');
  if (timing) throw new ResaleError(409, timing, 'EVENT_STARTED_OR_ENDED');
  const refusal = transferRefusal(listing.ticket, listing.sellerId);
  if (refusal) throw new ResaleError(409, `This ticket can't be sold: ${refusal.message}`, refusal.code);
  if (Number(listing.resalePrice) > Number(listing.maxResalePrice) + 1e-9) throw new ResaleError(409, 'Listing price is above the 110% cap.', 'ABOVE_CAP');

  // The buyer's own open purchase of this listing: resume it (same payment)
  let purchase = await prisma.resalePurchase.findFirst({ where: { listingId, buyerId: user.id, status: 'PENDING_PAYMENT', expiresAt: { gt: new Date() } } });
  if (!purchase) {
    const access = await purchaseAccess(listing, user.id);
    if (!access.ok) throw new ResaleError(403, access.reason, 'WAITLIST_PRIORITY');
    try {
      purchase = await prisma.resalePurchase.create({ data: { listingId, buyerId: user.id, amount: listing.resalePrice, paymentMethod, expiresAt: new Date(Date.now() + PAY_MINUTES * 60 * 1000) } });
    } catch (e) {
      if (e.code === 'P2002') throw new ResaleError(409, 'Someone else is buying this ticket right now. Try again in a few minutes.', 'PURCHASE_IN_PROGRESS');
      throw e;
    }
    if (access.offer?.status === 'OFFERED') await prisma.waitlistOffer.update({ where: { id: access.offer.id }, data: { status: 'ACCEPTED', respondedAt: new Date() } });
  }
  let params;
  try {
    params = await paymentService.initiatePayment({ orderId: purchase.id, amount: purchase.amount, paymentMethod, paymentRef: purchase.paymentRef, context: 'resale' });
  } catch (e) {
    // No payment could start: free the listing again
    await prisma.resalePurchase.updateMany({ where: { id: purchase.id, status: 'PENDING_PAYMENT' }, data: { status: 'EXPIRED', error: e.message } });
    if (e instanceof PaymentError) throw new ResaleError(e.status, e.message, e.code);
    throw e;
  }
  if (params.paymentRef && params.paymentRef !== purchase.paymentRef) await prisma.resalePurchase.update({ where: { id: purchase.id }, data: { paymentRef: params.paymentRef } });
  return { purchaseId: purchase.id, amount: Number(purchase.amount), currency: 'PKR', expiresAt: purchase.expiresAt, paymentParams: params };
}

/**
 * The server's own payment check, then the on-chain move and the database. `userId` must be the buyer (null for
 * the background job). Returns { status, ... }.
 */
export async function confirmPurchase(purchaseId, userId = null) {
  const purchase = await prisma.resalePurchase.findUnique({ where: { id: purchaseId }, include: { listing: { include: listingInclude } } });
  if (!purchase || (userId && purchase.buyerId !== userId)) throw new ResaleError(404, 'Purchase not found.', 'NOT_FOUND');
  if (purchase.status === 'COMPLETED') return { status: 'COMPLETED', ticketId: purchase.listing.ticketId, txHash: purchase.chainTxHash };
  if (purchase.status === 'FAILED' || purchase.status === 'EXPIRED') throw new ResaleError(409, `This purchase ${purchase.status === 'FAILED' ? 'failed' : 'expired'}.`, purchase.status);

  if (purchase.status === 'PENDING_PAYMENT') {
    const v = await paymentService.verifyPayment({ paymentMethod: purchase.paymentMethod, paymentDetails: { tracker: purchase.paymentRef }, expectedAmount: purchase.amount, orderId: purchase.id });
    if (!v.success) throw new ResaleError(v.retryable ? 503 : 402, v.message || 'Payment not confirmed yet.', v.code || 'PAYMENT_NOT_CONFIRMED');
    const used = await prisma.resalePurchase.findFirst({ where: { paymentTxId: v.transactionId, id: { not: purchase.id } }, select: { id: true } });
    if (used) throw new ResaleError(409, 'This payment was already used.', 'PAYMENT_ALREADY_USED');
    const { count } = await prisma.resalePurchase.updateMany({ where: { id: purchase.id, status: 'PENDING_PAYMENT' }, data: { status: 'PAID', paymentTxId: v.transactionId, paidAt: new Date() } });
    if (!count) return confirmPurchase(purchaseId, userId); // another request moved it on: read again
  }
  // PAID (or a TRANSFERRING left by a crash): move the ticket
  const claimed = await prisma.resalePurchase.updateMany({ where: { id: purchase.id, status: { in: ['PAID', 'TRANSFERRING'] } }, data: { status: 'TRANSFERRING' } });
  if (!claimed.count) return confirmPurchase(purchaseId, userId);
  const listing = purchase.listing;
  const fresh = await prisma.ticket.findUnique({ where: { id: listing.ticketId }, select: { userId: true } });
  if (fresh?.userId === purchase.buyerId) {
    // Already delivered (e.g. reconciliation finished the database after the chain transfer): just close the books
    await prisma.$transaction(async (tx) => {
      await tx.resaleListing.update({ where: { id: listing.id }, data: { status: 'SOLD', buyerId: purchase.buyerId } });
      await tx.resalePurchase.update({ where: { id: purchase.id }, data: { status: 'COMPLETED', completedAt: new Date() } });
      await closeOffers(listing.id, tx);
      await recordSellerProceeds(tx, { listing, purchase, eventId: listing.ticket.eventId });
    });
    return { status: 'COMPLETED', ticketId: listing.ticketId, txHash: purchase.chainTxHash };
  }
  try {
    const out = await moveOwnership({
      ticketId: listing.ticketId, fromUserId: listing.sellerId, toUserId: purchase.buyerId, price: Number(purchase.amount), transferType: 'P2P_RESALE', allowListed: true,
      onCommit: async (tx, chain) => {
        await tx.resaleListing.update({ where: { id: listing.id }, data: { status: 'SOLD', buyerId: purchase.buyerId } });
        await tx.resalePurchase.update({ where: { id: purchase.id }, data: { status: 'COMPLETED', completedAt: new Date(), chainTxHash: chain.txHash } });
        await closeOffers(listing.id, tx);
        // What the seller is owed (price − the resale fee fixed on the listing), paid out by finance
        const payout = await recordSellerProceeds(tx, { listing, purchase, eventId: listing.ticket.eventId });
        const { fee, sellerReceives, feePercent } = breakdown(purchase.amount, listing.feePercent);
        const feeText = fee > 0 ? ` After TicketLedger's ${feePercent}% resale fee (Rs. ${fee.toLocaleString()}) you receive Rs. ${sellerReceives.toLocaleString()}` : ` You receive Rs. ${sellerReceives.toLocaleString()}`;
        const whenText = payout.status === 'ON_HOLD' ? ': add your payout details under Payments & refunds to get it.' : `, sent to ${payout.destination} in about ${Math.round((new Date(payout.scheduledFor) - Date.now()) / 86400000)} days.`;
        await tx.notification.create({ data: { userId: listing.sellerId, type: 'RESALE_TICKET_SOLD', title: 'Ticket sold on resale', message: `Your ticket for ${listing.ticket.event.name} sold for Rs. ${Number(purchase.amount).toLocaleString()}.${feeText}${whenText} Your QR for it no longer works.`, link: '/profile?tab=payments' } });
        await tx.notification.create({ data: { userId: purchase.buyerId, type: 'RESALE_TICKET_PURCHASED', title: 'Resale ticket is yours', message: `${listing.ticket.event.name}: the ticket and its NFT are in your wallet with a new QR.`, link: '/wallet' } });
        await tx.auditLog.create({ data: { userId: purchase.buyerId, action: 'RESALE_PURCHASE_COMPLETED', targetType: 'Ticket', targetId: listing.ticketId, details: { listingId: listing.id, purchaseId: purchase.id, sellerId: listing.sellerId, price: Number(purchase.amount), cap: Number(listing.maxResalePrice), chainTxHash: chain.txHash, paymentTxId: purchase.paymentTxId } } });
                await tx.auditLog.create({ data: { userId: listing.sellerId, action: 'RESALE_SELLER_PROCEEDS_DUE', targetType: 'ResaleListing', targetId: listing.id, details: { amount: Number(purchase.amount), fee, sellerReceives, purchaseId: purchase.id, sellerPayoutId: payout.id } } });
      },
    });
    return { status: 'COMPLETED', ticketId: listing.ticketId, txHash: out.txHash, onChain: out.onChain, simulated: out.simulated };
  } catch (e) {
    // Still transferable later (chain busy / NFT still minting): leave it PAID for the job to retry
    const paidFor = Date.now() - new Date(purchase.paidAt || Date.now()).getTime();
    if (e instanceof TransferError && RETRYABLE.has(e.code) && (paidFor < RETRY_PAID_MS || e.code === 'DB_PENDING')) {
      await prisma.resalePurchase.update({ where: { id: purchase.id }, data: { status: 'PAID', error: e.message } });
      throw new ResaleError(202, 'Payment received. The ticket transfer is still being completed; it will appear in your wallet shortly.', 'TRANSFER_PENDING');
    }
    return failPaidPurchase(purchase, e);
  }
}

/** Paid, but the ticket cannot be delivered: refund the buyer (or alert admins) and reopen the listing. */
async function failPaidPurchase(purchase, error) {
  const message = String(error.message || error).slice(0, 400);
  await prisma.resalePurchase.update({ where: { id: purchase.id }, data: { status: 'FAILED', error: message } });
  let refund = null;
  if (purchase.paymentTxId && paymentService.isRealPayment({ paymentMethod: purchase.paymentMethod, paymentTxId: purchase.paymentTxId })) {
    refund = await paymentService.refund({ paymentMethod: purchase.paymentMethod, paymentTxId: purchase.paymentTxId, amount: purchase.amount, reference: `resale_${purchase.id}` }).catch((e) => ({ success: false, message: e.message }));
  }
  await prisma.auditLog.create({ data: { userId: purchase.buyerId, action: 'RESALE_PURCHASE_FAILED', targetType: 'ResalePurchase', targetId: purchase.id, details: { error: message, refunded: Boolean(refund?.success), refundRef: refund?.providerRef || null } } });
  if (!refund?.success) await notifyAdmins({ type: 'ADMIN_RESALE_REFUND_NEEDED', title: 'Refund needed: resale purchase failed', message: `Resale purchase ${purchase.id.slice(0, 8)} was paid (${purchase.paymentTxId}) but the ticket could not be transferred: ${message}. ${refund?.message || ''}` }).catch(() => {});
  await prisma.notification.create({ data: { userId: purchase.buyerId, type: 'RESALE_PURCHASE_FAILED', title: 'Resale purchase could not be completed', message: `The ticket could not be transferred to you, so your payment ${refund?.success ? 'has been refunded' : 'will be refunded'}.`, link: '/resale' } }).catch(() => {});
  await offerNext(purchase.listingId).catch(() => {});
  throw new ResaleError(409, `The ticket could not be transferred: ${message}. Your payment ${refund?.success ? 'has been refunded' : 'will be refunded'}.`, 'TRANSFER_FAILED');
}

/** Job: retries paid purchases, checks expired unpaid ones with the gateway, and moves the waitlist on. */
export async function reconcilePurchases(now = new Date()) {
  const out = { completed: 0, expired: 0, retried: 0 };
  const paid = await prisma.resalePurchase.findMany({ where: { status: { in: ['PAID', 'TRANSFERRING'] } }, take: 20 });
  for (const p of paid) {
    try {
      const r = await confirmPurchase(p.id);
      if (r.status === 'COMPLETED') out.completed += 1;
    } catch {
      out.retried += 1;
    }
  }
  const stale = await prisma.resalePurchase.findMany({ where: { status: 'PENDING_PAYMENT', expiresAt: { lte: now } }, take: 50 });
  for (const p of stale) {
    // Paid at the last moment: complete it rather than expire it
    const state = p.paymentRef ? await paymentService.paymentStatus({ paymentMethod: p.paymentMethod, paymentRef: p.paymentRef }).catch(() => 'unknown') : 'open';
    if (state === 'succeeded') {
      await confirmPurchase(p.id).then(() => { out.completed += 1; }).catch(() => {});
      continue;
    }
    if (state === 'processing' || state === 'unknown') continue;
    const { count } = await prisma.resalePurchase.updateMany({ where: { id: p.id, status: 'PENDING_PAYMENT' }, data: { status: 'EXPIRED' } });
    if (count) {
      out.expired += 1;
      await prisma.waitlistOffer.updateMany({ where: { listingId: p.listingId, userId: p.buyerId, status: 'ACCEPTED' }, data: { status: 'EXPIRED', respondedAt: now } });
      await offerNext(p.listingId, now).catch(() => {});
    }
  }
  return out;
}

export async function myPurchases(userId) {
  return prisma.resalePurchase.findMany({ where: { buyerId: userId }, orderBy: { createdAt: 'desc' }, take: 50, include: { listing: { select: { id: true, ticketId: true, ticket: { select: { event: { select: { name: true } } } } } } } });
}
