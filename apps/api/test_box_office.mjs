/**
 * Box office (services/boxOfficeService.js): quotas, cash sales held in the organization's custody account, claim
 * codes, claiming into the buyer's own account, reprint, desk returns, cash hand-ins and cash refunds of a
 * cancellation. Runs against a *_verify database copy only (it writes users, events, orders and refunds):
 *   DATABASE_URL=.../ticketledger_x_verify node --test test_box_office.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import prisma from './src/config/prisma.js';
import nftService from './src/services/nftService.js';
import { eventFixture } from './test_fixtures/eventFixture.js';
import { memberContext, effectivePermissions } from './src/services/orgAccess.js';
import { createRefunds, processRefunds } from './src/services/refundService.js';
import * as bo from './src/services/boxOfficeService.js';

const dbName = (process.env.DATABASE_URL || '').split('/').pop().split('?')[0];
if (!dbName.endsWith('_verify')) {
  console.error(`refusing: DATABASE_URL must point at a *_verify copy (got "${dbName}")`);
  process.exit(2);
}

const DAY = 86400000;
const fixture = eventFixture('Box Office Qawwali');
let company;
let owner;
let ctx;
let agentUser;
let buyer;
let event;
let tier;
let desk;
const sold = []; // printable tickets from the sales, in order

const req = (user) => ({ user });

test.before(async () => {
  nftService.useContractForTesting({ contract: null }); // simulation: no chain in this test
  company = await prisma.company.findFirst({ where: { status: 'APPROVED' }, orderBy: { createdAt: 'asc' } });
  owner = await prisma.user.findUnique({ where: { id: company.userId } });
  ctx = await memberContext(owner);
  assert.ok(ctx?.permissions.has('boxoffice.manage'), 'the owner manages the box office');
  agentUser = await fixture.createCustomer('agent', 'Ayesha Agent');
  await prisma.organizationMember.create({ data: { companyId: company.id, userId: agentUser.id, role: 'SALES_AGENT' } });
  buyer = await fixture.createCustomer('buyer', 'Bilal Buyer');
  const startsAt = new Date(Date.now() + 20 * DAY);
  event = await prisma.event.create({
    data: {
      companyId: company.id, name: `Box Office Qawwali ${fixture.run}`, description: 'Box office test', type: 'QAWWALI', status: 'PUBLISHED',
      date: new Date(`${startsAt.toISOString().slice(0, 10)}T00:00:00Z`), time: '20:00', startsAt, endsAt: new Date(startsAt.getTime() + 3 * 3600000),
      city: 'Islamabad', venue: `Box Office Hall ${fixture.run}`, approvedAt: new Date(),
    },
  });
  await prisma.event.update({ where: { id: event.id }, data: {} });
  tier = await prisma.ticketTier.create({ data: { eventId: event.id, name: 'Student', price: 1500, totalQuantity: 8, availableQuantity: 8 } });
  for (let i = 8; i >= 1; i -= 1) {
    await prisma.seat.create({ data: { eventId: event.id, tierId: tier.id, section: 'A', row: '1', seatNumber: String(i) } });
  }
});

test.after(async () => {
  await prisma.event.updateMany({ where: { id: event?.id }, data: { status: 'COMPLETED', isHidden: true } }).catch(() => {});
  await prisma.organizationMember.updateMany({ where: { userId: agentUser?.id }, data: { status: 'REMOVED' } }).catch(() => {});
  await fixture.retire();
  await prisma.$disconnect();
});

test('codes and phone numbers are normalised; the Sales Agent role can only sell', () => {
  const code = bo.newClaimCode();
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(bo.normaliseClaimCode(code.toLowerCase().replace(/-/g, ' ')), code);
  assert.equal(bo.normaliseClaimCode('ABC'), null);
  assert.equal(bo.normalisePhone('0300 123 4567'), '+923001234567');
  assert.equal(bo.normalisePhone('+92 300 1234567'), '+923001234567');
  assert.equal(bo.normalisePhone('12'), null);
  assert.deepEqual(effectivePermissions('SALES_AGENT'), ['boxoffice.sell']);
});

test('a manager gives an agent a quota; the agent sees their desk', async () => {
  await assert.rejects(bo.saveAgent(req(owner), ctx, { eventId: event.id, userId: agentUser.id, label: 'B', quota: 4 }), (e) => e.status === 400, 'a place is required');
  await assert.rejects(bo.saveAgent(req(owner), ctx, { eventId: event.id, userId: agentUser.id, label: 'Bahria University', quota: 0 }), (e) => e.status === 400);
  await assert.rejects(bo.saveAgent(req(owner), ctx, { eventId: event.id, userId: buyer.id, label: 'Bahria University', quota: 4 }), (e) => e.status === 404, 'only members');
  const r = await bo.saveAgent(req(owner), ctx, { eventId: event.id, userId: agentUser.id, label: 'Bahria University, Islamabad', quota: 4 });
  assert.equal(r.created, true);
  const { desks } = await bo.myDesk(agentUser);
  assert.equal(desks.length, 1);
  desk = desks[0];
  assert.equal(desk.left, 4);
  assert.equal(desk.onSale, true);
  assert.deepEqual(desk.tiers.map((t) => [t.name, t.free]), [['Student', 8]]);
  assert.deepEqual((await bo.myDesk(buyer)).desks, [], 'a customer has no desk');
});

test('a cash sale: best seats, held by the box-office account (not the agent), one claim code per ticket', async () => {
  const q = await bo.quote(agentUser, { agentId: desk.agentId, tierId: tier.id, quantity: 2 });
  assert.equal(q.subtotal, 3000);
  await assert.rejects(bo.sell(agentUser, { agentId: desk.agentId, tierId: tier.id, quantity: 2, buyerName: 'Sara Khan', buyerIdLast4: '4521', buyerPhone: '0300 1112233', cashReceived: 100 }), (e) => e.code === 'CASH_SHORT');
  await assert.rejects(bo.sell(agentUser, { agentId: desk.agentId, tierId: tier.id, quantity: 2, buyerName: 'Sara Khan', buyerPhone: '12' }), (e) => e.code === 'BUYER_PHONE');
  // Strict entry: the CNIC's last 4 digits are printed on the paper ticket and checked at the gate
  await assert.rejects(bo.sell(agentUser, { agentId: desk.agentId, tierId: tier.id, quantity: 2, buyerName: 'Sara Khan', buyerPhone: '0300 1112233' }), (e) => e.code === 'BUYER_CNIC');
  await assert.rejects(bo.sell(buyer, { agentId: desk.agentId, tierId: tier.id, quantity: 1, buyerName: 'X Y', buyerIdLast4: '4521', buyerPhone: '03001112233' }), (e) => e.status === 404, 'only the agent sells from their desk');

  const s = await bo.sell(agentUser, { agentId: desk.agentId, tierId: tier.id, quantity: 2, buyerName: 'Sara Khan', buyerIdLast4: '4521', buyerPhone: '0300 1112233', cashReceived: q.total + 500 });
  assert.equal(s.sale.change, 500);
  assert.equal(s.tickets.length, 2);
  assert.deepEqual(s.tickets.map((t) => t.seat.seatNumber), ['1', '2'], 'best seats first (row order, numeric)');
  for (const t of s.tickets) {
    assert.match(t.claimCode, /^[A-Z2-9]{4}-/);
    assert.ok(t.gateQr.startsWith('data:image/png'), 'printable gate QR');
    assert.ok(t.claimQr.startsWith('data:image/png'));
    assert.match(t.manualCode, /^TL-/);
    assert.equal(t.soldAt, 'Bahria University, Islamabad');
  }
  sold.push(...s.tickets);

  const order = await prisma.order.findFirst({ where: { boxOfficeSale: { id: s.sale.id } }, include: { tickets: true, user: true } });
  assert.equal(order.status, 'SUCCESSFUL');
  assert.equal(order.paymentMethod, 'CASH');
  assert.ok(order.invoiceNumber);
  assert.equal(order.user.boxOfficeCompanyId, company.id, 'held by the organization’s box-office account');
  assert.equal(order.user.status, 'DEACTIVATED', 'which can never sign in');
  assert.ok(order.tickets.every((t) => t.userId !== agentUser.id), 'never in the agent’s account');
  assert.equal((await prisma.seat.count({ where: { eventId: event.id, status: 'SOLD' } })), 2);
  assert.equal((await prisma.ticketTier.findUnique({ where: { id: tier.id } })).availableQuantity, 6);
  assert.equal((await prisma.salesAgent.findUnique({ where: { id: desk.agentId } })).sold, 2);
  assert.equal(await prisma.boxOfficeClaim.count({ where: { saleId: s.sale.id, status: 'UNCLAIMED' } }), 2);
});

test('the quota is enforced', async () => {
  await assert.rejects(bo.sell(agentUser, { agentId: desk.agentId, tierId: tier.id, quantity: 3, buyerName: 'Too Many', buyerIdLast4: '4521', buyerPhone: '03002223344' }), (e) => e.code === 'QUOTA' && /Only 2/.test(e.message));
});

test('anyone can look at a code (no buyer details); the seller can’t claim; the buyer claims it into their wallet', async () => {
  const p = await bo.previewClaim(sold[0].claimCode.toLowerCase());
  assert.equal(p.status, 'UNCLAIMED');
  assert.equal(p.soldAt, 'Bahria University, Islamabad');
  assert.ok(!JSON.stringify(p).includes('Sara') && !JSON.stringify(p).includes('1112233'), 'no buyer details');
  await assert.rejects(bo.previewClaim('AAAA-BBBB-CCCC'), (e) => e.status === 404);
  await assert.rejects(bo.claimTicket(agentUser, sold[0].claimCode), (e) => e.code === 'SELLER_CLAIM');

  const before = await prisma.ticket.findUnique({ where: { id: sold[0].ticketId } });
  const r = await bo.claimTicket(buyer, sold[0].claimCode);
  assert.equal(r.claimed, true);
  const after = await prisma.ticket.findUnique({ where: { id: sold[0].ticketId }, include: { boxOfficeClaim: true } });
  assert.equal(after.userId, buyer.id, 'the buyer owns it now');
  assert.equal(after.qrVersion, before.qrVersion + 1, 'the paper QR stopped working');
  assert.equal(after.boxOfficeClaim.status, 'CLAIMED');
  await assert.rejects(bo.claimTicket(buyer, sold[0].claimCode), (e) => e.status === 410 && /already claimed/.test(e.message));
});

test('reprint gives unclaimed tickets new codes; the old code stops working', async () => {
  const sale = await prisma.boxOfficeClaim.findUnique({ where: { ticketId: sold[1].ticketId }, select: { saleId: true } });
  await assert.rejects(bo.reprint(buyer, sale.saleId, null), (e) => e.status === 404, 'not the buyer');
  const r = await bo.reprint(agentUser, sale.saleId, null);
  assert.equal(r.tickets.length, 1, 'the claimed ticket is left out');
  assert.notEqual(r.tickets[0].claimCode, sold[1].claimCode);
  await assert.rejects(bo.previewClaim(sold[1].claimCode), (e) => e.status === 404);
  sold[1] = r.tickets[0];
});

test('desk: look up by code; an unclaimed ticket is returned and paid back in cash, a claimed one can’t be', async () => {
  // Claiming replaced the printed manual code (the paper stopped working); the claim code still finds it
  await assert.rejects(bo.lookup(ctx, sold[0].manualCode), (e) => e.status === 404);
  const claimed = await bo.lookup(ctx, sold[0].claimCode);
  assert.equal(claimed.canRefund, false);
  assert.match(claimed.whyNot, /claimed/);

  const open = await bo.lookup(ctx, sold[1].manualCode);
  assert.equal(open.ticketId, sold[1].ticketId, 'the code under the QR finds an unclaimed ticket');
  assert.equal(open.canRefund, true);
  assert.equal(open.sale.buyerName, 'Sara Khan', 'managers see who bought it');
  const r = await bo.deskRefund(req(owner), ctx, open.claimId, { note: 'Exam clash' });
  assert.equal(r.amount, 1500);
  const ticket = await prisma.ticket.findUnique({ where: { id: open.ticketId }, include: { refund: true, boxOfficeClaim: true } });
  assert.equal(ticket.status, 'CANCELLED');
  assert.equal(ticket.refund.method, 'CASH');
  assert.equal(ticket.refund.status, 'SUCCEEDED');
  assert.equal(ticket.refund.reason, 'BOX_OFFICE');
  assert.equal(ticket.boxOfficeClaim.status, 'REFUNDED');
  await assert.rejects(bo.deskRefund(req(owner), ctx, open.claimId), (e) => e.code === 'NOT_RETURNABLE');
  await assert.rejects(bo.claimTicket(buyer, sold[1].claimCode), (e) => e.code === 'REFUNDED');
});

test('cash: the agent holds what they collected until it is handed in', async () => {
  const before = await bo.overview(ctx);
  const row = before.agents.find((a) => a.id === desk.agentId);
  assert.equal(row.cash.collected, 3000);
  assert.equal(row.cash.withAgent, 3000);
  await assert.rejects(bo.recordHandIn(req(owner), ctx, desk.agentId, { amount: 3001 }), (e) => e.code === 'TOO_MUCH');
  const h = await bo.recordHandIn(req(owner), ctx, desk.agentId, { amount: 2000, note: 'Day 1' });
  assert.equal(h.stillWithAgent, 1000);
  assert.ok(before.sellers.some((s) => s.userId === agentUser.id), 'the agent is listed as someone who can sell');
  const { sales } = await bo.companySales(ctx, { eventId: event.id });
  assert.equal(sales.length, 1);
  assert.equal(sales[0].claimed, 1);
  assert.equal(sales[0].refunded, 1);
});

test('event cancelled: a claimed cash ticket is refunded in cash at the desk, never through a gateway', async () => {
  const ticket = await prisma.ticket.findUnique({ where: { id: sold[0].ticketId }, include: { order: true } });
  const [refund] = await prisma.$transaction((tx) => createRefunds(tx, [ticket], 'EVENT_CANCELLED'));
  assert.equal(refund.method, 'CASH');
  assert.equal(refund.userId, buyer.id, 'to the buyer who claimed it');
  await processRefunds([refund.id]);
  assert.equal((await prisma.refund.findUnique({ where: { id: refund.id } })).status, 'PENDING', 'waits for the desk');
  assert.ok(await prisma.notification.findFirst({ where: { userId: buyer.id, type: 'REFUND_CASH_WAITING' } }), 'the buyer is told to come to the box office');
  const list = await bo.cashRefunds(ctx);
  const row = list.refunds.find((r) => r.id === refund.id);
  assert.equal(row.payTo.kind, 'ACCOUNT');
  const paid = await bo.markCashRefundPaid(req(owner), ctx, refund.id, {});
  assert.match(paid.reference, /^CASH-DESK-/);
  assert.equal((await prisma.refund.findUnique({ where: { id: refund.id } })).status, 'SUCCEEDED');
  await assert.rejects(bo.markCashRefundPaid(req(owner), ctx, refund.id, {}), (e) => e.status === 409);
});
