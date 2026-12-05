/**
 * Safepay (hosted checkout). FAIL-CLOSED, like stripeProvider.js: a payment is successful only when the SERVER
 * fetched the order's own tracker from Safepay and every check passed (tracker, order, amount in paisa, PKR,
 * paid state, sandbox/production environment). A browser redirect, a "tracker" query parameter or any other
 * browser value is never trusted: the tracker checked is the one stored on the order when the payment started.
 *
 * Every endpoint, header and field below comes from Safepay's official libraries or docs:
 *   create session   POST /order/payments/v3/          body merchant_api_key, intent, mode, currency, amount,
 *                                                       include_fees, metadata   -> data.tracker.token
 *                    (safepay-python client.py create_payment_session; node-core Payments/Session.ts)
 *   auth token       POST /client/passport/v1/token     -> data is the token string (client.py create_auth_token)
 *   checkout URL     {checkout host}/embedded/?tbt&tracker&environment&source&redirect_url&cancel_url&order_id
 *                    (client.py get_checkout_url)
 *   fetch payment    GET /reporter/api/v1/payments/{tracker}  (client.py fetch_payment; docs "Fetch Tracker")
 *   refund           POST /order/payments/v3/{tracker}/refund (node-core Order/Cancel.ts); body {amount,
 *                    currency} from the docs' refund example. NOT verified in sandbox: off unless SAFEPAY_REFUNDS=api.
 *   auth header      X-SFPY-MERCHANT-SECRET: <secret key> (client.py _request; node-core RequestSender.ts)
 *   amounts          lowest denomination: PKR in paisa (docs "Money"; client.py requires a positive integer)
 *   states           TRACKER_ENDED = paid (docs "Tracker states"; client.py is_paid)
 *
 * NEEDS A SANDBOX TRANSACTION (see docs/safepay-integration.md): the fetch response nests the tracker either as
 * data.tracker (client.py) or directly as data (docs example); both are read, nothing else is assumed. Amount
 * and currency are read from tracker.purchase_totals.quote_amount (docs example).
 */
import { PaymentError, safepayConfig } from './config.js';

export const CURRENCY = 'PKR';
/** PKR -> paisa (Safepay's lowest denomination). */
export const safepayAmount = (pkr) => Math.round(Number(pkr) * 100);
export const TRACKER = /^track_[A-Za-z0-9-]{8,}$/;
const TIMEOUT_MS = Number(process.env.SAFEPAY_TIMEOUT_MS || 10_000);
const PROCESSING = new Set(['TRACKER_AUTHORIZED', 'TRACKER_ENROLLED']);

let testFetch = null;
/** Tests only: a fake fetch (no network). Refused outside a test run. */
export function setSafepayFetchForTesting(fn) {
  if (process.env.NODE_ENV !== 'test' && !process.env.NODE_TEST_CONTEXT) throw new Error('setSafepayFetchForTesting is only for tests');
  testFetch = fn;
}

class SafepayApiError extends Error {
  constructor(message, status = null) { super(message); this.status = status; }
}

/** One Safepay API call. Returns the response's `data`; throws SafepayApiError on anything unexpected. */
async function call(method, path, body = undefined) {
  const cfg = safepayConfig();
  if (!cfg.usable) throw new SafepayApiError('Safepay is not configured');
  const doFetch = testFetch || fetch;
  let res;
  try {
    res = await doFetch(cfg.hosts.api + path, {
      method,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-SFPY-MERCHANT-SECRET': process.env.SAFEPAY_SECRET_KEY },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new SafepayApiError(`network: ${e.name}`);
  }
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new SafepayApiError(`HTTP ${res.status}`, res.status);
  if (!json || typeof json !== 'object' || !('data' in json)) throw new SafepayApiError('unexpected response');
  return json.data;
}

/** The tracker object of a fetch-payment response (data.tracker per client.py, or data itself per the docs). */
/**
 * The order id in a tracker's or webhook's metadata. Safepay returns each metadata entry as an object
 * ({ token, tracker, key: "order_id", value: "<id>", created_at, updated_at }, seen in a real sandbox fetch on
 * 2026-12-04); a plain string is also accepted. { present: false } when there is none; value null when it is
 * present but unreadable (never matches an order).
 */
export function metadataOrderId(metadata) {
  const v = metadata?.order_id;
  if (v === undefined || v === null) return { present: false, value: null };
  if (typeof v === 'string') return { present: true, value: v };
  if (typeof v === 'object' && typeof v.value === 'string' && (v.key === undefined || v.key === 'order_id')) return { present: true, value: v.value };
  return { present: true, value: null };
}

/** A Safepay time: { seconds } (real responses), an ISO string or epoch milliseconds. null when unreadable. */
export function safepayTime(v) {
  const d = v && typeof v === 'object' && typeof v.seconds === 'number' ? new Date(v.seconds * 1000) : (typeof v === 'string' || typeof v === 'number' ? new Date(v) : null);
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

export const trackerOf = (data) => (data && typeof data.tracker === 'object' && data.tracker ? data.tracker : data);
/** { amount, currency } the tracker was created for (purchase_totals.quote_amount), or null. */
const quoteOf = (t) => {
  const q = t?.purchase_totals?.quote_amount;
  return q && typeof q.amount === 'number' && typeof q.currency === 'string' ? q : null;
};

const fetchTracker = (tracker) => call('GET', `/reporter/api/v1/payments/${encodeURIComponent(tracker)}`).then(trackerOf);

const fail = (code, message, extra = {}) => ({ success: false, code, message, ...extra });
const UNAVAILABLE = 'Safepay is not available right now. You have not been charged.';

// Path-only return URLs: Safepay appends "?tracker=..." to them, which must not end up inside our own parameters
function returnUrls(orderId, context) {
  const base = (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
  const kind = ['cart', 'resale'].includes(context) ? context : 'order';
  const path = `${base}/payment/safepay/${kind}/${encodeURIComponent(orderId)}`;
  return { redirect: path, cancel: `${path}/cancelled` };
}

export const safepayProvider = {
  id: 'SAFEPAY',
  available: () => safepayConfig().usable,

  /**
   * Creates the order's tracker once (or reuses the stored one while it is still unpaid and for this amount) and
   * returns the hosted-checkout URL. `context` 'cart' sends the customer back to the cart confirmation.
   */
  async initiate({ orderId, amount, paymentRef = null, context = 'order' }) {
    const cfg = safepayConfig();
    if (!cfg.usable) throw new PaymentError(503, 'PAYMENT_PROVIDER_UNAVAILABLE', UNAVAILABLE);
    const paisa = safepayAmount(amount);
    if (!Number.isInteger(paisa) || paisa < 1) throw new PaymentError(400, 'PAYMENT_AMOUNT_INVALID', 'This booking has nothing to pay.');
    const ERR = 'Safepay could not start this payment. You have not been charged. Please try again.';
    try {
      let tracker = null;
      if (paymentRef && TRACKER.test(paymentRef)) {
        // The order's existing tracker: never start a second payment while the first may have been paid.
        // If Safepay cannot be asked right now, stop (an error), rather than risk charging twice.
        const t = await fetchTracker(paymentRef);
        const q = quoteOf(t);
        const same = t?.token === paymentRef && q?.amount === paisa && q?.currency === CURRENCY;
        if (same && t.state === 'TRACKER_ENDED') {
          return { gateway: 'SAFEPAY', paymentRef, alreadyPaid: true, currency: CURRENCY, amount: Number(amount), mode: cfg.mode };
        }
        if (same && t.state === 'TRACKER_STARTED') tracker = paymentRef;
      }
      if (!tracker) {
        const session = await call('POST', '/order/payments/v3/', {
          merchant_api_key: process.env.SAFEPAY_PUBLIC_KEY,
          intent: 'CYBERSOURCE',
          mode: 'payment',
          currency: CURRENCY,
          amount: paisa,
          include_fees: false,
          // Only the order id: no customer e-mail or phone is sent to the provider
          metadata: { order_id: orderId },
        });
        tracker = session?.tracker?.token;
        if (typeof tracker !== 'string' || !TRACKER.test(tracker)) throw new SafepayApiError('no tracker in response');
      }
      const tbt = await call('POST', '/client/passport/v1/token');
      if (typeof tbt !== 'string' || !tbt) throw new SafepayApiError('no auth token in response');
      const urls = returnUrls(orderId, context);
      const q = new URLSearchParams({ tbt, tracker, environment: cfg.mode, source: 'hosted', redirect_url: urls.redirect, cancel_url: urls.cancel, order_id: orderId });
      return {
        gateway: 'SAFEPAY', paymentRef: tracker, tracker, checkoutUrl: `${cfg.hosts.checkout}/embedded/?${q}`, redirect: true,
        currency: CURRENCY, amount: Number(amount), mode: cfg.mode,
        ...(cfg.mode === 'sandbox' ? { instructions: 'Safepay sandbox: pay with a Safepay sandbox test card. No real money moves.' } : {}),
      };
    } catch (e) {
      console.error('[SAFEPAY INITIATE ERROR]', e.message);
      throw new PaymentError(502, 'PAYMENT_PROVIDER_ERROR', ERR);
    }
  },

  /**
   * paymentDetails.tracker: the order's OWN stored tracker (bookingController passes order.paymentRef and drops
   * anything the browser sent). Returns { success: true, real: true, transactionId: tracker, livemode, ... } or a
   * failure.
   */
  async verify({ paymentDetails, expectedAmount, orderId }) {
    const cfg = safepayConfig();
    if (!cfg.usable) return fail('PAYMENT_PROVIDER_UNAVAILABLE', UNAVAILABLE);
    const tracker = paymentDetails?.tracker;
    if (typeof tracker !== 'string' || !TRACKER.test(tracker)) return fail('PAYMENT_NOT_FOUND', 'No Safepay payment was found for this order. Please complete the payment.');
    if (expectedAmount == null || !orderId) return fail('PAYMENT_CHECK_INCOMPLETE', 'The payment could not be checked.');
    let t;
    try {
      t = await fetchTracker(tracker);
    } catch (e) {
      console.error('[SAFEPAY FETCH ERROR]', e.message);
      return fail('PAYMENT_PROVIDER_ERROR', 'We could not confirm your payment with Safepay. If you were charged, it will be confirmed or refunded. Please try again in a moment.', { retryable: true });
    }
    if (!t || t.token !== tracker) return fail('PAYMENT_INVALID_RESPONSE', 'Safepay gave an unexpected answer. Please try again.', { retryable: true });
    if (t.environment !== cfg.mode) return fail('PAYMENT_MODE_MISMATCH', 'This payment was made in the wrong Safepay environment.');
    if (t.state !== 'TRACKER_ENDED') {
      const processing = PROCESSING.has(t.state);
      return fail(processing ? 'PAYMENT_PROCESSING' : 'PAYMENT_NOT_COMPLETED', `Safepay payment status is '${t.state || 'unknown'}'. Please complete checkout.`, { retryable: processing });
    }
    const meta = metadataOrderId(t.metadata);
    if (meta.present && meta.value !== String(orderId)) return fail('PAYMENT_OTHER_ORDER', 'This payment belongs to a different booking.');
    const q = quoteOf(t);
    if (!q) return fail('PAYMENT_INVALID_RESPONSE', 'Safepay did not report the amount of this payment.', { retryable: true });
    if (q.currency !== CURRENCY) return fail('PAYMENT_CURRENCY_MISMATCH', 'The payment currency does not match this booking.');
    if (q.amount !== safepayAmount(expectedAmount)) return fail('PAYMENT_AMOUNT_MISMATCH', 'The amount paid does not match this booking.');
    const paidAt = safepayTime(t.charge?.capture?.created_at) || safepayTime(t.updated_at) || new Date();
    return {
      success: true, real: true, gateway: 'SAFEPAY', transactionId: tracker, fee: 0,
      paidAt,
      livemode: cfg.mode === 'production',
      verifiedVia: 'safepay.reporter.payments',
    };
  },

  /** 'succeeded' | 'processing' | 'open' | 'unknown', without changing anything. */
  async status({ paymentRef }) {
    if (!safepayConfig().usable || !TRACKER.test(paymentRef || '')) return 'unknown';
    try {
      const t = await fetchTracker(paymentRef);
      if (t?.state === 'TRACKER_ENDED') return 'succeeded';
      if (PROCESSING.has(t?.state)) return 'processing';
      return 'open';
    } catch (e) {
      console.error('[SAFEPAY STATUS ERROR]', e.message);
      return 'unknown';
    }
  },

  /** A Safepay tracker means a real (or sandbox) Safepay payment, whether or not Safepay is reachable now. */
  isRealPayment: ({ paymentTxId }) => TRACKER.test(paymentTxId || ''),

  /**
   * Refund through Safepay's refund endpoint only with SAFEPAY_REFUNDS=api (unverified in sandbox; no idempotency
   * key is documented, so a timed-out call is reported as failed and must be checked in the dashboard before a
   * retry). Otherwise reports that the refund needs to be made in the Safepay dashboard (the refund job and the
   * admin notification take it from there).
   */
  async refund({ paymentTxId, amount, reference }) {
    if (!TRACKER.test(paymentTxId || '')) return { success: true, providerRef: `none_${reference || Date.now()}`, noMoneyMoved: true };
    const cfg = safepayConfig();
    const pkr = Number(amount);
    if (cfg.refunds !== 'api' || !cfg.usable) {
      return { success: false, manual: true, message: `Safepay refunds are made in the Safepay dashboard: refund PKR ${pkr} on tracker ${paymentTxId} (reference ${reference || '-'}).` };
    }
    try {
      const data = await call('POST', `/order/payments/v3/${encodeURIComponent(paymentTxId)}/refund`, { amount: safepayAmount(pkr), currency: CURRENCY });
      const state = data?.tracker?.state;
      if (state !== 'TRACKER_REFUNDED' && state !== 'TRACKER_PARTIAL_REFUND') return { success: false, message: `Safepay refund not confirmed (tracker state ${state || 'unknown'}); check the dashboard before retrying.` };
      return { success: true, providerRef: `${paymentTxId}:refund:${reference || Date.now()}` };
    } catch (e) {
      console.error('[SAFEPAY REFUND ERROR]', e.message);
      return { success: false, message: `Safepay refund failed (${e.message}); check the dashboard before retrying.` };
    }
  },
};
