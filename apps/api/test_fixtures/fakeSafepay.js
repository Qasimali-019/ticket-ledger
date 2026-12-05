/**
 * Resale purchases for the HTTP suites (test_resale, test_transfer_resale), run in the test process.
 *
 * Since scope 6.8 a resale ticket moves only after the server has verified a Safepay payment for exactly the listing
 * price (services/resaleService.js). The sandboxed server of scripts/test-server-suites.sh has no Safepay keys, so
 * POST /api/resale/buy there refuses with 503 before any payment exists; nothing can be bought over HTTP. These
 * helpers run the same startPurchase -> confirmPurchase code here instead, against the same *_verify database copy,
 * with Safepay's HTTP API replaced by a stand-in (the one test_nft_chain_e2e.mjs uses): a checkout session is
 * created for the amount asked and reported paid for exactly that amount. Nothing leaves the machine.
 *
 * The test process gets the server's sandbox environment (no relayer key), so the NFT move is a simulated one;
 * the real on-chain resale (owner signature, 110% cap in the contract) is covered by test_nft_chain_e2e.mjs.
 *
 *   const safepay = await fakeSafepay();          // call before importing other src/services modules
 *   const { start, out } = await safepay.buy(userId, listingId);
 *   safepay.paidAmount(start)                      // paisa the stand-in was asked to collect
 */
import prisma from '../src/config/prisma.js';

export async function fakeSafepay() {
  // Placeholder keys in this process only (the format the config accepts); every call goes to the stand-in below
  Object.assign(process.env, {
    SAFEPAY_MODE: 'sandbox',
    SAFEPAY_SECRET_KEY: `${'a'.repeat(24)}b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6`,
    SAFEPAY_PUBLIC_KEY: 'sec_11111111-2222-4333-8444-555555555555',
  });
  const { setSafepayFetchForTesting } = await import('../src/services/payments/safepayProvider.js');
  const resale = await import('../src/services/resaleService.js');

  const sessions = new Map();
  setSafepayFetchForTesting(async (url, init = {}) => {
    const u = new URL(url);
    const json = (body) => ({ ok: true, status: 200, json: async () => body });
    if (init.method === 'POST' && u.pathname === '/order/payments/v3/') {
      const body = JSON.parse(init.body);
      const token = `track_${crypto.randomUUID()}`;
      sessions.set(token, body);
      return json({ data: { tracker: { token } } });
    }
    if (u.pathname === '/client/passport/v1/token') return json({ data: 'tbt' });
    const m = u.pathname.match(/\/reporter\/api\/v1\/payments\/(track_[\w-]+)/);
    if (m && sessions.has(m[1])) {
      const s = sessions.get(m[1]);
      return json({ data: { token: m[1], environment: 'sandbox', state: 'TRACKER_ENDED', metadata: { order_id: { key: 'order_id', value: s.metadata.order_id } }, purchase_totals: { quote_amount: { currency: 'PKR', amount: s.amount } } } });
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });

  return {
    resale,
    /** Starts the buyer's purchase (Safepay checkout) and confirms it (server-side payment check, then the move). */
    async buy(userId, listingId) {
      const user = await prisma.user.findUnique({ where: { id: userId } });
      const start = await resale.startPurchase(user, listingId);
      const out = await resale.confirmPurchase(start.purchaseId, userId);
      return { start, out };
    },
    paidAmount(start) {
      return sessions.get(start.paymentParams.paymentRef)?.amount;
    },
  };
}
