import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import prisma from '../config/prisma.js';
import { AccessError } from './orgAccess.js';
import { notifyAdmins } from './notificationService.js';
import { decryptSecret, masked } from './financeCrypto.js';
import { recordAdminAction } from './adminActions.js';
import { orgAudit } from './orgService.js';
import { getSetting } from './systemConfig.js';

/*
 * Proving that payout details are real and belong to the organization. TicketLedger has no bank API, so:
 *
 *   1. An admin checks the account title against the company and its owner (nameCheck) and the bank letter the
 *      organization uploaded, then presses "Send test deposit": the server picks a random amount (PKR 2–49) and a
 *      6-character code and shows them once, with the full account number. The admin sends that amount with the
 *      code as the transfer's description / reference. Only a hash of "amount|code" is kept.
 *   2. The organization types the amount and the code it sees in its bank or wallet app. Right: the details are
 *      VERIFIED. Wrong MAX_ATTEMPTS times: REJECTED, and the admins are told.
 *
 * Someone else's account, or an account that does not exist, can never show the deposit. Verifying without a
 * deposit is not possible (orgProfileService.reviewFinance only rejects).
 */

export const MAX_ATTEMPTS = 3;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const walletName = (m) => (m === 'JAZZCASH' ? 'JazzCash' : 'EasyPaisa');
const destination = (f) => (f.payoutMethod === 'BANK_TRANSFER' ? `${f.bankName || 'Bank'} ${masked(f.ibanLast4)}` : `${walletName(f.payoutMethod)} ${masked(f.walletLast4)}`);

const normName = (s) => String(s || '')
  .toLowerCase()
  .replace(/\b(m\/s|messrs|pvt|private|ltd|limited|llc|inc|co|company|smc|the|and|&)\b/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

/** Does the account title match the company name or the owner's name? 'COMPANY', 'OWNER' or 'MISMATCH'. */
export function nameCheck(accountTitle, companyName, ownerName) {
  const t = normName(accountTitle);
  if (!t) return 'MISMATCH';
  const same = (other) => {
    const o = normName(other);
    if (!o) return false;
    if (o === t) return true;
    // every word of the shorter name appears in the longer one ("Ali Raza" vs "Muhammad Ali Raza")
    const [a, b] = o.length <= t.length ? [o, t] : [t, o];
    const words = a.split(' ').filter((w) => w.length > 1);
    return words.length >= 2 && words.every((w) => b.split(' ').includes(w));
  };
  if (same(companyName)) return 'COMPANY';
  if (same(ownerName)) return 'OWNER';
  return 'MISMATCH';
}

/**
 * The bank letter (or cheque leaf / account certificate) that backs the current payout details: an active
 * BANK_LETTER document uploaded after the account last changed (a letter for an old account doesn't count).
 * Without one there is no test deposit and no payout.
 */
export async function bankLetterFor(companyId, fin = null) {
  const f = fin || (await prisma.companyFinancialProfile.findUnique({ where: { companyId }, select: { destinationChangedAt: true } }));
  return prisma.companyDocument.findFirst({
    where: { companyId, type: 'BANK_LETTER', archivedAt: null, ...(f?.destinationChangedAt ? { createdAt: { gte: f.destinationChangedAt } } : {}) },
    orderBy: { createdAt: 'desc' },
    select: { id: true, title: true, createdAt: true },
  });
}
export const NO_BANK_LETTER = 'The organization has not uploaded a bank letter for this account (Organization → Payout details). No test deposit or payout until it does.';
export async function assertBankLetter(companyId, fin = null) {
  if (!(await bankLetterFor(companyId, fin))) throw new AccessError(409, NO_BANK_LETTER, 'NO_BANK_LETTER');
}

const hashOf = (amount, code) => bcrypt.hash(`${Number(amount)}|${String(code).toUpperCase()}`, 10);

/** Admin: start (or restart) the test deposit. Returns what to send, once. */
export async function sendTestDeposit(req, companyId) {
  const f = await prisma.companyFinancialProfile.findUnique({ where: { companyId }, include: { company: { select: { companyName: true } } } });
  if (!f) throw new AccessError(404, 'This organization has no payout details yet.');
  if (!(await getSetting('payoutTestDeposit'))) throw new AccessError(409, 'Test deposits are off (Admin → Settings). Check the bank letter and press Verify.');
  if (f.status !== 'PENDING') throw new AccessError(409, f.status === 'VERIFIED' ? 'These payout details are already verified.' : 'The organization has to save its payout details again first.');
  await assertBankLetter(companyId, f);
  const amount = crypto.randomInt(2, 50);
  const code = Array.from({ length: 6 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
  await prisma.$transaction(async (tx) => {
    await tx.companyFinancialProfile.update({ where: { companyId }, data: { depositCodeHash: await hashOf(amount, code), depositSentAt: new Date(), depositSentById: req.user.id, depositAttempts: 0 } });
    await recordAdminAction(tx, { admin: req.user, action: 'FINANCE_TEST_DEPOSIT', targetType: 'Company', targetId: companyId, summary: `Test deposit for ${f.company.companyName}'s payout details`, before: {}, after: { sent: true }, reversible: false });
    await orgAudit(tx, { req, ctx: { companyId, role: 'SUPER_ADMIN' }, action: 'ORG_FINANCE_TEST_DEPOSIT_SENT', targetType: 'CompanyFinancialProfile', targetId: f.id, details: { destination: destination(f) } });
    const owners = await tx.organizationMember.findMany({ where: { companyId, status: 'ACTIVE', role: { in: ['OWNER', 'FINANCE_MANAGER'] } }, select: { userId: true } });
    if (owners.length) {
      await tx.notification.createMany({ data: owners.map((o) => ({ userId: o.userId, type: 'ORG_FINANCE_REVIEWED', title: 'Confirm the test deposit', message: `TicketLedger is sending a small amount to ${destination(f)} with a 6-character code. When it arrives, enter the amount and the code under Organization → Payout details to verify the account.`, link: '/organizer/organization?tab=finance' })) });
    }
  });
  return {
    amount,
    code,
    payoutMethod: f.payoutMethod,
    accountTitle: f.accountTitle,
    bankName: f.bankName,
    iban: f.payoutMethod === 'BANK_TRANSFER' ? decryptSecret(f.ibanEncrypted) : null,
    walletNumber: f.payoutMethod !== 'BANK_TRANSFER' ? decryptSecret(f.walletEncrypted) : null,
  };
}

/** Organization (finance.manage): the amount and code seen in the bank / wallet app. */
export async function confirmTestDeposit(req, ctx, { amount, code }) {
  const f = await prisma.companyFinancialProfile.findUnique({ where: { companyId: ctx.companyId }, include: { company: { select: { companyName: true } } } });
  if (!f || f.status !== 'PENDING' || !f.depositCodeHash) throw new AccessError(409, 'There is no test deposit to confirm. TicketLedger sends one after checking your payout details.');
  const typedAmount = Number(String(amount ?? '').replace(/[^\d.]/g, ''));
  const typedCode = String(code || '').replace(/\s/g, '').toUpperCase();
  if (!typedAmount || typedCode.length !== 6) throw new AccessError(400, 'Enter the amount (in rupees) and the 6-character code from the deposit.');
  const right = await bcrypt.compare(`${typedAmount}|${typedCode}`, f.depositCodeHash);
  if (right) {
    await prisma.$transaction(async (tx) => {
      await tx.companyFinancialProfile.update({ where: { companyId: ctx.companyId }, data: { status: 'VERIFIED', reviewNote: null, reviewedById: f.depositSentById, reviewedAt: new Date(), depositCodeHash: null, depositAttempts: 0 } });
      await orgAudit(tx, { req, ctx, action: 'ORG_FINANCE_VERIFIED', targetType: 'CompanyFinancialProfile', targetId: f.id, before: { status: f.status }, after: { status: 'VERIFIED' }, details: { by: 'test deposit' } });
    });
    await notifyAdmins({ type: 'ADMIN_FINANCE_REVIEW_REQUEST', title: `Payout details verified: ${f.company.companyName}`, message: `${f.company.companyName} confirmed the test deposit to ${destination(f)}.`, link: '/admin/payouts' });
    return { verified: true, attemptsLeft: null };
  }
  const attempts = f.depositAttempts + 1;
  if (attempts >= MAX_ATTEMPTS) {
    const note = `The test deposit was not confirmed (${MAX_ATTEMPTS} wrong tries). Check the account details and save them again, or contact TicketLedger support.`;
    await prisma.$transaction(async (tx) => {
      await tx.companyFinancialProfile.update({ where: { companyId: ctx.companyId }, data: { status: 'REJECTED', reviewNote: note, depositCodeHash: null, depositAttempts: attempts } });
      await orgAudit(tx, { req, ctx, action: 'ORG_FINANCE_REJECTED', targetType: 'CompanyFinancialProfile', targetId: f.id, before: { status: f.status }, after: { status: 'REJECTED' }, details: { by: 'test deposit', attempts } });
    });
    await notifyAdmins({ type: 'ADMIN_FINANCE_REVIEW_REQUEST', title: `Test deposit failed: ${f.company.companyName}`, message: `${f.company.companyName} entered the wrong test deposit ${MAX_ATTEMPTS} times for ${destination(f)}. The payout details were rejected; check them before sending money.`, link: '/admin/payouts' });
    throw new AccessError(400, note, 'DEPOSIT_LOCKED');
  }
  await prisma.companyFinancialProfile.update({ where: { companyId: ctx.companyId }, data: { depositAttempts: attempts } });
  throw new AccessError(400, `That doesn't match the deposit. ${MAX_ATTEMPTS - attempts} ${MAX_ATTEMPTS - attempts === 1 ? 'try' : 'tries'} left.`, 'DEPOSIT_WRONG');
}
