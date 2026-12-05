/**
 * Resale seller payouts and the resale fee (services/sellerPayoutService.js). Runs against a *_verify database copy
 * only (it writes users, events, listings and payouts):
 *   DATABASE_URL=.../ticketledger_x_verify node --test test_resale_seller_payouts.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import prisma from './src/config/prisma.js';
import { eventFixture, PASSWORD } from './test_fixtures/eventFixture.js';
import {
  breakdown, recordSellerProceeds, runSellerPayouts, saveMyAccount, myResaleEarnings, decideSellerPayout,
  revealSellerAccount, adminSellerPayouts, resaleFeeTotals, NO_ACCOUNT, PAYOUT_DELAY_DAYS,
} from './src/services/sellerPayoutService.js';

const dbName = (process.env.DATABASE_URL || '').split('/').pop().split('?')[0];
if (!dbName.endsWith('_verify')) {
  console.error(`refusing: DATABASE_URL must point at a *_verify copy (got "${dbName}")`);
  process.exit(2);
}

const DAY = 86400000;
const IBAN = 'PK36SCBL0000001123456702'; // valid checksum
const fixture = eventFixture('Seller Payout Event');
let admin;
let seller;
let buyer;

async function sale({ price = 2200, feePercent = 5, completedAt = new Date() } = {}) {
  const { event, ticket } = await fixture.futureTicket(seller.email, { price: 2000 });
  const listing = await prisma.resaleListing.create({ data: { ticketId: ticket.id, sellerId: seller.id, originalPrice: 2000, resalePrice: price, maxResalePrice: 2200, feePercent, status: 'SOLD', buyerId: buyer.id } });
  const purchase = await prisma.resalePurchase.create({ data: { listingId: listing.id, buyerId: buyer.id, amount: price, paymentMethod: 'SAFEPAY', status: 'COMPLETED', expiresAt: new Date(), paidAt: completedAt, completedAt } });
  return { event, listing, purchase };
}

test.before(async () => {
  admin = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN' } });
  seller = await fixture.createCustomer('seller', 'Resale Seller');
  buyer = await fixture.createCustomer('buyer', 'Resale Buyer');
});
test.after(async () => {
  await fixture.retire();
  await prisma.$disconnect();
});

test('the fee: 5% of the price is TicketLedger\'s, the rest the seller\'s; no fee when none was set', () => {
  assert.deepEqual(breakdown(2200, 5), { feePercent: 5, fee: 110, sellerReceives: 2090 });
  assert.deepEqual(breakdown(1999, 5), { feePercent: 5, fee: 99.95, sellerReceives: 1899.05 });
  assert.deepEqual(breakdown(2200, null), { feePercent: 0, fee: 0, sellerReceives: 2200 }, 'listings from before the fee carry none');
});

test('a sale is recorded once: on hold without payout details, due after the delay', async () => {
  const { listing, purchase, event } = await sale();
  const p = await recordSellerProceeds(prisma, { listing, purchase, eventId: event.id, completedAt: purchase.completedAt });
  assert.equal(p.status, 'ON_HOLD');
  assert.equal(p.holdReason, NO_ACCOUNT);
  assert.equal(Number(p.fee), 110);
  assert.equal(Number(p.netAmount), 2090);
  assert.equal(new Date(p.scheduledFor).getTime(), purchase.completedAt.getTime() + PAYOUT_DELAY_DAYS * DAY);
  const again = await recordSellerProceeds(prisma, { listing, purchase, eventId: event.id });
  assert.equal(again.id, p.id, 'idempotent: one payout per purchase');
  assert.equal(await prisma.resaleSellerPayout.count({ where: { purchaseId: purchase.id } }), 1);
});

test('payout details: password required, numbers validated and encrypted, holds released', async () => {
  await assert.rejects(saveMyAccount(seller, { password: 'wrong', payoutMethod: 'BANK_TRANSFER', accountTitle: 'Resale Seller', bankName: 'Standard Chartered', iban: IBAN }), (e) => e.status === 403);
  await assert.rejects(saveMyAccount(seller, { password: PASSWORD, payoutMethod: 'BANK_TRANSFER', accountTitle: 'Resale Seller', bankName: 'Standard Chartered', iban: 'PK00XXXX1234' }), (e) => e.status === 400);
  await assert.rejects(saveMyAccount(seller, { password: PASSWORD, payoutMethod: 'JAZZCASH', accountTitle: 'Resale Seller' }), (e) => e.status === 400 && /wallet number/.test(e.message));

  const a = await saveMyAccount(seller, { password: PASSWORD, payoutMethod: 'BANK_TRANSFER', accountTitle: 'Resale Seller', bankName: 'Standard Chartered', iban: IBAN });
  assert.equal(a.destination, 'Standard Chartered •••• 6702');
  assert.equal(a.iban, '•••• 6702', 'only the last 4 digits come back');
  const row = await prisma.sellerPayoutAccount.findUnique({ where: { userId: seller.id } });
  assert.ok(!JSON.stringify(row).includes(IBAN), 'the IBAN is not stored in plain text');

  const held = await prisma.resaleSellerPayout.findMany({ where: { sellerId: seller.id } });
  assert.ok(held.length >= 1);
  assert.ok(held.every((p) => p.status === 'SCHEDULED' && p.destination === 'Standard Chartered •••• 6702'), 'held payouts released to the new account');

  const mine = await myResaleEarnings(seller.id);
  assert.equal(mine.account.destination, 'Standard Chartered •••• 6702');
  assert.equal(mine.totals.onTheWay, 2090);
  assert.equal(mine.feePercent, 5);
});

test('the job: records a completed sale with no payout (no fee if the listing had none) and makes due payouts ready', async () => {
  const old = await sale({ price: 2100, feePercent: null, completedAt: new Date(Date.now() - 5 * DAY) });
  const r = await runSellerPayouts(new Date());
  assert.ok(r.created >= 1);
  const p = await prisma.resaleSellerPayout.findUnique({ where: { purchaseId: old.purchase.id } });
  assert.equal(Number(p.fee), 0);
  assert.equal(Number(p.netAmount), 2100);
  assert.equal(p.status, 'PROCESSING', 'due (sold 5 days ago) and the seller has payout details');
  const recent = await prisma.resaleSellerPayout.findFirst({ where: { sellerId: seller.id, netAmount: 2090 } });
  assert.equal(recent.status, 'SCHEDULED', 'not due yet');
});

test('admin: reveal is audited; paid needs a reference; failed and retry; the seller is told', async () => {
  const p = await prisma.resaleSellerPayout.findFirst({ where: { sellerId: seller.id, status: 'PROCESSING' } });
  const acct = await revealSellerAccount(admin, p.id);
  assert.equal(acct.iban, IBAN);
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'SELLER_PAYOUT_ACCOUNT_REVEALED', targetId: p.id, userId: admin.id } }));

  await assert.rejects(decideSellerPayout(admin, p.id, { action: 'PAID' }), (e) => e.status === 400);
  const failed = await decideSellerPayout(admin, p.id, { action: 'FAILED', reason: 'Account closed' });
  assert.equal(failed.status, 'FAILED');
  await assert.rejects(decideSellerPayout(admin, p.id, { action: 'FAILED', reason: 'x' }), (e) => e.status === 409);
  assert.equal((await decideSellerPayout(admin, p.id, { action: 'RETRY' })).status, 'PROCESSING');
  const paid = await decideSellerPayout(admin, p.id, { action: 'PAID', reference: 'IBFT-123456' });
  assert.equal(paid.status, 'PAID');
  assert.equal(paid.reference, 'IBFT-123456');
  await assert.rejects(decideSellerPayout(admin, p.id, { action: 'PAID', reference: 'again' }), (e) => e.status === 409, 'no double payment');
  const told = await prisma.notification.findFirst({ where: { userId: seller.id, type: 'RESALE_PAYOUT', message: { contains: 'IBFT-123456' } } });
  assert.ok(told, 'the seller is told the reference');

  const listed = await adminSellerPayouts({ status: 'PAID' });
  const row = listed.find((x) => x.id === p.id);
  assert.equal(row.seller.email, seller.email);
});

test('a hold waiting for payout details cannot be released by hand', async () => {
  const other = await fixture.createCustomer('seller2', 'Second Seller');
  const { event, ticket } = await fixture.futureTicket(other.email, { price: 1000 });
  const listing = await prisma.resaleListing.create({ data: { ticketId: ticket.id, sellerId: other.id, originalPrice: 1000, resalePrice: 1000, maxResalePrice: 1100, feePercent: 5, status: 'SOLD' } });
  const purchase = await prisma.resalePurchase.create({ data: { listingId: listing.id, buyerId: buyer.id, amount: 1000, paymentMethod: 'SAFEPAY', status: 'COMPLETED', expiresAt: new Date(), completedAt: new Date() } });
  const p = await recordSellerProceeds(prisma, { listing, purchase, eventId: event.id });
  await assert.rejects(decideSellerPayout(admin, p.id, { action: 'RELEASE' }), (e) => e.status === 409);
  await assert.rejects(decideSellerPayout(admin, p.id, { action: 'PAID', reference: 'X' }), (e) => e.status === 409);
});

test('resale fee income for the finance overview', async () => {
  const t = await resaleFeeTotals({});
  assert.ok(t.resaleFees >= 110 + 50, 'the 5% fees collected so far');
  assert.ok(t.paidToSellers >= 2100);
  assert.ok(t.owedToSellers >= 2090);
});

test('changing payout details later: the seller is notified', async () => {
  const before = await prisma.notification.count({ where: { userId: seller.id, type: 'SELLER_PAYOUT_ACCOUNT_CHANGED' } });
  await saveMyAccount(seller, { password: PASSWORD, payoutMethod: 'EASYPAISA', accountTitle: 'Resale Seller', walletNumber: '0301 2345678' });
  assert.equal(await prisma.notification.count({ where: { userId: seller.id, type: 'SELLER_PAYOUT_ACCOUNT_CHANGED' } }), before + 1);
  const scheduled = await prisma.resaleSellerPayout.findFirst({ where: { sellerId: seller.id, status: 'SCHEDULED' } });
  assert.equal(scheduled.destination, 'EasyPaisa •••• 5678', 'unpaid payouts follow the new account');
  assert.ok(await bcrypt.compare(PASSWORD, (await prisma.user.findUnique({ where: { id: seller.id } })).passwordHash), 'sanity: fixture password');
});
