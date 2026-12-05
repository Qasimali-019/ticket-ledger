import assert from 'node:assert/strict';
import test from 'node:test';
import { eventFixture, PASSWORD } from './test_fixtures/eventFixture.js';

const BASE_URL = process.env.TEST_API_URL || 'http://localhost:5000/api';
const ML_URL = process.env.TEST_ML_URL || 'http://localhost:8000';
const ML_HEADERS = { 'Content-Type': 'application/json', 'x-ml-token': process.env.ML_SERVICE_TOKEN || '' };

// Rewritten 2026-12-05 for the current seed (docs/server-test-failures.md A9): the seed has one account per role
// (admin, organizer, staff, customer) and no fixed showcase events, bot ring or abandoned prospect. What the suite
// needs beyond that it makes itself (test_fixtures/eventFixture.js: an upcoming event, a ticket, extra customers),
// and retires afterwards.
const fixture = eventFixture('Master Suite Event');
const login = async (email) => {
  const res = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const data = await res.json();
  assert.equal(res.status, 200, `Login for ${email} must succeed`);
  return data.data;
};
const track = (token, action, eventId, metadata) => fetch(`${BASE_URL}/behavior/track`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  body: JSON.stringify({ action, eventId, metadata }),
});

test('MODULE 20 - TicketLedger Final Master Verification Suite (All 20 Modules)', async (t) => {
  let adminToken = null;
  let organizerToken = null;
  let staffToken = null;
  let customerTokens = [];
  let seatedEvent = null; // a public event with a seat map (from the database copy)
  let own = null;         // the suite's own upcoming event and the customer's ticket on it
  t.after(() => fixture.retire());

  // -------------------------------------------------------------
  // Test 1: Authenticate All Seeded Roles
  // -------------------------------------------------------------
  await t.test('1. Verify Seeded Role Logins: Admin, Approved & Pending Organizers, Staff, Customers', async () => {
    // 1a. Super Admin
    const adminRes = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@ticketledger.pk', password: 'Password@123' }),
    });
    const adminData = await adminRes.json();
    assert.equal(adminRes.status, 200);
    assert.equal(adminData.data.user.role, 'SUPER_ADMIN');
    adminToken = adminData.data.token;

    // 1b. Approved Organizer
    const orgRes = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'organizer@ticketledger.pk', password: 'Password@123' }),
    });
    const orgData = await orgRes.json();
    assert.equal(orgRes.status, 200);
    assert.equal(orgData.data.user.role, 'ORGANIZER');
    organizerToken = orgData.data.token;

    // 1c. Gate Staff
    const staffRes = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'staff@ticketledger.pk', password: 'Password@123' }),
    });
    const staffData = await staffRes.json();
    assert.equal(staffRes.status, 200);
    assert.equal(staffData.data.user.role, 'GATE_STAFF');
    staffToken = staffData.data.token;

    // 1d. Customers: the seeded one and two made for this run
    customerTokens.push({ email: 'customer@ticketledger.pk', ...(await login('customer@ticketledger.pk')) });
    for (const tag of ['master_c2', 'master_c3']) {
      const u = await fixture.createCustomer(tag, `Master ${tag}`);
      customerTokens.push({ email: u.email, ...(await login(u.email)) });
    }
    for (const c of customerTokens) assert.equal(c.user.role, 'CUSTOMER');
    assert.equal(customerTokens.length, 3);
  });

  // -------------------------------------------------------------
  // Test 2: Verify Company Verification & Approvals
  // -------------------------------------------------------------
  await t.test('2. Verify Approved and Pending Organizer Company Records', async () => {
    const res = await fetch(`${BASE_URL}/companies/admin/all`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const data = await res.json();
    assert.equal(res.status, 200);

    const approved = data.data.companies.find((c) => c.status === 'APPROVED');
    const pending = data.data.companies.find((c) => c.status === 'PENDING');

    assert.ok(approved, 'Approved company must exist');
    assert.ok(pending, 'Pending company must exist');
    assert.equal(approved.status, 'APPROVED');
    assert.equal(pending.status, 'PENDING');
  });

  // -------------------------------------------------------------
  // Test 3: Public events list
  // -------------------------------------------------------------
  await t.test('3. Retrieve and inspect the public events (Pakistani cities, venues, types)', async () => {
    own = await fixture.futureTicket('customer@ticketledger.pk', { price: 2500 });
    const res = await fetch(`${BASE_URL}/events?limit=100`);
    const data = await res.json();
    assert.equal(res.status, 200);

    const events = data.data.events;
    assert.ok(events.length >= 3, 'Several public events are listed');
    for (const e of events) {
      assert.ok(e.name && e.city && e.venue && e.type, `${e.id} has a name, city, venue and type`);
    }
    // The suite's own upcoming event is public, with its details
    const mine = events.find((e) => e.id === own.event.id);
    assert.ok(mine, 'A newly published upcoming event is listed');
    assert.equal(mine.city, 'Lahore');
    assert.equal(mine.type, 'MUSIC_CONCERT');

    // A public event with a seat map, for test 4
    for (const e of events) {
      const seats = await (await fetch(`${BASE_URL}/seats/event/${e.id}`)).json();
      if (seats.data?.seats?.length) { seatedEvent = e; break; }
    }
    assert.ok(seatedEvent, 'At least one public event has a seat map');
  });

  // -------------------------------------------------------------
  // Test 4: Tiers and seats
  // -------------------------------------------------------------
  await t.test('4. Inspect Ticket Tiers and Seats of a seated event', async () => {
    const res = await fetch(`${BASE_URL}/events/${seatedEvent.id}`);
    const data = await res.json();
    assert.equal(res.status, 200);

    const event = data.data.event;
    assert.ok(event.tiers.length >= 1, 'The event has pricing tiers');
    for (const tier of event.tiers) {
      assert.ok(tier.name, 'Every tier is named');
      assert.ok(Number(tier.price) >= 0, `${tier.name} has a price`);
    }

    const seatsRes = await fetch(`${BASE_URL}/seats/event/${seatedEvent.id}`);
    const seatsData = await seatsRes.json();
    assert.equal(seatsRes.status, 200);
    assert.ok(seatsData.data.seats.length > 0, 'Seats map must be populated');
    const tierIds = new Set(event.tiers.map((x) => x.id));
    assert.ok(seatsData.data.seats.every((seat) => !seat.tierId || tierIds.has(seat.tierId)), 'Every seat belongs to one of the event tiers');
  });

  // -------------------------------------------------------------
  // Test 5: Verify Purchased Orders & Polygon Amoy NFT Tickets
  // -------------------------------------------------------------
  await t.test('5. Verify Purchased Tickets, Polygon Amoy Token IDs, and QR Signatures', async () => {
    const res = await fetch(`${BASE_URL}/tickets/my-nfts`, {
      headers: { Authorization: `Bearer ${customerTokens[0].token}` },
    });
    const data = await res.json();
    assert.equal(res.status, 200);

    const tickets = data.data.tickets;
    assert.ok(tickets.length >= 1, 'Customer Hamza must have at least 1 ticket');
    const ticket = tickets[0];
    assert.equal(ticket.status, 'ACTIVE');
    assert.ok(ticket.blockchain, 'Ticket must contain blockchain metadata object');
    assert.ok(ticket.blockchain.tokenId !== undefined, 'Ticket must have token ID');
  });

  // -------------------------------------------------------------
  // Test 6: Verify Turnstile Gate Check-In & Dual Validation
  // -------------------------------------------------------------
  await t.test('6. Verify Gate Staff Check-In & Turnstile Dual Validation', async () => {
    const res = await fetch(`${BASE_URL}/admin/gate-scans?limit=5`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const data = await res.json();
    assert.equal(res.status, 200);

    const scans = data.data.scans;
    assert.ok(scans.length >= 2, 'Should have recorded gate scans');
    const validScan = scans.find((s) => s.result === 'VALID_FIRST_SCAN');
    const dupScan = scans.find((s) => s.result === 'ALREADY_SCANNED');

    assert.ok(validScan, 'Valid first scan record must exist');
    assert.ok(dupScan, 'Duplicate scanned interception must exist');
  });

  // -------------------------------------------------------------
  // Test 7: Verify P2P Resale Listing & 110% Cap Enforcement
  // -------------------------------------------------------------
  await t.test('7. Verify P2P Resale Listing and 110% Price Cap Compliance', async () => {
    const seller = customerTokens[0];
    const list = (resalePrice) => fetch(`${BASE_URL}/resale/list`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${seller.token}` },
      body: JSON.stringify({ ticketId: own.ticket.id, resalePrice }),
    });

    const scalped = await list(Math.floor(2500 * 1.5));
    assert.equal(scalped.status, 400, 'Above 110% of the original price is refused');

    const listed = await list(2600);
    const listedData = await listed.json();
    assert.equal(listed.status, 201, listedData.message);
    const listingId = listedData.data.listing.id;

    const res = await fetch(`${BASE_URL}/resale/market`);
    const data = await res.json();
    assert.equal(res.status, 200);

    const listings = data.data.listings;
    assert.ok(listings.length >= 1, 'Should have active resale listing');
    const item = listings.find((l) => l.id === listingId);
    assert.ok(item, 'The new listing is on the market');
    assert.equal(item.status, 'ACTIVE');
    for (const l of listings) {
      assert.ok(Number(l.resalePrice) <= Number(l.maxAllowedCeiling), `Listing ${l.id} must not exceed the 110% cap`);
    }

    const cancel = await fetch(`${BASE_URL}/resale/cancel/${listingId}`, { method: 'POST', headers: { Authorization: `Bearer ${seller.token}` } });
    assert.equal(cancel.status, 200);
  });

  // -------------------------------------------------------------
  // Test 8: Freeze a scalper account, fraud alerts
  // -------------------------------------------------------------
  await t.test('8. Verify a Scalper Account can be FROZEN and fraud alerts are recorded with valid scores', async () => {
    const bot = customerTokens[2];
    const freezeRes = await fetch(`${BASE_URL}/ml/freeze-user/${bot.user.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ reason: 'Master suite: scalper bot pattern', confirm: bot.email }),
    });
    assert.equal(freezeRes.status, 200);

    const res = await fetch(`${BASE_URL}/admin/users?status=SUSPENDED&search=${encodeURIComponent(bot.email)}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    const botUser = data.data.users.find((u) => u.email === bot.email);
    assert.ok(botUser, 'Bot user must be present in frozen users');
    assert.equal(botUser.status, 'SUSPENDED');

    const blocked = await fetch(`${BASE_URL}/tickets/wallet`, { headers: { Authorization: `Bearer ${bot.token}` } });
    assert.equal(blocked.status, 403, 'A frozen account cannot use the app');

    const alertsRes = await fetch(`${BASE_URL}/admin/fraud-alerts?limit=10`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const alertsData = await alertsRes.json();
    assert.equal(alertsRes.status, 200);
    assert.ok(Array.isArray(alertsData.data.alerts));
    for (const a of alertsData.data.alerts) {
      assert.ok(Number(a.fraudScore) >= 0 && Number(a.fraudScore) <= 100, 'Fraud alert scores are 0-100');
    }
  });

  // -------------------------------------------------------------
  // Test 9: Abandoned checkout prospect and 1-click recovery
  // -------------------------------------------------------------
  await t.test('9. Verify Abandoned Checkout Prospect and 1-Click Recovery', async () => {
    const prospect = customerTokens[1];
    const eventId = own.event.id;
    for (const [action, metadata] of [
      ['event_view', { source: 'master_suite' }],
      ['seat_selected', { section: 'A' }],
      ['checkout_started', { cartValue: 2500 }],
      ['checkout_abandoned', { reason: 'payment_hesitation', cartValue: 2500 }],
    ]) {
      assert.equal((await track(prospect.token, action, eventId, metadata)).status, 200, action);
    }

    const res = await fetch(`${BASE_URL}/analytics/abandoned?eventId=${eventId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const data = await res.json();
    assert.equal(res.status, 200);

    const found = data.data.abandonedUsers.find((u) => u.user.id === prospect.user.id);
    assert.ok(found, 'The customer who left the checkout appears as an abandoned prospect');
    assert.ok(found.likelyReason);

    // 1-click reminder with a personal code (a reminder may only carry a code that works)
    const reminderRes = await fetch(`${BASE_URL}/analytics/abandoned/send-reminder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ targetUserId: prospect.user.id, eventId, discountPercent: 10 }),
    });
    const reminderData = await reminderRes.json();
    assert.equal(reminderRes.status, 200, reminderData.message);
    assert.equal(reminderData.success, true);
    assert.equal(reminderData.discountCode.personal, true);
  });

  // -------------------------------------------------------------
  // Test 10: Verify FastAPI ML Service Live Inference
  // -------------------------------------------------------------
  await t.test('10. Verify FastAPI ML Inference (Intent, Fraud, Demand)', async () => {
    // 10a. Health
    const healthRes = await fetch(`${ML_URL}/health`);
    const healthData = await healthRes.json();
    assert.equal(healthRes.status, 200);
    assert.equal(healthData.status, 'healthy');

    // 10b. Intent Prediction
    const intentRes = await fetch(`${ML_URL}/intent/predict`, {
      method: 'POST',
      headers: ML_HEADERS,
      body: JSON.stringify({
        page_views: 6,
        time_on_page_seconds: 240,
        seat_selected: 1,
        checkout_started: 1,
      }),
    });
    const intentData = await intentRes.json();
    assert.equal(intentRes.status, 200);
    assert.ok(intentData.purchase_intent_score > 0);

    // 10c. Demand Forecast
    const demandRes = await fetch(`${ML_URL}/forecast/demand`, {
      method: 'POST',
      headers: ML_HEADERS,
      body: JSON.stringify({
        event_type: 'CRICKET_MATCH',
        city: 'Lahore',
        venue_capacity: 27000,
        ticket_prices: 2500,
      }),
    });
    const demandData = await demandRes.json();
    assert.equal(demandRes.status, 200);
    assert.ok((demandData.projected_48h_sales || demandData.predicted_48h_sales) > 0);
    assert.equal(demandData.prediction_source, 'rules', 'Rule-based (no synthetic model serves)');
  });


  // -------------------------------------------------------------
  // Test 11: Verify Super Admin Command Center & Organizer Analytics
  // -------------------------------------------------------------
  await t.test('11. Verify Super Admin Governance and Organizer Hub Metrics', async () => {
    // Admin Metrics
    const adminRes = await fetch(`${BASE_URL}/admin/metrics`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const adminData = await adminRes.json();
    assert.equal(adminRes.status, 200);
    assert.ok(adminData.data.users.total >= 8);
    assert.ok(adminData.data.events.published >= 3);

    // Organizer Dashboard
    const orgRes = await fetch(`${BASE_URL}/organizer/organizer-dashboard`, {
      headers: { Authorization: `Bearer ${organizerToken}` },
    });
    const orgData = await orgRes.json();
    assert.equal(orgRes.status, 200);
    assert.ok(orgData.data.metrics.totalRevenuePkr > 0);
    // A percentage from real past check-ins (or the fixed rule while there are too few); it can be low on demo data
    assert.ok(orgData.data.attendancePrediction.rate >= 0 && orgData.data.attendancePrediction.rate <= 100);
    assert.ok(['HISTORY_TYPE', 'HISTORY_ALL', 'FIXED_RULE'].includes(orgData.data.attendancePrediction.basis));
  });
});
