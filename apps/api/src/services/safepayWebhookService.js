/**
 * Safepay webhooks: server-side payment outcomes as EVIDENCE, like stripeWebhookService.js. A webhook never
 * confirms an order, issues tickets or changes a payment; orders are confirmed only by the server's own tracker
 * check (safepayProvider.verify, from bookingController).
 *
 *   - Signature: HMAC-SHA512 (hex) with SAFEPAY_WEBHOOK_SECRET used as-is, compared timing-safe with the
 *     X-SFPY-SIGNATURE header (Safepay docs "Verify HMAC signatures"; safepay-python webhooks.py).
 *   - STRICT: exactly ONE signed-bytes format is accepted, SAFEPAY_WEBHOOK_SIGNED_PAYLOAD = raw (default; the raw
 *     request body, as safepay-python and sfpy-php sign it) | json (JSON.stringify of the parsed body, as the docs'
 *     example and the WooCommerce plugin) | data (JSON.stringify of body.data, as the Node SDK). Safepay's
 *     libraries disagree; set it once a captured sandbox webhook shows which one Safepay uses. With
 *     SAFEPAY_WEBHOOK_DIAGNOSE=on a refused delivery logs which OTHER format would have matched (format name
 *     only, never the body or a signature); it is still refused.
 *   - Idempotent: one AuditLog row per Safepay event token (SAFEPAY_EVENT, unique index), and one
 *     "succeeded" row per tracker (SAFEPAY_TRACKER_SUCCEEDED, unique index), each claimed in the same transaction
 *     as the processing (migration 20261204120000_safepay_payment_method).
 *   - Linked to the order by tracker (order.paymentRef / paymentTxId, or the checkout group's); metadata.order_id,
 *     when present, must be that order or group. Amount (paisa), currency (PKR), state (TRACKER_ENDED) and the
 *     merchant API key (sandbox and production keys differ) must all match before evidence is recorded.
 * Outcomes recorded (AuditLog, targetType Order):
 *   payment.succeeded  -> PAYMENT_SERVER_VERIFIED (paymentEvidence.js; livemode = SAFEPAY_MODE production)
 *   payment.failed     -> PAYMENT_FAILED_VERIFIED
 *   payment.refunded   -> PAYMENT_REFUND_VERIFIED
 * Any other type is acknowledged and recorded as unused (Safepay may add event types).
 * After a payment.succeeded for a known order, paymentRecoveryService.recoverByTracker runs in the background: it
 * fetches the tracker from Safepay itself and confirms the order through the normal verification (or settles the
 * cart, or refunds an order that already expired). The webhook body alone never confirms anything.
 */
import crypto from 'crypto';
import prisma from '../config/prisma.js';
import { recordPaymentEvidence } from './paymentEvidence.js';
import { safepayConfig, SAFEPAY_SIGNED_PAYLOADS } from './payments/config.js';
import { CURRENCY, metadataOrderId, safepayAmount, safepayTime, TRACKER } from './payments/safepayProvider.js';

export const SAFEPAY_EVENT = 'SAFEPAY_EVENT';
export const SAFEPAY_TRACKER_SUCCEEDED = 'SAFEPAY_TRACKER_SUCCEEDED';

/** The bytes a given format signs, or null when the body does not have them. */
export function signedBytes(format, rawBody, parsed) {
  if (format === 'raw') return rawBody;
  if (format === 'json') return Buffer.from(JSON.stringify(parsed));
  if (format === 'data') return parsed && parsed.data !== undefined ? Buffer.from(JSON.stringify(parsed.data)) : null;
  return null;
}

export const safepaySignature = (secret, bytes) => crypto.createHmac('sha512', secret).update(bytes).digest('hex');

/** Timing-safe check of one hex signature against the HMAC of `bytes`. */
export function signatureMatches(secret, bytes, signature) {
  if (!bytes || typeof signature !== 'string') return false;
  const given = Buffer.from(signature.trim().toLowerCase(), 'utf8');
  const expected = Buffer.from(safepaySignature(secret, bytes), 'utf8');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

const trackerIdOf = (data) => {
  const t = data?.tracker;
  if (typeof t === 'string') return t;
  if (t && typeof t.token === 'string') return t.token;
  return null;
};

async function ordersFor(db, tracker) {
  const select = { id: true, userId: true, eventId: true, totalAmount: true, checkoutGroupId: true };
  const o = await db.order.findFirst({ where: { paymentMethod: 'SAFEPAY', OR: [{ paymentRef: tracker }, { paymentTxId: tracker }] }, select });
  if (o) return { orders: [o], ids: [o.id], total: Number(o.totalAmount) };
  const g = await db.checkoutGroup.findFirst({ where: { paymentMethod: 'SAFEPAY', OR: [{ paymentRef: tracker }, { paymentTxId: tracker }] }, select: { id: true, totalAmount: true, orders: { select } } });
  if (g) return { orders: g.orders, ids: [g.id], total: Number(g.totalAmount) };
  return { orders: [], ids: [], total: null };
}

/**
 * Handles one webhook delivery. rawBody: Buffer; signature: the X-SFPY-SIGNATURE header.
 * Returns { status, body } for the HTTP response.
 */
const defaultRecover = (tracker) => import('./paymentRecoveryService.js').then((m) => m.recoverByTracker(tracker));

export async function handleSafepayWebhook({ rawBody, signature, env = process.env, db = prisma, recover = defaultRecover }) {
  const cfg = safepayConfig(env);
  if (!cfg.webhookConfigured) return { status: 503, body: { received: false, error: 'webhook not configured' } };
  if (!Buffer.isBuffer(rawBody) || !rawBody.length) return { status: 400, body: { received: false, error: 'empty body' } };
  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { status: 400, body: { received: false, error: 'invalid JSON' } };
  }
  const secret = env.SAFEPAY_WEBHOOK_SECRET;
  if (!signatureMatches(secret, signedBytes(cfg.signedPayload, rawBody, event), signature)) {
    if (env.SAFEPAY_WEBHOOK_DIAGNOSE === 'on' && typeof signature === 'string') {
      const other = SAFEPAY_SIGNED_PAYLOADS.filter((f) => f !== cfg.signedPayload && signatureMatches(secret, signedBytes(f, rawBody, event), signature));
      console.warn(`[safepay webhook] signature refused with SAFEPAY_WEBHOOK_SIGNED_PAYLOAD=${cfg.signedPayload}; ${other.length ? `it matches format: ${other.join(', ')}` : 'no format matches (wrong secret?)'}`);
    }
    return { status: 400, body: { received: false, error: 'invalid signature' } };
  }
  const id = typeof event?.token === 'string' && event.token ? event.token : null;
  if (!id || typeof event.type !== 'string') return { status: 400, body: { received: false, error: 'not a Safepay event' } };
  // Sandbox and production API keys differ: an event for another merchant key (another environment) is refused
  if (event.merchant_api_key !== undefined && event.merchant_api_key !== env.SAFEPAY_PUBLIC_KEY) {
    await db.auditLog.create({ data: { action: 'SAFEPAY_WEBHOOK_KEY_MISMATCH', targetType: 'SafepayEvent', targetId: id, details: { type: event.type, configuredMode: cfg.mode } } }).catch(() => {});
    return { status: 400, body: { received: false, error: `event is not for this merchant key (SAFEPAY_MODE=${cfg.mode})` } };
  }
  if (await db.auditLog.findFirst({ where: { action: SAFEPAY_EVENT, targetType: 'SafepayEvent', targetId: id }, select: { id: true } })) {
    return { status: 200, body: { received: true, duplicate: true } };
  }
  // Claim and process in ONE transaction: the unique indexes let exactly one of two concurrent deliveries through;
  // a failure rolls the claim back, so Safepay's retry processes the event again.
  let result;
  try {
    result = await db.$transaction((tx) => processEvent(tx, event, id, cfg));
  } catch (e) {
    if (e.code === 'P2002') return { status: 200, body: { received: true, duplicate: true } };
    throw e;
  }
  // After the claim is committed: the server checks the tracker with Safepay itself and confirms the order (or
  // settles / refunds it), in the background so Safepay gets its answer at once (services/paymentRecoveryService.js)
  const { recoverTracker, ...response } = result;
  if (recoverTracker) {
    setImmediate(() => Promise.resolve().then(() => recover(recoverTracker)).catch((e) => console.error('[safepay webhook] recovery failed:', e.message)));
  }
  return response;
}

async function processEvent(db, event, id, cfg) {
  const claim = await db.auditLog.create({ data: { action: SAFEPAY_EVENT, targetType: 'SafepayEvent', targetId: id, details: { type: event.type, processing: true } } });
  const data = event.data || {};
  const tracker = trackerIdOf(data);
  const found = tracker && TRACKER.test(tracker) ? await ordersFor(db, tracker) : { orders: [], ids: [], total: null };
  const { orders } = found;
  const livemode = cfg.mode === 'production';
  const outcome = { type: event.type, tracker, orders: orders.map((o) => o.id), linked: orders.length > 0, recorded: null };
  const audit = (action, details) => (orders.length
    ? db.auditLog.createMany({ data: orders.map((o) => ({ userId: o.userId, action, targetType: 'Order', targetId: o.id, details: { safepayEventId: id, tracker, livemode, ...details } })) })
    : null);
  const meta = metadataOrderId(data.metadata);
  const metaOk = !meta.present || (meta.value !== null && found.ids.includes(meta.value));

  if (event.type === 'payment.succeeded') {
    const problems = [];
    if (!orders.length) problems.push('no matching order');
    if (!metaOk) problems.push('metadata.order_id is another order');
    if (data.state !== 'TRACKER_ENDED') problems.push(`state ${data.state ?? 'missing'}`);
    if (data.currency !== CURRENCY) problems.push('currency does not match');
    if (orders.length && data.amount !== safepayAmount(found.total)) problems.push('amount does not match the order');
    if (problems.length) {
      outcome.reason = problems.join('; ');
    } else {
      // One "succeeded" per tracker, even if Safepay re-sends it under a new event token
      await db.auditLog.create({ data: { action: SAFEPAY_TRACKER_SUCCEEDED, targetType: 'SafepayTracker', targetId: tracker, details: { safepayEventId: id } } });
      const paidAt = safepayTime(data.charged_at);
      for (const o of orders) {
        await recordPaymentEvidence({ orderIds: [o.id], userId: o.userId, paymentMethod: 'SAFEPAY', verification: { success: true, real: true, transactionId: tracker, livemode, verifiedVia: 'safepay.webhook', paidAt } }, db);
      }
      outcome.recorded = 'PAYMENT_SERVER_VERIFIED';
    }
  } else if (event.type === 'payment.failed') {
    if (metaOk) await audit('PAYMENT_FAILED_VERIFIED', { state: data.state ?? null });
    outcome.recorded = orders.length && metaOk ? 'PAYMENT_FAILED_VERIFIED' : null;
  } else if (event.type === 'payment.refunded') {
    if (metaOk) await audit('PAYMENT_REFUND_VERIFIED', { refundAmount: data.refund_amount ?? null, balance: data.balance ?? null, state: data.state ?? null });
    outcome.recorded = orders.length && metaOk ? 'PAYMENT_REFUND_VERIFIED' : null;
  } else {
    outcome.reason = 'event type not used';
  }
  await db.auditLog.update({ where: { id: claim.id }, data: { details: outcome } });
  const recoverTracker = event.type === 'payment.succeeded' && orders.length ? tracker : null;
  return { status: 200, body: { received: true, recorded: outcome.recorded }, recoverTracker };
}
