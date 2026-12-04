/**
 * Payment recovery: a payment the provider CAPTURED is never silently abandoned.
 *
 *   checkBeforeExpiry   (fix 2) before the hold expiry fails a PENDING order that has a real provider payment
 *                       (Stripe PaymentIntent / Safepay tracker), ask the provider. Paid -> confirm it through the
 *                       normal server-side verification (the order still owns its seats, so nothing is bypassed);
 *                       processing or provider unreachable -> keep it PENDING and ask again later (at most
 *                       MAX_KEEP_MS after the hold ended); not paid -> expire as before.
 *   reconcilePayments   (fix 3) job: PENDING orders past their hold get the same check (even if nobody opens the
 *                       seat map); FAILED orders of the last RECONCILE_WINDOW_MS with a real payment are checked
 *                       with the provider: paid -> the existing late-payment refund (manual for Safepay: admins are
 *                       notified), recorded once.
 *   flagCapturedUnconfirmed (fix 4) PAYMENT_CAPTURED_UNCONFIRMED audit + one admin alert per order whenever the
 *                       provider says paid but the booking could not be confirmed.
 *   recoverByTracker    (fix 5) a signed Safepay payment.succeeded webhook triggers the same server-side check and
 *                       confirmation (or the refund, when the order already expired).
 *   unresolvedPaidOrders (fix 6) orders that must not get an abandoned-checkout reminder.
 *
 * Nothing here marks an order paid on its own: confirmation always goes through paymentService.verifyPayment
 * (the provider's own record of THIS order's payment, amount and currency) and finalizePaidOrder, which only
 * moves an order that is still PENDING and still holds its seats (its tickets exist).
 * Every dependency is injectable (`deps`) for tests; by default the real ones are loaded lazily (the booking
 * controller imports venueService, which imports this module).
 */
import prisma from '../config/prisma.js';
import paymentService from './paymentService.js';
import { notifyAdmins } from './notificationService.js';
import { recordPaymentEvidence } from './paymentEvidence.js';

export const CAPTURED_UNCONFIRMED = 'PAYMENT_CAPTURED_UNCONFIRMED';
export const RECONCILED = 'PAYMENT_RECONCILED';
export const RECOVERED = 'PAYMENT_RECOVERED';
export const MAX_KEEP_MS = 24 * 3600 * 1000; // keep a possibly-paid order PENDING at most this long after its hold
export const RECONCILE_WINDOW_MS = 48 * 3600 * 1000; // FAILED orders are re-checked this long after they lapsed
export const RECHECK_COOLDOWN_MS = 60 * 1000; // one provider question per order per minute from the expiry path
// verifyPayment codes that mean "the provider has a payment, but it does not match this order"
const MISMATCH_CODES = new Set(['PAYMENT_AMOUNT_MISMATCH', 'PAYMENT_CURRENCY_MISMATCH', 'PAYMENT_OTHER_ORDER', 'PAYMENT_MODE_MISMATCH', 'PAYMENT_ALREADY_USED']);

const lastAsked = new Map();

async function defaultDeps() {
  const bc = await import('../controllers/bookingController.js');
  return {
    db: prisma, payments: paymentService, notify: notifyAdmins, evidence: recordPaymentEvidence,
    finalize: bc.finalizePaidOrder, settleCart: bc.settleCartPayment, refundLate: bc.refundLatePayment,
    details: bc.serverPaymentDetails, include: bc.ORDER_FOR_CONFIRM, now: () => Date.now(),
  };
}
const resolve = async (deps) => (deps?.db ? { now: () => Date.now(), ...deps } : { ...(await defaultDeps()), ...(deps || {}) });

/** The payment that would have paid this order: its own, or its checkout group's. */
function paymentOf(order, group) {
  if (group && order.checkoutGroupId === group.id) return { method: group.paymentMethod, ref: group.paymentRef, group };
  return { method: order.paymentMethod, ref: order.paymentRef, group: null };
}

/** A real provider payment handle (never MOCK or a simulated one). */
export function hasRealPayment(payments, method, ref) {
  return Boolean(ref) && method !== 'MOCK' && payments.isRealPayment({ paymentMethod: method, paymentTxId: ref });
}

/**
 * Records that money was captured but the booking is not confirmed: one audit row per order and reason, and one
 * admin alert per order. Never throws.
 */
export async function flagCapturedUnconfirmed({ orderIds, userId = null, method, ref, amount, reason, via, alert = true }, deps) {
  try {
    const d = await resolve(deps);
    const fresh = [];
    for (const id of orderIds) {
      const seen = await d.db.auditLog.findFirst({ where: { action: CAPTURED_UNCONFIRMED, targetType: 'Order', targetId: id }, select: { id: true } });
      if (seen) continue;
      await d.db.auditLog.create({ data: { userId, action: CAPTURED_UNCONFIRMED, targetType: 'Order', targetId: id, details: { method, ref, amount: Number(amount), reason, via } } });
      fresh.push(id);
    }
    if (fresh.length && alert) {
      await d.notify({
        type: 'ADMIN_PAYMENT_CAPTURED_UNCONFIRMED',
        title: `Payment captured but booking not confirmed (PKR ${Number(amount)})`,
        message: `${method} payment ${ref} was captured but order ${fresh.map((x) => x.slice(0, 8)).join(', ')} could not be confirmed (${reason}; found by ${via}). Check it: it is confirmed automatically if possible, otherwise refunded.`,
      });
    }
    return fresh.length;
  } catch (e) {
    console.error('[payment recovery] flag failed:', e.message);
    return 0;
  }
}

/**
 * Confirms a PENDING order (or its PENDING checkout group) whose payment the provider has, through the normal
 * server-side verification. Returns { status: 'confirmed' | 'not_pending' | 'unverified' | 'no_payment', ... }.
 */
export async function confirmIfPaid(orderId, { via }, deps) {
  const d = await resolve(deps);
  const order = await d.db.order.findUnique({ where: { id: orderId }, include: d.include });
  if (!order || order.status !== 'PENDING') return { status: 'not_pending' };
  if (order.checkoutGroupId) {
    const r = await settleGroupIfPaid(order.checkoutGroupId, { via }, d);
    if (r.status !== 'no_group') return r;
  }
  if (!hasRealPayment(d.payments, order.paymentMethod, order.paymentRef)) return { status: 'no_payment' };
  const v = await d.payments.verifyPayment({ paymentMethod: order.paymentMethod, paymentDetails: d.details(order, {}), expectedAmount: order.totalAmount, orderId: order.id });
  const base = { method: order.paymentMethod, ref: order.paymentRef, amount: order.totalAmount, orderIds: [order.id] };
  if (!v.success) return { status: 'unverified', code: v.code, retryable: Boolean(v.retryable), ...base };
  const used = await d.db.order.findFirst({ where: { paymentTxId: v.transactionId, id: { not: order.id } }, select: { id: true } });
  if (used) return { status: 'unverified', code: 'PAYMENT_ALREADY_USED', retryable: false, ...base };
  const done = await d.finalize(null, order, { transactionId: v.transactionId, userId: order.userId });
  if (!done?.updatedOrder) return { status: 'not_pending' };
  await d.evidence({ orderIds: [order.id], userId: order.userId, paymentMethod: order.paymentMethod, verification: v });
  await d.db.auditLog.create({ data: { userId: order.userId, action: RECOVERED, targetType: 'Order', targetId: order.id, details: { via, ref: order.paymentRef, transactionId: v.transactionId } } });
  return { status: 'confirmed' };
}

/**
 * A PENDING checkout group (cart) whose one payment the provider has: settled as a whole by the booking
 * controller's settleCartPayment (confirms each order that still holds its seats, refunds the part for any order
 * that lapsed). Returns { status: 'confirmed' | 'unverified' | 'no_payment' | 'no_group', ... }.
 */
export async function settleGroupIfPaid(groupId, { via }, deps) {
  const d = await resolve(deps);
  const group = await d.db.checkoutGroup.findUnique({ where: { id: groupId }, include: { orders: { include: d.include } } });
  if (!group || group.status !== 'PENDING' || !group.paymentRef) return { status: 'no_group' };
  if (!hasRealPayment(d.payments, group.paymentMethod, group.paymentRef)) return { status: 'no_payment' };
  const v = await d.payments.verifyPayment({ paymentMethod: group.paymentMethod, paymentDetails: d.details(group, {}), expectedAmount: group.totalAmount, orderId: group.id });
  if (!v.success) return { status: 'unverified', code: v.code, retryable: Boolean(v.retryable), method: group.paymentMethod, ref: group.paymentRef, amount: group.totalAmount, orderIds: group.orders.map((o) => o.id) };
  const r = await d.settleCart(null, group, v, group.userId);
  await d.db.auditLog.create({ data: { userId: group.userId, action: RECOVERED, targetType: 'CheckoutGroup', targetId: group.id, details: { via, ref: group.paymentRef, result: r.body?.message || null } } });
  return { status: 'confirmed', group: true, result: r.body };
}

/**
 * Fix 2: called by expireStaleHolds for each PENDING order it is about to fail. `order` needs its scalar fields
 * and tickets[].seat.lockedUntil. Returns 'expire' | 'keep' | 'confirmed'.
 */
export async function checkBeforeExpiry(order, deps) {
  let d;
  try {
    d = await resolve(deps);
    const group = order.checkoutGroupId ? await d.db.checkoutGroup.findUnique({ where: { id: order.checkoutGroupId }, select: { id: true, status: true, paymentMethod: true, paymentRef: true } }) : null;
    const pay = paymentOf(order, group?.status === 'PENDING' ? group : null);
    if (!hasRealPayment(d.payments, pay.method, pay.ref)) return 'expire';
    const holdEnded = Math.max(0, ...order.tickets.map((t) => new Date(t.seat?.lockedUntil || 0).getTime()));
    const tooLong = d.now() - holdEnded > MAX_KEEP_MS;
    const asked = lastAsked.get(order.id);
    if (asked && d.now() - asked < RECHECK_COOLDOWN_MS) return tooLong ? 'expire' : 'keep';
    lastAsked.set(order.id, d.now());
    const state = await d.payments.paymentStatus({ paymentMethod: pay.method, paymentRef: pay.ref });
    if (state === 'open') return 'expire';
    if (state !== 'succeeded') return tooLong ? 'expire' : 'keep'; // processing, or the provider did not answer
    const r = await confirmIfPaid(order.id, { via: 'hold-expiry' }, d);
    if (r.status === 'confirmed' || r.status === 'not_pending') return 'confirmed';
    if (r.status === 'unverified' && r.retryable && !tooLong) return 'keep';
    // Paid but not confirmable for this order: expire it; reconciliation refunds it, admins are told now
    await flagCapturedUnconfirmed({ orderIds: r.orderIds || [order.id], userId: order.userId, method: pay.method, ref: pay.ref, amount: r.amount ?? order.totalAmount, reason: r.code || r.status, via: 'hold-expiry' }, d);
    return 'expire';
  } catch (e) {
    // Never let a provider problem release a possibly paid order: keep it, unless it has been kept too long
    console.error('[payment recovery] check before expiry failed:', e.message);
    const holdEnded = Math.max(0, ...(order.tickets || []).map((t) => new Date(t.seat?.lockedUntil || 0).getTime()));
    return (d?.now ? d.now() : Date.now()) - holdEnded > MAX_KEEP_MS ? 'expire' : 'keep';
  }
}

/**
 * A FAILED order with a real payment: refund it if the provider has the payment (once), and record the outcome.
 * Returns 'refunded' | 'refund_failed' | 'settled' | 'unpaid' | 'pending' | 'skipped'.
 */
export async function reconcileFailedOrder(order, deps) {
  const d = await resolve(deps);
  const group = order.checkoutGroupId ? await d.db.checkoutGroup.findUnique({ where: { id: order.checkoutGroupId }, select: { id: true, status: true, paymentMethod: true, paymentRef: true, totalAmount: true } }) : null;
  const pay = paymentOf(order, group);
  if (!hasRealPayment(d.payments, pay.method, pay.ref)) return 'skipped';
  const prev = await d.db.auditLog.findFirst({ where: { action: RECONCILED, targetType: 'Order', targetId: order.id }, select: { id: true, details: true } });
  if (prev?.details?.final) return 'skipped';
  // Its cart was paid and settled: a lapsed order's part was refunded there (CART_ORDER_LAPSED)
  if (group && group.status === 'SUCCESSFUL') return 'skipped';
  const record = (details) => (prev
    ? d.db.auditLog.update({ where: { id: prev.id }, data: { details: { ...details, checkedAt: new Date(d.now()).toISOString() } } })
    : d.db.auditLog.create({ data: { userId: order.userId, action: RECONCILED, targetType: 'Order', targetId: order.id, details: { ...details, checkedAt: new Date(d.now()).toISOString() } } }));
  // A cart whose group is still open is settled as a whole (confirm what still holds seats, refund the rest)
  if (group && group.status === 'PENDING') {
    const r = await settleGroupIfPaid(group.id, { via: 'reconciliation' }, d);
    if (r.status === 'confirmed') { await record({ paid: true, final: true, outcome: 'cart settled' }); return 'settled'; }
    if (r.status === 'unverified' && r.retryable) return 'pending';
  }
  const state = await d.payments.paymentStatus({ paymentMethod: pay.method, paymentRef: pay.ref });
  const expired = d.now() - new Date(order.updatedAt).getTime() > RECONCILE_WINDOW_MS;
  if (state === 'open') { await record({ paid: false, final: expired, state }); return 'unpaid'; }
  if (state !== 'succeeded') { await record({ paid: null, final: false, state }); return 'pending'; }
  if (pay.group) {
    // A paid cart whose checkout already ended: not refundable per order automatically; admins handle it
    await flagCapturedUnconfirmed({ orderIds: [order.id], userId: order.userId, method: pay.method, ref: pay.ref, amount: order.totalAmount, reason: 'cart checkout ended before the payment was confirmed', via: 'reconciliation' }, d);
    await record({ paid: true, final: true, outcome: 'flagged' });
    return 'refund_failed';
  }
  const v = await d.payments.verifyPayment({ paymentMethod: pay.method, paymentDetails: d.details(order, {}), expectedAmount: order.totalAmount, orderId: order.id });
  if (!v.success) {
    if (v.retryable) return 'pending';
    await flagCapturedUnconfirmed({ orderIds: [order.id], userId: order.userId, method: pay.method, ref: pay.ref, amount: order.totalAmount, reason: v.code, via: 'reconciliation' }, d);
    await record({ paid: true, final: true, outcome: 'flagged', code: v.code });
    return 'refund_failed';
  }
  const refund = await d.refundLate(null, order, {}, v); // records LATE_PAYMENT_REFUNDED / _FAILED and alerts admins on failure
  // Audit always; a second alert only when the refund went through (a failed refund already alerted the admins)
  await flagCapturedUnconfirmed({ orderIds: [order.id], userId: order.userId, method: pay.method, ref: pay.ref, amount: order.totalAmount, reason: 'seat hold expired before the payment was confirmed', via: 'reconciliation', alert: Boolean(refund) }, d);
  await record({ paid: true, final: true, outcome: refund ? 'refunded' : 'refund_failed', providerRef: refund?.providerRef || null });
  return refund ? 'refunded' : 'refund_failed';
}

/**
 * Fix 3: the reconciliation job (server.js, every 5 minutes). `expire(eventId)` is venueService.expireStaleHolds,
 * which runs checkBeforeExpiry for each lapsed order. Returns counts.
 */
export async function reconcilePayments({ expire, take = 100 } = {}, deps) {
  const d = await resolve(deps);
  const now = d.now();
  const out = { events: 0, failedChecked: 0, refunded: 0, settled: 0, flagged: 0 };
  // PENDING orders with a payment handle whose hold has lapsed: run the (provider-checked) expiry for their events
  const lapsed = await d.db.order.findMany({
    where: { status: 'PENDING', OR: [{ paymentRef: { not: null } }, { checkoutGroupId: { not: null } }], tickets: { some: { seat: { lockedUntil: { lt: new Date(now) } } } } },
    select: { eventId: true }, distinct: ['eventId'], take,
  });
  for (const { eventId } of lapsed) {
    try { await expire(eventId); out.events += 1; } catch (e) { console.error('[payment recovery] expiry for event failed:', e.message); }
  }
  // FAILED orders that may have been paid after (or while) they lapsed
  const failed = await d.db.order.findMany({
    where: { status: 'FAILED', paymentMethod: { not: 'MOCK' }, updatedAt: { gte: new Date(now - RECONCILE_WINDOW_MS - 3600 * 1000) }, OR: [{ paymentRef: { not: null } }, { checkoutGroupId: { not: null } }] },
    orderBy: { updatedAt: 'asc' }, take,
  });
  for (const o of failed) {
    try {
      const r = await reconcileFailedOrder(o, d);
      if (r !== 'skipped') out.failedChecked += 1;
      if (r === 'refunded') out.refunded += 1;
      if (r === 'settled') out.settled += 1;
      if (r === 'refund_failed') out.flagged += 1;
    } catch (e) {
      console.error('[payment recovery] reconcile failed for an order:', e.message);
    }
  }
  return out;
}

/**
 * Fix 5: after a signature-verified Safepay payment.succeeded, the server checks the tracker itself and confirms
 * the order (or settles its cart); an order that already expired goes through reconciliation (refund).
 */
export async function recoverByTracker(tracker, deps) {
  const d = await resolve(deps);
  const where = { paymentMethod: 'SAFEPAY', OR: [{ paymentRef: tracker }, { paymentTxId: tracker }] };
  const group = await d.db.checkoutGroup.findFirst({ where, select: { id: true, status: true, orders: { select: { id: true, status: true } } } });
  // A group that is no longer open: its orders are reconciled one by one (refund what was paid and not delivered)
  const orders = group ? group.orders : await d.db.order.findMany({ where, select: { id: true, status: true } });
  const results = [];
  if (group && group.status === 'PENDING') {
    const r = await settleGroupIfPaid(group.id, { via: 'safepay.webhook' }, d);
    if (r.status === 'unverified' && !r.retryable) await flagCapturedUnconfirmed({ orderIds: r.orderIds, method: r.method, ref: r.ref, amount: r.amount, reason: r.code, via: 'safepay.webhook' }, d);
    return [r.status];
  }
  for (const o of orders) {
    if (o.status === 'PENDING') {
      const r = await confirmIfPaid(o.id, { via: 'safepay.webhook' }, d);
      if (r.status === 'unverified' && !r.retryable) await flagCapturedUnconfirmed({ orderIds: r.orderIds, method: r.method, ref: r.ref, amount: r.amount, reason: r.code, via: 'safepay.webhook' }, d);
      results.push(r.status);
    } else if (o.status === 'FAILED') {
      const full = await d.db.order.findUnique({ where: { id: o.id } });
      results.push(await reconcileFailedOrder(full, d));
    }
  }
  return results;
}

/**
 * Fix 4: after a failed confirmation, when the failure says the provider HAS a payment that does not match, flag
 * it (only if the provider confirms the payment succeeded). Fire-and-forget from the booking controller.
 */
export async function noteFailedVerification({ record, verification, kind = 'order' }, deps) {
  try {
    if (!MISMATCH_CODES.has(verification?.code)) return false;
    const d = await resolve(deps);
    if (!hasRealPayment(d.payments, record.paymentMethod, record.paymentRef)) return false;
    const state = await d.payments.paymentStatus({ paymentMethod: record.paymentMethod, paymentRef: record.paymentRef });
    if (state !== 'succeeded') return false;
    const orderIds = kind === 'group' ? (record.orders || []).map((o) => o.id) : [record.id];
    await flagCapturedUnconfirmed({ orderIds, userId: record.userId, method: record.paymentMethod, ref: record.paymentRef, amount: record.totalAmount, reason: verification.code, via: 'checkout confirmation' }, d);
    return true;
  } catch (e) {
    console.error('[payment recovery] note failed verification:', e.message);
    return false;
  }
}

/**
 * Fix 6: of these FAILED orders (id, paymentMethod, paymentRef, checkoutGroupId), the ids that must NOT get an
 * abandoned-checkout reminder: money was (or may have been) captured. An order with a real payment handle counts
 * as unpaid only after reconciliation asked the provider and it said "not paid".
 */
export async function unresolvedPaidOrders(orders, deps) {
  const d = await resolve(deps);
  if (!orders.length) return new Set();
  const ids = orders.map((o) => o.id);
  const audits = await d.db.auditLog.findMany({
    where: { targetType: 'Order', targetId: { in: ids }, action: { in: [CAPTURED_UNCONFIRMED, 'LATE_PAYMENT_REFUNDED', 'LATE_PAYMENT_REFUND_FAILED', 'CART_ORDER_LAPSED', 'PAYMENT_SERVER_VERIFIED', RECONCILED] } },
    select: { targetId: true, action: true, details: true },
  });
  const groupIds = [...new Set(orders.map((o) => o.checkoutGroupId).filter(Boolean))];
  const groups = groupIds.length ? new Map((await d.db.checkoutGroup.findMany({ where: { id: { in: groupIds } }, select: { id: true, paymentMethod: true, paymentRef: true } })).map((g) => [g.id, g])) : new Map();
  const exclude = new Set();
  for (const o of orders) {
    const mine = audits.filter((a) => a.targetId === o.id);
    if (mine.some((a) => a.action !== RECONCILED || a.details?.paid === true)) { exclude.add(o.id); continue; }
    const pay = paymentOf(o, groups.get(o.checkoutGroupId) || null);
    if (!hasRealPayment(d.payments, pay.method, pay.ref)) continue;
    const checkedUnpaid = mine.some((a) => a.action === RECONCILED && a.details?.paid === false);
    if (!checkedUnpaid) exclude.add(o.id);
  }
  return exclude;
}
