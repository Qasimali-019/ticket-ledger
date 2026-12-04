import assert from 'node:assert/strict';
import test from 'node:test';
import prisma from './src/config/prisma.js';
import { eventFixture, PASSWORD } from './test_fixtures/eventFixture.js';
import { fakeSafepay } from './test_fixtures/fakeSafepay.js';

const BASE_URL = process.env.TEST_API_URL || 'http://localhost:5000/api';

// Its own upcoming event and ticket, and Customer B made in the database (test_fixtures/eventFixture.js)
const fixture = eventFixture('Transfer Test Event');
// Resale is paid through Safepay since scope 6.8; the sandbox server has none, so the purchase runs here with a
// Safepay stand-in (test_fixtures/fakeSafepay.js)
const safepay = await fakeSafepay();

test('MODULE 11 - Ticket Transfer, Controlled Resale & Anti-Scalping Tests', async (t) => {
  let customerAToken = null;
  let customerAUser = null;
  let customerBToken = null;
  let customerBUser = null;
  let staffToken = null;
  let testTicketA = null;
  let testTicketB = null;
  let activeEventId = null;
  let resaleListingId = null;
  let originalPrice = 0;
  let oldTicketNonce = null;
  let oldTicketPass = null; // the signed pass Customer A held before the resale
  t.after(() => fixture.retire());

  // 1. Authenticate Customer A
  await t.test('1. Authenticate Customer A (Original Ticket Holder)', async () => {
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
    assert.ok(data.data.token);
    customerAToken = data.data.token;
    customerAUser = data.data.user;
  });

  // 2. Authenticate Gate Staff
  await t.test('2. Authenticate Gate Staff for turnstile scanner checks', async () => {
    const res = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'staff@ticketledger.pk',
        password: 'Password@123',
      }),
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    staffToken = data.data.token;
  });

  // 3. Register Customer B (Recipient / Buyer)
  await t.test('3. Create fresh Customer B account (Recipient / Buyer)', async () => {
    const uniqueEmail = (await fixture.createCustomer('buyer', 'Bilal Khan')).email;
    const loginRes = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: uniqueEmail, password: PASSWORD }),
    });
    const loginData = await loginRes.json();
    assert.equal(loginRes.status, 200);
    customerBToken = loginData.data.token;
    customerBUser = loginData.data.user;
  });

  // 4. Customer A identifies active tickets and cancels any active listing on it to ensure clean slate
  await t.test('4. Identify active tickets in Customer A wallet', async () => {
    // Check and cancel any existing active resale listings for Customer A
    const listingsRes = await fetch(`${BASE_URL}/resale/my-listings`, {
      headers: { Authorization: `Bearer ${customerAToken}` },
    });
    const listingsData = await listingsRes.json();
    if (listingsData.data?.listings) {
      for (const listing of listingsData.data.listings) {
        if (listing.status === 'ACTIVE') {
          await fetch(`${BASE_URL}/resale/cancel/${listing.id}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${customerAToken}` },
          });
        }
      }
    }

    const fixtureTicketId = (await fixture.futureTicket('customer@ticketledger.pk')).ticket.id;
    const res = await fetch(`${BASE_URL}/tickets/wallet`, {
      headers: { Authorization: `Bearer ${customerAToken}` },
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.ok(data.data.tickets.length >= 1, 'Customer A should have at least 1 ticket');

    // The upcoming fixture ticket (resale and transfer are allowed only before the event starts)
    testTicketA = data.data.tickets.find((tk) => tk.id === fixtureTicketId);
    assert.ok(testTicketA, 'Customer A sees the upcoming fixture ticket');
    assert.equal(testTicketA.status, 'ACTIVE');
    activeEventId = testTicketA.event.id;
    originalPrice = Number(testTicketA.price);
    oldTicketNonce = testTicketA.qr.nonce;
    const { signPass } = await import('./src/services/qrPassService.js');
    oldTicketPass = signPass(await prisma.ticket.findUnique({ where: { id: testTicketA.id } }));

    assert.ok(testTicketA.id);
    assert.ok(activeEventId);
    assert.ok(originalPrice > 0);
  });

  // 5. Customer B joins the waitlist for this event
  await t.test('5. Customer B joins event waitlist', async () => {
    const res = await fetch(`${BASE_URL}/events/${activeEventId}/waitlist`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${customerBToken}`,
        'Content-Type': 'application/json',
      },
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.success, true);
    assert.ok(data.data.waitlistId);

    // Verify waitlist status check endpoint
    const statusRes = await fetch(`${BASE_URL}/events/${activeEventId}/waitlist`, {
      headers: { Authorization: `Bearer ${customerBToken}` },
    });
    const statusData = await statusRes.json();
    assert.equal(statusRes.status, 200);
    assert.equal(statusData.data.onWaitlist, true);
    assert.ok(statusData.data.totalWaitlistCount >= 1);
  });

  // 6. Anti-Scalping Enforcement: Attempt listing ticket above 110% price ceiling
  await t.test('6. Enforce 110% Anti-Scalping cap (Reject price > 110%)', async () => {
    const predatoryPrice = Math.floor(originalPrice * 1.5); // 150%
    const res = await fetch(`${BASE_URL}/resale/list`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${customerAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ticketId: testTicketA.id,
        resalePrice: predatoryPrice,
      }),
    });
    const data = await res.json();
    assert.equal(res.status, 400);
    assert.equal(data.success, false);
    assert.match(data.message, /Anti-scalping violation/i);
  });

  // 7. Legitimate resale listing within 110% cap triggers waitlist notification
  await t.test('7. List ticket within 110% ceiling and notify waitlist users', async () => {
    const compliantPrice = Math.floor(originalPrice * 1.05); // 105%
    const res = await fetch(`${BASE_URL}/resale/list`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${customerAToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ticketId: testTicketA.id,
        resalePrice: compliantPrice,
      }),
    });
    const data = await res.json();
    assert.equal(res.status, 201);
    assert.equal(data.success, true);
    assert.ok(data.data.listing.id);
    resaleListingId = data.data.listing.id;
  });

  // 8. Customer B (first on the waitlist) is offered the listing, pays through Safepay and receives the ticket
  await t.test('8. Waitlisted Customer B is offered the listing, pays via Safepay; ownership moves & old QR dies', async () => {
    const offersRes = await fetch(`${BASE_URL}/resale/offers`, {
      headers: { Authorization: `Bearer ${customerBToken}` },
    });
    const offersData = await offersRes.json();
    assert.equal(offersRes.status, 200);
    const offer = offersData.data.offers.find((o) => o.listingId === resaleListingId || o.listing?.id === resaleListingId);
    assert.ok(offer, 'the waitlisted customer is offered the new listing first');

    const { start, out } = await safepay.buy(customerBUser.id, resaleListingId);
    assert.equal(safepay.paidAmount(start), Math.floor(originalPrice * 1.05) * 100, 'paid exactly the listing price');
    assert.equal(out.status, 'COMPLETED');

    const ticket = await prisma.ticket.findUnique({ where: { id: testTicketA.id } });
    assert.equal(ticket.userId, customerBUser.id);
    // Nonce must have changed to invalidate seller's QR pass
    assert.notEqual(ticket.qrNonce, oldTicketNonce);
    testTicketB = ticket;
  });

  // 9. Customer B transfers the ticket back to Customer A: an invitation, which moves nothing until A accepts
  await t.test('9. Customer B invites Customer A by email; the ticket moves only when A accepts', async () => {
    const previousNonce = testTicketB.qrNonce;
    const res = await fetch(`${BASE_URL}/tickets/transfer`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${customerBToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ticketId: testTicketB.id,
        recipientEmail: customerAUser.email,
      }),
    });
    const data = await res.json();
    assert.equal(res.status, 201);
    assert.equal(data.success, true);
    assert.equal(data.data.status, 'PENDING');
    assert.equal(data.data.recipient.email, customerAUser.email);
    const requestId = data.data.id;

    // Not moved yet: B still holds it with the same QR
    let ticket = await prisma.ticket.findUnique({ where: { id: testTicketB.id } });
    assert.equal(ticket.userId, customerBUser.id);
    assert.equal(ticket.qrNonce, previousNonce);

    // A sees the invitation and accepts it
    const inbox = await (await fetch(`${BASE_URL}/tickets/transfers`, { headers: { Authorization: `Bearer ${customerAToken}` } })).json();
    assert.ok(inbox.data.incoming.some((r) => r.id === requestId && r.status === 'PENDING'));
    const acceptRes = await fetch(`${BASE_URL}/tickets/transfers/${requestId}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${customerAToken}` },
    });
    const accepted = await acceptRes.json();
    assert.equal(acceptRes.status, 200);
    assert.equal(accepted.data.ticketId, testTicketB.id);
    assert.equal(accepted.data.simulated, true, 'sandbox: the NFT move is simulated (on-chain transfer: test_nft_chain_e2e)');

    ticket = await prisma.ticket.findUnique({ where: { id: testTicketB.id } });
    assert.equal(ticket.userId, customerAUser.id);
    assert.notEqual(ticket.qrNonce, previousNonce, 'a new QR is issued');
    assert.equal(ticket.qrVersion, testTicketB.qrVersion + 1);

    // An answered invitation cannot be accepted twice
    const again = await fetch(`${BASE_URL}/tickets/transfers/${requestId}/accept`, { method: 'POST', headers: { Authorization: `Bearer ${customerAToken}` } });
    assert.equal(again.status, 409);
  });

  // 10. Verify ticket transfer audit history (complete provenance chain)
  await t.test('10. Verify complete Ticket Provenance / Transfer History', async () => {
    const res = await fetch(`${BASE_URL}/tickets/${testTicketA.id}/transfer-history`, {
      headers: { Authorization: `Bearer ${customerAToken}` },
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.success, true);
    assert.ok(data.data.totalTransfers >= 2);

    const history = data.data.history;
    const directTransfer = history.find((h) => h.transferType === 'DIRECT_TRANSFER');
    const p2pResale = history.find((h) => h.transferType === 'P2P_RESALE');

    assert.ok(directTransfer, 'Direct transfer record must exist in history');
    assert.ok(p2pResale, 'P2P Resale record must exist in history');
    assert.equal(directTransfer.toUserId, customerAUser.id);
    assert.equal(p2pResale.toUserId, customerBUser.id);
  });

  // 11. Verify personal transfer history for user
  await t.test('11. Customer retrieves personal transfer history (sent & received)', async () => {
    const res = await fetch(`${BASE_URL}/tickets/my-transfers`, {
      headers: { Authorization: `Bearer ${customerAToken}` },
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.success, true);
    assert.ok(data.data.sentCount >= 0);
    assert.ok(data.data.receivedCount >= 1);
  });

  // 12. Invalidate old QR code: the gate check (checkinService.evaluate, used by POST /api/checkin/scan and the
  // offline sync) refuses the previous owner's pass. The old POST /api/gate/scan turnstile route is retired.
  await t.test('12. Gate check rejects the invalidated old QR code from the previous owner', async () => {
    const { evaluate } = await import('./src/services/checkinService.js');
    // Scanned while the gates are open (a minute after the start), so only the QR itself decides
    const event = await prisma.event.findUnique({ where: { id: activeEventId } });
    const verdict = await evaluate(oldTicketPass, activeEventId, { at: new Date(new Date(event.startsAt).getTime() + 60 * 1000) });
    assert.equal(verdict.result, 'RED');
    assert.match(verdict.reason, /Old QR/);

    const res = await fetch(`${BASE_URL}/gate/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
      body: JSON.stringify({ payload: oldTicketPass, gateNumber: 'GATE_NORTH_3' }),
    });
    assert.equal(res.status, 410, 'retired turnstile route admits nothing');
  });
});
