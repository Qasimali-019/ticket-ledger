// Which tab and badge a ticket gets for its holder (services/ticketStatus.js ticketStage). No database.
import assert from 'node:assert/strict';
import test from 'node:test';

const { refundView, ticketStage, ticketStates } = await import('./src/services/ticketStatus.js');
const paid = { status: 'SUCCESSFUL' };
const ev = { id: 'e', name: 'Concert', status: 'PUBLISHED', startsAt: new Date('2027-01-10T14:00:00Z'), endsAt: new Date('2027-01-10T17:00:00Z') };
const before = new Date('2027-01-09T12:00:00Z'), during = new Date('2027-01-10T15:00:00Z'), after = new Date('2027-01-10T17:01:00Z');
const stage = (ticket, now, event = ev, order = paid) => { const s = ticketStage(ticket, order, event, now); return `${s.tab}:${s.status}`; };

test('an unused ticket is upcoming until the event ends, then expired', () => {
  assert.equal(stage({ status: 'ACTIVE' }, before), 'upcoming:VALID');
  assert.equal(stage({ status: 'ACTIVE' }, during), 'upcoming:VALID');
  assert.equal(stage({ status: 'ACTIVE' }, after), 'history:EXPIRED');
});

test('a scanned ticket stays until the event ends, then it was attended', () => {
  assert.equal(stage({ status: 'SCANNED' }, during), 'upcoming:CHECKED_IN');
  assert.equal(stage({ status: 'SCANNED' }, after), 'history:ATTENDED');
});

test('cancelled and refunded tickets are history at once', () => {
  assert.equal(stage({ status: 'CANCELLED' }, before), 'history:CANCELLED');
  assert.equal(stage({ status: 'CANCELLED', refund: { status: 'SUCCEEDED' } }, before, ev, { status: 'REFUNDED' }), 'history:REFUNDED');
  assert.equal(stage({ status: 'ACTIVE' }, before, { ...ev, status: 'CANCELLED' }), 'history:CANCELLED');
});

test('refund badges: on its way, delayed, sent; a Safepay refund waiting to be made by hand is not a delay', () => {
  const refund = (status, method = 'STRIPE') => stage({ status: 'CANCELLED', refund: { status, method } }, before);
  assert.equal(refund('PENDING'), 'history:REFUND_PENDING');
  assert.equal(refund('PROCESSING'), 'history:REFUND_PENDING');
  assert.equal(refund('FAILED'), 'history:REFUND_DELAYED');
  assert.equal(refund('FAILED', 'SAFEPAY'), 'history:REFUND_PENDING');
  assert.equal(refund('FAILED', null), 'history:REFUND_PENDING');
  assert.equal(refund('SUCCEEDED'), 'history:REFUNDED');
  assert.equal(refundView({ userId: 'friend', refund: { userId: 'buyer', amount: '1500' } }).toYou, false);
  assert.equal(refundView({ userId: 'buyer' }), null);
});

test('the job that finishes ended events leaves postponed ones alone', async () => {
  const { completeEndedEvents } = await import('./src/services/eventTiming.js');
  const old = { status: 'PAUSED', startsAt: new Date('2026-01-10T14:00:00Z'), endsAt: new Date('2026-01-10T17:00:00Z') };
  const rows = [{ ...old, id: 'postponed', postponedAt: new Date('2026-01-05') }, { ...old, id: 'paused', postponedAt: null }];
  const matches = (w) => rows.filter((e) => !('postponedAt' in w) || e.postponedAt === w.postponedAt);
  let finished;
  const db = {
    event: { findMany: async ({ where }) => matches(where), updateMany: async ({ where }) => { finished = matches(where).filter((e) => where.id.in.includes(e.id)).map((e) => e.id); return { count: finished.length }; } },
    resaleListing: { updateMany: async () => ({ count: 0 }) },
    $transaction: (all) => Promise.all(all),
  };
  await completeEndedEvents(new Date('2026-02-01'), db);
  assert.deepEqual(finished, ['paused']);
});

test('a postponed event keeps its tickets upcoming although the old date has passed', () => {
  assert.equal(stage({ status: 'ACTIVE' }, after, { ...ev, status: 'PAUSED', postponedAt: before }), 'upcoming:POSTPONED');
});

test('the stage is part of the API states', () => {
  assert.equal(ticketStates({ status: 'ACTIVE', event: { ...ev, endsAt: new Date('2020-01-01'), startsAt: new Date('2019-12-31') } }, paid).stage.status, 'EXPIRED');
});
