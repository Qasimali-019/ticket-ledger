/**
 * Safepay: initiation, server-side verification (tracker, order, amount in paisa, PKR, state, environment),
 * refunds, and the webhook (strict HMAC-SHA512 signature, duplicates, mismatches). A fake fetch stands in for
 * Safepay and an in-memory AuditLog for the database (no network, no database).
 *
 *   node --test test_safepay.mjs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';

const SECRET = 'a'.repeat(24) + 'b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6';
const PUBLIC = 'sec_11111111-2222-4333-8444-555555555555';
const WEBHOOK = 'f'.repeat(16) + '0123456789abcdef0123456789abcdef';
const ENV_KEYS = ['NODE_ENV', 'SAFEPAY_MODE', 'SAFEPAY_SECRET_KEY', 'SAFEPAY_PUBLIC_KEY', 'SAFEPAY_WEBHOOK_SECRET', 'SAFEPAY_WEBHOOK_SIGNED_PAYLOAD', 'SAFEPAY_REFUNDS', 'SAFEPAY_WEBHOOK_DIAGNOSE', 'FRONTEND_URL'];
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const BASE_ENV = { NODE_ENV: 'test', SAFEPAY_MODE: 'sandbox', SAFEPAY_SECRET_KEY: SECRET, SAFEPAY_PUBLIC_KEY: PUBLIC, SAFEPAY_WEBHOOK_SECRET: WEBHOOK, SAFEPAY_WEBHOOK_SIGNED_PAYLOAD: 'raw', SAFEPAY_REFUNDS: undefined, SAFEPAY_WEBHOOK_DIAGNOSE: undefined, FRONTEND_URL: 'http://localhost:5173' };
const setEnv = (vars) => { for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
setEnv(BASE_ENV);
test.afterEach(() => setEnv(BASE_ENV));
test.after(() => setEnv(saved));

const { default: paymentService, PaymentError } = await import('./src/services/paymentService.js');
const cfg = await import('./src/services/payments/config.js');
const { setSafepayFetchForTesting, safepayAmount } = await import('./src/services/payments/safepayProvider.js');
const { handleSafepayWebhook, safepaySignature } = await import('./src/services/safepayWebhookService.js');
const noRecover = async () => {}; // webhook tests never start a real background recovery

const ORDER = '0b6f4f8e-1c1a-4c55-9a59-7d1f2a3b4c5d';
const AMOUNT = 2500.5; // PKR -> 250050 paisa
const TRACKER = 'track_0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const trackerObj = (over = {}) => ({ token: TRACKER, environment: 'sandbox', state: 'TRACKER_ENDED', metadata: { order_id: ORDER }, purchase_totals: { quote_amount: { currency: 'PKR', amount: safepayAmount(AMOUNT) } }, updated_at: '2026-12-04T10:00:00Z', ...over });

/** Fake Safepay: routes by method + path; records every call. */
function fakeSafepay(routes) {
  const calls = [];
  const fn = async (url, init) => {
    const u = new URL(url);
    calls.push({ url, path: u.pathname, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const h = routes[`${init.method} ${u.pathname}`];
    if (!h) return { ok: false, status: 404, json: async () => ({ status: { errors: ['not found'] } }) };
    const r = await h(u, init);
    if (r instanceof Error) throw r;
    return { ok: (r.status ?? 200) < 300, status: r.status ?? 200, json: async () => r.body };
  };
  fn.calls = calls;
  return fn;
}
const FETCH_PATH = `/reporter/api/v1/payments/${TRACKER}`;
const okFetch = (t = trackerObj(), shape = 'tracker') => ({ [`GET ${FETCH_PATH}`]: () => ({ body: { data: shape === 'tracker' ? { tracker: t } : t } }) });
const verify = (over = {}) => paymentService.verifyPayment({ paymentMethod: 'SAFEPAY', paymentDetails: { tracker: TRACKER }, expectedAmount: AMOUNT, orderId: ORDER, ...over });

// ---------------------------------------------------------------- configuration
test('config: usable only with real-looking keys; secrets never appear in availability', () => {
  assert.equal(cfg.safepayConfig().usable, true);
  assert.equal(cfg.safepayConfig({ ...process.env, SAFEPAY_SECRET_KEY: 'your_secret_key_here_placeholder_xx' }).usable, false);
  assert.equal(cfg.safepayConfig({ ...process.env, SAFEPAY_PUBLIC_KEY: 'pk_123' }).usable, false);
  assert.equal(cfg.safepayConfig({ ...process.env, SAFEPAY_SECRET_KEY: '' }).usable, false);
  const a = cfg.methodAvailability();
  assert.deepEqual(a.SAFEPAY, { available: true, mode: 'sandbox', test: true });
  const json = JSON.stringify(a);
  for (const s of [SECRET, PUBLIC, WEBHOOK]) assert.ok(!json.includes(s), 'no key in the public availability');
});

test('config: invalid mode and production outside NODE_ENV=production are fatal at startup', () => {
  assert.ok(cfg.paymentStartupProblems({ ...process.env, SAFEPAY_MODE: 'live' }).fatal.some((p) => p.startsWith('SAFEPAY_MODE')));
  assert.ok(cfg.paymentStartupProblems({ ...process.env, SAFEPAY_MODE: 'production', NODE_ENV: 'development' }).fatal.some((p) => p.includes('NODE_ENV=production')));
  assert.equal(cfg.paymentStartupProblems({ ...process.env }).fatal.filter((p) => p.includes('SAFEPAY')).length, 0);
  assert.equal(cfg.safepayConfig({ ...process.env, SAFEPAY_WEBHOOK_SIGNED_PAYLOAD: 'any' }).webhookConfigured, false, 'unknown format: webhooks refused');
});

// ---------------------------------------------------------------- initiation
test('initiate: creates one tracker in paisa (PKR x 100) and returns the hosted checkout URL, no secrets', async () => {
  const f = fakeSafepay({
    'POST /order/payments/v3/': () => ({ body: { data: { tracker: { token: TRACKER } } } }),
    'POST /client/passport/v1/token': () => ({ body: { data: 'tbt_token_value' } }),
  });
  setSafepayFetchForTesting(f);
  const p = await paymentService.initiatePayment({ orderId: ORDER, amount: AMOUNT, paymentMethod: 'SAFEPAY' });
  const create = f.calls.find((c) => c.path === '/order/payments/v3/');
  assert.equal(create.url, 'https://sandbox.api.getsafepay.com/order/payments/v3/');
  assert.deepEqual(create.body, { merchant_api_key: PUBLIC, intent: 'CYBERSOURCE', mode: 'payment', currency: 'PKR', amount: 250050, include_fees: false, metadata: { order_id: ORDER } });
  assert.equal(create.headers['X-SFPY-MERCHANT-SECRET'], SECRET, 'secret only in the server-to-Safepay header');
  assert.equal(p.paymentRef, TRACKER);
  const url = new URL(p.checkoutUrl);
  assert.equal(url.origin + url.pathname, 'https://sandbox.api.getsafepay.com/embedded/');
  assert.equal(url.searchParams.get('tracker'), TRACKER);
  assert.equal(url.searchParams.get('tbt'), 'tbt_token_value');
  assert.equal(url.searchParams.get('environment'), 'sandbox');
  assert.equal(url.searchParams.get('redirect_url'), `http://localhost:5173/payment/safepay/order/${ORDER}`);
  assert.equal(url.searchParams.get('cancel_url'), `http://localhost:5173/payment/safepay/order/${ORDER}/cancelled`);
  assert.ok(!url.searchParams.get('redirect_url').includes('?'), 'Safepay appends ?tracker=: our URL must have no query');
  const json = JSON.stringify(p);
  for (const s of [SECRET, WEBHOOK]) assert.ok(!json.includes(s), 'no secret goes to the browser');
});

test('initiate: a cart checkout returns to the cart confirmation', async () => {
  setSafepayFetchForTesting(fakeSafepay({
    'POST /order/payments/v3/': () => ({ body: { data: { tracker: { token: TRACKER } } } }),
    'POST /client/passport/v1/token': () => ({ body: { data: 'tbt' } }),
  }));
  const p = await paymentService.initiatePayment({ orderId: ORDER, amount: AMOUNT, paymentMethod: 'SAFEPAY', context: 'cart' });
  assert.equal(new URL(p.checkoutUrl).searchParams.get('redirect_url'), `http://localhost:5173/payment/safepay/cart/${ORDER}`);
});

test('initiate: reuses the order\'s unpaid tracker, reports a paid one, and never starts a second payment when Safepay cannot be asked', async () => {
  let f = fakeSafepay({ ...okFetch(trackerObj({ state: 'TRACKER_STARTED' })), 'POST /client/passport/v1/token': () => ({ body: { data: 'tbt' } }) });
  setSafepayFetchForTesting(f);
  let p = await paymentService.initiatePayment({ orderId: ORDER, amount: AMOUNT, paymentMethod: 'SAFEPAY', paymentRef: TRACKER });
  assert.equal(p.paymentRef, TRACKER);
  assert.ok(!f.calls.some((c) => c.path === '/order/payments/v3/'), 'no new tracker');

  setSafepayFetchForTesting(fakeSafepay(okFetch()));
  p = await paymentService.initiatePayment({ orderId: ORDER, amount: AMOUNT, paymentMethod: 'SAFEPAY', paymentRef: TRACKER });
  assert.equal(p.alreadyPaid, true);

  f = fakeSafepay({ [`GET ${FETCH_PATH}`]: () => new Error('timeout'), 'POST /order/payments/v3/': () => ({ body: { data: { tracker: { token: TRACKER } } } }) });
  setSafepayFetchForTesting(f);
  await assert.rejects(paymentService.initiatePayment({ orderId: ORDER, amount: AMOUNT, paymentMethod: 'SAFEPAY', paymentRef: TRACKER }), PaymentError);
  assert.ok(!f.calls.some((c) => c.path === '/order/payments/v3/'), 'no second tracker while the first one is unknown');
});

test('initiate: refused when Safepay is not configured or errors (never a simulated success)', async () => {
  setEnv({ SAFEPAY_SECRET_KEY: '' });
  await assert.rejects(paymentService.initiatePayment({ orderId: ORDER, amount: AMOUNT, paymentMethod: 'SAFEPAY' }), (e) => e.code === 'PAYMENT_PROVIDER_UNAVAILABLE');
  setEnv(BASE_ENV);
  setSafepayFetchForTesting(fakeSafepay({ 'POST /order/payments/v3/': () => ({ status: 401, body: { status: { errors: ['unauthorized'] } } }) }));
  await assert.rejects(paymentService.initiatePayment({ orderId: ORDER, amount: AMOUNT, paymentMethod: 'SAFEPAY' }), (e) => e.code === 'PAYMENT_PROVIDER_ERROR');
});

// ---------------------------------------------------------------- verification
test('verify: a paid tracker for this order, amount, PKR and environment succeeds (both documented response shapes)', async () => {
  for (const shape of ['tracker', 'flat']) {
    const f = fakeSafepay(okFetch(trackerObj(), shape));
    setSafepayFetchForTesting(f);
    const v = await verify();
    assert.equal(v.success, true, shape);
    assert.deepEqual([v.real, v.transactionId, v.livemode, v.gateway], [true, TRACKER, false, 'SAFEPAY']);
    assert.equal(f.calls[0].headers['X-SFPY-MERCHANT-SECRET'], SECRET);
  }
});

test('verify: every mismatch is "not paid"', async () => {
  const cases = [
    [trackerObj({ purchase_totals: { quote_amount: { currency: 'PKR', amount: safepayAmount(AMOUNT) - 1 } } }), 'PAYMENT_AMOUNT_MISMATCH'],
    [trackerObj({ purchase_totals: { quote_amount: { currency: 'PKR', amount: 2500 } } }), 'PAYMENT_AMOUNT_MISMATCH'], // rupees instead of paisa
    [trackerObj({ purchase_totals: { quote_amount: { currency: 'USD', amount: safepayAmount(AMOUNT) } } }), 'PAYMENT_CURRENCY_MISMATCH'],
    [trackerObj({ environment: 'production' }), 'PAYMENT_MODE_MISMATCH'],
    [trackerObj({ state: 'TRACKER_STARTED' }), 'PAYMENT_NOT_COMPLETED'],
    [trackerObj({ state: 'TRACKER_REFUNDED' }), 'PAYMENT_NOT_COMPLETED'],
    [trackerObj({ state: 'TRACKER_AUTHORIZED' }), 'PAYMENT_PROCESSING'],
    [trackerObj({ metadata: { order_id: 'another-order' } }), 'PAYMENT_OTHER_ORDER'],
    [trackerObj({ token: 'track_someone-elses-tracker' }), 'PAYMENT_INVALID_RESPONSE'],
    [trackerObj({ purchase_totals: undefined }), 'PAYMENT_INVALID_RESPONSE'],
  ];
  for (const [t, code] of cases) {
    setSafepayFetchForTesting(fakeSafepay(okFetch(t)));
    const v = await verify();
    assert.equal(v.success, false, code);
    assert.equal(v.code, code);
  }
  setSafepayFetchForTesting(fakeSafepay({ [`GET ${FETCH_PATH}`]: () => new Error('network') }));
  const v = await verify();
  assert.deepEqual([v.success, v.code, v.retryable], [false, 'PAYMENT_PROVIDER_ERROR', true]);
  assert.equal((await verify({ paymentDetails: {} })).code, 'PAYMENT_NOT_FOUND', 'no stored tracker');
  assert.equal((await verify({ paymentDetails: { tracker: 'not-a-tracker' } })).code, 'PAYMENT_NOT_FOUND');
});

test('checkout uses only the order\'s stored tracker, never one sent by the browser', () => {
  const src = fs.readFileSync(new URL('./src/controllers/bookingController.js', import.meta.url), 'utf8');
  assert.match(src, /if \(record\.paymentMethod === 'SAFEPAY'\) return \{ tracker: record\.paymentRef \|\| null \};/);
  assert.match(src, /const details = serverPaymentDetails\(order, paymentDetails\);/);
  assert.match(src, /const details = serverPaymentDetails\(group, paymentDetails\);/);
});

test('status and isRealPayment', async () => {
  setSafepayFetchForTesting(fakeSafepay(okFetch()));
  assert.equal(await paymentService.paymentStatus({ paymentMethod: 'SAFEPAY', paymentRef: TRACKER }), 'succeeded');
  setSafepayFetchForTesting(fakeSafepay(okFetch(trackerObj({ state: 'TRACKER_STARTED' }))));
  assert.equal(await paymentService.paymentStatus({ paymentMethod: 'SAFEPAY', paymentRef: TRACKER }), 'open');
  assert.equal(await paymentService.paymentStatus({ paymentMethod: 'SAFEPAY', paymentRef: null }), 'unknown');
  assert.equal(paymentService.isRealPayment({ paymentMethod: 'SAFEPAY', paymentTxId: TRACKER }), true);
  assert.equal(paymentService.isRealPayment({ paymentMethod: 'SAFEPAY', paymentTxId: 'MOCK_1' }), false);
});

// ---------------------------------------------------------------- refunds
test('refund: manual by default (dashboard instruction, no API call); api mode posts paisa to the refund endpoint', async () => {
  const f = fakeSafepay({ [`POST /order/payments/v3/${TRACKER}/refund`]: () => ({ body: { data: { tracker: { state: 'TRACKER_PARTIAL_REFUND' } } } }) });
  setSafepayFetchForTesting(f);
  let r = await paymentService.refund({ paymentMethod: 'SAFEPAY', paymentTxId: TRACKER, amount: 1000, reference: 'rf_1' });
  assert.deepEqual([r.success, r.manual], [false, true]);
  assert.match(r.message, /Safepay dashboard/);
  assert.equal(f.calls.length, 0);
  setEnv({ SAFEPAY_REFUNDS: 'api' });
  r = await paymentService.refund({ paymentMethod: 'SAFEPAY', paymentTxId: TRACKER, amount: 1000, reference: 'rf_1' });
  assert.equal(r.success, true);
  assert.deepEqual(f.calls[0].body, { amount: 100000, currency: 'PKR' });
});

// ---------------------------------------------------------------- webhook
/** In-memory AuditLog / Order with the migration's unique indexes and transaction rollback. */
function fakeDb({ orders = [], groups = [] } = {}) {
  let rows = [];
  let seq = 0;
  const UNIQUE = [['SAFEPAY_EVENT', 'SafepayEvent'], ['SAFEPAY_TRACKER_SUCCEEDED', 'SafepayTracker'], ['PAYMENT_SERVER_VERIFIED', 'Order']];
  const clash = (d) => UNIQUE.some(([a, t]) => d.action === a && d.targetType === t && rows.some((r) => r.action === a && r.targetType === t && r.targetId === d.targetId));
  const matches = (r, w) => Object.entries(w).every(([k, v]) => (v && typeof v === 'object' && 'in' in v ? v.in.includes(r[k]) : r[k] === v));
  const refMatch = (x, where) => x.paymentMethod === where.paymentMethod && where.OR.some((c) => (c.paymentRef && x.paymentRef === c.paymentRef) || (c.paymentTxId && x.paymentTxId === c.paymentTxId));
  const db = {
    get rows() { return rows; },
    auditLog: {
      findFirst: async ({ where }) => rows.find((r) => matches(r, where)) || null,
      findMany: async ({ where }) => rows.filter((r) => matches(r, where)),
      create: async ({ data }) => { if (clash(data)) throw Object.assign(new Error('unique'), { code: 'P2002' }); const r = { id: ++seq, ...data }; rows.push(r); return r; },
      createMany: async ({ data, skipDuplicates }) => { let n = 0; for (const d of data) { if (clash(d)) { if (skipDuplicates) continue; throw Object.assign(new Error('unique'), { code: 'P2002' }); } rows.push({ id: ++seq, ...d }); n += 1; } return { count: n }; },
      update: async ({ where, data }) => { const r = rows.find((x) => x.id === where.id); Object.assign(r, data); return r; },
    },
    order: { findFirst: async ({ where }) => orders.find((o) => refMatch(o, where)) || null },
    checkoutGroup: { findFirst: async ({ where }) => { const g = groups.find((x) => refMatch(x, where)); return g ? { id: g.id, totalAmount: g.totalAmount, orders: g.orders } : null; } },
    $transaction: async (fn) => { const snap = rows.map((r) => ({ ...r })); try { return await fn(db); } catch (e) { rows = snap; throw e; } },
  };
  return db;
}
const ORDER_ROW = { id: ORDER, userId: 'u1', eventId: 'e1', totalAmount: AMOUNT, checkoutGroupId: null, paymentMethod: 'SAFEPAY', paymentRef: TRACKER, paymentTxId: null };
const eventBody = (over = {}, data = {}) => ({ token: 'evt_11111111-aaaa-4bbb-8ccc-222222222222', version: '2.0.0', merchant_api_key: PUBLIC, type: 'payment.succeeded', data: { tracker: TRACKER, state: 'TRACKER_ENDED', amount: safepayAmount(AMOUNT), currency: 'PKR', metadata: { order_id: ORDER }, charged_at: '2026-12-04T10:00:00Z', ...data }, created_at: '2026-12-04T10:00:01Z', ...over });
const deliver = (db, body, { sign = 'raw', secret = WEBHOOK, signature } = {}) => {
  const raw = Buffer.from(JSON.stringify(body, null, 1)); // spacing differs from JSON.stringify: raw != json format
  const bytes = sign === 'raw' ? raw : sign === 'json' ? Buffer.from(JSON.stringify(body)) : Buffer.from(JSON.stringify(body.data));
  return handleSafepayWebhook({ recover: noRecover, rawBody: raw, signature: signature ?? safepaySignature(secret, bytes), db });
};
const evidence = (db) => db.rows.filter((r) => r.action === 'PAYMENT_SERVER_VERIFIED');

test('webhook: a correctly signed payment.succeeded for the order records server-verified evidence', async () => {
  const db = fakeDb({ orders: [ORDER_ROW] });
  const r = await deliver(db, eventBody());
  assert.deepEqual([r.status, r.body.recorded], [200, 'PAYMENT_SERVER_VERIFIED']);
  assert.equal(evidence(db).length, 1);
  assert.deepEqual([evidence(db)[0].details.transactionId, evidence(db)[0].details.livemode, evidence(db)[0].details.verifiedVia], [TRACKER, false, 'safepay.webhook']);
});

test('webhook: invalid, missing or wrong-secret signatures are refused and change nothing', async () => {
  const db = fakeDb({ orders: [ORDER_ROW] });
  assert.equal((await deliver(db, eventBody(), { signature: 'deadbeef' })).status, 400);
  assert.equal((await deliver(db, eventBody(), { signature: '' })).status, 400);
  assert.equal((await handleSafepayWebhook({ recover: noRecover, rawBody: Buffer.from(JSON.stringify(eventBody())), signature: undefined, db })).status, 400);
  assert.equal((await deliver(db, eventBody(), { secret: 'another-secret-another-secret' })).status, 400);
  const tampered = Buffer.from(JSON.stringify(eventBody({}, { amount: 1 })));
  assert.equal((await handleSafepayWebhook({ recover: noRecover, rawBody: tampered, signature: safepaySignature(WEBHOOK, Buffer.from(JSON.stringify(eventBody()))), db })).status, 400);
  assert.equal(db.rows.length, 0);
});

test('webhook: STRICT signed-bytes format: only the configured one is accepted', async () => {
  let db = fakeDb({ orders: [ORDER_ROW] });
  assert.equal((await deliver(db, eventBody(), { sign: 'data' })).status, 400, 'body.data signature refused while raw is configured');
  assert.equal((await deliver(db, eventBody(), { sign: 'json' })).status, 400, 're-serialised JSON refused while raw is configured');
  setEnv({ SAFEPAY_WEBHOOK_SIGNED_PAYLOAD: 'data' });
  db = fakeDb({ orders: [ORDER_ROW] });
  assert.equal((await deliver(db, eventBody(), { sign: 'raw' })).status, 400, 'raw refused while data is configured');
  assert.equal((await deliver(db, eventBody(), { sign: 'data' })).status, 200);
  setEnv({ SAFEPAY_WEBHOOK_SIGNED_PAYLOAD: 'json' });
  db = fakeDb({ orders: [ORDER_ROW] });
  assert.equal((await deliver(db, eventBody(), { sign: 'json' })).status, 200);
});

test('webhook: diagnose mode names the matching format but still refuses the delivery', async () => {
  setEnv({ SAFEPAY_WEBHOOK_DIAGNOSE: 'on' });
  const warn = console.warn;
  const logged = [];
  console.warn = (m) => logged.push(m);
  try {
    const db = fakeDb({ orders: [ORDER_ROW] });
    assert.equal((await deliver(db, eventBody(), { sign: 'data' })).status, 400);
    assert.equal(db.rows.length, 0);
  } finally { console.warn = warn; }
  assert.match(logged.join('\n'), /matches format: data/);
  assert.ok(!logged.join('\n').includes(WEBHOOK), 'never logs the secret');
});

test('webhook: duplicates (same event token, or a re-send of the same tracker) are processed once', async () => {
  const db = fakeDb({ orders: [ORDER_ROW] });
  assert.equal((await deliver(db, eventBody())).body.recorded, 'PAYMENT_SERVER_VERIFIED');
  const again = await deliver(db, eventBody());
  assert.deepEqual([again.status, again.body.duplicate], [200, true]);
  const resend = await deliver(db, eventBody({ token: 'evt_99999999-aaaa-4bbb-8ccc-222222222222' }));
  assert.deepEqual([resend.status, resend.body.duplicate], [200, true], 'same tracker under a new token');
  assert.equal(evidence(db).length, 1);
  assert.equal(db.rows.filter((r) => r.action === 'SAFEPAY_EVENT').length, 1, 'the duplicate claim was rolled back');
  // Two deliveries at once: the unique index lets one through
  const db2 = fakeDb({ orders: [ORDER_ROW] });
  const both = await Promise.all([deliver(db2, eventBody()), deliver(db2, eventBody())]);
  assert.equal(both.filter((x) => x.body.duplicate).length, 1);
  assert.equal(evidence(db2).length, 1);
});

test('webhook: amount, currency, state, order and merchant-key mismatches record no evidence', async () => {
  const cases = [
    [eventBody({}, { amount: safepayAmount(AMOUNT) + 100 }), 'amount'],
    [eventBody({}, { amount: 2500 }), 'amount'], // rupees instead of paisa
    [eventBody({}, { currency: 'USD' }), 'currency'],
    [eventBody({}, { state: 'TRACKER_STARTED' }), 'state'],
    [eventBody({}, { tracker: 'track_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' }), 'no matching order'],
    [eventBody({}, { metadata: { order_id: 'other-order' } }), 'metadata'],
  ];
  for (const [body, why] of cases) {
    const db = fakeDb({ orders: [ORDER_ROW] });
    const r = await deliver(db, body);
    assert.deepEqual([r.status, r.body.recorded], [200, null], why);
    assert.equal(evidence(db).length, 0, why);
    assert.match(db.rows.find((x) => x.action === 'SAFEPAY_EVENT').details.reason, new RegExp(why));
  }
  const db = fakeDb({ orders: [ORDER_ROW] });
  const r = await deliver(db, eventBody({ merchant_api_key: 'sec_99999999-2222-4333-8444-555555555555' }));
  assert.equal(r.status, 400, 'another merchant key (other environment)');
  assert.equal(evidence(db).length, 0);
});

test('webhook: a checkout group (cart) is matched by its tracker and every order gets evidence', async () => {
  const o2 = { ...ORDER_ROW, id: 'o2', totalAmount: 1000 };
  const group = { id: 'g1', totalAmount: 3500.5, paymentMethod: 'SAFEPAY', paymentRef: TRACKER, paymentTxId: null, orders: [{ ...ORDER_ROW, paymentRef: null }, o2] };
  const db = fakeDb({ groups: [group] });
  const r = await deliver(db, eventBody({}, { amount: safepayAmount(3500.5), metadata: { order_id: 'g1' } }));
  assert.equal(r.body.recorded, 'PAYMENT_SERVER_VERIFIED');
  assert.equal(evidence(db).length, 2);
});

test('webhook: failed and refunded events are recorded; unknown types acknowledged; unconfigured -> 503', async () => {
  const db = fakeDb({ orders: [ORDER_ROW] });
  assert.equal((await deliver(db, eventBody({ token: 'evt_f1', type: 'payment.failed' }))).body.recorded, 'PAYMENT_FAILED_VERIFIED');
  assert.equal((await deliver(db, eventBody({ token: 'evt_r1', type: 'payment.refunded' }))).body.recorded, 'PAYMENT_REFUND_VERIFIED');
  const unknown = await deliver(db, eventBody({ token: 'evt_u1', type: 'subscription.created' }));
  assert.deepEqual([unknown.status, unknown.body.recorded], [200, null]);
  assert.equal(evidence(db).length, 0);
  setEnv({ SAFEPAY_WEBHOOK_SECRET: '' });
  assert.equal((await deliver(fakeDb(), eventBody())).status, 503);
});

test('route: the webhook is mounted with a raw body parser BEFORE express.json()', () => {
  const src = fs.readFileSync(new URL('./src/app.js', import.meta.url), 'utf8');
  const route = src.indexOf("app.post('/api/payments/safepay/webhook', express.raw(");
  const json = src.indexOf('app.use(express.json())');
  assert.ok(route > 0 && json > 0 && route < json);
  assert.match(src, /req\.headers\['x-sfpy-signature'\]/);
});

// ---------------------------------------------------------------- regression: the real Safepay response shape
// From a real sandbox GET /reporter/api/v1/payments/{tracker} on 2026-12-04 (ids replaced): the response is
// { ok, data } with the tracker fields directly in data, metadata entries are OBJECTS with a `value`, and times are
// { seconds }. A plain-string metadata.order_id compared as String(object) = "[object Object]" refused a paid order.
const { metadataOrderId, safepayTime } = await import('./src/services/payments/safepayProvider.js');
const realMeta = (value, key = 'order_id') => ({ order_id: { token: 'meta_9c74449a-7b7a-4892-a8d9-af0cd73945ef', tracker: TRACKER, key, value, created_at: { seconds: 1796371391 }, updated_at: { seconds: 1796371391 } } });
const realTracker = (over = {}) => ({
  token: TRACKER, environment: 'sandbox', state: 'TRACKER_ENDED', intent: 'CYBERSOURCE', mode: 'payment', entry_mode: 'raw',
  metadata: realMeta(ORDER),
  purchase_totals: { quote_amount: { currency: 'PKR', amount: safepayAmount(AMOUNT) }, base_amount: { currency: 'PKR', amount: safepayAmount(AMOUNT) }, conversion_rate: { base_currency: 'PKR', quote_currency: 'PKR', rate: 1 } },
  charge: { amount: { currency: 'PKR', amount: safepayAmount(AMOUNT) }, capture: { token: 'cap_eb2a237c-f182-43ed-bde4-3761a88f1716', tracker: TRACKER, kind: 'PAYMENT', totals: { currency: 'PKR', amount: safepayAmount(AMOUNT) }, created_at: { seconds: 1796371536 } } },
  created_at: { seconds: 1796371391 }, updated_at: { seconds: 1796371536 },
  ...over,
});
const realFetch = (t) => ({ [`GET ${FETCH_PATH}`]: () => ({ body: { ok: true, data: t } }) });

test('regression: metadataOrderId reads a plain string and Safepay\'s { key, value } object', () => {
  assert.deepEqual(metadataOrderId({ order_id: ORDER }), { present: true, value: ORDER });
  assert.deepEqual(metadataOrderId(realMeta(ORDER)), { present: true, value: ORDER });
  assert.deepEqual(metadataOrderId({}), { present: false, value: null });
  assert.deepEqual(metadataOrderId(undefined), { present: false, value: null });
  assert.equal(metadataOrderId({ order_id: { token: 'meta_x' } }).value, null, 'object without value: unreadable');
  assert.equal(metadataOrderId({ order_id: 42 }).value, null);
  assert.equal(metadataOrderId(realMeta(ORDER, 'other_key')).value, null, 'an entry for another key is not the order id');
  assert.equal(safepayTime({ seconds: 1796371536 }).toISOString(), new Date(1796371536000).toISOString());
  assert.equal(safepayTime('2026-12-04T10:00:00Z').toISOString(), '2026-12-04T10:00:00.000Z');
  assert.equal(safepayTime({}), null);
});

test('regression: verify accepts the real tracker response for this order (object metadata, { seconds } times)', async () => {
  setSafepayFetchForTesting(fakeSafepay(realFetch(realTracker())));
  const v = await verify();
  assert.equal(v.success, true, v.message);
  assert.deepEqual([v.transactionId, v.livemode], [TRACKER, false]);
  assert.equal(v.paidAt.toISOString(), new Date(1796371536000).toISOString(), 'paid at the capture time');
});

test('regression: verify still refuses the real shape when its metadata names another order or is unreadable', async () => {
  for (const metadata of [realMeta('another-order-id'), { order_id: { token: 'meta_x' } }, { order_id: { value: 7 } }]) {
    setSafepayFetchForTesting(fakeSafepay(realFetch(realTracker({ metadata }))));
    const v = await verify();
    assert.deepEqual([v.success, v.code], [false, 'PAYMENT_OTHER_ORDER']);
  }
  setSafepayFetchForTesting(fakeSafepay(realFetch(realTracker({ metadata: {} }))));
  assert.equal((await verify()).success, true, 'no metadata: the stored tracker is the link');
});

test('regression: webhook with object metadata and { seconds } charged_at records evidence; another order does not', async () => {
  const db = fakeDb({ orders: [ORDER_ROW] });
  const r = await deliver(db, eventBody({}, { metadata: realMeta(ORDER), charged_at: { seconds: 1796371536 } }));
  assert.equal(r.body.recorded, 'PAYMENT_SERVER_VERIFIED');
  assert.equal(evidence(db)[0].details.paidAt.toISOString(), new Date(1796371536000).toISOString());
  const db2 = fakeDb({ orders: [ORDER_ROW] });
  const r2 = await deliver(db2, eventBody({}, { metadata: realMeta('another-order-id') }));
  assert.equal(r2.body.recorded, null);
  assert.match(db2.rows.find((x) => x.action === 'SAFEPAY_EVENT').details.reason, /metadata/);
  const db3 = fakeDb({ orders: [ORDER_ROW] });
  assert.equal((await deliver(db3, eventBody({}, { metadata: { order_id: { token: 'meta_x' } } }))).body.recorded, null, 'unreadable metadata');
});
