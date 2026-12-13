import prisma from '../config/prisma.js';
import { eventTiming } from './eventTiming.js';
import { freeMoveCutoffHours, freeMovesPerTicket } from '../config/strictEntry.js';

/*
 * Free moves: a transfer invitation or a gift moves a ticket for nothing on the record, which is how a ticket sold
 * for cash outside TicketLedger would change hands. So (config/strictEntry.js):
 *   - a ticket can be moved free `freeMovesPerTicket()` times (default once), counted from its transfer history;
 *   - free moves close `freeMoveCutoffHours()` before the start (default 24 h): no deal at the gate;
 *   - a ticket bought on resale is never moved free again (resale -> gift -> resale would launder the price cap).
 * Resale (contract cap 110%) stays open until the event ends. A box-office claim (the cash buyer taking the ticket from the
 * organization's custody account) is the buyer receiving what they paid for: it is neither limited nor counted.
 */

const FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Karachi' });

/** Per ticket id: { used: free moves already made, resale: bought on resale at least once }. */
export async function freeMoveHistory(ticketIds, db = prisma) {
  const out = Object.fromEntries(ticketIds.map((id) => [id, { used: 0, resale: false }]));
  if (!ticketIds.length) return out;
  const rows = await db.ticketTransferHistory.findMany({
    where: { ticketId: { in: ticketIds } },
    select: { ticketId: true, transferType: true, fromUser: { select: { boxOfficeCompanyId: true } } },
  });
  for (const r of rows) {
    const h = out[r.ticketId];
    if (r.transferType === 'P2P_RESALE') h.resale = true;
    else if (!r.fromUser?.boxOfficeCompanyId) h.used += 1;
  }
  return out;
}

/** When free moves close for this event (null when the event has no start time yet). */
export function freeMovesCloseAt(event) {
  if (!event || !(event.startsAt || event.date)) return null;
  const { start } = eventTiming(event);
  return new Date(start.getTime() - freeMoveCutoffHours() * 3600 * 1000);
}

/**
 * Whether this ticket may be moved free now: { allowed, left, closesAt, code?, message? }. `history` is the
 * ticket's entry from freeMoveHistory. Timing rules that apply to every move (event started, cancelled) are checked
 * elsewhere (transferService.transferRefusal); this adds only the free-move limits.
 */
export function freeMoveState(ticket, history = { used: 0, resale: false }, now = new Date()) {
  const limit = freeMovesPerTicket();
  const closesAt = freeMovesCloseAt(ticket?.event);
  const left = history.resale ? 0 : Math.max(0, limit - history.used);
  const base = { left, limit, closesAt: closesAt ? closesAt.toISOString() : null };
  if (history.resale) {
    return { ...base, allowed: false, code: 'RESALE_TICKET', message: 'This ticket was bought on resale, so it can’t be given away. You can list it for resale (up to 110% of its price).' };
  }
  if (left <= 0) {
    return { ...base, allowed: false, code: 'FREE_MOVE_USED', message: limit === 0 ? 'Tickets can’t be given away for this event. You can list it for resale (up to 110% of its price).' : `This ticket was already given away ${limit === 1 ? 'once' : `${limit} times`}, the limit per ticket. You can list it for resale (up to 110% of its price).` };
  }
  if (closesAt && now >= closesAt) {
    return { ...base, allowed: false, code: 'FREE_MOVES_CLOSED', message: `Transfers and gifts closed ${freeMoveCutoffHours()} hours before the event (${FMT.format(closesAt)}). You can still list the ticket for resale (up to 110% of its price).` };
  }
  return { ...base, allowed: true };
}

/**
 * The refusal for a free move of `ticket` (needs ticket.event) by `fromUserId`, or null when it may go ahead.
 * Moves out of a box-office custody account (a cash buyer claiming their ticket) are never refused here.
 */
export async function freeMoveRefusal(ticket, fromUserId, { now = new Date(), db = prisma } = {}) {
  const from = await db.user.findUnique({ where: { id: fromUserId }, select: { boxOfficeCompanyId: true } });
  if (from?.boxOfficeCompanyId) return null;
  const history = (await freeMoveHistory([ticket.id], db))[ticket.id];
  const state = freeMoveState(ticket, history, now);
  return state.allowed ? null : { code: state.code, message: state.message };
}
