import assert from 'node:assert/strict';
import test from 'node:test';
import prisma from './src/config/prisma.js';
import { eventFixture, PASSWORD } from './test_fixtures/eventFixture.js';
import { fakeSafepay } from './test_fixtures/fakeSafepay.js';

const BASE_URL = process.env.TEST_API_URL || 'http://localhost:5000/api';

// Its own upcoming event and ticket, and a buyer made in the database (test_fixtures/eventFixture.js)
const fixture = eventFixture('Resale Test Event');
// Resale is paid through Safepay since scope 6.8; the sandbox server has none, so the purchase runs here with a
// Safepay stand-in (test_fixtures/fakeSafepay.js)
const safepay = await fakeSafepay();

async function login(email) {
  const loginRes = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  assert.equal(loginRes.status, 200);
  return (await loginRes.json()).data;
}

test('MODULE 9 - P2P Resale Marketplace & Anti-Scalping Rules Tests', async (t) => {
  let sellerToken = null;
  let sellerId = null;
  let buyerToken = null;
  let buyerId = null;
  let testTicket = null;
  let listingId = null;
  let relistedId = null;
  let fixtureTicketId = null;
  t.after(() => fixture.retire());

  // 1. Authenticate Seller (Customer 1)
  await t.test('1. Authenticate Seller (Customer 1)', async () => {
    const res = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'customer@ticketledger.pk',
        password: 'Password@123',
      }),
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    sellerToken = data.data.token;
    sellerId = data.data.user.id;
  });

  // 2. Authenticate Buyer (Customer 2)
  await t.test('2. Authenticate Buyer (Customer 2)', async () => {
    const buyer = await fixture.createCustomer('buyer', 'Usman Buyer');
    const data = await login(buyer.email);
    buyerToken = data.token;
    buyerId = data.user.id;
    assert.notEqual(sellerId, buyerId);
  });

  // 3. Seller identifies an owned ticket
  await t.test('3. Seller identifies an owned active ticket', async () => {
    fixtureTicketId = (await fixture.futureTicket('customer@ticketledger.pk')).ticket.id;

    const res = await fetch(`${BASE_URL}/tickets/my-nfts`, {
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    testTicket = data.data.tickets.find((tk) => tk.id === fixtureTicketId);
    assert.ok(testTicket, 'The seller sees the upcoming fixture ticket');
  });

  // 4. Anti-Scalping Enforcement: Reject listing exceeding 110% cap
  await t.test('4. Anti-Scalping Enforcement: Attempting to list above 110% ceiling is strictly rejected', async () => {
    const originalPrice = Number(testTicket.price);
    const scalpedPrice = Math.floor(originalPrice * 1.50); // 150% of price (50% markup)

    const res = await fetch(`${BASE_URL}/resale/list`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sellerToken}`,
      },
      body: JSON.stringify({
        ticketId: testTicket.id,
        resalePrice: scalpedPrice,
      }),
    });

    const data = await res.json();
    assert.equal(res.status, 400);
    assert.equal(data.success, false);
    assert.match(data.message, /anti-scalping violation/i);
    assert.match(data.message, /110% of original price/i);
  });

  // 5. Valid Resale Listing within 110% ceiling
  await t.test('5. Seller successfully lists ticket at regulated price (<= 110%)', async () => {
    const originalPrice = Number(testTicket.price);
    const compliantPrice = Math.floor(originalPrice * 1.05); // 105% (legal 5% markup)

    const res = await fetch(`${BASE_URL}/resale/list`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sellerToken}`,
      },
      body: JSON.stringify({
        ticketId: testTicket.id,
        resalePrice: compliantPrice,
      }),
    });

    const data = await res.json();
    assert.equal(res.status, 201);
    assert.equal(data.success, true);
    assert.ok(data.data.listing.id);
    assert.equal(data.data.listing.status, 'ACTIVE');
    assert.equal(Number(data.data.listing.resalePrice), compliantPrice);
    listingId = data.data.listing.id;
  });

  // 6. Prevent Duplicate Resale Listing
  await t.test('6. Anti-Duplicate: Seller cannot list the same ticket twice', async () => {
    const res = await fetch(`${BASE_URL}/resale/list`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sellerToken}`,
      },
      body: JSON.stringify({
        ticketId: testTicket.id,
        resalePrice: Number(testTicket.price),
      }),
    });

    const data = await res.json();
    assert.equal(res.status, 409);
    assert.match(data.message, /already actively listed/i);
  });

  // 7. Public Secondary Market Discovery
  await t.test('7. Public marketplace discovery returns active verified listings', async () => {
    const res = await fetch(`${BASE_URL}/resale/market`);
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.success, true);
    assert.ok(data.data.listings.length > 0);

    const found = data.data.listings.find((l) => l.id === listingId);
    assert.ok(found);
    assert.equal(found.seller.id, sellerId);
    assert.equal(found.status, 'ACTIVE');
    assert.ok(found.markupPercent <= 10);
  });

  // 8. Seller cancels listing
  await t.test('8. Seller cancels active resale listing', async () => {
    const res = await fetch(`${BASE_URL}/resale/cancel/${listingId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.data.listing.status, 'CANCELLED');
  });

  // 9. Relist; the ticket moves only after a verified payment
  await t.test('9. Seller relists; no ticket moves without payment; Buyer 2 pays via Safepay and receives it', async () => {
    const compliantPrice = Math.floor(Number(testTicket.price) * 1.08);

    // Relist
    const listRes = await fetch(`${BASE_URL}/resale/list`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sellerToken}`,
      },
      body: JSON.stringify({
        ticketId: testTicket.id,
        resalePrice: compliantPrice,
      }),
    });
    const listData = await listRes.json();
    assert.equal(listRes.status, 201);
    relistedId = listData.data.listing.id;
    // The resale fee (admin setting, 5% by default) is fixed on the listing and the seller is told what they get
    const fee = Math.round(compliantPrice * 5) / 100;
    assert.equal(Number(listData.data.listing.feePercent), 5);
    assert.equal(listData.data.listing.fee, fee);
    assert.equal(listData.data.listing.sellerReceives, compliantPrice - fee);
    assert.match(listData.message, /you receive Rs\./i);

    // Seller cannot buy their own ticket
    const selfBuyRes = await fetch(`${BASE_URL}/resale/buy/${relistedId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    assert.equal(selfBuyRes.status, 400);
    assert.equal((await selfBuyRes.json()).code, 'OWN_LISTING');

    // Over HTTP the buyer gets a Safepay checkout, never the ticket. This sandbox server has no Safepay keys, so it
    // refuses before any payment exists, and nothing moves.
    const httpBuy = await fetch(`${BASE_URL}/resale/buy/${relistedId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(httpBuy.status, 503);
    assert.equal((await prisma.ticket.findUnique({ where: { id: testTicket.id } })).userId, sellerId, 'no payment, no transfer');

    // Buyer 2 pays (Safepay stand-in) for exactly the listing price; the server-side check then moves the ticket
    const { start, out } = await safepay.buy(buyerId, relistedId);
    assert.equal(start.amount, compliantPrice);
    assert.equal(safepay.paidAmount(start), compliantPrice * 100, 'Safepay is asked for the listing price in paisa');
    assert.equal(out.status, 'COMPLETED');
    assert.equal(out.ticketId, testTicket.id);
    assert.equal(out.simulated, true, 'sandbox: the NFT move is simulated (on-chain resale: test_nft_chain_e2e)');

    const moved = await prisma.ticket.findUnique({ where: { id: testTicket.id } });
    assert.equal(moved.userId, buyerId);
    assert.notEqual(moved.qrNonce, testTicket.qrNonce, 'QR nonce must be regenerated to revoke seller access');

    // TicketLedger now owes the seller the price minus the 5% fee: on hold until they add payout details
    const payout = await prisma.resaleSellerPayout.findFirst({ where: { listingId: relistedId } });
    assert.ok(payout, 'a seller payout is recorded with the sale');
    assert.equal(payout.sellerId, sellerId);
    assert.equal(Number(payout.salePrice), compliantPrice);
    assert.equal(Number(payout.fee), Math.round(compliantPrice * 5) / 100);
    assert.equal(Number(payout.netAmount), compliantPrice - Number(payout.fee));
    const earnings = await (await fetch(`${BASE_URL}/resale/earnings`, { headers: { Authorization: `Bearer ${sellerToken}` } })).json();
    const mine = earnings.data.payouts.find((x) => x.id === payout.id);
    assert.ok(mine, 'the seller sees it under Payments & refunds');
    assert.equal(mine.netAmount, Number(payout.netAmount));
    const sold = await prisma.notification.findFirst({ where: { userId: sellerId, type: 'RESALE_TICKET_SOLD' }, orderBy: { createdAt: 'desc' } });
    assert.match(sold.message, /resale fee/);
  });

  // 10. Verify seller no longer owns ticket and listing is marked SOLD
  await t.test('10. Atomic Ownership Transfer: Seller no longer holds ticket and listing is SOLD', async () => {
    // Seller's NFT list should not include this ticket anymore
    const sellerNFTsRes = await fetch(`${BASE_URL}/tickets/my-nfts`, {
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    const sellerNFTsData = await sellerNFTsRes.json();
    const stillPresentForSeller = sellerNFTsData.data.tickets.find((t) => t.id === testTicket.id);
    assert.equal(stillPresentForSeller, undefined);

    // Buyer's NFT list must include this ticket
    const buyerNFTsRes = await fetch(`${BASE_URL}/tickets/my-nfts`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    const buyerNFTsData = await buyerNFTsRes.json();
    const nowOwnedByBuyer = buyerNFTsData.data.tickets.find((t) => t.id === testTicket.id);
    assert.ok(nowOwnedByBuyer);

    const listing = await prisma.resaleListing.findUnique({ where: { id: relistedId } });
    assert.equal(listing.status, 'SOLD');
    assert.equal(listing.buyerId, buyerId);
    const history = await prisma.ticketTransferHistory.findFirst({ where: { ticketId: testTicket.id, transferType: 'P2P_RESALE' }, orderBy: { createdAt: 'desc' } });
    assert.equal(history?.toUserId, buyerId);
    assert.equal(Number(history?.price), Math.floor(Number(testTicket.price) * 1.08));

    // Attempting to buy an already SOLD listing fails
    const secondBuyRes = await fetch(`${BASE_URL}/resale/buy/${relistedId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sellerToken}` },
    });
    assert.equal(secondBuyRes.status, 409);
    assert.equal((await secondBuyRes.json()).code, 'LISTING_CLOSED');
  });
});
