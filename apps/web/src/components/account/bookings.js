/** Tickets grouped into bookings: one per order, or per event for tickets received from someone else. */

// Badge colours by states.stage.status (apps/api/src/services/ticketStatus.js), from "still useful" to "over": a
// booking shows the first of these that any of its tickets has
const TONES = { VALID: 'ok', CHECKED_IN: 'in', POSTPONED: 'listed', REFUND_PENDING: 'listed', REFUND_DELAYED: 'bad', ATTENDED: 'done', EXPIRED: 'muted', REFUNDED: 'muted', CANCELLED: 'bad', MOVED: 'muted' };

export const stageOf = (t) => t.states?.stage || { status: 'VALID', tab: 'upcoming', label: 'Valid' };
export const inHistory = (t) => stageOf(t).tab === 'history';
const startOf = (event) => new Date(event.startsAt || event.date || 0).getTime();

function bookingStatus(tickets) {
  const stages = tickets.map(stageOf);
  const first = Object.keys(TONES).map((s) => stages.find((x) => x.status === s)).find(Boolean) || stages[0];
  return { label: first.label, tone: TONES[first.status] || 'muted', others: others(stages, first.status) };
}

/** The rest of a mixed booking: [{ label: '1 refunded', tone }] next to its main badge. */
function others(stages, main) {
  return Object.keys(TONES).filter((s) => s !== main).map((s) => {
    const same = stages.filter((x) => x.status === s);
    return same.length ? { label: `${same.length} ${same[0].label.toLowerCase()}`, tone: TONES[s] } : null;
  }).filter(Boolean);
}

const METHOD = { STRIPE: 'your card', SAFEPAY: 'the card or account you paid with through Safepay', JAZZCASH: 'your JazzCash account', EASYPAISA: 'your EasyPaisa account' };
/** What happens with a refunded ticket's money, in one sentence (null without a refund). */
export function refundNote(t) {
  const r = t.refund;
  if (!r) return null;
  const sum = `PKR ${Number(r.amount || 0).toLocaleString('en-PK')}`;
  const to = !r.toYou ? 'the person who paid for this ticket' : METHOD[r.method] || 'your original payment method';
  const status = stageOf(t).status;
  if (status === 'REFUNDED') return r.method === 'CASH' ? `${sum} was paid back in cash.` : `${sum} was sent back to ${to}.`;
  if (r.method === 'CASH') return `${sum} will be paid back in cash at the organizer’s box office.`;
  if (status === 'REFUND_DELAYED') return `${sum} is taking longer than usual. We keep trying; contact Support if you need help.`;
  return `${sum} is on its way to ${to}.`;
}

/** The holder's own refunds: { sent, waiting } in PKR (a refund to someone else who paid is not counted). */
export function refundTotals(tickets) {
  const mine = tickets.filter((t) => t.refund?.toYou);
  const sum = (rows) => rows.reduce((n, t) => n + Number(t.refund.amount || 0), 0);
  return { sent: sum(mine.filter((t) => stageOf(t).status === 'REFUNDED')), waiting: sum(mine.filter((t) => stageOf(t).status !== 'REFUNDED')) };
}

export function groupBookings(tickets) {
  const groups = new Map();
  for (const t of tickets) {
    // `received` (wallet) or no order (NFT list): the order belongs to whoever sent the ticket
    const order = t.received ? null : t.order || null;
    const key = order ? order.id : `received-${t.event?.id}`;
    if (!groups.has(key)) groups.set(key, { key, event: t.event || {}, order, tickets: [] });
    groups.get(key).tickets.push(t);
  }
  return [...groups.values()].map((g) => ({
    ...g,
    status: bookingStatus(g.tickets),
    // A booking is history once every ticket in it is
    upcoming: !g.tickets.every(inHistory),
    refunds: refundTotals(g.tickets),
    listed: g.tickets.filter((t) => t.activeResaleListing && !inHistory(t)).length,
    reference: g.order ? g.order.invoiceNumber || g.order.id.slice(0, 8).toUpperCase() : 'Received',
  }));
}

/** The bookings of one tab: the next event first, or in History the latest one first. */
export const bookingsIn = (bookings, tab) => bookings
  .filter((b) => (tab === 'history' ? !b.upcoming : tab === 'listed' ? b.listed > 0 : b.upcoming))
  .sort((a, b) => (startOf(a.event) - startOf(b.event)) * (tab === 'history' ? -1 : 1));

/** Number of different events still to come. */
export const countUpcoming = (bookings) => new Set(bookings.filter((b) => b.upcoming).map((b) => b.event.id)).size;
