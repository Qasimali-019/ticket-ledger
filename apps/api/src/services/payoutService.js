import PDFDocument from 'pdfkit';
import prisma from '../config/prisma.js';
import { AccessError } from './orgAccess.js';
import { notifyAdmins } from './notificationService.js';
import { masked } from './financeCrypto.js';
import { getSetting } from './systemConfig.js';
import { recordAdminAction } from './adminActions.js';
import { presentStored } from '../utils/storage.js';
import { drawMark, PDF_COLORS as C } from './ticketPdf.js';
import { assertBankLetter, bankLetterFor } from './payoutVerification.js';

/*
 * Organizer payouts. After an event ends, TicketLedger owes its organization the money collected for it:
 *
 *   net = ticket sales (after discounts) + service fees + tax collected − refunds paid − platform fee
 *
 * The hourly job (server.js) creates one Payout per ended event, scheduled by the organization's payout schedule
 * (after each event: 3 days after it ends · weekly: the Monday after · monthly: the 1st of the next month).
 *
 * Reserve: TicketLedger keeps payoutReservePercent of each event's net (default 5%) for refunds that arrive after
 * the payout, so what is sent now is
 *
 *   to send = net − reserve + adjustment   (adjustment ≤ 0: earlier events' refunds that were bigger than their reserve)
 *
 * The reserve is worked out per event, from that event's own net, whatever the schedule. It becomes a
 * PayoutReserve when the payout is paid, is released payoutReserveDays after the event and paid on the
 * organization's next payout day (weekly: the Monday after; monthly: the 1st after; after each event: that day).
 * Refunds after the payout come out of it first; anything beyond it is carried to the next payout.
 *
 * A payout (or a released reserve) is ON_HOLD while the payout details aren't verified, waits
 * payoutChangeHoldHours after the payout details change, becomes PROCESSING when due (amounts recalculated then,
 * so late refunds are included), and an admin marks it PAID with the bank / wallet reference and the exact amount
 * sent (optionally a screenshot of the transfer), or FAILED with a reason. Owners are told at each step.
 * TicketLedger has no bank API, so the transfer itself is made by the finance team outside the app.
 */

export const PLATFORM_FEE_RATE = 0.05;
const money = (n) => Math.round(Number(n || 0) * 100) / 100;
const DAY = 86400000;
const NOT_VERIFIED = 'Payout details are not verified yet.';

export const eventEnd = (e) => e.endsAt || (e.startsAt ? new Date(e.startsAt.getTime() + 3 * 3600000) : new Date(new Date(e.date).getTime() + DAY));

/** When a payout for an event that ended at `end` is due, by schedule. */
export function dueDate(end, schedule = 'AFTER_EVENT', delayDays = 3) {
  const d = new Date(end);
  if (schedule === 'WEEKLY') {
    const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
    while (next.getUTCDay() !== 1) next.setUTCDate(next.getUTCDate() + 1);
    return next;
  }
  if (schedule === 'MONTHLY') return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  return new Date(d.getTime() + delayDays * DAY);
}

/** The organization's next payout day on or after `date` (a released reserve is paid with the other payouts). */
export function payDay(date, schedule = 'AFTER_EVENT') {
  return schedule === 'WEEKLY' || schedule === 'MONTHLY' ? dueDate(date, schedule) : new Date(date);
}

/** The reserve rules in force: percent of each event's net, days after the event, hours to wait after a change. */
export async function reservePolicy() {
  const [percent, days, changeHoldHours, delayDays] = await Promise.all([getSetting('payoutReservePercent'), getSetting('payoutReserveDays'), getSetting('payoutChangeHoldHours'), getSetting('payoutDelayDays')]);
  return { percent: Number(percent), days: Number(days), changeHoldHours: Number(changeHoldHours), delayDays: Number(delayDays) };
}

/** Until when payouts wait after the payout details changed (null when they don't). */
export function changeHoldUntil(fin, hours, now = new Date()) {
  if (!fin?.destinationChangedAt || !hours) return null;
  const until = new Date(new Date(fin.destinationChangedAt).getTime() + hours * 3600000);
  return until > now ? until : null;
}

export const toSend = (p) => money(Number(p.netAmount) - Number(p.reserveAmount || 0) + Number(p.adjustment || 0));

/** The money of one event, from its paid orders and refunds. */
export async function computeEvent(eventId) {
  const [orders, refunds] = await Promise.all([
    prisma.order.findMany({ where: { eventId, status: { in: ['SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, select: { totalAmount: true, subtotalAmount: true, discountAmount: true, groupDiscountAmount: true, serviceFeeAmount: true, taxAmount: true } }),
    prisma.refund.aggregate({ where: { eventId, status: 'SUCCEEDED' }, _sum: { amount: true } }),
  ]);
  let ticketSales = 0;
  let serviceFees = 0;
  let tax = 0;
  for (const o of orders) {
    ticketSales += Number(o.subtotalAmount ?? o.totalAmount) - Number(o.discountAmount || 0) - Number(o.groupDiscountAmount || 0);
    serviceFees += Number(o.serviceFeeAmount || 0);
    tax += Number(o.taxAmount || 0);
  }
  const refunded = Number(refunds._sum.amount || 0);
  const platformFee = money((ticketSales * Number(await getSetting('platformFeePercent'))) / 100);
  return {
    orders: orders.length,
    grossSales: money(ticketSales),
    serviceFees: money(serviceFees),
    taxCollected: money(tax),
    refunds: money(refunded),
    platformFee,
    netAmount: money(Math.max(0, ticketSales + serviceFees + tax - refunded - platformFee)),
  };
}

const reserveOf = (net, percent) => money((Number(net) * percent) / 100);

const destinationOf = (f) => (f ? (f.payoutMethod === 'BANK_TRANSFER' ? `${f.bankName || 'Bank'} ${masked(f.ibanLast4)}` : `${f.payoutMethod === 'JAZZCASH' ? 'JazzCash' : 'EasyPaisa'} ${masked(f.walletLast4)}`) : null);

async function tellOwners(companyId, { title, message }) {
  const owners = await prisma.organizationMember.findMany({ where: { companyId, status: 'ACTIVE', role: { in: ['OWNER', 'FINANCE_MANAGER'] } }, select: { userId: true } });
  if (owners.length) await prisma.notification.createMany({ data: owners.map((o) => ({ userId: o.userId, type: 'ORG_PAYOUT', title, message, link: '/profile?tab=earnings' })) });
}

/** Earlier events' refunds beyond their reserve that this payout (worth `room`) can absorb. */
async function carriesFor(db, payout, room) {
  const mine = await db.payoutReserve.findMany({ where: { carriedToPayoutId: payout.id }, select: { id: true, carriedOver: true } });
  let adjustment = -mine.reduce((n, r) => n + Number(r.carriedOver), 0);
  let left = room + adjustment;
  const fresh = [];
  const open = await db.payoutReserve.findMany({ where: { companyId: payout.companyId, carriedToPayoutId: null, carriedOver: { gt: 0 } }, orderBy: { createdAt: 'asc' } });
  for (const r of open) {
    const c = Number(r.carriedOver);
    if (c > left) continue; // waits for a bigger payout
    adjustment -= c;
    left -= c;
    fresh.push(r.id);
  }
  return { adjustment: money(adjustment), fresh };
}

/** The hourly job: create payouts for ended events, release holds, make due payouts ready, and run the reserves. */
export async function runPayouts(now = new Date(), { companyId } = {}) {
  const only = companyId ? { companyId } : {};
  const policy = await reservePolicy();
  let created = 0;
  let due = 0;
  // 1. Events that ended and have sales but no payout yet
  const ended = await prisma.event.findMany({
    where: { ...only, OR: [{ endsAt: { lt: now } }, { endsAt: null, date: { lt: new Date(now.getTime() - DAY) } }], orders: { some: { status: { in: ['SUCCESSFUL', 'PARTIALLY_REFUNDED', 'REFUNDED'] } } } },
    select: { id: true, name: true, companyId: true, endsAt: true, startsAt: true, date: true },
    take: 200,
  });
  const existing = new Set((await prisma.payout.findMany({ where: { eventId: { in: ended.map((e) => e.id) } }, select: { eventId: true } })).map((p) => p.eventId));
  for (const e of ended.filter((x) => !existing.has(x.id))) {
    const fin = await prisma.companyFinancialProfile.findUnique({ where: { companyId: e.companyId } });
    const { orders: _orders, ...sums } = await computeEvent(e.id);
    if (!sums.netAmount) continue; // nothing owed (e.g. a cancelled event refunded in full)
    const verified = fin?.status === 'VERIFIED';
    const reserveAmount = reserveOf(sums.netAmount, policy.percent);
    try {
      await prisma.payout.create({
        data: {
          companyId: e.companyId,
          eventId: e.id,
          periodEnd: now,
          ...sums,
          reserveAmount,
          status: verified ? 'SCHEDULED' : 'ON_HOLD',
          holdReason: verified ? null : NOT_VERIFIED,
          payoutMethod: fin?.payoutMethod || null,
          destination: destinationOf(fin),
          scheduledFor: dueDate(eventEnd(e), fin?.payoutSchedule, policy.delayDays),
        },
      });
      created++;
      const sendNow = money(sums.netAmount - reserveAmount);
      const held = reserveAmount ? ` PKR ${reserveAmount.toLocaleString()} (${policy.percent}%) is held for later refunds and paid after ${policy.days} days.` : '';
      await tellOwners(e.companyId, { title: `Payout for ${e.name}`, message: verified ? `PKR ${sendNow.toLocaleString()} is scheduled for ${dueDate(eventEnd(e), fin?.payoutSchedule, policy.delayDays).toDateString()}.${held}` : `PKR ${sendNow.toLocaleString()} is on hold until TicketLedger verifies your payout details (Organization → Payout details).${held}` });
    } catch (err) {
      if (err.code !== 'P2002') throw err; // created by a parallel run
    }
  }
  // 2. Holds waiting only for verification
  const held = await prisma.payout.findMany({ where: { ...only, status: 'ON_HOLD', holdReason: NOT_VERIFIED }, select: { id: true, companyId: true } });
  for (const h of held) {
    const fin = await prisma.companyFinancialProfile.findUnique({ where: { companyId: h.companyId } });
    if (fin?.status === 'VERIFIED') await prisma.payout.update({ where: { id: h.id }, data: { status: 'SCHEDULED', holdReason: null, payoutMethod: fin.payoutMethod, destination: destinationOf(fin) } });
  }
  // 3. Due payouts: recalculate (late refunds, reserve, carried refunds), then ready for the finance team to pay
  const ready = await prisma.payout.findMany({ where: { ...only, status: 'SCHEDULED', scheduledFor: { lte: now } } });
  for (const p of ready) {
    const fin = await prisma.companyFinancialProfile.findUnique({ where: { companyId: p.companyId } });
    if (fin?.status !== 'VERIFIED') {
      await prisma.payout.update({ where: { id: p.id }, data: { status: 'ON_HOLD', holdReason: NOT_VERIFIED } });
      continue;
    }
    if (changeHoldUntil(fin, policy.changeHoldHours, now)) continue; // payout details changed recently: wait
    const { orders: _o, ...amounts } = await computeEvent(p.eventId);
    const reserveAmount = reserveOf(amounts.netAmount, policy.percent);
    await prisma.$transaction(async (tx) => {
      const { adjustment, fresh } = await carriesFor(tx, p, amounts.netAmount - reserveAmount);
      if (fresh.length) await tx.payoutReserve.updateMany({ where: { id: { in: fresh } }, data: { carriedToPayoutId: p.id } });
      await tx.payout.update({ where: { id: p.id }, data: { ...amounts, reserveAmount, adjustment, periodEnd: now, status: 'PROCESSING', payoutMethod: fin.payoutMethod, destination: destinationOf(fin) } });
    });
    due++;
  }
  if (due) await notifyAdmins({ type: 'ADMIN_PAYOUT_DUE', title: `${due} payout${due === 1 ? '' : 's'} ready to pay`, message: 'Make the transfers, then mark them paid with the bank or wallet reference and the amount sent (Admin → Payouts).', link: '/admin/payouts' });
  const reserves = await runReserves(now, { companyId, policy });
  return { created, due, reservesDue: reserves.due };
}

/**
 * Reserves: take refunds made after the payout from them (anything beyond is carried to the next payout), and on
 * their payout day release what is left for the finance team to send.
 */
export async function runReserves(now = new Date(), { companyId, policy } = {}) {
  const only = companyId ? { companyId } : {};
  const pol = policy || (await reservePolicy());
  const live = await prisma.payoutReserve.findMany({
    where: { ...only, OR: [{ status: { in: ['HELD', 'DUE', 'ON_HOLD'] } }, { status: { in: ['PAID', 'USED_UP'] }, carriedToPayoutId: null, createdAt: { gte: new Date(now.getTime() - 180 * DAY) } }] },
  });
  let due = 0;
  const released = [];
  for (const r of live) {
    const { netAmount } = await computeEvent(r.eventId);
    const shortfall = money(Math.max(0, Number(r.netAtPayout) - netAmount));
    const open = ['HELD', 'DUE', 'ON_HOLD'].includes(r.status);
    const deducted = open ? money(Math.min(Number(r.amount), shortfall)) : Number(r.deducted);
    const carriedOver = r.carriedToPayoutId ? Number(r.carriedOver) : money(Math.max(0, shortfall - deducted));
    const data = {};
    if (deducted !== Number(r.deducted)) data.deducted = deducted;
    if (carriedOver !== Number(r.carriedOver)) data.carriedOver = carriedOver;
    const left = money(Number(r.amount) - deducted);
    if (open && left <= 0) data.status = 'USED_UP';
    else if (r.status === 'HELD' && r.payableOn <= now) {
      const fin = await prisma.companyFinancialProfile.findUnique({ where: { companyId: r.companyId } });
      if (fin?.status !== 'VERIFIED') Object.assign(data, { status: 'ON_HOLD', holdReason: NOT_VERIFIED });
      else if (!changeHoldUntil(fin, pol.changeHoldHours, now)) {
        data.status = 'DUE';
        due++;
        released.push({ r, left });
      }
    } else if (r.status === 'ON_HOLD' && r.holdReason === NOT_VERIFIED) {
      const fin = await prisma.companyFinancialProfile.findUnique({ where: { companyId: r.companyId }, select: { status: true } });
      if (fin?.status === 'VERIFIED') Object.assign(data, { status: 'HELD', holdReason: null });
    }
    if (Object.keys(data).length) await prisma.payoutReserve.update({ where: { id: r.id }, data });
  }
  for (const { r, left } of released) {
    const event = await prisma.event.findUnique({ where: { id: r.eventId }, select: { name: true } });
    await tellOwners(r.companyId, { title: `Reserve released: ${event?.name}`, message: `PKR ${left.toLocaleString()} held back from this event's payout is being sent to you.` });
  }
  if (due) await notifyAdmins({ type: 'ADMIN_PAYOUT_DUE', title: `${due} reserve${due === 1 ? '' : 's'} to release`, message: 'Send what is left of each reserve, then mark it paid (Admin → Payouts → Reserves).', link: '/admin/payouts?view=reserves' });
  return { due };
}

const n = (v) => (v == null ? null : Number(v));
const PAYOUT_VIEW = (p, events = {}, companies = {}) => ({
  ...p,
  grossSales: Number(p.grossSales),
  refunds: Number(p.refunds),
  platformFee: Number(p.platformFee),
  serviceFees: Number(p.serviceFees),
  taxCollected: Number(p.taxCollected),
  netAmount: Number(p.netAmount),
  reserveAmount: Number(p.reserveAmount || 0),
  adjustment: Number(p.adjustment || 0),
  paidAmount: n(p.paidAmount),
  toSend: toSend(p),
  proofUrl: undefined,
  hasProof: Boolean(p.proofUrl),
  event: events[p.eventId] || null,
  company: companies[p.companyId] || undefined,
});

const RESERVE_VIEW = (r, events = {}, companies = {}) => ({
  ...r,
  amount: Number(r.amount),
  netAtPayout: Number(r.netAtPayout),
  deducted: Number(r.deducted),
  carriedOver: Number(r.carriedOver),
  paidAmount: n(r.paidAmount),
  left: money(Number(r.amount) - Number(r.deducted)),
  proofUrl: undefined,
  hasProof: Boolean(r.proofUrl),
  event: events[r.eventId] || null,
  company: companies[r.companyId] || undefined,
});

async function names(rows, { companies = false } = {}) {
  const ev = await prisma.event.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.eventId))] } }, select: { id: true, name: true, date: true, endsAt: true } });
  const co = companies ? await prisma.company.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.companyId))] } }, select: { id: true, companyName: true } }) : [];
  return [Object.fromEntries(ev.map((e) => [e.id, e])), Object.fromEntries(co.map((c) => [c.id, c]))];
}
async function withNames(rows, opts) {
  const [ev, co] = await names(rows, opts);
  return rows.map((r) => PAYOUT_VIEW(r, ev, co));
}
async function reservesWithNames(rows, opts) {
  const [ev, co] = await names(rows, opts);
  return rows.map((r) => RESERVE_VIEW(r, ev, co));
}

const sum = (rows, f) => money(rows.reduce((t, r) => t + f(r), 0));

/** The organization's payouts, reserves, and what is still to come for events that haven't ended. */
export async function orgPayouts(ctx) {
  const rows = await prisma.payout.findMany({ where: { companyId: ctx.companyId }, orderBy: { scheduledFor: 'desc' }, take: 200 });
  const upcomingEvents = await prisma.event.findMany({ where: { companyId: ctx.companyId, OR: [{ endsAt: { gte: new Date() } }, { endsAt: null, date: { gte: new Date() } }], orders: { some: { status: { in: ['SUCCESSFUL', 'PARTIALLY_REFUNDED'] } } } }, select: { id: true, name: true, date: true, endsAt: true, startsAt: true }, orderBy: { date: 'asc' }, take: 50 });
  const fin = await prisma.companyFinancialProfile.findUnique({ where: { companyId: ctx.companyId }, select: { payoutSchedule: true, status: true, destinationChangedAt: true } });
  const policy = await reservePolicy();
  const upcoming = [];
  for (const e of upcomingEvents) upcoming.push({ event: { id: e.id, name: e.name, date: e.date }, estimate: await computeEvent(e.id), expectedOn: dueDate(eventEnd(e), fin?.payoutSchedule, policy.delayDays) });
  const payouts = await withNames(rows);
  const reserves = await reservesWithNames(await prisma.payoutReserve.findMany({ where: { companyId: ctx.companyId }, orderBy: { payableOn: 'asc' }, take: 200 }));
  const openReserves = reserves.filter((r) => ['HELD', 'DUE', 'ON_HOLD'].includes(r.status));
  return {
    payouts,
    reserves,
    upcoming,
    totals: {
      paid: money(sum(payouts.filter((p) => p.status === 'PAID'), (p) => p.paidAmount ?? p.toSend) + sum(reserves.filter((r) => r.status === 'PAID'), (r) => r.paidAmount ?? r.left)),
      onTheWay: sum(payouts.filter((p) => ['SCHEDULED', 'PROCESSING'].includes(p.status)), (p) => p.toSend),
      onHold: sum(payouts.filter((p) => p.status === 'ON_HOLD'), (p) => p.toSend),
      held: sum(openReserves, (r) => r.left),
      nextRelease: openReserves[0] ? { on: openReserves[0].payableOn, amount: openReserves[0].left } : null,
    },
    financeStatus: fin?.status || 'UNVERIFIED',
    payoutSchedule: fin?.payoutSchedule || 'AFTER_EVENT',
    changeHoldUntil: changeHoldUntil(fin, policy.changeHoldHours),
    platformFeeRate: Number(await getSetting('platformFeePercent')) / 100,
    reserve: policy,
  };
}

/**
 * Every money movement of the organization, newest first: payouts sent or coming, reserves held, refunds taken from
 * them, reserves released. For the Earnings tab of the profile.
 */
export async function orgEarnings(ctx) {
  const data = await orgPayouts(ctx);
  const entries = [];
  for (const p of data.payouts) {
    if (p.status === 'PAID') entries.push({ id: `p-${p.id}`, kind: 'PAYOUT_SENT', payoutId: p.id, event: p.event, amount: p.paidAmount ?? p.toSend, at: p.paidAt, destination: p.destination, reference: p.reference, status: p.status });
    else if (p.status !== 'CANCELLED') entries.push({ id: `p-${p.id}`, kind: 'PAYOUT_COMING', payoutId: p.id, event: p.event, amount: p.toSend, at: p.scheduledFor, destination: p.destination, status: p.status, holdReason: p.holdReason || p.failureReason || null });
  }
  const byPayout = Object.fromEntries(data.payouts.map((p) => [p.id, p]));
  for (const r of data.reserves) {
    const paidAt = byPayout[r.payoutId]?.paidAt || r.createdAt;
    if (r.amount > 0) entries.push({ id: `r-${r.id}`, kind: 'RESERVE_HELD', payoutId: r.payoutId, event: r.event, amount: r.amount, at: paidAt, releaseOn: r.releaseOn, payableOn: r.payableOn, status: r.status });
    if (r.deducted > 0) entries.push({ id: `d-${r.id}`, kind: 'RESERVE_REFUNDS', payoutId: r.payoutId, event: r.event, amount: -r.deducted, at: r.updatedAt, status: r.status });
    if (r.status === 'PAID') entries.push({ id: `x-${r.id}`, kind: 'RESERVE_RELEASED', payoutId: r.payoutId, event: r.event, amount: r.paidAmount ?? r.left, at: r.paidAt, reference: r.reference, status: r.status });
  }
  entries.sort((a, b) => new Date(b.at) - new Date(a.at));
  return { ...data, entries };
}

const TIMELINE = {
  PAYOUT_PAID: 'Paid by TicketLedger finance',
  PAYOUT_FAILED: 'Transfer failed',
  PAYOUT_HOLD: 'Put on hold by TicketLedger',
  PAYOUT_RELEASE: 'Hold released',
  PAYOUT_RETRY: 'Ready to pay again',
  RESERVE_PAID: 'Reserve paid',
  RESERVE_HOLD: 'Reserve put on hold',
  RESERVE_RELEASE: 'Reserve hold released',
};

/** Everything about one payout: the event, the calculation, the transfer, the reserve and what happened when. */
export async function payoutDetails(payoutId, { companyId = null } = {}) {
  const p = await prisma.payout.findUnique({ where: { id: payoutId } });
  if (!p || (companyId && p.companyId !== companyId)) throw new AccessError(404, 'Payout not found.');
  const [event, company, reserve, tickets, audits, carriedFrom] = await Promise.all([
    prisma.event.findUnique({ where: { id: p.eventId }, select: { id: true, name: true, date: true, startsAt: true, endsAt: true, venue: true, city: true } }),
    prisma.company.findUnique({ where: { id: p.companyId }, select: { companyName: true } }),
    prisma.payoutReserve.findUnique({ where: { payoutId: p.id } }),
    prisma.ticket.count({ where: { order: { eventId: p.eventId, status: { in: ['SUCCESSFUL', 'PARTIALLY_REFUNDED'] } } } }),
    prisma.auditLog.findMany({ where: { targetId: p.id, targetType: { in: ['Payout'] } }, orderBy: { createdAt: 'asc' }, select: { action: true, createdAt: true, details: true } }),
    prisma.payoutReserve.findMany({ where: { carriedToPayoutId: p.id }, select: { eventId: true, carriedOver: true } }),
  ]);
  const reserveAudits = reserve ? await prisma.auditLog.findMany({ where: { targetId: reserve.id, targetType: 'PayoutReserve' }, orderBy: { createdAt: 'asc' }, select: { action: true, createdAt: true, details: true } }) : [];
  const carriedEvents = carriedFrom.length ? await prisma.event.findMany({ where: { id: { in: carriedFrom.map((c) => c.eventId) } }, select: { id: true, name: true } }) : [];
  const view = PAYOUT_VIEW(p);
  const feePct = view.grossSales ? Math.round((view.platformFee / view.grossSales) * 1000) / 10 : 0;
  const reservePct = view.netAmount ? Math.round((view.reserveAmount / view.netAmount) * 1000) / 10 : 0;
  const paid = p.status === 'PAID';
  const lines = [
    { label: 'Ticket sales (after discounts)', amount: view.grossSales },
    { label: 'Service fees collected', amount: view.serviceFees },
    { label: 'Tax collected', amount: view.taxCollected },
    { label: 'Refunds paid to customers', amount: -view.refunds },
    { label: `TicketLedger platform fee (${feePct}% of ticket sales)`, amount: -view.platformFee },
    { label: 'Earned from this event', amount: view.netAmount, total: true },
    { label: `Held by TicketLedger (${reservePct}% reserve, paid later)`, amount: -view.reserveAmount },
    ...carriedFrom.map((c) => ({ label: `Refunds after the payout of ${carriedEvents.find((e) => e.id === c.eventId)?.name || 'an earlier event'}, beyond its reserve`, amount: -Number(c.carriedOver) })),
    { label: paid ? 'Sent to you' : 'To be sent', amount: paid ? (view.paidAmount ?? view.toSend) : view.toSend, total: true },
  ].filter((l) => l.total || l.amount !== 0 || l.label.startsWith('Ticket sales'));
  const timeline = [
    { at: eventEnd(event || {}), label: 'Event ended' },
    { at: p.createdAt, label: 'Payout calculated' },
    ...audits.filter((a) => TIMELINE[a.action]).map((a) => ({ at: a.createdAt, label: TIMELINE[a.action], note: a.details?.reference ? `Reference ${a.details.reference}` : a.details?.reason || null })),
    ...(reserve ? [{ at: reserve.createdAt, label: `Reserve held until ${new Date(reserve.payableOn).toDateString()}` }] : []),
    ...reserveAudits.filter((a) => TIMELINE[a.action]).map((a) => ({ at: a.createdAt, label: TIMELINE[a.action], note: a.details?.reference ? `Reference ${a.details.reference}` : a.details?.reason || null })),
  ].filter((t) => t.at).sort((a, b) => new Date(a.at) - new Date(b.at));
  return {
    payout: view,
    company,
    event,
    sales: { ticketsSold: tickets },
    lines,
    transfer: {
      status: p.status,
      method: p.payoutMethod,
      destination: p.destination,
      reference: p.reference,
      paidAt: p.paidAt,
      paidAmount: view.paidAmount,
      dueOn: p.scheduledFor,
      by: paid ? 'TicketLedger finance' : null,
      proofUrl: p.proofUrl ? await presentStored(p.proofUrl) : null,
      holdReason: p.holdReason,
      failureReason: p.failureReason,
    },
    reserve: reserve ? { ...RESERVE_VIEW(reserve), proofUrl: reserve.proofUrl ? await presentStored(reserve.proofUrl) : null } : null,
    timeline,
  };
}

const pkrText = (v) => `PKR ${Number(v || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const dayText = (d) => (d ? new Date(d).toLocaleDateString('en-PK', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Karachi' }) : '—');

/** The payout as a one-page PDF receipt (drawn from the stored figures). Resolves to a Buffer. */
export async function payoutReceipt(payoutId, { companyId = null } = {}) {
  const d = await payoutDetails(payoutId, { companyId });
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `Payout receipt – ${d.event?.name || ''}` } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const W = doc.page.width;
  const M = 48;
  doc.rect(0, 0, W, doc.page.height).fill(C.paper);
  drawMark(doc, M, 44, 30);
  doc.font('Helvetica-Bold').fontSize(16).fillColor(C.ink).text('TicketLedger', M + 46, 50, { lineBreak: false });
  doc.font('Helvetica').fontSize(9).fillColor(C.muted).text('Organizer payout', M + 46, 70, { lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(22).fillColor(C.ink).text(d.transfer.status === 'PAID' ? 'Payout receipt' : 'Payout statement', W - M - 260, 44, { width: 260, align: 'right' });
  doc.font('Helvetica').fontSize(9).fillColor(C.muted).text(`No. ${d.payout.id.slice(0, 8).toUpperCase()}`, W - M - 260, 72, { width: 260, align: 'right' });

  let y = 120;
  const row = (label, value, { bold = false, size = 10 } = {}) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(C.ink).text(label, M, y, { width: W - 2 * M - 160 });
    doc.text(value, W - M - 160, y, { width: 160, align: 'right' });
    y += size + 10;
  };
  const head = (t) => {
    y += 8;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(C.muted).text(t.toUpperCase(), M, y, { characterSpacing: 1 });
    y += 16;
  };
  head('Paid to');
  row('Organization', d.company?.companyName || '—');
  row('Account', d.transfer.destination || '—');
  head('Event');
  row(d.event?.name || '—', dayText(d.event?.date));
  row('Tickets sold', String(d.sales.ticketsSold));
  head('Calculation');
  for (const l of d.lines) row(l.label, `${l.amount < 0 ? '− ' : ''}${pkrText(Math.abs(l.amount))}`, { bold: Boolean(l.total) });
  head('Transfer');
  row('Status', d.transfer.status === 'PAID' ? 'Paid' : d.transfer.status.replace('_', ' ').toLowerCase());
  if (d.transfer.paidAt) row('Paid on', dayText(d.transfer.paidAt));
  else row('Due on', dayText(d.transfer.dueOn));
  if (d.transfer.reference) row('Bank / wallet reference', d.transfer.reference);
  if (d.reserve && d.reserve.amount > 0) {
    head('Reserve');
    row('Held back', pkrText(d.reserve.amount));
    if (d.reserve.deducted) row('Used for refunds after the payout', `− ${pkrText(d.reserve.deducted)}`);
    row(d.reserve.status === 'PAID' ? `Paid on ${dayText(d.reserve.paidAt)}` : `To be paid on ${dayText(d.reserve.payableOn)}`, pkrText(d.reserve.paidAmount ?? d.reserve.left));
  }
  doc.font('Helvetica').fontSize(8).fillColor(C.muted).text('TicketLedger sold these tickets on behalf of the organizer. This receipt is generated from TicketLedger\'s payout record.', M, doc.page.height - 80, { width: W - 2 * M });
  doc.end();
  return done;
}

// ── Admin ──────────────────────────────────────────────────────────────────────────────────────────────

export async function adminPayouts({ status } = {}) {
  const rows = await prisma.payout.findMany({ where: status ? { status } : {}, orderBy: [{ status: 'asc' }, { scheduledFor: 'asc' }], take: 300 });
  const list = await withNames(rows, { companies: true });
  // Payouts need a bank letter for the current account (payoutVerification.bankLetterFor)
  const letter = {};
  for (const id of [...new Set(rows.map((r) => r.companyId))]) letter[id] = Boolean(await bankLetterFor(id));
  return list.map((p) => ({ ...p, hasBankLetter: letter[p.companyId] }));
}

export async function adminReserves({ status } = {}) {
  const rows = await prisma.payoutReserve.findMany({ where: status ? { status } : {}, orderBy: [{ status: 'asc' }, { payableOn: 'asc' }], take: 300 });
  return reservesWithNames(rows, { companies: true });
}

/** Totals for the admin dashboards: reserves held, due to release, and used for refunds. */
export async function reserveTotals() {
  const rows = await prisma.payoutReserve.findMany({ select: { status: true, amount: true, deducted: true, carriedOver: true, carriedToPayoutId: true } });
  const left = (r) => Number(r.amount) - Number(r.deducted);
  return {
    held: sum(rows.filter((r) => ['HELD', 'ON_HOLD'].includes(r.status)), left),
    due: sum(rows.filter((r) => r.status === 'DUE'), left),
    usedForRefunds: sum(rows, (r) => Number(r.deducted)),
    carriedOpen: sum(rows.filter((r) => !r.carriedToPayoutId), (r) => Number(r.carriedOver)),
  };
}

const audit = (db, adminId, p, action, details, targetType = 'Payout') => db.auditLog.create({ data: { userId: adminId, companyId: p.companyId, action, targetType, targetId: p.id, details: { eventId: p.eventId, ...details } } });

/** The amount the admin typed must be exactly what is owed (to the paisa). */
function assertAmount(amount, expected) {
  const typed = Number(amount);
  if (amount === undefined || amount === null || amount === '' || !Number.isFinite(typed)) throw new AccessError(400, `Enter the amount you sent (PKR ${expected.toLocaleString()}).`);
  if (Math.abs(money(typed) - expected) > 0.009) throw new AccessError(400, `The amount sent must be exactly PKR ${expected.toLocaleString()}; you entered PKR ${money(typed).toLocaleString()}. Check the transfer.`);
  return money(typed);
}

/**
 * Admin decisions: PAID (reference and the exact amount sent; proofUrl = an uploaded transfer screenshot),
 * FAILED (reason), HOLD (reason), RELEASE a hold, RETRY a failed one.
 */
export async function decide(admin, payoutId, { action, reference, reason, amount, proofUrl = null }) {
  const p = await prisma.payout.findUnique({ where: { id: payoutId } });
  if (!p) throw new AccessError(404, 'Payout not found.');
  const event = await prisma.event.findUnique({ where: { id: p.eventId }, select: { name: true, endsAt: true, startsAt: true, date: true } });
  const sendAmount = toSend(p);
  let data;
  let note;
  let reserveData = null;
  if (action === 'PAID') {
    if (!['PROCESSING', 'SCHEDULED', 'FAILED'].includes(p.status)) throw new AccessError(409, `A ${p.status.toLowerCase()} payout can't be marked paid.`);
    if (!reference) throw new AccessError(400, 'Enter the bank or wallet transfer reference.');
    const fin = await prisma.companyFinancialProfile.findUnique({ where: { companyId: p.companyId }, select: { status: true, payoutSchedule: true, destinationChangedAt: true } });
    if (fin?.status !== 'VERIFIED') throw new AccessError(409, "The organization's payout details aren't verified.");
    const policy = await reservePolicy();
    const wait = changeHoldUntil(fin, policy.changeHoldHours);
    if (wait) throw new AccessError(409, `The payout details changed recently. Payouts can be sent after ${wait.toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}.`);
    await assertBankLetter(p.companyId, fin);
    const paidAmount = assertAmount(amount, sendAmount);
    data = { status: 'PAID', reference, paidAmount, proofUrl, paidAt: new Date(), processedById: admin.id, failureReason: null };
    const releaseOn = new Date(eventEnd(event).getTime() + policy.days * DAY);
    const reserveAmount = Number(p.reserveAmount || 0);
    reserveData = { companyId: p.companyId, eventId: p.eventId, payoutId: p.id, amount: reserveAmount, netAtPayout: p.netAmount, status: reserveAmount > 0 ? 'HELD' : 'USED_UP', releaseOn, payableOn: payDay(releaseOn, fin.payoutSchedule) };
    const held = reserveAmount > 0 ? ` PKR ${reserveAmount.toLocaleString()} is held as a reserve until ${reserveData.payableOn.toDateString()}.` : '';
    note = { title: `Payout sent: ${event?.name}`, message: `PKR ${paidAmount.toLocaleString()} was paid to ${p.destination || 'your account'} (reference ${reference}).${held} Full details: Profile → Earnings.` };
  } else if (action === 'FAILED') {
    if (p.status !== 'PROCESSING') throw new AccessError(409, 'Only a payout being processed can fail.');
    if (!reason) throw new AccessError(400, 'Say why the transfer failed.');
    data = { status: 'FAILED', failureReason: reason, processedById: admin.id };
    note = { title: `Payout failed: ${event?.name}`, message: `The transfer of PKR ${sendAmount.toLocaleString()} failed: ${reason}. Check your payout details.` };
  } else if (action === 'HOLD') {
    if (!['SCHEDULED', 'PROCESSING', 'FAILED'].includes(p.status)) throw new AccessError(409, 'This payout cannot be put on hold.');
    if (!reason) throw new AccessError(400, 'Say why the payout is held.');
    data = { status: 'ON_HOLD', holdReason: reason };
    note = { title: `Payout on hold: ${event?.name}`, message: `TicketLedger put this payout on hold: ${reason}` };
  } else if (action === 'RELEASE') {
    if (p.status !== 'ON_HOLD') throw new AccessError(409, 'This payout is not on hold.');
    data = { status: 'SCHEDULED', holdReason: null };
  } else if (action === 'RETRY') {
    if (p.status !== 'FAILED') throw new AccessError(409, 'Only a failed payout can be tried again.');
    data = { status: 'PROCESSING', failureReason: null };
  } else throw new AccessError(400, 'Unknown action.');
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.payout.update({ where: { id: p.id }, data });
    if (reserveData) await tx.payoutReserve.upsert({ where: { payoutId: p.id }, update: {}, create: reserveData });
    await audit(tx, admin.id, p, `PAYOUT_${action}`, { reference: reference || null, reason: reason || null, netAmount: Number(p.netAmount), paidAmount: data.paidAmount ?? null, proof: Boolean(proofUrl) });
    if (action === 'HOLD') await recordAdminAction(tx, { admin, action: 'PAYOUT_HOLD', targetType: 'Payout', targetId: p.id, summary: `Held the payout for ${event?.name}: ${reason}`, before: { status: p.status, holdReason: p.holdReason }, after: { status: 'ON_HOLD' } });
    else await recordAdminAction(tx, { admin, action: `PAYOUT_${action}`, targetType: 'Payout', targetId: p.id, summary: `Payout for ${event?.name}: ${action.toLowerCase()}${reference ? ` (ref ${reference}, PKR ${data.paidAmount})` : ''}`, before: { status: p.status }, after: { status: data.status }, reversible: false });
    return u;
  });
  if (note) await tellOwners(p.companyId, note);
  return (await withNames([updated], { companies: true }))[0];
}

/** Admin decisions on a released reserve: PAID (reference + exact amount, optional proof), HOLD (reason), RELEASE. */
export async function decideReserve(admin, reserveId, { action, reference, reason, amount, proofUrl = null }) {
  const r = await prisma.payoutReserve.findUnique({ where: { id: reserveId } });
  if (!r) throw new AccessError(404, 'Reserve not found.');
  const event = await prisma.event.findUnique({ where: { id: r.eventId }, select: { name: true } });
  const left = money(Number(r.amount) - Number(r.deducted));
  let data;
  let note = null;
  if (action === 'PAID') {
    if (r.status !== 'DUE') throw new AccessError(409, r.status === 'HELD' ? `This reserve is held until ${r.payableOn.toDateString()}.` : `A ${r.status.toLowerCase().replace('_', ' ')} reserve can't be marked paid.`);
    if (!reference) throw new AccessError(400, 'Enter the bank or wallet transfer reference.');
    const fin = await prisma.companyFinancialProfile.findUnique({ where: { companyId: r.companyId }, select: { status: true, destinationChangedAt: true, payoutMethod: true, bankName: true, ibanLast4: true, walletLast4: true } });
    if (fin?.status !== 'VERIFIED') throw new AccessError(409, "The organization's payout details aren't verified.");
    const wait = changeHoldUntil(fin, (await reservePolicy()).changeHoldHours);
    if (wait) throw new AccessError(409, `The payout details changed recently. Payouts can be sent after ${wait.toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}.`);
    await assertBankLetter(r.companyId, fin);
    const paidAmount = assertAmount(amount, left);
    data = { status: 'PAID', reference, paidAmount, proofUrl, paidAt: new Date(), processedById: admin.id };
    note = { title: `Reserve paid: ${event?.name}`, message: `PKR ${paidAmount.toLocaleString()} held back from this event's payout was paid to ${destinationOf(fin)} (reference ${reference}).` };
  } else if (action === 'HOLD') {
    if (!['HELD', 'DUE'].includes(r.status)) throw new AccessError(409, 'This reserve cannot be put on hold.');
    if (!reason) throw new AccessError(400, 'Say why the reserve is held.');
    data = { status: 'ON_HOLD', holdReason: reason };
    note = { title: `Reserve on hold: ${event?.name}`, message: `TicketLedger put the reserve of PKR ${left.toLocaleString()} on hold: ${reason}` };
  } else if (action === 'RELEASE') {
    if (r.status !== 'ON_HOLD') throw new AccessError(409, 'This reserve is not on hold.');
    data = { status: r.payableOn <= new Date() ? 'DUE' : 'HELD', holdReason: null };
  } else throw new AccessError(400, 'Unknown action.');
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.payoutReserve.update({ where: { id: r.id }, data });
    await audit(tx, admin.id, r, `RESERVE_${action}`, { reference: reference || null, reason: reason || null, paidAmount: data.paidAmount ?? null, proof: Boolean(proofUrl) }, 'PayoutReserve');
    await recordAdminAction(tx, { admin, action: `RESERVE_${action}`, targetType: 'PayoutReserve', targetId: r.id, summary: `Reserve for ${event?.name}: ${action.toLowerCase()}${reference ? ` (ref ${reference})` : ''}${reason ? `: ${reason}` : ''}`, before: { status: r.status }, after: { status: data.status }, reversible: false });
    return u;
  });
  if (note) await tellOwners(r.companyId, note);
  return (await reservesWithNames([updated], { companies: true }))[0];
}
