/**
 * Shared test fixture: events of the tests' own, so the tests don't depend on the seed's dates or on what else is in
 * the database (used by test_resale, test_transfer_resale, test_gate_event_ended, test_prelaunch_demand_forecast):
 *
 *   futureTicket(email)   an upcoming PUBLISHED event (14 days out) of the seed's approved organizer, one tier, and
 *                         one ACTIVE ticket on it for that user. Resale and transfer are allowed only before the
 *                         start, so a seeded ticket for an event that has passed can't be used. Options
 *                         { daysAhead, status } make other events (a negative daysAhead gives an ended one).
 *   draftEvent({ daysAhead, tiers })   a DRAFT event (30 days out by default) of the seed's approved organizer with
 *                         the given tiers ([{ name, price, totalQuantity }]), for the pre-launch pages.
 *   createCustomer(tag)   a verified, active customer made directly in the database (sign-up accepts only
 *                         well-known mail providers and sends an OTP e-mail; these tests are not about sign-up).
 *   retire()              after the test: the event is hidden, moved into the past and marked COMPLETED, so it
 *                         leaves listings without deleting the ticket history the test created.
 *
 * Names end in the run timestamp, which demo:refresh skips (scripts/demo-refresh.mjs).
 */
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import prisma from '../src/config/prisma.js';

const DAY = 24 * 60 * 60 * 1000;
export const PASSWORD = 'Password@123';

export function eventFixture(label) {
  const run = Date.now();
  const events = [];

  async function approvedCompany() {
    const company = await prisma.company.findFirst({ where: { status: 'APPROVED' }, orderBy: { createdAt: 'asc' } });
    if (!company) throw new Error('No approved organizer: run the seed first');
    return company;
  }

  async function draftEvent({ daysAhead = 30, type = 'MUSIC_CONCERT', tiers = [] } = {}) {
    const company = await approvedCompany();
    const startsAt = new Date(Date.now() + daysAhead * DAY);
    const event = await prisma.event.create({
      data: {
        companyId: company.id, name: `${label} ${run}`, description: 'Test fixture', type, status: 'DRAFT',
        date: new Date(`${startsAt.toISOString().slice(0, 10)}T00:00:00Z`), time: '19:00', startsAt,
        endsAt: new Date(startsAt.getTime() + 3 * 60 * 60 * 1000), city: 'Lahore', venue: `Test Hall ${run}`,
        tiers: { create: tiers.map((t) => ({ ...t, availableQuantity: t.totalQuantity })) },
      },
      include: { tiers: { orderBy: { price: 'asc' } } },
    });
    events.push(event.id);
    return event;
  }

  async function futureTicket(email, { price = 2000, daysAhead = 14, status = 'PUBLISHED' } = {}) {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) throw new Error(`${email} is missing: run the seed first`);
    const company = await approvedCompany();
    const startsAt = new Date(Date.now() + daysAhead * DAY);
    const event = await prisma.event.create({
      data: {
        companyId: company.id, name: `${label} ${run}`, description: 'Resale test fixture', type: 'MUSIC_CONCERT',
        status, date: new Date(`${startsAt.toISOString().slice(0, 10)}T00:00:00Z`), time: '19:00',
        startsAt, endsAt: new Date(startsAt.getTime() + 3 * 60 * 60 * 1000), city: 'Lahore', venue: `Resale Test Hall ${run}`,
        approvedAt: new Date(),
      },
    });
    events.push(event.id);
    const tier = await prisma.ticketTier.create({ data: { eventId: event.id, name: 'Standard', price, totalQuantity: 10, availableQuantity: 9 } });
    const order = await prisma.order.create({ data: { userId: user.id, eventId: event.id, totalAmount: price, status: 'SUCCESSFUL' } });
    const seat = await prisma.seat.create({ data: { eventId: event.id, tierId: tier.id, section: 'A', row: 'A', seatNumber: '1', status: 'SOLD' } });
    const code = `TL-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const ticket = await prisma.ticket.create({ data: { orderId: order.id, eventId: event.id, seatId: seat.id, userId: user.id, price, manualCode: code } });
    return { event, tier, ticket };
  }

  async function createCustomer(tag, name = 'Test Buyer') {
    const passwordHash = await bcrypt.hash(PASSWORD, 10);
    const phone = `+92300${String(run + Math.floor(Math.random() * 1000)).slice(-7)}`;
    return prisma.user.create({
      // idLast4: strict entry, buyers need a phone and CNIC digits to buy or receive tickets
      data: { name, email: `${tag}_${run}@example.com`, phone, idLast4: '4321', passwordHash, role: 'CUSTOMER', status: 'ACTIVE', emailVerifiedAt: new Date(), isVerified: true },
    });
  }

  async function retire() {
    if (!events.length) return;
    const past = new Date(Date.now() - 30 * DAY);
    await prisma.event.updateMany({
      where: { id: { in: events } },
      data: { status: 'COMPLETED', isHidden: true, date: new Date(`${past.toISOString().slice(0, 10)}T00:00:00Z`), startsAt: past, endsAt: new Date(past.getTime() + 3 * 60 * 60 * 1000) },
    });
    await prisma.resaleListing.updateMany({ where: { status: { in: ['ACTIVE', 'PAUSED'] }, ticket: { eventId: { in: events } } }, data: { status: 'CANCELLED' } });
  }

  return { run, draftEvent, futureTicket, createCustomer, retire };
}
