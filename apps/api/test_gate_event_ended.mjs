// The gate check (checkinService.evaluate, used by POST /api/checkin/scan and the offline sync) refuses a valid,
// paid, unused ticket once its event has ended: RED EVENT_ENDED, both by signed QR pass and by manual code, whether
// or not the completion job has marked the event COMPLETED yet. Leaving through an exit scan is still recorded.
// Needs the seed (customer@ticketledger.pk and an approved organizer); no running server.
import assert from 'node:assert/strict';
import test from 'node:test';
import prisma from './src/config/prisma.js';
import { evaluate } from './src/services/checkinService.js';
import { signRotatingPass as signPass } from './src/services/qrPassService.js';
import { stepAt } from './src/config/strictEntry.js';
import { eventFixture } from './test_fixtures/eventFixture.js';

// Random ID checks (1 in 10 phone tickets) would make green scans unpredictable here; test_strict_entry.mjs covers them
process.env.ID_SPOT_CHECK_PERCENT = '0';

const fixture = eventFixture('Ended Gate Test Event');

test('scanning a ticket of an ended event gives RED EVENT_ENDED', async (t) => {
  t.after(async () => {
    await fixture.retire();
    await prisma.$disconnect();
  });

  // Ended two days ago; the completion job has not run yet (still PUBLISHED)
  const ended = await fixture.futureTicket('customer@ticketledger.pk', { daysAhead: -2 });
  // Ended and already marked COMPLETED by the job
  const completed = await fixture.futureTicket('customer@ticketledger.pk', { daysAhead: -3, status: 'COMPLETED' });
  // Control: the same kind of ticket for an event that is live right now is let in
  const live = await fixture.futureTicket('customer@ticketledger.pk', { daysAhead: -1 / 24 });

  await t.test('signed QR pass, event past its end', async () => {
    const verdict = await evaluate(signPass(ended.ticket), ended.event.id);
    assert.equal(verdict.result, 'RED');
    assert.equal(verdict.code, 'EVENT_ENDED');
    assert.match(verdict.reason, /ended .*expired/i);
  });

  await t.test('manual code, event past its end', async () => {
    const verdict = await evaluate(ended.ticket.manualCode, ended.event.id);
    assert.equal(verdict.result, 'RED');
    assert.equal(verdict.code, 'EVENT_ENDED');
  });

  await t.test('event already marked COMPLETED', async () => {
    const verdict = await evaluate(signPass(completed.ticket), completed.event.id);
    assert.equal(verdict.result, 'RED');
    assert.equal(verdict.code, 'EVENT_ENDED');
  });

  await t.test('an offline scan made while the event was on is judged at its scan time', async () => {
    const during = new Date(ended.event.startsAt.getTime() + 60 * 60 * 1000);
    const verdict = await evaluate(signPass(ended.ticket, stepAt(during.getTime())), ended.event.id, { at: during });
    assert.notEqual(verdict.code, 'EVENT_ENDED');
  });

  await t.test('control: a live event lets the ticket in', async () => {
    const verdict = await evaluate(signPass(live.ticket), live.event.id);
    assert.equal(verdict.result, 'GREEN', verdict.reason);
  });

  // Nothing was written by the checks above
  const after = await prisma.ticket.findUnique({ where: { id: ended.ticket.id } });
  assert.equal(after.status, 'ACTIVE');
  assert.equal(after.checkedInAt, null);
});
