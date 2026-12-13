import bcrypt from 'bcryptjs';
import prisma from '../config/prisma.js';
import { AccessError } from './orgAccess.js';
import { notifyAdmins } from './notificationService.js';
import { decryptSecret, encryptSecret, last4, masked } from './financeCrypto.js';
import { getSetting } from './systemConfig.js';
import { recordAdminAction } from './adminActions.js';
import { validIban } from './orgProfileService.js';

/*
 * Resale seller payouts. A resale buyer pays TicketLedger (through the gateway); TicketLedger then owes the seller
 *
 *   resale price − resale fee (feePercent of the price, fixed on the listing when the seller listed the ticket)
 *
 * The fee is TicketLedger's income. Listings made before the fee existed carry none (feePercent null = 0%): those
 * sellers were never told about a fee. One ResaleSellerPayout per completed resale purchase, created in the same
 * database transaction that hands the ticket to the buyer (recordSellerProceeds), so a sale is never left unowed.
 *
 *   ON_HOLD     the seller has no payout details yet (released automatically once they add them), or an admin held it
 *   SCHEDULED   due PAYOUT_DELAY_DAYS after the sale (time for a payment dispute to surface)
 *   PROCESSING  due: the finance team makes the bank / wallet transfer outside the app ...
 *   PAID        ... and records its reference here (or FAILED with a reason, then RETRY)
 *
 * A later refund of the resold ticket (event cancelled) goes to the buyer and does not cancel what the seller is
 * owed: the seller sold a valid ticket (refundService: the organizer pays back face value, TicketLedger any premium).
 */

export const PAYOUT_DELAY_DAYS = 3;
const DAY = 86400000;
export const NO_ACCOUNT = 'Add your payout details to receive this money.';
const money = (n) => Math.round(Number(n || 0) * 100) / 100;
const METHODS = ['BANK_TRANSFER', 'JAZZCASH', 'EASYPAISA'];
const walletName = (m) => (m === 'JAZZCASH' ? 'JazzCash' : 'EasyPaisa');

/** The fee currently applied to new listings (admin setting, percent). */
export async function currentResaleFeePercent() {
  return Number(await getSetting('resaleFeePercent'));
}

/** What a sale at `price` with `feePercent` gives TicketLedger and the seller. */
export function breakdown(price, feePercent) {
  const pct = Number(feePercent || 0);
  const fee = money((Number(price) * pct) / 100);
  return { feePercent: pct, fee, sellerReceives: money(Number(price) - fee) };
}

/**
 * Where a seller's resale money goes. An organizer who owns an organization has ONE payout account: the
 * organization's payout details (checked by TicketLedger with a test deposit), also shown in their profile.
 * Everyone else adds their own (SellerPayoutAccount). Null when there is none; `usable` false while the
 * organization's details aren't verified.
 */
export async function accountFor(db, userId) {
  const company = await db.company.findUnique({ where: { userId }, select: { id: true, companyName: true } });
  if (company) {
    const f = await db.companyFinancialProfile.findUnique({ where: { companyId: company.id } });
    if (!f) return { source: 'ORGANIZATION', companyName: company.companyName, status: 'UNVERIFIED', usable: false };
    return { source: 'ORGANIZATION', companyName: company.companyName, status: f.status, usable: f.status === 'VERIFIED', payoutMethod: f.payoutMethod, accountTitle: f.accountTitle, bankName: f.bankName, ibanLast4: f.ibanLast4, walletLast4: f.walletLast4, ibanEncrypted: f.ibanEncrypted, walletEncrypted: f.walletEncrypted, updatedAt: f.updatedAt };
  }
  const a = await db.sellerPayoutAccount.findUnique({ where: { userId } });
  return a ? { ...a, source: 'PERSONAL', status: 'VERIFIED', usable: true } : null;
}
const usableAccount = async (db, userId) => {
  const a = await accountFor(db, userId);
  return a?.usable ? a : null;
};

export const destinationOf = (a) => (a ? (a.payoutMethod === 'BANK_TRANSFER' ? `${a.bankName || 'Bank'} ${masked(a.ibanLast4)}` : `${walletName(a.payoutMethod)} ${masked(a.walletLast4)}`) : null);

/**
 * Records what the seller is owed for a completed resale purchase. Called inside the transaction that completes
 * the purchase (db = tx); idempotent (one payout per purchase).
 */
export async function recordSellerProceeds(db, { listing, purchase, eventId, completedAt = new Date() }) {
  const { feePercent, fee, sellerReceives } = breakdown(purchase.amount, listing.feePercent);
  const account = await usableAccount(db, listing.sellerId);
  return db.resaleSellerPayout.upsert({
    where: { purchaseId: purchase.id },
    update: {},
    create: {
      purchaseId: purchase.id,
      listingId: listing.id,
      sellerId: listing.sellerId,
      eventId,
      salePrice: money(purchase.amount),
      feePercent,
      fee,
      netAmount: sellerReceives,
      status: account ? 'SCHEDULED' : 'ON_HOLD',
      holdReason: account ? null : NO_ACCOUNT,
      payoutMethod: account?.payoutMethod || null,
      destination: destinationOf(account),
      scheduledFor: new Date(new Date(completedAt).getTime() + PAYOUT_DELAY_DAYS * DAY),
    },
  });
}

/**
 * The hourly job: records any completed sale that has no payout yet (e.g. completed before this feature), releases
 * holds whose seller has added payout details, and makes due payouts ready to pay.
 */
export async function runSellerPayouts(now = new Date()) {
  let created = 0;
  const missing = await prisma.resalePurchase.findMany({
    where: { status: 'COMPLETED', NOT: { id: { in: (await prisma.resaleSellerPayout.findMany({ select: { purchaseId: true } })).map((p) => p.purchaseId) } } },
    include: { listing: { select: { id: true, sellerId: true, feePercent: true, ticket: { select: { eventId: true } } } } },
    take: 200,
  });
  for (const p of missing) {
    await recordSellerProceeds(prisma, { listing: p.listing, purchase: p, eventId: p.listing.ticket.eventId, completedAt: p.completedAt || p.paidAt || p.createdAt });
    created++;
  }
  // Holds waiting only for payout details
  const held = await prisma.resaleSellerPayout.findMany({ where: { status: 'ON_HOLD', holdReason: NO_ACCOUNT }, select: { id: true, sellerId: true } });
  for (const h of held) {
    const a = await usableAccount(prisma, h.sellerId);
    if (a) await prisma.resaleSellerPayout.update({ where: { id: h.id }, data: { status: 'SCHEDULED', holdReason: null, payoutMethod: a.payoutMethod, destination: destinationOf(a) } });
  }
  // Due: ready for the finance team
  let due = 0;
  const ready = await prisma.resaleSellerPayout.findMany({ where: { status: 'SCHEDULED', scheduledFor: { lte: now } } });
  for (const p of ready) {
    const a = await usableAccount(prisma, p.sellerId);
    if (!a) {
      await prisma.resaleSellerPayout.update({ where: { id: p.id }, data: { status: 'ON_HOLD', holdReason: NO_ACCOUNT } });
      continue;
    }
    await prisma.resaleSellerPayout.update({ where: { id: p.id }, data: { status: 'PROCESSING', payoutMethod: a.payoutMethod, destination: destinationOf(a) } });
    due++;
  }
  if (due) await notifyAdmins({ type: 'ADMIN_PAYOUT_DUE', title: `${due} resale seller payout${due === 1 ? '' : 's'} ready to pay`, message: 'Make the transfers, then mark them paid with the bank or wallet reference (Admin → Payouts → Resale sellers).', link: '/admin/payouts?view=sellers' });
  return { created, due };
}

// ── The seller ──────────────────────────────────────────────────────────────────────────────────────────

const accountView = (a) => (a ? { source: a.source, companyName: a.companyName || null, status: a.status, usable: a.usable, payoutMethod: a.payoutMethod || null, accountTitle: a.accountTitle || null, bankName: a.bankName || null, iban: masked(a.ibanLast4), walletNumber: masked(a.walletLast4), destination: a.payoutMethod ? destinationOf(a) : null, updatedAt: a.updatedAt || null } : null);

const payoutView = (p, events = {}) => ({
  ...p,
  salePrice: Number(p.salePrice),
  feePercent: Number(p.feePercent),
  fee: Number(p.fee),
  netAmount: Number(p.netAmount),
  event: events[p.eventId] || null,
});

async function withEvents(rows) {
  const ev = await prisma.event.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.eventId))] } }, select: { id: true, name: true, date: true } });
  const byId = Object.fromEntries(ev.map((e) => [e.id, e]));
  return rows.map((r) => payoutView(r, byId));
}

/** The seller's resale earnings, totals, payout details (masked) and the fee for new listings. */
export async function myResaleEarnings(userId) {
  const [rows, account, feePercent] = await Promise.all([
    prisma.resaleSellerPayout.findMany({ where: { sellerId: userId }, orderBy: { createdAt: 'desc' }, take: 200 }),
    accountFor(prisma, userId),
    currentResaleFeePercent(),
  ]);
  const payouts = await withEvents(rows);
  const total = (st) => money(payouts.filter((p) => st.includes(p.status)).reduce((n, p) => n + p.netAmount, 0));
  return {
    payouts,
    totals: { paid: total(['PAID']), onTheWay: total(['SCHEDULED', 'PROCESSING', 'FAILED']), onHold: total(['ON_HOLD']), fees: money(payouts.reduce((n, p) => n + p.fee, 0)) },
    account: accountView(account),
    feePercent,
    delayDays: PAYOUT_DELAY_DAYS,
  };
}

/**
 * Saves where the seller's resale money goes. Needs their password (whoever controls this controls the money).
 * A number is only replaced when a new one is sent (the masked value is never sent back).
 */
export async function saveMyAccount(user, input = {}) {
  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { passwordHash: true } });
  if (!input.password || !me?.passwordHash || !(await bcrypt.compare(String(input.password), me.passwordHash))) throw new AccessError(403, 'Your password is incorrect.', 'WRONG_PASSWORD');
  if (await prisma.company.findUnique({ where: { userId: user.id }, select: { id: true } })) {
    throw new AccessError(409, "Your resale money goes to your organization's payout details. Change them under Organization → Payout details.", 'USES_ORGANIZATION_ACCOUNT');
  }
  const current = await prisma.sellerPayoutAccount.findUnique({ where: { userId: user.id } });
  const method = input.payoutMethod || current?.payoutMethod || 'BANK_TRANSFER';
  if (!METHODS.includes(method)) throw new AccessError(400, 'Choose bank transfer, JazzCash or EasyPaisa.');
  const accountTitle = String(input.accountTitle ?? current?.accountTitle ?? '').trim().slice(0, 100);
  if (accountTitle.length < 2) throw new AccessError(400, 'Enter the account title (the name the account is registered to).');
  const bankName = input.bankName !== undefined ? String(input.bankName || '').trim().slice(0, 80) || null : current?.bankName || null;

  const data = { payoutMethod: method, accountTitle, bankName };
  if (input.iban) {
    const iban = String(input.iban).replace(/\s/g, '').toUpperCase();
    if (!validIban(iban)) throw new AccessError(400, 'Enter a valid Pakistani IBAN (24 characters, starting with PK).');
    Object.assign(data, { ibanEncrypted: encryptSecret(iban), ibanLast4: last4(iban) });
  }
  if (input.walletNumber) {
    let wallet = String(input.walletNumber).replace(/\D/g, '');
    if (wallet.length === 12 && wallet.startsWith('92')) wallet = `0${wallet.slice(2)}`;
    if (!/^03\d{9}$/.test(wallet)) throw new AccessError(400, 'Enter the wallet number as 03XXXXXXXXX.');
    Object.assign(data, { walletEncrypted: encryptSecret(wallet), walletLast4: last4(wallet) });
  }
  if (method === 'BANK_TRANSFER' && (!(data.ibanEncrypted || current?.ibanEncrypted) || !bankName)) throw new AccessError(400, 'Bank transfers need the bank name and IBAN.');
  if (method !== 'BANK_TRANSFER' && !(data.walletEncrypted || current?.walletEncrypted)) throw new AccessError(400, `${walletName(method)} payouts need the wallet number.`);

  const saved = await prisma.$transaction(async (tx) => {
    const a = current ? await tx.sellerPayoutAccount.update({ where: { userId: user.id }, data }) : await tx.sellerPayoutAccount.create({ data: { userId: user.id, ...data } });
    // Unpaid payouts now go to the new account; holds waiting for details are released
    await tx.resaleSellerPayout.updateMany({ where: { sellerId: user.id, status: { in: ['SCHEDULED', 'PROCESSING', 'FAILED'] } }, data: { payoutMethod: a.payoutMethod, destination: destinationOf(a) } });
    await tx.resaleSellerPayout.updateMany({ where: { sellerId: user.id, status: 'ON_HOLD', holdReason: NO_ACCOUNT }, data: { status: 'SCHEDULED', holdReason: null, payoutMethod: a.payoutMethod, destination: destinationOf(a) } });
    await tx.auditLog.create({ data: { userId: user.id, action: current ? 'SELLER_PAYOUT_ACCOUNT_CHANGED' : 'SELLER_PAYOUT_ACCOUNT_ADDED', targetType: 'SellerPayoutAccount', targetId: a.id, details: { before: current ? destinationOf(current) : null, after: destinationOf(a) } } });
    if (current && destinationOf(current) !== destinationOf(a)) {
      await tx.notification.create({ data: { userId: user.id, type: 'SELLER_PAYOUT_ACCOUNT_CHANGED', title: 'Resale payout details changed', message: `Your resale money now goes to ${destinationOf(a)}. If you didn't make this change, change your password and contact support.`, link: '/profile?tab=payments' } });
    }
    return a;
  });
  return accountView(saved);
}

// ── Admin ──────────────────────────────────────────────────────────────────────────────────────────────

export async function adminSellerPayouts({ status } = {}) {
  const rows = await prisma.resaleSellerPayout.findMany({ where: status ? { status } : {}, orderBy: [{ status: 'asc' }, { scheduledFor: 'asc' }], take: 300 });
  const list = await withEvents(rows);
  const sellers = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.sellerId))] } }, select: { id: true, name: true, email: true } });
  const byId = Object.fromEntries(sellers.map((u) => [u.id, u]));
  return list.map((p) => ({ ...p, seller: byId[p.sellerId] || null }));
}

/** Resale fee income: everything collected, and the part already earned on paid-out sales. */
export async function resaleFeeTotals({ from, to } = {}) {
  const where = from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {};
  const all = await prisma.resaleSellerPayout.aggregate({ where, _sum: { fee: true, salePrice: true, netAmount: true }, _count: true });
  const owed = await prisma.resaleSellerPayout.aggregate({ where: { ...where, status: { not: 'PAID' } }, _sum: { netAmount: true } });
  return { sales: all._count, resaleVolume: money(all._sum.salePrice), resaleFees: money(all._sum.fee), paidToSellers: money(Number(all._sum.netAmount || 0) - Number(owed._sum.netAmount || 0)), owedToSellers: money(owed._sum.netAmount) };
}

/** The full account number, for a finance admin about to make the transfer. Audited. */
export async function revealSellerAccount(admin, payoutId) {
  const p = await prisma.resaleSellerPayout.findUnique({ where: { id: payoutId } });
  if (!p) throw new AccessError(404, 'Payout not found.');
  const a = await accountFor(prisma, p.sellerId);
  if (!a?.payoutMethod) throw new AccessError(409, "The seller hasn't added payout details yet.");
  await prisma.auditLog.create({ data: { userId: admin.id, action: 'SELLER_PAYOUT_ACCOUNT_REVEALED', targetType: 'ResaleSellerPayout', targetId: p.id, details: { sellerId: p.sellerId } } });
  return {
    payoutMethod: a.payoutMethod,
    accountTitle: a.accountTitle,
    bankName: a.bankName,
    iban: a.payoutMethod === 'BANK_TRANSFER' ? decryptSecret(a.ibanEncrypted) : null,
    walletNumber: a.payoutMethod !== 'BANK_TRANSFER' ? decryptSecret(a.walletEncrypted) : null,
  };
}

const tellSeller = (db, p, { title, message }) => db.notification.create({ data: { userId: p.sellerId, type: 'RESALE_PAYOUT', title, message, link: '/profile?tab=payments' } });

/** Admin decisions: PAID (reference required), FAILED (reason), HOLD (reason), RELEASE, RETRY. */
export async function decideSellerPayout(admin, payoutId, { action, reference, reason }) {
  const p = await prisma.resaleSellerPayout.findUnique({ where: { id: payoutId } });
  if (!p) throw new AccessError(404, 'Payout not found.');
  const event = await prisma.event.findUnique({ where: { id: p.eventId }, select: { name: true } });
  const amount = `Rs. ${Number(p.netAmount).toLocaleString()}`;
  let data;
  let note = null;
  if (action === 'PAID') {
    if (!['PROCESSING', 'SCHEDULED', 'FAILED'].includes(p.status)) throw new AccessError(409, `A ${p.status.toLowerCase().replace('_', ' ')} payout can't be marked paid.`);
    if (!reference) throw new AccessError(400, 'Enter the bank or wallet transfer reference.');
    if (!(await usableAccount(prisma, p.sellerId))) throw new AccessError(409, "The seller hasn't added payout details (or their organization's details aren't verified).");
    data = { status: 'PAID', reference, paidAt: new Date(), processedById: admin.id, failureReason: null };
    note = { title: `Resale money sent: ${event?.name}`, message: `${amount} for your resold ticket was sent to ${p.destination || 'your account'} (reference ${reference}).` };
  } else if (action === 'FAILED') {
    if (p.status !== 'PROCESSING') throw new AccessError(409, 'Only a payout being processed can fail.');
    if (!reason) throw new AccessError(400, 'Say why the transfer failed.');
    data = { status: 'FAILED', failureReason: reason, processedById: admin.id };
    note = { title: `Resale payout failed: ${event?.name}`, message: `We couldn't send ${amount}: ${reason}. Check your payout details under Payments & refunds.` };
  } else if (action === 'HOLD') {
    if (!['SCHEDULED', 'PROCESSING', 'FAILED'].includes(p.status)) throw new AccessError(409, 'This payout cannot be put on hold.');
    if (!reason) throw new AccessError(400, 'Say why the payout is held.');
    data = { status: 'ON_HOLD', holdReason: reason };
    note = { title: `Resale payout on hold: ${event?.name}`, message: `TicketLedger put your payout of ${amount} on hold: ${reason}` };
  } else if (action === 'RELEASE') {
    if (p.status !== 'ON_HOLD') throw new AccessError(409, 'This payout is not on hold.');
    if (p.holdReason === NO_ACCOUNT) throw new AccessError(409, 'This payout is waiting for the seller to add payout details.');
    data = { status: 'SCHEDULED', holdReason: null };
  } else if (action === 'RETRY') {
    if (p.status !== 'FAILED') throw new AccessError(409, 'Only a failed payout can be tried again.');
    data = { status: 'PROCESSING', failureReason: null };
  } else throw new AccessError(400, 'Unknown action.');

  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.resaleSellerPayout.update({ where: { id: p.id }, data });
    await tx.auditLog.create({ data: { userId: admin.id, action: `SELLER_PAYOUT_${action}`, targetType: 'ResaleSellerPayout', targetId: p.id, details: { sellerId: p.sellerId, netAmount: Number(p.netAmount), reference: reference || null, reason: reason || null } } });
    await recordAdminAction(tx, { admin, action: `SELLER_PAYOUT_${action}`, targetType: 'ResaleSellerPayout', targetId: p.id, summary: `Resale seller payout for ${event?.name}: ${action.toLowerCase()}${reference ? ` (ref ${reference})` : ''}${reason ? `: ${reason}` : ''}`, before: { status: p.status }, after: { status: data.status }, reversible: false });
    if (note) await tellSeller(tx, p, note);
    return u;
  });
  return (await adminSellerPayouts({})).find((x) => x.id === updated.id) || payoutView(updated);
}
