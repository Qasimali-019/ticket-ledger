/**
 * Data-collection audit fixes (2026-12-05), on a database COPY (name must end in "_verify"):
 *   G1  predictions whose order / event / ticket was deleted are closed (no label, reason) instead of pending for ever
 *   G2  demand: no sales-open snapshot or label for an event that never went on sale
 *   G3  refunds and cancellations give no label (with the reason) instead of a false 0
 *   G4  missed snapshots are taken late (attendance before the start, demand within 24 h of the opening)
 * No ML service is needed (ML_SHADOW_ENABLED=false: rule rows and snapshots only). Builds its own events and removes
 * nothing it did not make.
 *
 *   DATABASE_URL=postgresql://…/ticketledger_x_verify ML_SHADOW_ENABLED=false node --test test_ml_collection_gaps.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';

const dbName = new URL(process.env.DATABASE_URL).pathname.slice(1);
if (!dbName.endsWith('_verify')) {
  console.error(`Refusing to run against "${dbName}": this test writes data and only runs on a *_verify copy.`);
  process.exit(2);
}
process.env.ML_SHADOW_ENABLED = 'false';

const prisma = (await import('./src/config/prisma.js')).default;
const jobs = await import('./src/services/ml/jobs.js');
const { salesOpenedAt, cancelledBy } = await import('./src/services/ml/labels.js');
const { visitId } = await import('./src/services/ml/visits.js');
const { slotSubject } = await import('./src/services/ml/crowd.js');

test.after(() => prisma.$disconnect());

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const NOW = new Date();
const tag = `mlgap_${Date.now()}`;
const company = await prisma.company.findFirst({ where: { status: 'APPROVED' }, orderBy: { createdAt: 'asc' } });
assert.ok(company, 'needs an approved organizer in the copy');
const customer = await prisma.user.create({ data: { name: 'ML gap test', email: `${tag}@example.com`, passwordHash: 'x', role: 'CUSTOMER', status: 'ACTIVE' } });

let seatNo = 0;
async function event({ startsIn, status = 'PUBLISHED', approvedAgo = 10 * DAY, cancelledAt = null, createdAgo = 20 * DAY }) {
  const startsAt = new Date(NOW.getTime() + startsIn);
  return prisma.event.create({
    data: {
      companyId: company.id, name: `${tag} ${status}`, description: 'ML collection test', type: 'MUSIC_CONCERT', status,
      date: new Date(`${startsAt.toISOString().slice(0, 10)}T00:00:00Z`), time: '19:00', startsAt, endsAt: new Date(startsAt.getTime() + 3 * HOUR),
      city: 'Lahore', venue: `ML Hall ${tag}`, approvedAt: approvedAgo == null ? null : new Date(NOW.getTime() - approvedAgo),
      cancelledAt, createdAt: new Date(NOW.getTime() - createdAgo),
      tiers: { create: [{ name: 'Standard', price: 2000, totalQuantity: 100, availableQuantity: 98 }] },
    },
    include: { tiers: true },
  });
}
async function ticket(ev, { status = 'ACTIVE', checkedIn = false } = {}) {
  const order = await prisma.order.create({ data: { userId: customer.id, eventId: ev.id, totalAmount: 2000, status: 'SUCCESSFUL', paymentMethod: 'MOCK', createdAt: new Date(NOW.getTime() - 4 * DAY) } });
  const seat = await prisma.seat.create({ data: { eventId: ev.id, tierId: ev.tiers[0].id, section: 'A', row: 'A', seatNumber: String(++seatNo), status: 'SOLD' } });
  return prisma.ticket.create({ data: { orderId: order.id, eventId: ev.id, seatId: seat.id, userId: customer.id, price: 2000, status, checkedInAt: checkedIn ? new Date(ev.startsAt.getTime() + 10 * 60_000) : null, createdAt: new Date(NOW.getTime() - 4 * DAY) } });
}
/** A RULES + SHADOW pair, as the jobs log them. */
async function pair(modelName, subjectType, subjectId, { eventId = null, asOf }) {
  for (const role of ['RULES', 'SHADOW']) {
    await prisma.mlPrediction.create({ data: { modelName, role, subjectType, subjectId, eventId, userId: customer.id, asOf, features: { test: 1 }, output: { context: {} } } });
  }
}
const rows = (modelName, subjectType, subjectId) => prisma.mlPrediction.findMany({ where: { modelName, subjectType, subjectId }, orderBy: { role: 'asc' } });
const closedWith = async (modelName, subjectType, subjectId, reason) => {
  const r = await rows(modelName, subjectType, subjectId);
  assert.equal(r.length, 2, 'both the RULES and the SHADOW row');
  for (const x of r) {
    assert.ok(x.outcomeAt, `${modelName} ${x.role}: closed`);
    assert.equal(x.outcomeLabel, null, `${modelName} ${x.role}: no label`);
    assert.equal(x.outcome?.reason, reason);
  }
};
const labelled = async (modelName, subjectType, subjectId, label) => {
  for (const x of await rows(modelName, subjectType, subjectId)) {
    assert.ok(x.outcomeAt, `${modelName} ${x.role}: has an outcome`);
    assert.equal(x.outcomeLabel, label, `${modelName} ${x.role}`);
  }
};

// ---------------------------------------------------------------------------------------------------------- rules
test('salesOpenedAt: drafts and events awaiting approval have not opened; never before the approval', () => {
  const base = { createdAt: new Date('2026-01-01'), salesOpenAt: null, publishAt: null, approvedAt: null, cancelledAt: null };
  for (const status of ['DRAFT', 'PRELAUNCH_ANALYSIS', 'PENDING_APPROVAL', 'REJECTED']) assert.equal(salesOpenedAt({ ...base, status }), null, status);
  assert.equal(salesOpenedAt({ ...base, status: 'CANCELLED' }), null, 'a cancelled draft never sold anything');
  assert.deepEqual(salesOpenedAt({ ...base, status: 'PUBLISHED' }), new Date('2026-01-01'), 'older published events: creation');
  assert.deepEqual(salesOpenedAt({ ...base, status: 'PUBLISHED', salesOpenAt: new Date('2026-01-05'), approvedAt: new Date('2026-01-08') }), new Date('2026-01-08'), 'not before approval');
  assert.deepEqual(salesOpenedAt({ ...base, status: 'COMPLETED', salesOpenAt: new Date('2026-01-10'), approvedAt: new Date('2026-01-08') }), new Date('2026-01-10'));
});

test('cancelledBy: only a cancellation at or before the moment counts', () => {
  const at = new Date('2026-02-01T12:00:00Z');
  assert.equal(cancelledBy({ status: 'PUBLISHED', cancelledAt: null }, at), false);
  assert.equal(cancelledBy({ status: 'CANCELLED', cancelledAt: new Date('2026-02-01T11:00:00Z') }, at), true);
  assert.equal(cancelledBy({ status: 'CANCELLED', cancelledAt: new Date('2026-02-02T00:00:00Z') }, at), false, 'cancelled later');
  assert.equal(cancelledBy({ status: 'CANCELLED', cancelledAt: null }, at), true, 'cancelled, time unknown');
});

// ------------------------------------------------------------------------------------------------------------- G1
test('G1: rows whose order, event or ticket was deleted are closed with the reason, not left pending', async () => {
  const goneOrder = randomUUID();
  await pair('checkout_abandonment', 'ORDER', goneOrder, { asOf: new Date(NOW - 2 * DAY) });
  const goneEvent = randomUUID();
  await pair('demand_hourly', 'EVENT_HOURLY', `${goneEvent}|${new Date(NOW - 3 * DAY).toISOString()}`, { eventId: goneEvent, asOf: new Date(NOW - 3 * DAY) });
  const slot = slotSubject(randomUUID(), 0);
  await pair('crowd', 'GATE_SLOT', slot, { eventId: goneEvent, asOf: new Date(NOW - 3 * DAY) });
  const ended = await event({ startsIn: -2 * DAY });
  const goneTicket = randomUUID();
  await pair('attendance', 'TICKET', goneTicket, { eventId: ended.id, asOf: new Date(ended.startsAt - DAY) });

  await jobs.attachOutcomes({ now: NOW });
  await closedWith('checkout_abandonment', 'ORDER', goneOrder, 'order deleted');
  await closedWith('demand_hourly', 'EVENT_HOURLY', `${goneEvent}|${new Date(NOW - 3 * DAY).toISOString()}`, 'event deleted');
  await closedWith('crowd', 'GATE_SLOT', slot, 'event deleted');
  await closedWith('attendance', 'TICKET', goneTicket, 'ticket deleted');
});

// ------------------------------------------------------------------------------------------------------------- G2
test('G2: no sales-open snapshot for a draft; a forecast of a draft waits, and is closed once the event is rejected', async () => {
  const draft = await event({ startsIn: 30 * DAY, status: 'DRAFT', approvedAgo: null, createdAgo: 30 * 60_000 });
  const r = await jobs.snapshotDemand({ now: NOW });
  assert.equal(await prisma.mlPrediction.count({ where: { modelName: 'demand', subjectType: 'EVENT_AT_SALES_OPEN', subjectId: draft.id } }), 0, JSON.stringify(r));

  const forecast = `${draft.id}|${new Date(NOW - 5 * DAY).toISOString()}`;
  await pair('demand', 'EVENT_FORECAST', forecast, { eventId: draft.id, asOf: new Date(NOW - 5 * DAY) });
  await jobs.attachOutcomes({ now: NOW });
  for (const x of await rows('demand', 'EVENT_FORECAST', forecast)) assert.equal(x.outcomeAt, null, 'still waiting: a draft may go on sale later (old rule: a false 0 from the creation date)');

  await prisma.event.update({ where: { id: draft.id }, data: { status: 'REJECTED' } });
  await jobs.attachOutcomes({ now: NOW });
  await closedWith('demand', 'EVENT_FORECAST', forecast, 'event never went on sale');
});

// ------------------------------------------------------------------------------------------------------------- G3
test('G3: attendance - a refunded ticket is not a no-show; an unscanned live ticket is', async () => {
  const ended = await event({ startsIn: -2 * DAY });
  const live = await ticket(ended);
  const scanned = await ticket(ended, { status: 'SCANNED', checkedIn: true });
  const refunded = await ticket(ended, { status: 'CANCELLED' });
  for (const t of [live, scanned, refunded]) await pair('attendance', 'TICKET', t.id, { eventId: ended.id, asOf: new Date(ended.startsAt - DAY) });
  await jobs.attachOutcomes({ now: NOW });
  await labelled('attendance', 'TICKET', live.id, 0);
  await labelled('attendance', 'TICKET', scanned.id, 1);
  await closedWith('attendance', 'TICKET', refunded.id, 'ticket refunded or cancelled before the event');
});

test('G3: a cancelled event gives no attendance, crowd, intent or demand labels', async () => {
  const cancelled = await event({ startsIn: -2 * DAY, status: 'CANCELLED', cancelledAt: new Date(NOW - 9 * DAY), approvedAgo: 15 * DAY });
  const t = await ticket(cancelled);
  await pair('attendance', 'TICKET', t.id, { eventId: cancelled.id, asOf: new Date(cancelled.startsAt - DAY) });
  const slot = slotSubject(randomUUID(), 0);
  await pair('crowd', 'GATE_SLOT', slot, { eventId: cancelled.id, asOf: new Date(cancelled.startsAt - DAY) });
  // A visit 12 days ago; the event was cancelled 9 days ago, inside the 7-day window; no purchase
  const vStart = new Date(NOW - 12 * DAY);
  const visit = visitId(customer.id, { eventId: cancelled.id, start: vStart });
  await pair('intent', 'VISIT', visit, { eventId: cancelled.id, asOf: new Date(vStart.getTime() + 10 * 60_000) });
  const hourly = `${cancelled.id}|${new Date(NOW - 9.5 * DAY).toISOString()}`;
  await pair('demand_hourly', 'EVENT_HOURLY', hourly, { eventId: cancelled.id, asOf: new Date(NOW - 9.5 * DAY) });
  // Sales opened 15 days ago (approval); cancelled 9 days ago: the first 48 hours were complete, so this one counts
  await pair('demand', 'EVENT_AT_SALES_OPEN', cancelled.id, { eventId: cancelled.id, asOf: new Date(NOW - 15 * DAY) });

  await jobs.attachOutcomes({ now: NOW });
  await closedWith('attendance', 'TICKET', t.id, 'event cancelled');
  await closedWith('crowd', 'GATE_SLOT', slot, 'event cancelled');
  await closedWith('intent', 'VISIT', visit, 'event cancelled within the 7-day window');
  await closedWith('demand_hourly', 'EVENT_HOURLY', hourly, 'event cancelled within the 24-hour horizon');
  await labelled('demand', 'EVENT_AT_SALES_OPEN', cancelled.id, 0);
});

// ------------------------------------------------------------------------------------------------------------- G4
test('G4: an attendance snapshot missed at T-24 h is taken at the next run before the start, with its lead time', async () => {
  const soon = await event({ startsIn: 20 * HOUR });
  const t = await ticket(soon);
  const r = await jobs.snapshotAttendance({ now: NOW });
  const row = await prisma.mlPrediction.findFirst({ where: { modelName: 'attendance', role: 'RULES', subjectType: 'TICKET', subjectId: t.id } });
  assert.ok(row, `logged late (old rule: only within 2 h after T-24 h): ${JSON.stringify(r)}`);
  const lead = row.output.context.snapshot_lead_hours;
  assert.ok(lead > 19.9 && lead <= 20, `lead ${lead} h`);
  // Started events are never snapshotted (the inputs would include the event itself)
  const started = await event({ startsIn: -HOUR });
  const t2 = await ticket(started);
  await jobs.snapshotAttendance({ now: NOW });
  assert.equal(await prisma.mlPrediction.count({ where: { modelName: 'attendance', subjectId: t2.id } }), 0);
});

test('G4: a sales-open demand snapshot is taken up to 24 h late, with how late it was', async () => {
  const opened = await event({ startsIn: 20 * DAY, approvedAgo: 5 * HOUR });
  const r = await jobs.snapshotDemand({ now: NOW });
  const row = await prisma.mlPrediction.findFirst({ where: { modelName: 'demand', role: 'RULES', subjectType: 'EVENT_AT_SALES_OPEN', subjectId: opened.id } });
  assert.ok(row, `logged 5 h after opening (old rule: within 1 h only): ${JSON.stringify(r)}`);
  const late = row.output.context.captured_late_hours;
  assert.ok(late > 4.9 && late < 5.1, `late ${late} h`);
  const tooLate = await event({ startsIn: 20 * DAY, approvedAgo: 30 * HOUR });
  await jobs.snapshotDemand({ now: NOW });
  assert.equal(await prisma.mlPrediction.count({ where: { modelName: 'demand', subjectType: 'EVENT_AT_SALES_OPEN', subjectId: tooLate.id } }), 0, 'more than 24 h late: not reconstructed');
});
