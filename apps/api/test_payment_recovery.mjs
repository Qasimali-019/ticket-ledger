/**
 * Payment recovery (services/paymentRecoveryService.js): a captured payment is never silently abandoned.
 * Fake database, provider and booking functions (no network, no database).
 *
 *   node --test test_payment_recovery.mjs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';

process.env.NODE_ENV = 'test';
const R = await import('./src/services/paymentRecoveryService.js');

const HOUR = 3600 * 1000;
const NOW = Date.parse('2026-12-04T12:00:00Z');
const uid = () => crypto.randomUUID();
const TRACK = (n = uid()) => `track_${n}`;

/** In-memory world: orders, groups, audit rows; a provider whose answers are set per payment ref. */
function world({ orders = [], groups = [], provider = {} } = {}) {
  const audit = [];
  const calls = { finalize: [], settle: [], refund: [], notify: [], evidence: [], status: [], verify: [] };
  const byId = (list, id) => list.find((x) => x.id === id) || null;
  const matchRef = (x, where) => (where.paymentMethod ? x.paymentMethod === where.paymentMethod : true) && where.OR.some((c) => (c.paymentRef && x.paymentRef === c.paymentRef) || (c.paymentTxId && x.paymentTxId === c.paymentTxId));
  const groupView = (g) => g && { ...g, orders: orders.filter((o) => o.checkoutGroupId === g.id) };
  const db = {
    order: {
      findUnique: async ({ where }) => byId(orders, where.id),
      findFirst: async ({ where }) => orders.find((o) => o.paymentTxId === where.paymentTxId && o.id !== where.id?.not) || null,
      findMany: async ({ where }) => {
        if (where.OR?.[0]?.paymentRef && typeof where.OR[0].paymentRef === 'string') return orders.filter((o) => matchRef(o, where));
        return orders.filter((o) => o.status === where.status && (where.status !== 'FAILED' || o.paymentMethod !== 'MOCK'));
      },
    },
    checkoutGroup: {
      findUnique: async ({ where }) => groupView(byId(groups, where.id)),
      findFirst: async ({ where }) => groupView(groups.find((g) => matchRef(g, where)) || null),
      findMany: async ({ where }) => groups.filter((g) => where.id.in.includes(g.id)),
    },
    auditLog: {
      findFirst: async ({ where }) => audit.find((a) => a.action === where.action && a.targetType === where.targetType && a.targetId === where.targetId) || null,
      findMany: async ({ where }) => audit.filter((a) => a.targetType === where.targetType && where.targetId.in.includes(a.targetId) && where.action.in.includes(a.action)),
      create: async ({ data }) => { const r = { id: audit.length + 1, ...data }; audit.push(r); return r; },
      update: async ({ where, data }) => Object.assign(audit.find((a) => a.id === where.id), data),
    },
  };
  const answer = (ref) => provider[ref] || { status: 'open' };
  const payments = {
    isRealPayment: ({ paymentMethod, paymentTxId }) => paymentMethod !== 'MOCK' && /^(track_|pi_)/.test(paymentTxId || ''),
    paymentStatus: async ({ paymentRef }) => { calls.status.push(paymentRef); const a = answer(paymentRef); if (a.throws) throw new Error('down'); return a.status; },
    verifyPayment: async ({ paymentDetails, expectedAmount, orderId }) => {
      calls.verify.push({ ref: paymentDetails.tracker, expectedAmount: Number(expectedAmount), orderId });
      const a = answer(paymentDetails.tracker);
      return a.verify || (a.status === 'succeeded' ? { success: true, real: true, transactionId: paymentDetails.tracker, livemode: false } : { success: false, code: 'PAYMENT_NOT_COMPLETED' });
    },
  };
  const deps = {
    db, payments, include: {}, now: () => NOW,
    details: (r) => ({ tracker: r.paymentRef }),
    notify: async (n) => { calls.notify.push(n); },
    evidence: async (e) => { calls.evidence.push(e); return 1; },
    finalize: async (req, order, tx) => { calls.finalize.push({ req, orderId: order.id, ...tx }); if (order.status !== 'PENDING') return null; order.status = 'SUCCESSFUL'; order.paymentTxId = tx.transactionId; return { updatedOrder: order }; },
    settleCart: async (req, group, v, userId) => { calls.settle.push({ req, groupId: group.id, v, userId }); group.status = 'SUCCESSFUL'; return { status: 200, body: { message: 'Paid.' } }; },
    refundLate: async (req, order, details, v) => { calls.refund.push({ req, orderId: order.id, v }); return provider[order.paymentRef]?.refundFails ? null : { providerRef: 'rf_1' }; },
  };
  return { deps, audit, calls, orders, groups };
}
const pendingOrder = (over = {}) => ({ id: uid(), userId: 'u1', eventId: 'e1', status: 'PENDING', paymentMethod: 'SAFEPAY', paymentRef: TRACK(), paymentTxId: null, totalAmount: 3000, checkoutGroupId: null, updatedAt: new Date(NOW - HOUR), tickets: [{ seatId: 's1', seat: { lockedUntil: new Date(NOW - 10 * 60 * 1000) } }], ...over });
const flags = (w) => w.audit.filter((a) => a.action === R.CAPTURED_UNCONFIRMED);

// ---------------------------------------------------------------- fix 2: before the hold expiry
test('expiry: an order without a real provider payment expires as before, without asking anyone', async () => {
  for (const o of [pendingOrder({ paymentRef: null }), pendingOrder({ paymentMethod: 'MOCK', paymentRef: 'MOCK_1' })]) {
    const w = world({ orders: [o] });
    assert.equal(await R.checkBeforeExpiry(o, w.deps), 'expire');
    assert.equal(w.calls.status.length, 0);
  }
});

test('expiry: paid at the provider -> confirmed through verification (not expired), evidence + audit recorded', async () => {
  const o = pendingOrder();
  const w = world({ orders: [o], provider: { [o.paymentRef]: { status: 'succeeded' } } });
  assert.equal(await R.checkBeforeExpiry(o, w.deps), 'confirmed');
  assert.equal(o.status, 'SUCCESSFUL');
  assert.deepEqual(w.calls.verify[0], { ref: o.paymentRef, expectedAmount: 3000, orderId: o.id });
  assert.equal(w.calls.finalize[0].req, null);
  assert.equal(w.calls.evidence.length, 1);
  assert.ok(w.audit.some((a) => a.action === R.RECOVERED && a.targetId === o.id && a.details.via === 'hold-expiry'));
});

test('expiry: not paid -> expire; processing or provider down -> keep, but not beyond MAX_KEEP_MS', async () => {
  const open = pendingOrder();
  assert.equal(await R.checkBeforeExpiry(open, world({ orders: [open] }).deps), 'expire');
  for (const answer of [{ status: 'processing' }, { status: 'unknown' }, { throws: true }]) {
    const o = pendingOrder();
    const w = world({ orders: [o], provider: { [o.paymentRef]: answer } });
    assert.equal(await R.checkBeforeExpiry(o, w.deps), 'keep', JSON.stringify(answer));
    const old = pendingOrder({ tickets: [{ seat: { lockedUntil: new Date(NOW - R.MAX_KEEP_MS - HOUR) } }] });
    const w2 = world({ orders: [old], provider: { [old.paymentRef]: answer } });
    assert.equal(await R.checkBeforeExpiry(old, w2.deps), 'expire', 'kept too long, whatever the provider says');
  }
});

test('expiry: paid but not for this order (amount mismatch) -> flagged once with one admin alert, then expired', async () => {
  const o = pendingOrder();
  const w = world({ orders: [o], provider: { [o.paymentRef]: { status: 'succeeded', verify: { success: false, code: 'PAYMENT_AMOUNT_MISMATCH' } } } });
  assert.equal(await R.checkBeforeExpiry(o, w.deps), 'expire');
  assert.equal(o.status, 'PENDING', 'never confirmed');
  assert.equal(flags(w).length, 1);
  assert.equal(flags(w)[0].details.reason, 'PAYMENT_AMOUNT_MISMATCH');
  assert.equal(w.calls.notify.length, 1);
  await R.flagCapturedUnconfirmed({ orderIds: [o.id], method: 'SAFEPAY', ref: o.paymentRef, amount: 3000, reason: 'again', via: 'x' }, w.deps);
  assert.equal(flags(w).length, 1, 'one flag per order');
  assert.equal(w.calls.notify.length, 1, 'one alert per order');
});

test('expiry: paid but the provider check is temporarily failing -> keep', async () => {
  const o = pendingOrder();
  const w = world({ orders: [o], provider: { [o.paymentRef]: { status: 'succeeded', verify: { success: false, code: 'PAYMENT_PROVIDER_ERROR', retryable: true } } } });
  assert.equal(await R.checkBeforeExpiry(o, w.deps), 'keep');
  assert.equal(flags(w).length, 0);
});

test('expiry: the provider is asked at most once a minute per order (seat-map loads stay fast)', async () => {
  const o = pendingOrder();
  const w = world({ orders: [o], provider: { [o.paymentRef]: { status: 'processing' } } });
  assert.equal(await R.checkBeforeExpiry(o, w.deps), 'keep');
  assert.equal(await R.checkBeforeExpiry(o, w.deps), 'keep');
  assert.equal(w.calls.status.length, 1);
});

test('expiry: an order in a paid cart settles the whole cart (confirm held seats, refund lapsed parts)', async () => {
  const g = { id: uid(), userId: 'u1', status: 'PENDING', paymentMethod: 'SAFEPAY', paymentRef: TRACK(), totalAmount: 5000 };
  const a = pendingOrder({ paymentRef: null, checkoutGroupId: g.id });
  const b = pendingOrder({ paymentRef: null, checkoutGroupId: g.id, totalAmount: 2000 });
  const w = world({ orders: [a, b], groups: [g], provider: { [g.paymentRef]: { status: 'succeeded' } } });
  assert.equal(await R.checkBeforeExpiry(a, w.deps), 'confirmed');
  assert.equal(w.calls.settle.length, 1);
  assert.deepEqual([w.calls.settle[0].groupId, w.calls.settle[0].req, w.calls.verify[0].expectedAmount], [g.id, null, 5000]);
  assert.ok(w.audit.some((x) => x.action === R.RECOVERED && x.targetType === 'CheckoutGroup'));
});

// ---------------------------------------------------------------- fix 3: reconciliation of FAILED orders
const failedOrder = (over = {}) => pendingOrder({ status: 'FAILED', tickets: [], ...over });

test('reconcile: a FAILED order paid anyway is refunded once, flagged, and never refunded twice', async () => {
  const o = failedOrder();
  const w = world({ orders: [o], provider: { [o.paymentRef]: { status: 'succeeded' } } });
  assert.equal(await R.reconcileFailedOrder(o, w.deps), 'refunded');
  assert.equal(w.calls.refund.length, 1);
  assert.equal(w.calls.refund[0].req, null);
  assert.equal(flags(w).length, 1);
  assert.equal(w.calls.notify.length, 1, 'refund went through: admins told once');
  assert.equal(w.audit.find((a) => a.action === R.RECONCILED).details.final, true);
  assert.equal(await R.reconcileFailedOrder(o, w.deps), 'skipped');
  assert.equal(w.calls.refund.length, 1, 'no second refund');
});

test('reconcile: a failed (manual) refund is flagged without a duplicate alert (the refund path alerted already)', async () => {
  const o = failedOrder();
  const w = world({ orders: [o], provider: { [o.paymentRef]: { status: 'succeeded', refundFails: true } } });
  assert.equal(await R.reconcileFailedOrder(o, w.deps), 'refund_failed');
  assert.equal(flags(w).length, 1);
  assert.equal(w.calls.notify.length, 0);
});

test('reconcile: not paid -> recorded unpaid and re-checked later; final once outside the window', async () => {
  const o = failedOrder();
  const w = world({ orders: [o] });
  assert.equal(await R.reconcileFailedOrder(o, w.deps), 'unpaid');
  assert.deepEqual([w.audit[0].details.paid, w.audit[0].details.final], [false, false]);
  assert.equal(await R.reconcileFailedOrder(o, w.deps), 'unpaid', 'checked again');
  assert.equal(w.audit.filter((a) => a.action === R.RECONCILED).length, 1, 'one row, updated');
  const old = failedOrder({ updatedAt: new Date(NOW - R.RECONCILE_WINDOW_MS - HOUR) });
  const w2 = world({ orders: [old] });
  await R.reconcileFailedOrder(old, w2.deps);
  assert.equal(w2.audit[0].details.final, true);
  assert.equal(w.calls.refund.length + w2.calls.refund.length, 0);
});

test('reconcile: paid but not matching this order -> flagged for admins, no refund', async () => {
  const o = failedOrder();
  const w = world({ orders: [o], provider: { [o.paymentRef]: { status: 'succeeded', verify: { success: false, code: 'PAYMENT_OTHER_ORDER' } } } });
  assert.equal(await R.reconcileFailedOrder(o, w.deps), 'refund_failed');
  assert.equal(w.calls.refund.length, 0);
  assert.equal(flags(w)[0].details.reason, 'PAYMENT_OTHER_ORDER');
});

test('reconcile: an order of a paid, settled cart is skipped (its part was refunded at settlement)', async () => {
  const g = { id: uid(), status: 'SUCCESSFUL', paymentMethod: 'SAFEPAY', paymentRef: TRACK(), totalAmount: 5000 };
  const o = failedOrder({ paymentRef: null, checkoutGroupId: g.id });
  const w = world({ orders: [o], groups: [g], provider: { [g.paymentRef]: { status: 'succeeded' } } });
  assert.equal(await R.reconcileFailedOrder(o, w.deps), 'skipped');
  assert.equal(w.calls.refund.length, 0);
});

test('reconcile: a lapsed order of a still-open paid cart settles the cart', async () => {
  const g = { id: uid(), userId: 'u1', status: 'PENDING', paymentMethod: 'SAFEPAY', paymentRef: TRACK(), totalAmount: 5000 };
  const o = failedOrder({ paymentRef: null, checkoutGroupId: g.id });
  const w = world({ orders: [o], groups: [g], provider: { [g.paymentRef]: { status: 'succeeded' } } });
  assert.equal(await R.reconcileFailedOrder(o, w.deps), 'settled');
  assert.equal(w.calls.settle.length, 1);
});

test('reconcilePayments job: runs the provider-checked expiry for lapsed events and reconciles failed orders', async () => {
  const p = pendingOrder();
  const f = failedOrder();
  const w = world({ orders: [p, f], provider: { [f.paymentRef]: { status: 'succeeded' } } });
  const expired = [];
  const r = await R.reconcilePayments({ expire: async (eventId) => { expired.push(eventId); } }, w.deps);
  assert.deepEqual(expired, ['e1']);
  assert.deepEqual([r.refunded, r.failedChecked], [1, 1]);
});

// ---------------------------------------------------------------- fix 4: failed confirmation that was paid
test('noteFailedVerification: flags only a provider-confirmed payment that does not match', async () => {
  const o = pendingOrder();
  const w = world({ orders: [o], provider: { [o.paymentRef]: { status: 'succeeded' } } });
  assert.equal(await R.noteFailedVerification({ record: o, verification: { code: 'PAYMENT_AMOUNT_MISMATCH' } }, w.deps), true);
  assert.equal(flags(w).length, 1);
  const w2 = world({ orders: [o], provider: { [o.paymentRef]: { status: 'succeeded' } } });
  assert.equal(await R.noteFailedVerification({ record: o, verification: { code: 'PAYMENT_NOT_COMPLETED' } }, w2.deps), false, 'not a mismatch');
  const w3 = world({ orders: [o] });
  assert.equal(await R.noteFailedVerification({ record: o, verification: { code: 'PAYMENT_OTHER_ORDER' } }, w3.deps), false, 'provider says not paid');
  assert.equal(flags(w2).length + flags(w3).length, 0);
});

// ---------------------------------------------------------------- fix 5: webhook-triggered recovery
test('recoverByTracker: confirms a PENDING order, refunds an expired one, settles an open cart', async () => {
  const p = pendingOrder();
  let w = world({ orders: [p], provider: { [p.paymentRef]: { status: 'succeeded' } } });
  assert.deepEqual(await R.recoverByTracker(p.paymentRef, w.deps), ['confirmed']);
  assert.equal(p.status, 'SUCCESSFUL');
  const f = failedOrder();
  w = world({ orders: [f], provider: { [f.paymentRef]: { status: 'succeeded' } } });
  assert.deepEqual(await R.recoverByTracker(f.paymentRef, w.deps), ['refunded']);
  const g = { id: uid(), userId: 'u1', status: 'PENDING', paymentMethod: 'SAFEPAY', paymentRef: TRACK(), totalAmount: 3000 };
  const c = pendingOrder({ paymentRef: null, checkoutGroupId: g.id });
  w = world({ orders: [c], groups: [g], provider: { [g.paymentRef]: { status: 'succeeded' } } });
  assert.deepEqual(await R.recoverByTracker(g.paymentRef, w.deps), ['confirmed']);
  assert.equal(w.calls.settle.length, 1);
  const m = pendingOrder();
  w = world({ orders: [m], provider: { [m.paymentRef]: { status: 'succeeded', verify: { success: false, code: 'PAYMENT_CURRENCY_MISMATCH' } } } });
  assert.deepEqual(await R.recoverByTracker(m.paymentRef, w.deps), ['unverified']);
  assert.equal(m.status, 'PENDING');
  assert.equal(flags(w).length, 1);
});

test('webhook: a verified payment.succeeded for a known order starts recovery (after the reply); duplicates and unknown trackers do not', async () => {
  const env = { NODE_ENV: 'test', SAFEPAY_MODE: 'sandbox', SAFEPAY_SECRET_KEY: 'a'.repeat(40), SAFEPAY_PUBLIC_KEY: 'sec_11111111-2222-4333-8444-555555555555', SAFEPAY_WEBHOOK_SECRET: 'w'.repeat(40), SAFEPAY_WEBHOOK_SIGNED_PAYLOAD: 'raw' };
  const { handleSafepayWebhook, safepaySignature } = await import('./src/services/safepayWebhookService.js');
  const tracker = TRACK('0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b');
  const order = { id: uid(), userId: 'u1', totalAmount: 3000, checkoutGroupId: null, paymentMethod: 'SAFEPAY', paymentRef: tracker };
  const rows = [];
  const db = {
    auditLog: {
      findFirst: async ({ where }) => rows.find((r) => r.action === where.action && r.targetId === where.targetId) || null,
      findMany: async () => [], create: async ({ data }) => { rows.push({ id: rows.length + 1, ...data }); return rows.at(-1); },
      createMany: async ({ data }) => ({ count: data.length }), update: async () => ({}),
    },
    order: { findFirst: async ({ where }) => (where.OR.some((c) => c.paymentRef === tracker) ? order : null) },
    checkoutGroup: { findFirst: async () => null },
    $transaction: async (fn) => fn(db),
  };
  const recovered = [];
  const send = (body) => {
    const raw = Buffer.from(JSON.stringify(body));
    return handleSafepayWebhook({ rawBody: raw, signature: safepaySignature(env.SAFEPAY_WEBHOOK_SECRET, raw), env, db, recover: async (t) => { recovered.push(t); } });
  };
  const ev = (token, data = {}) => ({ token, type: 'payment.succeeded', merchant_api_key: env.SAFEPAY_PUBLIC_KEY, data: { tracker, state: 'TRACKER_ENDED', amount: 300000, currency: 'PKR', ...data } });
  assert.equal((await send(ev('evt_1'))).status, 200);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(recovered, [tracker]);
  await send(ev('evt_1'));
  await send(ev('evt_2', { tracker: TRACK() }));
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(recovered, [tracker], 'duplicate and unknown tracker start nothing');
});

// ---------------------------------------------------------------- fix 6: abandoned-checkout reminders
test('reminders: paid or possibly paid checkouts are excluded; checked-unpaid and payment-less ones are not', async () => {
  const unchecked = failedOrder();
  const checkedUnpaid = failedOrder();
  const flagged = failedOrder();
  const lapsedInCart = failedOrder({ paymentRef: null });
  const noPayment = failedOrder({ paymentRef: null });
  const mock = failedOrder({ paymentMethod: 'MOCK', paymentRef: 'MOCK_1' });
  const w = world({ orders: [] });
  await w.deps.db.auditLog.create({ data: { action: R.RECONCILED, targetType: 'Order', targetId: checkedUnpaid.id, details: { paid: false } } });
  await w.deps.db.auditLog.create({ data: { action: R.CAPTURED_UNCONFIRMED, targetType: 'Order', targetId: flagged.id, details: {} } });
  await w.deps.db.auditLog.create({ data: { action: 'CART_ORDER_LAPSED', targetType: 'Order', targetId: lapsedInCart.id, details: {} } });
  const ex = await R.unresolvedPaidOrders([unchecked, checkedUnpaid, flagged, lapsedInCart, noPayment, mock], w.deps);
  assert.deepEqual([...ex].sort(), [unchecked.id, flagged.id, lapsedInCart.id].sort());
});

// ---------------------------------------------------------------- wiring
test('wiring: expiry asks first, the job is scheduled, checkout and reminders use the recovery service', () => {
  const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
  const venue = read('./src/services/venueService.js');
  const check = venue.indexOf("if ((await checkBeforeExpiry(order)) !== 'expire') continue;");
  assert.ok(check > 0 && check < venue.indexOf("data: { status: 'FAILED' }"), 'provider check before the order is failed');
  assert.match(read('./src/server.js'), /reconcilePayments\(\{ expire: expireStaleHolds \}\)/);
  assert.match(read('./src/services/recoveryService.js'), /const paid = await unresolvedPaidOrders\(lapsed\);/);
  const bc = read('./src/controllers/bookingController.js');
  assert.match(bc, /noteFailedVerification\(\{ record: order, verification \}\);/);
  assert.match(bc, /noteFailedVerification\(\{ record: group, verification: v, kind: 'group' \}\);/);
  assert.match(bc, /const settled = await settleCartPayment\(req, group, v, userId\);/);
});
