// "Mark as refunded" (refundService.markRefundsSent): refunds made by hand in the payment provider's dashboard.
// Needs a migrated database; creates its own company, event, order and tickets, and removes them after.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

process.env.NODE_ENV = 'test';
process.env.NFT_MINTER_PRIVATE_KEY = '';
const prisma = (await import('./src/config/prisma.js')).default;
const { markRefundsSent } = await import('./src/services/refundService.js');
const run = crypto.randomBytes(4).toString('hex');
const ref = `TEST-${run}`;
let admin, buyer, company, event, refunds;

const user = (n, role) => prisma.user.create({ data: { email: `${n}-${run}@example.test`, passwordHash: 'x', name: n, role, status: 'ACTIVE', emailNotifications: false, pushNotifications: false } });
test.before(async () => {
  [admin, buyer] = [await user('admin', 'SUPER_ADMIN'), await user('buyer', 'CUSTOMER')];
  const owner = await user('owner', 'ORGANIZER');
  company = await prisma.company.create({ data: { userId: owner.id, companyName: `Co ${run}`, ownerName: 'O', phone: '0', email: owner.email, city: 'Lahore', ntnCnic: run, documentUrl: 'x', status: 'APPROVED' } });
  event = await prisma.event.create({ data: { companyId: company.id, name: `Event ${run}`, description: 'x', type: 'MUSIC_CONCERT', date: new Date(Date.now() + 864e5), time: '19:00', city: 'Lahore', venue: 'Hall', isHidden: true } });
  const tier = await prisma.ticketTier.create({ data: { eventId: event.id, name: 'T', price: 1500, totalQuantity: 4, availableQuantity: 0 } });
  const order = await prisma.order.create({ data: { userId: buyer.id, eventId: event.id, totalAmount: 6000, status: 'PARTIALLY_REFUNDED', paymentMethod: 'SAFEPAY' } });
  refunds = [];
  for (const [i, [status, method]] of [['FAILED', 'SAFEPAY'], ['FAILED', 'SAFEPAY'], ['PROCESSING', 'SAFEPAY'], ['PENDING', 'CASH']].entries()) {
    const seat = await prisma.seat.create({ data: { eventId: event.id, tierId: tier.id, section: 'A', row: '1', seatNumber: String(i), status: 'SOLD' } });
    const ticket = await prisma.ticket.create({ data: { orderId: order.id, eventId: event.id, seatId: seat.id, userId: buyer.id, price: 1500, status: 'CANCELLED', mintStatus: 'WAIVED' } });
    refunds.push(await prisma.refund.create({ data: { ticketId: ticket.id, eventId: event.id, userId: buyer.id, orderId: order.id, amount: 1500, organizerShare: 1500, reason: 'EVENT_CANCELLED', status, method, paymentTxId: 'track_test', failureReason: status === 'FAILED' ? 'by hand' : null } }));
  }
});
test.after(async () => {
  const people = { in: (await prisma.user.findMany({ where: { email: { endsWith: `-${run}@example.test` } }, select: { id: true } })).map((u) => u.id) };
  await prisma.adminAction.deleteMany({ where: { adminId: people } });
  await prisma.notification.deleteMany({ where: { userId: people } });
  if (event) { await prisma.refund.deleteMany({ where: { eventId: event.id } }); await prisma.ticket.deleteMany({ where: { eventId: event.id } }); await prisma.order.deleteMany({ where: { eventId: event.id } }); await prisma.event.delete({ where: { id: event.id } }); }
  if (company) await prisma.company.delete({ where: { id: company.id } });
  await prisma.user.deleteMany({ where: { id: people } });
  await prisma.$disconnect();
});

test('two refunds of one payment: recorded with the reference, logged, and the customer is told once', async () => {
  const out = await markRefundsSent({ ids: [refunds[0].id, refunds[1].id], reference: ref, admin });
  assert.deepEqual(out, { marked: 2, skipped: 0 });
  const rows = await prisma.refund.findMany({ where: { id: { in: [refunds[0].id, refunds[1].id] } } });
  assert.ok(rows.every((r) => r.status === 'SUCCEEDED' && r.providerRef === ref && r.processedAt && !r.failureReason));
  assert.equal(await prisma.adminAction.count({ where: { adminId: admin.id, action: 'REFUND_MARKED_SENT' } }), 2);
  const told = await prisma.notification.findMany({ where: { userId: buyer.id, type: 'REFUND_SENT' } });
  assert.equal(told.length, 1);
  assert.match(told[0].title, /3,000/);
  assert.equal(told[0].message.split(ref).length, 2, 'the reference is named once');
});

test('refused: marking twice, one that is being sent, and cash', async () => {
  await assert.rejects(markRefundsSent({ ids: [refunds[0].id], reference: 'OTHER', admin }), (e) => e.status === 409);
  await assert.rejects(markRefundsSent({ ids: [refunds[2].id], reference: ref, admin }), (e) => e.status === 409);
  await assert.rejects(markRefundsSent({ ids: [refunds[3].id], reference: ref, admin }), (e) => e.status === 400);
  await assert.rejects(markRefundsSent({ ids: ['nope'], reference: ref, admin }), (e) => e.status === 404);
  assert.equal((await prisma.refund.findUnique({ where: { id: refunds[0].id } })).providerRef, ref);
});
