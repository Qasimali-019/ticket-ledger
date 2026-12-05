/**
 * Payment configuration and policy: one place that decides which payment methods may take money.
 * Never returns or logs a secret value.
 *
 *   STRIPE     the current provider. Available only with a real-looking key whose mode matches STRIPE_MODE.
 *              Missing or placeholder credentials mean "card payments unavailable", never a simulated success.
 *   MOCK       development test checkout (no money). Refused in production, in live mode, or when
 *              PAYMENT_TEST_CHECKOUT=off. Never payment evidence.
 *   SAFEPAY    hosted checkout (safepayProvider.js). Available only with a real-looking secret key and public
 *              key; SAFEPAY_MODE = sandbox | production picks the API host and must match every tracker.
 *   JAZZCASH, EASYPAISA   future integrations: always unavailable until a real, server-verified integration
 *              exists (see providers/unavailableProvider.js for how to add one).
 */

export const METHODS = ['STRIPE', 'SAFEPAY', 'JAZZCASH', 'EASYPAISA', 'MOCK'];
const PLACEHOLDER = /mock|placeholder|dummy|example|your|change|xxx|replace/i;

/** What kind of Stripe secret key this is: live | test | placeholder | unknown | none. */
export function stripeKeyKind(key) {
  if (!key) return 'none';
  const m = /^(sk|rk)_(live|test)_([A-Za-z0-9]+)$/.exec(key);
  if (!m) return PLACEHOLDER.test(key) ? 'placeholder' : 'unknown';
  if (PLACEHOLDER.test(m[3]) || m[3].length < 20) return 'placeholder';
  return m[2];
}

/** Stripe mode and configuration problems, without revealing any secret. */
export function stripeConfig(env = process.env) {
  const key = env.STRIPE_SECRET_KEY || '';
  const kind = stripeKeyKind(key);
  // Mode from the key prefix (also for placeholders), to catch a live/test mix-up whatever the key's quality
  const keyMode = /^(sk|rk)_live_/.test(key) ? 'live' : /^(sk|rk)_test_/.test(key) ? 'test' : key ? 'unknown' : 'none';
  const mode = env.STRIPE_MODE === 'live' ? 'live' : 'test';
  const problems = [];
  if (env.STRIPE_MODE && !['test', 'live'].includes(env.STRIPE_MODE)) problems.push('STRIPE_MODE must be test or live');
  if (keyMode !== 'none' && keyMode !== 'unknown' && keyMode !== mode) problems.push(`STRIPE_MODE is ${mode} but the secret key is a ${keyMode} key`);
  if (!env.STRIPE_WEBHOOK_SECRET) problems.push('STRIPE_WEBHOOK_SECRET is not set (webhooks are refused)');
  else if (!/^whsec_/.test(env.STRIPE_WEBHOOK_SECRET)) problems.push('STRIPE_WEBHOOK_SECRET does not look like a webhook signing secret');
  // Usable = the server can really ask Stripe: a real-looking key of the configured mode
  const usable = (kind === 'live' || kind === 'test') && kind === mode && !problems.some((p) => p.startsWith('STRIPE_MODE'));
  return { mode, keyMode, keyKind: kind, usable, webhookConfigured: Boolean(env.STRIPE_WEBHOOK_SECRET), problems };
}

/**
 * Safepay configuration, without revealing any secret. Hosts are from Safepay's official libraries
 * (safepay-python client.py ENVIRONMENTS): API and checkout share the sandbox host; production checkout is
 * getsafepay.com.
 *   SAFEPAY_SECRET_KEY        server secret, sent as X-SFPY-MERCHANT-SECRET (never to the browser)
 *   SAFEPAY_PUBLIC_KEY        the merchant API key ("sec_..."), sent as merchant_api_key
 *   SAFEPAY_WEBHOOK_SECRET    the endpoint's shared secret (HMAC-SHA512 key, used as-is)
 *   SAFEPAY_WEBHOOK_SIGNED_PAYLOAD  raw | json | data: the ONE byte format the signature is checked against
 *                             (raw body; JSON.stringify of the parsed body; JSON.stringify of body.data). Safepay's
 *                             libraries disagree; default raw until a captured sandbox webhook confirms it.
 *   SAFEPAY_REFUNDS           manual (default) | api: whether refunds call Safepay's refund endpoint
 */
export const SAFEPAY_HOSTS = {
  sandbox: { api: 'https://sandbox.api.getsafepay.com', checkout: 'https://sandbox.api.getsafepay.com' },
  production: { api: 'https://api.getsafepay.com', checkout: 'https://getsafepay.com' },
};
export const SAFEPAY_SIGNED_PAYLOADS = ['raw', 'json', 'data'];

export function safepayConfig(env = process.env) {
  const problems = [];
  if (env.SAFEPAY_MODE && !['sandbox', 'production'].includes(env.SAFEPAY_MODE)) problems.push('SAFEPAY_MODE must be sandbox or production');
  const mode = env.SAFEPAY_MODE === 'production' ? 'production' : 'sandbox';
  const secret = env.SAFEPAY_SECRET_KEY || '';
  const pub = env.SAFEPAY_PUBLIC_KEY || '';
  const secretOk = /^[A-Za-z0-9_-]{32,}$/.test(secret) && !PLACEHOLDER.test(secret);
  const publicOk = /^sec_[A-Za-z0-9-]{16,}$/.test(pub) && !PLACEHOLDER.test(pub.slice(4));
  if (secret && !secretOk) problems.push('SAFEPAY_SECRET_KEY does not look like a Safepay secret key');
  if (pub && !publicOk) problems.push('SAFEPAY_PUBLIC_KEY does not look like a Safepay API key (sec_...)');
  const webhookSecret = env.SAFEPAY_WEBHOOK_SECRET || '';
  const webhookOk = webhookSecret.length >= 16 && !PLACEHOLDER.test(webhookSecret);
  if (!webhookOk) problems.push('SAFEPAY_WEBHOOK_SECRET is not set (Safepay webhooks are refused)');
  const signedPayload = env.SAFEPAY_WEBHOOK_SIGNED_PAYLOAD || 'raw';
  if (!SAFEPAY_SIGNED_PAYLOADS.includes(signedPayload)) problems.push('SAFEPAY_WEBHOOK_SIGNED_PAYLOAD must be raw, json or data');
  const usable = secretOk && publicOk && !problems.some((p) => p.startsWith('SAFEPAY_MODE'));
  return {
    mode, usable, problems, hosts: SAFEPAY_HOSTS[mode],
    webhookConfigured: webhookOk && SAFEPAY_SIGNED_PAYLOADS.includes(signedPayload), signedPayload,
    refunds: env.SAFEPAY_REFUNDS === 'api' ? 'api' : 'manual',
  };
}

/** Development test checkout (MOCK): never in production or live mode. */
export function testCheckoutAllowed(env = process.env) {
  return env.NODE_ENV !== 'production' && env.STRIPE_MODE !== 'live' && env.PAYMENT_TEST_CHECKOUT !== 'off';
}

/** Whether real payments are required (no test or simulated path may complete a purchase). */
export const realPaymentsRequired = (env = process.env) => !testCheckoutAllowed(env);

const NOT_INTEGRATED = 'Not available yet: this payment method has not been integrated.';

/** { method: { available, reason } } for every method, for the checkout pages and the server's own checks. */
export function methodAvailability(env = process.env) {
  const s = stripeConfig(env);
  const sp = safepayConfig(env);
  const test = testCheckoutAllowed(env);
  return {
    STRIPE: s.usable ? { available: true, mode: s.mode } : { available: false, reason: 'Card payments are not available right now.' },
    SAFEPAY: sp.usable ? { available: true, mode: sp.mode, test: sp.mode === 'sandbox' } : { available: false, reason: 'Safepay is not available right now.' },
    JAZZCASH: { available: false, reason: NOT_INTEGRATED },
    EASYPAISA: { available: false, reason: NOT_INTEGRATED },
    MOCK: test ? { available: true, test: true } : { available: false, reason: 'Test payments are disabled.' },
  };
}

/**
 * Startup check (server.js). Fatal problems stop the server: a live/test mix-up, or live mode without
 * everything live mode needs. A missing or placeholder key is not fatal: card payments are then unavailable.
 */
export function paymentStartupProblems(env = process.env) {
  const s = stripeConfig(env);
  const fatal = s.problems.filter((p) => p.startsWith('STRIPE_MODE'));
  if (s.mode === 'live') {
    if (env.NODE_ENV !== 'production') fatal.push('STRIPE_MODE=live requires NODE_ENV=production.');
    if (s.keyKind !== 'live') fatal.push('STRIPE_MODE=live requires a real live secret key (sk_live_ or rk_live_).');
    if (!/^whsec_/.test(env.STRIPE_WEBHOOK_SECRET || '')) fatal.push('STRIPE_MODE=live requires STRIPE_WEBHOOK_SECRET (whsec_...).');
    if (!/^pk_live_/.test(env.STRIPE_PUBLISHABLE_KEY || '')) fatal.push('STRIPE_MODE=live requires a live publishable key (pk_live_...).');
  }
  const sp = safepayConfig(env);
  fatal.push(...sp.problems.filter((p) => p.startsWith('SAFEPAY_MODE')));
  if (sp.mode === 'production' && env.NODE_ENV !== 'production') fatal.push('SAFEPAY_MODE=production requires NODE_ENV=production.');
  const warnings = [];
  if (!s.usable) warnings.push(`Card payments are unavailable (Stripe key: ${s.keyKind}).`);
  if (!sp.usable) warnings.push('Safepay is unavailable (SAFEPAY_SECRET_KEY / SAFEPAY_PUBLIC_KEY missing or malformed).');
  for (const p of sp.problems.filter((x) => !x.startsWith('SAFEPAY_MODE'))) warnings.push(p);
  if (!testCheckoutAllowed(env)) warnings.push('Test checkout is disabled.');
  return { fatal, warnings };
}

export class PaymentError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
