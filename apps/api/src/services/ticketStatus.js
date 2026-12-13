import { eventTiming, moveRefusal } from './eventTiming.js';
/*
 * The separate facts about a ticket. They are independent and must never stand in for one another:
 *
 *   payment  Has the customer paid?                 Order.status
 *   entry    Can this ticket get into the event?     Ticket.status (+ paid). Never depends on the NFT.
 *   nft      Where is blockchain issuance?           Ticket.mint* fields:
 *              PENDING     issuance incomplete (waiting, retrying, or minting is disabled)
 *              FAILED      stopped; an admin must resolve it
 *              WAIVED      an admin decided (with a note) that this ticket gets no NFT
 *              SIMULATED   a development-mode fake token: not on any chain
 *              RECORDED    a token and transaction are recorded, but ownership has not been read back from the chain
 *              VERIFIED    ownership and fingerprint were read from the chain and matched
 *
 * "Payment successful" never implies "NFT verified", and "NFT pending" never makes a ticket invalid.
 */

const PAID = ['SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED'];

export function paymentState(order) {
  const status = order?.status || 'PENDING';
  const label = {
    PENDING: 'Payment not completed',
    FAILED: 'Payment failed',
    SUCCESSFUL: 'Payment successful',
    PARTIALLY_REFUNDED: 'Payment successful (partly refunded)',
    REFUNDED: 'Payment refunded',
  }[status] || status;
  return { status, paid: PAID.includes(status), label };
}

export function entryState(ticket, order, event = ticket.event || order?.event, now = new Date()) {
  const paid = ['SUCCESSFUL', 'PARTIALLY_REFUNDED'].includes(order?.status);
  if (!paid) return { status: 'NOT_PAID', valid: false, label: 'Not valid (not paid)' };
  // An unused ticket of an event that has ended (or was cancelled) is expired, whatever its stored status
  if (ticket.status === 'ACTIVE' && event?.status === 'CANCELLED') return { status: 'CANCELLED', valid: false, label: 'Event cancelled' };
  if (ticket.status === 'ACTIVE' && event && (event.startsAt || event.date) && eventTiming(event, now).ended) {
    return { status: 'EXPIRED', valid: false, label: 'Event ended: ticket expired' };
  }
  const status = {
    ACTIVE: 'VALID',
    SCANNED: 'USED',
    CANCELLED: 'CANCELLED',
    TRANSFERRED: 'MOVED',
    RESOLD: 'MOVED',
  }[ticket.status] || ticket.status;
  const label = { VALID: 'Ticket valid', USED: 'Ticket used at the gate', CANCELLED: 'Ticket cancelled', MOVED: 'Ticket moved to another holder' }[status] || status;
  return { status, valid: status === 'VALID', label };
}

const NETWORK_NAMES = { 80002: 'Polygon Amoy testnet', 137: 'Polygon mainnet', 31337: 'Local Hardhat chain' };
const EXPLORERS = { 80002: 'https://amoy.polygonscan.com', 137: 'https://polygonscan.com' };

export function nftState(ticket) {
  let status;
  if (ticket.mintStatus === 'WAIVED') status = 'WAIVED';
  else if (ticket.mintStatus === 'FAILED') status = 'FAILED';
  else if (ticket.mintStatus !== 'MINTED') status = 'PENDING';
  else if (ticket.mintSimulated === true) status = 'SIMULATED';
  // Confirmed on-chain invalidation (refund / cancellation): only a mined transaction sets this
  else if (ticket.nftInvalidatedAt) status = 'INVALIDATED';
  else if (ticket.nftVerifiedAt) status = 'VERIFIED';
  else status = 'RECORDED';
  const chainId = ticket.mintedChainId || ticket.nftVerifiedChainId || null;
  const onChain = ['VERIFIED', 'RECORDED', 'INVALIDATED'].includes(status) && ticket.mintSimulated === false && ticket.tokenId != null && ticket.contractAddress && chainId;
  const label = {
    PENDING: 'NFT pending',
    FAILED: 'NFT issuance delayed',
    WAIVED: 'No NFT (ticket still valid)',
    SIMULATED: 'Demo NFT issued (not on-chain)',
    INVALIDATED: 'NFT invalidated on-chain',
    RECORDED: 'NFT recorded, not verified',
    VERIFIED: 'NFT verified',
  }[status];
  return {
    status,
    label,
    tokenId: ticket.tokenId ?? null,
    verifiedAt: ticket.nftVerifiedAt || null,
    verifiedOwner: ticket.nftVerifiedOwner || null,
    attempts: ticket.mintAttempts || 0,
    nextAttemptAt: status === 'PENDING' ? ticket.mintNextAttemptAt || null : null,
    // Where to check it independently. A simulated record never gets a chain, explorer or "verify" link.
    onChain: onChain ? {
      contractAddress: ticket.contractAddress,
      chainId,
      network: NETWORK_NAMES[chainId] || `Chain ${chainId}`,
      mintTxHash: ticket.txHash || null,
      explorerUrl: EXPLORERS[chainId] && ticket.txHash ? `${EXPLORERS[chainId]}/tx/${ticket.txHash}` : null,
      tokenUrl: EXPLORERS[chainId] ? `${EXPLORERS[chainId]}/token/${ticket.contractAddress}?a=${ticket.tokenId}` : null,
      verifyPath: `/verify-ticket/${ticket.tokenId}`,
      usedAt: ticket.nftUsedAt || null,
      usedTxHash: ticket.nftUsedTxHash || null,
      invalidatedAt: ticket.nftInvalidatedAt || null,
      invalidateReason: ticket.nftInvalidateReason || null,
      invalidateTxHash: ticket.nftInvalidateTxHash || null,
    } : null,
    simulated: status === 'SIMULATED',
  };
}

const STAGES = {
  VALID: ['upcoming', 'Valid'],
  POSTPONED: ['upcoming', 'Postponed'],
  CHECKED_IN: ['upcoming', 'Checked in'],
  ATTENDED: ['history', 'Attended'],
  EXPIRED: ['history', 'Expired'],
  REFUND_PENDING: ['history', 'Refund in progress'],
  REFUND_DELAYED: ['history', 'Refund delayed'],
  REFUNDED: ['history', 'Refunded'],
  CANCELLED: ['history', 'Cancelled'],
  MOVED: ['history', 'Moved to another holder'],
};

/**
 * Where a ticket is shown to its holder: { status, tab: 'upcoming' | 'history', label }. A scanned ticket stays with
 * the upcoming ones until the event is over (its holder may leave and come back in). Display only: whether the
 * ticket opens the gate is entryState's and the gate's decision. `ticket.refund` is read when it was loaded.
 */
export function ticketStage(ticket, order = ticket.order, event = ticket.event || order?.event, now = new Date()) {
  const status = (() => {
    if (ticket.refund) {
      if (ticket.refund.status === 'SUCCEEDED') return 'REFUNDED';
      // Safepay and resale (no method) refunds are made by hand and are stored as FAILED until an admin marks them
      // as sent: normal, not a delay
      return ticket.refund.status === 'FAILED' && ticket.refund.method && ticket.refund.method !== 'SAFEPAY' ? 'REFUND_DELAYED' : 'REFUND_PENDING';
    }
    if (ticket.status === 'CANCELLED' || event?.status === 'CANCELLED') return 'CANCELLED';
    if (!['ACTIVE', 'SCANNED'].includes(ticket.status)) return 'MOVED';
    const ended = Boolean(event && (event.startsAt || event.date) && eventTiming(event, now).ended);
    if (ticket.status === 'SCANNED') return ended ? 'ATTENDED' : 'CHECKED_IN';
    // Postponed with no new date yet: the old date says nothing about the ticket
    if (event?.postponedAt) return 'POSTPONED';
    return ended ? 'EXPIRED' : 'VALID';
  })();
  const [tab, label] = STAGES[status];
  return { status, tab, label };
}

/** The ticket's refund for its holder (null without one). `toYou`: the money goes to whoever paid for the ticket. */
export const refundView = (ticket) => (ticket.refund ? {
  amount: Number(ticket.refund.amount), method: ticket.refund.method, processedAt: ticket.refund.processedAt, toYou: ticket.refund.userId === ticket.userId,
  reference: ticket.refund.userId === ticket.userId ? ticket.refund.providerRef || null : null,
} : null);

/** All of it, for API responses: { payment, entry, nft, stage, actions }. `order` needs `status`. */
export const ticketStates = (ticket, order = ticket.order, event = ticket.event || order?.event) => {
  const entry = entryState(ticket, order, event);
  // What the holder may still do with it: only a valid (unused) ticket of an event that has not ended can be moved
  const moveBlock = entry.status !== 'VALID' ? entry.label : event && (event.startsAt || event.date) ? moveRefusal(event, 'transferred') : null;
  return {
    payment: paymentState(order),
    entry,
    nft: nftState(ticket),
    stage: ticketStage(ticket, order, event),
    actions: { canTransfer: !moveBlock, canResell: !moveBlock, reason: moveBlock || null },
  };
};
