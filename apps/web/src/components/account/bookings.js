/** Tickets grouped into bookings: one per order, or per event for tickets received from someone else. */

const STATUS = {
  VALID: { label: 'Confirmed', tone: 'ok' },
  USED: { label: 'Attended', tone: 'done' },
  EXPIRED: { label: 'Event ended', tone: 'done' },
  CANCELLED: { label: 'Cancelled', tone: 'bad' },
};

/** A booking is as alive as its best ticket: confirmed while any ticket can still be used. */
function bookingStatus(tickets) {
  const entries = tickets.map((t) => t.states?.entry?.status);
  const best = ['VALID', 'USED', 'EXPIRED', 'CANCELLED'].find((s) => entries.includes(s));
  return STATUS[best] || { label: tickets[0].states?.entry?.label || 'Ticket', tone: 'done' };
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
    upcoming: g.tickets.some((t) => t.states?.entry?.status === 'VALID'),
    listed: g.tickets.filter((t) => t.activeResaleListing).length,
    reference: g.order ? g.order.invoiceNumber || g.order.id.slice(0, 8).toUpperCase() : 'Received',
  }));
}

/** Number of different events still to come. */
export const countUpcoming = (bookings) => new Set(bookings.filter((b) => b.upcoming).map((b) => b.event.id)).size;
