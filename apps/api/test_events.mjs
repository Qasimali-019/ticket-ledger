import assert from 'node:assert';
import test from 'node:test';
import http from 'node:http';
import app from './src/app.js';
import prisma from './src/config/prisma.js';

test('MODULE 5 - Event Management, Ticket Tiers & Multi-Criteria Discovery Tests', async (t) => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api`;

  const getToken = async (email) => {
    const res = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Password@123' }),
    });
    const body = await res.json();
    return body.data.token;
  };

  const approvedOrgToken = await getToken('organizer@ticketledger.pk');
  const pendingOrgToken = await getToken('pending_organizer@ticketledger.pk');

  let pslEventId = '';

  // A published Karachi event of its own (seeded events may have passed), removed at the end with the event test 8 creates
  const run = Date.now();
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const approvedCompany = await prisma.company.findFirst({ where: { user: { email: 'organizer@ticketledger.pk' } }, select: { id: true } });
  const karachi = await prisma.event.create({ data: { companyId: approvedCompany.id, name: `Karachi Test Night ${run}`, description: 'Karachi city filter fixture', type: 'MUSIC_CONCERT', status: 'PUBLISHED', date: new Date(`${day(45)}T14:00:00Z`), time: '7:00 PM', city: 'Karachi', venue: `Test Arena ${run}` } });
  const cleanup = [karachi.id];
  t.after(async () => {
    await prisma.event.deleteMany({ where: { id: { in: cleanup } } });
    await prisma.$disconnect();
  });

  await t.test('1. Public discovery endpoint returns seeded Pakistani events', async () => {
    const res = await fetch(`${baseUrl}/events`);
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.ok(body.data.events.length >= 3);

    const psl = body.data.events.find(e => e.name.includes('PSL 2026 Final') || e.name.includes('PSL 10 Final') || e.name.includes('PSL'));
    assert.ok(psl);
    assert.strictEqual(psl.type, 'CRICKET_MATCH');
    assert.strictEqual(psl.city, 'Lahore');
    assert.ok(Number(psl.pricing.minPrice) > 0);
    assert.ok(Number(psl.pricing.maxPrice) >= Number(psl.pricing.minPrice));
    pslEventId = psl.id;
  });

  await t.test('2. Filter events by type (CRICKET_MATCH)', async () => {
    const res = await fetch(`${baseUrl}/events?type=CRICKET_MATCH`);
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.ok(body.data.events.every(e => e.type === 'CRICKET_MATCH'));
  });

  await t.test('3. Filter events by city (Karachi)', async () => {
    const res = await fetch(`${baseUrl}/events?city=Karachi`);
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.ok(body.data.events.length >= 1);
    assert.ok(body.data.events.every(e => e.city.toLowerCase() === 'karachi'));
  });

  await t.test('4. Keyword search across name, venue, description', async () => {
    const res = await fetch(`${baseUrl}/events?search=Atif`);
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.data.events.length, 1);
    assert.match(body.data.events[0].name, /Atif Aslam/);
  });

  await t.test('5. Price filter across ticket tiers (minPrice=10000)', async () => {
    const res = await fetch(`${baseUrl}/events?minPrice=10000`);
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.ok(body.data.events.every(e => e.pricing.maxPrice >= 10000));
  });

  await t.test('6. Retrieve public event details with tiers and organizer info', async () => {
    const res = await fetch(`${baseUrl}/events/${pslEventId}`);
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.ok(body.data.event.company.companyName.includes('Pakistan Cricket Board') || body.data.event.company.companyName.includes('PCB'));
    assert.ok(body.data.event.tiers.length >= 3);
  });

  await t.test('7. Unapproved organizer blocked from creating an event', async () => {
    // Ensure company is in PENDING state
    await prisma.company.updateMany({
      where: { user: { email: 'pending_organizer@ticketledger.pk' } },
      data: { status: 'PENDING' },
    });

    const res = await fetch(`${baseUrl}/events`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pendingOrgToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Unapproved Match',
        description: 'Should be blocked by requireApprovedOrganizer',
        type: 'CRICKET_MATCH',
        date: '2026-11-20T14:00:00Z',
        time: '2:00 PM',
        city: 'Karachi',
        venue: 'National Stadium',
        tiers: [{ name: 'General', price: 1000, totalQuantity: 100 }],
      }),
    });
    assert.strictEqual(res.status, 403);
  });

  let createdEventId = '';

  await t.test('8. Approved organizer creates new event with ticket tiers', async () => {
    const res = await fetch(`${baseUrl}/events`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${approvedOrgToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Pakistan vs India Kabaddi World Cup Clash',
        description: 'Traditional circle style kabaddi championship exhibition clash at Iqbal Stadium Faisalabad.',
        type: 'KABADDI',
        date: day(40),
        time: '16:00',
        endDate: day(40),
        endTime: '20:00',
        city: 'Faisalabad',
        venue: `Iqbal Stadium Test Court ${run}`,
        status: 'PUBLISHED',
        tiers: [
          { name: 'Standard Stand', price: 800, totalQuantity: 1500 },
          { name: 'Ring-Side VIP', price: 2500, totalQuantity: 200 },
        ],
      }),
    });
    const body = await res.json();
    assert.strictEqual(res.status, 201);
    assert.strictEqual(body.data.event.name, 'Pakistan vs India Kabaddi World Cup Clash');
    assert.strictEqual(body.data.event.type, 'KABADDI');
    assert.strictEqual(body.data.event.tiers.length, 2);
    createdEventId = body.data.event.id;
    cleanup.push(createdEventId);
  });

  await t.test('8b. Taken dates of a venue: listed for that venue only, a clash is refused, another venue is fine', async () => {
    const auth = { Authorization: `Bearer ${approvedOrgToken}`, 'Content-Type': 'application/json' };
    const court = `Iqbal Stadium Test Court ${run}`;
    const dates = async (q) => {
      const r = await fetch(`${baseUrl}/events/venue-dates?${new URLSearchParams({ city: 'Faisalabad', venue: court, from: day(30), to: day(50), ...q })}`, { headers: auth });
      return { status: r.status, body: await r.json() };
    };
    const taken = (await dates({ venue: court.toUpperCase() })).body.data.bookings;
    assert.deepStrictEqual(taken.map((x) => [x.start, x.end]), [[`${day(40)}T11:00:00.000Z`, `${day(40)}T15:00:00.000Z`]], '4 to 8 PM in Pakistan');
    assert.strictEqual(taken[0].own, true);
    assert.deepStrictEqual((await dates({ excludeEventId: createdEventId })).body.data.bookings, [], 'the event being edited does not grey its own date');
    assert.deepStrictEqual((await dates({ venue: `Other Court ${run}` })).body.data.bookings, []);
    assert.deepStrictEqual((await dates({ from: day(41) })).body.data.bookings, []);
    assert.strictEqual((await dates({ venue: '' })).status, 400);
    assert.strictEqual((await fetch(`${baseUrl}/events/venue-dates?city=Faisalabad&venue=x1&from=${day(30)}&to=${day(50)}`)).status, 401, 'organizers only');

    const create = async (venue, time, endTime) => {
      const r = await fetch(`${baseUrl}/events`, { method: 'POST', headers: auth, body: JSON.stringify({ name: `Venue clash ${time} ${venue}`, description: 'Same venue, same day', type: 'KABADDI', date: day(40), time, endDate: day(40), endTime, city: 'Faisalabad', venue, tiers: [{ name: 'Standard', price: 800, totalQuantity: 10 }] }) });
      const body = await r.json();
      if (body.data?.event) cleanup.push(body.data.event.id);
      return { status: r.status, body };
    };
    const clash = await create(court, '18:00', '21:00');
    assert.strictEqual(clash.status, 409);
    assert.match(clash.body.message, /booked at this venue from 4:00 PM to 8:00 PM/);
    assert.strictEqual((await create(court, '21:00', '23:00')).status, 201, 'same venue and day, an hour later');
    assert.strictEqual((await create(`Other Court ${run}`, '16:00', '20:00')).status, 201, 'same date and time, different venue');
  });

  await t.test('9. Reject event creation without ticket tiers', async () => {
    const res = await fetch(`${baseUrl}/events`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${approvedOrgToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Invalid Tierless Event',
        description: 'No ticket tiers provided in payload',
        type: 'BOXING',
        date: '2026-12-01T18:00:00Z',
        time: '6:00 PM',
        city: 'Lahore',
        venue: 'Expo Centre',
        tiers: [],
      }),
    });
    assert.strictEqual(res.status, 400);
  });

  await t.test('10. Organizer updates event status to PAUSED and PUBLISHED', async () => {
    await prisma.event.update({ where: { id: createdEventId }, data: { status: 'PUBLISHED', approvedAt: new Date() } });

    const res = await fetch(`${baseUrl}/events/${createdEventId}/status`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${approvedOrgToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status: 'PAUSED' }),
    });
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.data.event.status, 'PAUSED');
  });

  await t.test('11. Organizer lists their hosted events', async () => {
    const res = await fetch(`${baseUrl}/events/organizer/my-events`, {
      headers: { Authorization: `Bearer ${approvedOrgToken}` },
    });
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.ok(body.data.events.length >= 2);
  });

  await new Promise((resolve) => server.close(resolve));
});
