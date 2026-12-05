import prisma from '../config/prisma.js';
import nftService from './nftService.js';
import { notifyAdmins } from './notificationService.js';

/*
 * Pushes database facts the contract cannot read for itself to TicketLedgerNFT (scope 6 / 6.8):
 *   INVALIDATE  refund, cancellation, seat change (reissue): the token can no longer move; gates refuse it.
 *   MARK_USED   first admission at a gate: the token can no longer be transferred or resold.
 * Tasks are queued inside the same database transaction as the change (idempotent: one per ticket, action and
 * token), then sent by the relayer with retries (server.js job). The ticket's nftInvalidatedAt / nftUsedAt and
 * tx hash are set only after the transaction is confirmed on-chain. Only tickets whose NFT really is on-chain are
 * queued; simulated records never are.
 */

const BACKOFF_MINUTES = [1, 2, 5, 15, 30, 60, 120];
export const MAX_SYNC_ATTEMPTS = 8;

/** Is this ticket's NFT a real on-chain token (not simulated, not unminted)? */
export const hasOnChainToken = (ticket) =>
  Boolean(ticket && ticket.mintStatus === 'MINTED' && ticket.mintSimulated === false && ticket.tokenId != null && ticket.contractAddress);

/**
 * Queues a sync for the ticket's current token (no-op without a real on-chain token). `db` = the caller's
 * transaction, so the task exists exactly when the change commits. Returns the task or null.
 */
export async function queueNftSync(db, ticket, action, reason = null) {
  if (!hasOnChainToken(ticket)) return null;
  const chainId = ticket.mintedChainId ?? nftService.status().chainId;
  if (!chainId) return null;
  return db.nftSyncTask.upsert({
    where: { ticketId_action_tokenId: { ticketId: ticket.id, action, tokenId: ticket.tokenId } },
    update: {},
    create: { ticketId: ticket.id, action, tokenId: ticket.tokenId, contractAddress: ticket.contractAddress, chainId, reason: reason ? String(reason).slice(0, 200) : null },
  });
}

/** One pass of the job: sends due tasks. Returns counts. */
export async function processNftSyncTasks({ limit = 25, now = new Date() } = {}) {
  await nftService.ready();
  if (!nftService.isLive) return { skipped: true, mode: nftService.mode };
  const due = await prisma.nftSyncTask.findMany({ where: { status: 'PENDING', nextAttemptAt: { lte: now } }, orderBy: { createdAt: 'asc' }, take: limit });
  const out = { sent: 0, retrying: 0, failed: 0 };
  for (const task of due) {
    try {
      const r = await nftService.sendSync(task);
      await prisma.$transaction(async (tx) => {
        await tx.nftSyncTask.update({ where: { id: task.id }, data: { status: 'DONE', doneAt: new Date(), txHash: r.txHash || task.txHash, error: null, attempts: { increment: 1 } } });
        // The ticket shows the on-chain fact only for the token the task was about
        const data = task.action === 'INVALIDATE'
          ? { nftInvalidatedAt: new Date(), nftInvalidateReason: task.reason, nftInvalidateTxHash: r.txHash || task.txHash || null }
          : { nftUsedAt: new Date(), nftUsedTxHash: r.txHash || task.txHash || null };
        await tx.ticket.updateMany({ where: { id: task.ticketId, tokenId: task.tokenId }, data });
        await tx.auditLog.create({ data: { action: `NFT_${task.action}_ONCHAIN`, targetType: 'Ticket', targetId: task.ticketId, details: { tokenId: task.tokenId, txHash: r.txHash || null, alreadyOnChain: Boolean(r.already), reason: task.reason } } });
      });
      out.sent += 1;
    } catch (e) {
      const attempts = task.attempts + 1;
      const gaveUp = e.permanent || attempts >= MAX_SYNC_ATTEMPTS;
      const wait = BACKOFF_MINUTES[Math.min(attempts, BACKOFF_MINUTES.length) - 1];
      await prisma.nftSyncTask.update({
        where: { id: task.id },
        data: { attempts, error: String(e.message || e).slice(0, 500), status: gaveUp ? 'FAILED' : 'PENDING', nextAttemptAt: new Date(Date.now() + wait * 60 * 1000) },
      });
      if (gaveUp) {
        out.failed += 1;
        await notifyAdmins({ type: 'ADMIN_NFT_SYNC_FAILED', title: `On-chain ${task.action === 'INVALIDATE' ? 'invalidation' : 'use mark'} failed`, message: `Ticket ${task.ticketId.slice(0, 8)} token #${task.tokenId}: ${String(e.message || e).slice(0, 200)}. The database already refuses this ticket; the chain does not yet show it.` }).catch(() => {});
      } else out.retrying += 1;
    }
  }
  return out;
}
