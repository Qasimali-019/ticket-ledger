// Event-time rules found missing in the 5d audit (2026-12-03); no running server needed, needs the seed:
//   - reminder and recovery e-mails ("your seats are waiting", optionally with a new discount code) go out only
//     while the event is on sale: not for ended, started, cancelled, hidden or draft events;
//   - the resale waitlist can be joined only for a public event that has not started.
import assert from 'node:assert/strict';
import test from 'node:test';
import prisma from './src/config/prisma.js';
import intentAnalyticsService, { reminderRefusal } from './src/services/intentAnalyticsService.js';
import { joinEventWaitlist } from './src/controllers/ticketTransferController.js';
import { eventFixture } from './test_fixtures/eventFixture.js';

const fixture = eventFixture('Time Rules Test Event');
const HOUR = 60 * 60 * 1000;

// Calls an Express handler and returns { status, body }
async function call(handler, req) {
  let status = 200;
  let body;
  const res = { status(s) { status = s; return this; }, json(b) { body = b; return this; } };
  await handler(req, res);
  return { status, body };
}

test('event-time rules: reminders and waitlist', async (t) => {
  const admin = await prisma.user.findUnique({ where: { email: 'admin@ticketledger.pk' } });
  const customer = await fixture.createCustomer('rules', 'Rules Customer');
  const upcoming = (await fixture.futureTicket('customer@ticketledger.pk', { daysAhead: 10 })).event;
  const ended = (await fixture.futureTicket('customer@ticketledger.pk', { daysAhead: -2 })).event;
  const started = (await fixture.futureTicket('customer@ticketledger.pk', { daysAhead: -1 / 24 })).event;
  const draft = await fixture.draftEvent({ daysAhead: 20 });
  t.after(async () => {
    await prisma.waitlist.deleteMany({ where: { userId: customer.id } });
    await prisma.notification.deleteMany({ where: { userId: customer.id } });
    await fixture.retire();
    await prisma.$disconnect();
  });

  await t.test('reminderRefusal: only an event on sale may be promoted', () => {
    assert.equal(reminderRefusal(upcoming), null);
    assert.match(reminderRefusal(ended), /ended/);
    assert.match(reminderRefusal(started), /started/);
    assert.match(reminderRefusal(draft), /not on sale \(draft\)/);
    assert.match(reminderRefusal({ ...upcoming, isHidden: true }), /hidden/);
    assert.match(reminderRefusal({ ...upcoming, status: 'CANCELLED' }), /cancelled/);
    assert.match(reminderRefusal({ ...upcoming, salesCloseAt: new Date(Date.now() - HOUR) }), /closed/);
  });

  await t.test('recovery reminder for an ended event is refused before any discount code is made', async () => {
    const codesBefore = await prisma.discountCode.count({ where: { eventId: ended.id } });
    await assert.rejects(
      intentAnalyticsService.sendAbandonedCartReminder({ eventId: ended.id, targetUserId: customer.id, discountPercent: 10, requesterUser: admin }),
      (err) => err.status === 409 && err.code === 'EVENT_NOT_ON_SALE',
    );
    assert.equal(await prisma.discountCode.count({ where: { eventId: ended.id } }), codesBefore);
    assert.equal(await prisma.notification.count({ where: { userId: customer.id } }), 0);
  });

  await t.test('attendee reminder and its batch are refused for an ended event', async () => {
    await assert.rejects(
      intentAnalyticsService.sendAttendeeReminder({ eventId: ended.id, targetUserId: customer.id, requesterUser: admin }),
      (err) => err.status === 409,
    );
    await assert.rejects(
      intentAnalyticsService.sendBatchAttendeeReminders({ eventId: ended.id, requesterUser: admin }),
      (err) => err.status === 409,
    );
  });

  await t.test('control: a reminder for an event on sale is sent', async () => {
    const r = await intentAnalyticsService.sendAttendeeReminder({ eventId: upcoming.id, targetUserId: customer.id, requesterUser: admin });
    assert.equal(r.success, true);
  });

  await t.test('waitlist: closed for ended, started and draft events; open for an upcoming one', async () => {
    const join = (eventId) => call(joinEventWaitlist, { params: { eventId }, user: { id: customer.id } });
    for (const [event, pattern] of [[ended, /ended/], [started, /started/], [draft, /not open/]]) {
      const r = await join(event.id);
      assert.equal(r.status, 409, event.name);
      assert.equal(r.body.code, 'WAITLIST_CLOSED');
      assert.match(r.body.message, pattern);
    }
    assert.equal(await prisma.waitlist.count({ where: { userId: customer.id } }), 0);
    const ok = await join(upcoming.id);
    assert.equal(ok.status, 200, ok.body?.message);
  });
});
