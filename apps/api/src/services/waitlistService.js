import prisma from '../config/prisma.js';
import { sendEmailNotification } from './emailService.js';

/*
 * Waitlist priority for resale listings (scope 6.8). When a ticket is listed, the customers on that event's
 * waitlist get access one at a time, in the order they joined:
 *   offer -> the first eligible customer gets OFFER_MINUTES to buy it (only they can start the purchase)
 *   decline / expiry -> the next eligible customer gets it
 *   nobody left -> the listing opens to everyone (openToAllAt)
 * At most one live offer per listing (partial unique index), every offer is a row (history kept), and a customer
 * is offered a given listing at most once.
 */

export const OFFER_MINUTES = Number(process.env.WAITLIST_OFFER_MINUTES || 30);
const FRONTEND = () => (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, '');

/** Gives the listing to the next eligible waitlisted customer, or opens it to everyone. Safe to call repeatedly. */
export async function offerNext(listingId, now = new Date()) {
  const listing = await prisma.resaleListing.findUnique({ where: { id: listingId }, include: { ticket: { select: { eventId: true, event: { select: { name: true } } } } } });
  if (!listing || listing.status !== 'ACTIVE' || listing.openToAllAt) return { status: 'not-waitlisted' };
  // A purchase in progress keeps the listing as it is
  const buying = await prisma.resalePurchase.findFirst({ where: { listingId, status: { in: ['PENDING_PAYMENT', 'PAID', 'TRANSFERRING'] } }, select: { id: true } });
  if (buying) return { status: 'purchase-in-progress' };
  await prisma.waitlistOffer.updateMany({ where: { listingId, status: 'OFFERED', expiresAt: { lte: now } }, data: { status: 'EXPIRED', respondedAt: now } });
  const live = await prisma.waitlistOffer.findFirst({ where: { listingId, status: 'OFFERED' } });
  if (live) return { status: 'offered', offer: live };

  const already = (await prisma.waitlistOffer.findMany({ where: { listingId }, select: { userId: true } })).map((o) => o.userId);
  const next = await prisma.waitlist.findFirst({
    where: { eventId: listing.ticket.eventId, userId: { notIn: [listing.sellerId, ...already] }, user: { status: 'ACTIVE' } },
    orderBy: { createdAt: 'asc' },
    include: { user: { select: { id: true, name: true, email: true } } },
  });
  if (!next) {
    await prisma.resaleListing.updateMany({ where: { id: listingId, openToAllAt: null }, data: { openToAllAt: now } });
    return { status: 'open-to-all' };
  }
  let offer;
  try {
    offer = await prisma.waitlistOffer.create({ data: { listingId, waitlistId: next.id, userId: next.userId, expiresAt: new Date(now.getTime() + OFFER_MINUTES * 60 * 1000) } });
  } catch (e) {
    if (e.code === 'P2002') return { status: 'offered' }; // another request made the offer at the same moment
    throw e;
  }
  await prisma.waitlist.update({ where: { id: next.id }, data: { notified: true } }).catch(() => {});
  const price = `Rs. ${Number(listing.resalePrice).toLocaleString()}`;
  await prisma.notification.create({ data: { userId: next.userId, type: 'WAITLIST_RESALE_OFFER', title: `A ticket for ${listing.ticket.event.name} is reserved for you`, message: `You are first on the waitlist. Buy it for ${price} within ${OFFER_MINUTES} minutes before it goes to the next person.`, link: `/resale?offer=${offer.id}` } }).catch(() => {});
  sendEmailNotification({ to: next.user.email, subject: `[TicketLedger] A resale ticket for ${listing.ticket.event.name} is reserved for you`, type: 'WAITLIST_OFFER', title: 'Your waitlist turn', message: `A ticket for ${listing.ticket.event.name} is reserved for you for ${OFFER_MINUTES} minutes at ${price} (within the 110% resale cap).`, action: { label: 'Buy it now', url: `${FRONTEND()}/resale?offer=${offer.id}` } }).catch(() => {});
  await prisma.auditLog.create({ data: { userId: next.userId, action: 'WAITLIST_OFFER_MADE', targetType: 'ResaleListing', targetId: listingId, details: { offerId: offer.id, expiresAt: offer.expiresAt } } }).catch(() => {});
  return { status: 'offered', offer };
}

/** May this customer start buying the listing now? Returns { ok, offer?, reason? }. */
export async function purchaseAccess(listing, userId, now = new Date()) {
  if (listing.openToAllAt && listing.openToAllAt <= now) return { ok: true };
  const offer = await prisma.waitlistOffer.findFirst({ where: { listingId: listing.id, userId, status: { in: ['OFFERED', 'ACCEPTED'] } } });
  if (offer && (offer.status === 'ACCEPTED' || offer.expiresAt > now)) return { ok: true, offer };
  return { ok: false, reason: 'This ticket is reserved for customers on the waitlist right now. Join the waitlist to get your turn.' };
}

export async function declineOffer(userId, offerId) {
  const offer = await prisma.waitlistOffer.findUnique({ where: { id: offerId } });
  if (!offer || offer.userId !== userId) return { declined: false };
  const { count } = await prisma.waitlistOffer.updateMany({ where: { id: offerId, status: 'OFFERED' }, data: { status: 'DECLINED', respondedAt: new Date() } });
  if (count) await offerNext(offer.listingId);
  return { declined: Boolean(count) };
}

/** The listing ended (sold, cancelled): close its live offers. */
export async function closeOffers(listingId, db = prisma) {
  await db.waitlistOffer.updateMany({ where: { listingId, status: 'OFFERED' }, data: { status: 'CLOSED', respondedAt: new Date() } });
}

export async function myOffers(userId) {
  return prisma.waitlistOffer.findMany({
    where: { userId, status: { in: ['OFFERED', 'ACCEPTED'] } },
    orderBy: { offeredAt: 'desc' },
    include: { listing: { select: { id: true, resalePrice: true, maxResalePrice: true, originalPrice: true, status: true, ticket: { select: { event: { select: { id: true, name: true, date: true, venue: true } }, seat: { select: { section: true, row: true, seatNumber: true, tier: { select: { name: true } } } } } } } } },
  });
}

/** Job: expires offers whose window passed and moves each listing on to the next customer. */
export async function expireOffers(now = new Date()) {
  const due = await prisma.waitlistOffer.findMany({ where: { status: 'OFFERED', expiresAt: { lte: now } }, select: { id: true, listingId: true } });
  for (const o of due) {
    const { count } = await prisma.waitlistOffer.updateMany({ where: { id: o.id, status: 'OFFERED' }, data: { status: 'EXPIRED', respondedAt: now } });
    if (count) await offerNext(o.listingId, now);
  }
  return { expired: due.length };
}
