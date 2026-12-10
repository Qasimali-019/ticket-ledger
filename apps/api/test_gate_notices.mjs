// What gate staff are told on their phone (services/gateNotices.js + pushService.js): every kind of notice, who gets
// it, that nobody gets it twice, and that it reaches the registered phone. Nothing leaves the machine: the Expo
// transport is replaced. Needs a migrated database; creates its own company, event and users (removed after).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

process.env.NODE_ENV = 'test';
const prisma = (await import('./src/config/prisma.js')).default;
const push = await import('./src/services/pushService.js');
const notices = await import('./src/services/gateNotices.js');
const gates = await import('./src/services/gateService.js');
const { requestDeviceAction } = await import('./src/services/gateDiagnosticsService.js');
const { postponeEvent } = await import('./src/services/eventLifecycleService.js');
const { createBroadcast } = await import('./src/services/broadcastService.js');

const run = crypto.randomBytes(4).toString('hex');
const token = (n) => `ExponentPushToken[${n}_${run}_abcdef]`;
const phone = []; // messages the phones received
let refuse = null; // a token Expo reports as gone
push.setPushTransport(async (url, body) => {
  if (url.includes('getReceipts')) return {};
  return body.map((m) => {
    if (m.to === refuse) return { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } };
    phone.push(m);
    return { status: 'ok', id: crypto.randomUUID() };
  });
});
const settle = () => new Promise((r) => { setTimeout(r, 250); });
const received = async (who) => { await settle(); const out = phone.filter((m) => m.to === token(who)); phone.length = 0; return out; };
const all = async () => { await settle(); return phone.splice(0); };

const u = {};
let company;
let event;
let north;
let south;
let device;
const req = () => ({ user: u.owner, ip: null, headers: {}, get: () => null });

test.before(async () => {
  for (const [n, role] of [['owner', 'ORGANIZER'], ['ali', 'GATE_STAFF'], ['sara', 'GATE_STAFF'], ['other', 'GATE_STAFF']]) {
    u[n] = await prisma.user.create({ data: { name: n, email: `gn_${n}_${run}@example.com`, passwordHash: 'x', role, status: 'ACTIVE', emailVerifiedAt: new Date(), isVerified: true, emailNotifications: false } });
  }
  company = await prisma.company.create({ data: { userId: u.owner.id, companyName: `Notice Org ${run}`, ownerName: 'owner', phone: '+923001112223', email: u.owner.email, city: 'Lahore', ntnCnic: '1234567-8', documentUrl: '/x.pdf', status: 'APPROVED' } });
  const start = new Date(Date.now() + 2 * 3600000);
  event = await prisma.event.create({ data: { companyId: company.id, name: `Notice Event ${run}`, description: 'test', type: 'MUSIC_CONCERT', status: 'PUBLISHED', date: start, startsAt: start, endsAt: new Date(start.getTime() + 3 * 3600000), time: '19:00', city: 'Lahore', venue: 'Hall' } });
  for (const n of ['ali', 'sara', 'other']) {
    await prisma.organizationMember.create({ data: { companyId: company.id, userId: u[n].id, role: 'GATE_STAFF', status: 'ACTIVE' } });
    await push.registerPhone(prisma, u[n].id, { token: token(n), platform: 'android' });
  }
  for (const n of ['ali', 'sara']) await prisma.staffEventAssignment.create({ data: { staffId: u[n].id, eventId: event.id, assignedById: u.owner.id } });
  north = await prisma.eventGate.create({ data: { eventId: event.id, name: 'Gate North', type: 'ENTRY', capacityPerHour: 40 } });
  south = await prisma.eventGate.create({ data: { eventId: event.id, name: 'Gate South', type: 'ENTRY', capacityPerHour: 400 } });
  device = await prisma.gateDevice.create({ data: { companyId: company.id, deviceKey: `dev-${run}`, name: 'Phone 1', registeredById: u.ali.id, lastUserId: u.ali.id, lastEventId: event.id, lastGate: 'Gate North', lastSeenAt: new Date(), appVersion: 'gate-mobile-1.0.0' } });
});

test.after(async () => {
  const ids = Object.values(u).map((x) => x.id);
  if (event) {
    await prisma.checkIn.deleteMany({ where: { eventId: event.id } });
    await prisma.gateException.deleteMany({ where: { eventId: event.id } });
    await prisma.eventReminderDelivery.deleteMany({ where: { eventId: event.id } });
  }
  await prisma.auditLog.deleteMany({ where: { OR: [{ userId: { in: ids } }, { companyId: company?.id }] } });
  await prisma.broadcast.deleteMany({ where: { sentById: { in: ids } } });
  if (company) {
    await prisma.gateDevice.deleteMany({ where: { companyId: company.id } });
    await prisma.event.deleteMany({ where: { companyId: company.id } });
    await prisma.organizationMember.deleteMany({ where: { companyId: company.id } });
    await prisma.company.delete({ where: { id: company.id } });
  }
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

const scans = (gate, n, minutesAgo = 5) => prisma.checkIn.createMany({ data: Array.from({ length: n }, () => ({ eventId: event.id, staffId: u.ali.id, gate: gate.name, gateId: gate.id, result: 'GREEN', reason: 'ok', scannedAt: new Date(Date.now() - minutesAgo * 60000) })) });

test('high traffic: the busy gate is told where to send guests, the quiet gate that they are coming, once', async () => {
  await gates.setStaffGates(req(), event, u.sara.id, [south.id]);
  assert.match((await received('sara'))[0].title, /Your gate: Gate South/);
  await scans(north, 4);
  assert.equal((await notices.runGateTraffic(new Date(), { eventId: event.id })).alerts, 0, 'a handful of scans is not a queue');
  await scans(north, 6); // 10 in 15 minutes = 40 an hour = 100% of 40
  const now = new Date();
  const both = await Promise.all([notices.runGateTraffic(now, { eventId: event.id }), notices.runGateTraffic(now, { eventId: event.id })]);
  assert.equal(both[0].alerts + both[1].alerts, 1, 'two servers at the same moment: one warning');
  const got = await all();
  const ali = got.filter((m) => m.to === token('ali'));
  const sara = got.filter((m) => m.to === token('sara'));
  assert.equal(ali.length, 1);
  assert.equal(ali[0].title, 'High traffic at Gate North');
  assert.match(ali[0].body, /40 guests an hour.*planned for 40.*Gate South/);
  assert.equal(ali[0].channelId, 'gate-live');
  assert.equal(sara.length, 1);
  assert.equal(sara[0].title, 'More guests are coming to Gate South');
  assert.equal(got.length, 2, 'staff of other events hear nothing');
  assert.equal((await notices.runGateTraffic(new Date(now.getTime() + 60000), { eventId: event.id })).alerts, 0, 'not repeated a minute later');
  await scans(north, 12, -20);
  assert.equal((await notices.runGateTraffic(new Date(now.getTime() + 21 * 60000), { eventId: event.id })).alerts, 1, 'still busy after 20 minutes: said again');
  await all();
});

test('a notification carries its id, type and link to the phone', async () => {
  const row = await prisma.notification.findFirst({ where: { userId: u.ali.id, type: 'GATE_TRAFFIC_INAPP' } });
  await gates.setStaffGates(req(), event, u.ali.id, [north.id]);
  const [m] = await received('ali');
  assert.ok(await prisma.notification.findUnique({ where: { id: m.data.notificationId } }), 'the id is a real row');
  assert.equal(m.data.link, `/staff/events?event=${event.id}`);
  assert.equal(m.data.type, 'GATE_ASSIGNED_INAPP');
  assert.ok(row);
  await gates.setStaffGates(req(), event, u.ali.id, [north.id]);
  assert.equal((await received('ali')).length, 0, 'saving the same gates again says nothing');
});

test('supervisor decisions reach the person who asked', async () => {
  const mk = () => prisma.gateException.create({ data: { eventId: event.id, gate: 'Gate North', scanResult: 'RED', reason: 'lost phone', requestedById: u.ali.id } });
  await gates.decideException(req(), event, (await mk()).id, { approve: false, note: 'Ticket was refunded' });
  const [m] = await all();
  assert.equal(m.to, token('ali'));
  assert.match(m.title, /don’t let the guest in/);
  assert.match(m.body, /Ticket was refunded/);
});

test('gate closed, opened, changed, deleted, and the re-entry rule', async () => {
  await gates.updateGate(req(), event, south.id, { active: false });
  assert.deepEqual((await all()).map((m) => m.title), ['Gate South is closed', 'Gate South is closed']);
  await gates.updateGate(req(), event, south.id, { active: true });
  assert.equal((await all())[0].title, 'Gate South is open');
  await gates.updateGate(req(), event, south.id, { capacityPerHour: 500 });
  assert.equal((await all()).length, 0, 'capacity is for managers');
  await gates.updateGate(req(), event, south.id, { type: 'EXIT' });
  assert.match((await all())[0].body, /Gate South is now exit only/);
  const extra = await gates.createGate(req(), event, { name: 'Gate West', type: 'ENTRY', allowedTierIds: [] });
  assert.equal((await all())[0].title, 'Gate West is open');
  await gates.deleteGate(req(), event, extra.id);
  assert.equal((await all())[0].title, 'Gate West is closed');
  const ev = await prisma.event.findUnique({ where: { id: event.id } });
  await gates.setPolicy(req(), ev, { reentryPolicy: 'LIMITED', maxReentries: 2 });
  assert.match((await all())[0].body, /up to 2 times/);
});

test('gate edits while an event is still being planned stay quiet', async () => {
  await prisma.event.update({ where: { id: event.id }, data: { startsAt: new Date(Date.now() + 10 * 86400000), endsAt: new Date(Date.now() + 10.2 * 86400000) } });
  await gates.updateGate(req(), event, south.id, { active: false });
  assert.equal((await all()).length, 0);
  await prisma.event.update({ where: { id: event.id }, data: { startsAt: event.startsAt, endsAt: event.endsAt } });
});

test('the phone itself: upload request, reset, removed, restored; the web scanner is left alone', async () => {
  const r = req();
  await requestDeviceAction(r, event, device.id, 'SYNC');
  const [m] = await all();
  assert.equal(m.title, 'Upload your scans');
  assert.match(m.data.link, /action=SYNC/);
  await requestDeviceAction(r, event, device.id, 'PING');
  assert.equal((await all()).length, 0);
  await gates.updateDevice(r, event, device.id, { status: 'REVOKED', reason: 'lost' });
  assert.match((await all())[0].title, /removed from the gate/);
  await gates.updateDevice(r, event, device.id, { status: 'ACTIVE' });
  assert.match((await all())[0].title, /can scan again/);
  await prisma.gateDevice.update({ where: { id: device.id }, data: { appVersion: 'web-1' } });
  await gates.updateDevice(r, event, device.id, { status: 'REVOKED', reason: 'lost' });
  assert.equal((await all()).length, 0);
});

test('duty reminder: 3 hours before, once per person; the day before for a later event', async () => {
  await Promise.all([notices.runDutyReminders(new Date(), { eventId: event.id }), notices.runDutyReminders(new Date(), { eventId: event.id })]);
  const got = await all();
  assert.equal(got.length, 2);
  assert.match(got[0].title, /Gate duty soon/);
  assert.match(got.find((m) => m.to === token('ali')).body, /Your gate: Gate North/);
  const r = await notices.runDutyReminders(new Date(event.startsAt.getTime() - 20 * 3600000), { eventId: event.id });
  assert.equal(r.sent, 2);
  assert.match((await all())[0].title, /next 24 hours/);
});

test('assigned and removed', async () => {
  await notices.staffAssigned(u.other.id, [event.id]);
  assert.match((await received('other'))[0].title, /New gate duty/);
  await notices.staffUnassigned(u.other.id, [event.id]);
  assert.match((await received('other'))[0].title, /access removed/);
});

test('postponed, and a message from an admin', async () => {
  const full = await prisma.event.findUnique({ where: { id: event.id }, include: { company: true } });
  await postponeEvent({ event: full, actor: u.owner, reason: 'Rain.' });
  const got = await all();
  assert.equal(got.filter((m) => /Gate duty postponed/.test(m.title)).length, 2);
  // An audience limited to a city only this test uses, so nobody else in the database is written to
  await prisma.user.updateMany({ where: { id: { in: [u.ali.id, u.sara.id] } }, data: { city: `City-${run}` } });
  await createBroadcast(u.owner, { title: 'Wear your badge', message: 'All gate staff.', audience: 'GATE_STAFF', city: `City-${run}`, sendEmail: false });
  const msg = await all();
  assert.deepEqual(msg.map((m) => [m.title, m.channelId]), [['Wear your badge', 'messages'], ['Wear your badge', 'messages']]);
});

test('phones: push switched off, app removed, shared phone, log out', async () => {
  const say = () => prisma.notification.create({ data: { userId: u.ali.id, type: 'PLATFORM_BROADCAST_INAPP', title: 'Hi', message: 'x' } });
  await prisma.user.update({ where: { id: u.ali.id }, data: { pushNotifications: false } });
  await say();
  assert.equal((await all()).length, 0, 'the Profile switch is respected');
  await prisma.user.update({ where: { id: u.ali.id }, data: { pushNotifications: true } });
  await push.registerPhone(prisma, u.sara.id, { token: token('ali'), platform: 'android' });
  await say();
  assert.equal((await all()).length, 0, 'the phone now belongs to the person who signed in last');
  await push.registerPhone(prisma, u.ali.id, { token: token('ali'), platform: 'android' });
  await push.removePhone(prisma, u.sara.id, token('ali'));
  await say();
  assert.equal((await all()).length, 1, 'nobody can sign another person’s phone out');
  refuse = token('ali');
  await say();
  await settle();
  assert.equal(await prisma.pushDevice.count({ where: { token: token('ali') } }), 0, 'a phone without the app is forgotten');
});

test('tokens and message size', () => {
  assert.ok(push.isPushToken('ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]'));
  for (const bad of ['', null, 'abc', 'ExponentPushToken[a b]', 'https://evil.example']) assert.equal(push.isPushToken(bad), false);
  const m = push.toMessage({ title: 't'.repeat(500), message: 'م'.repeat(5000), type: 'X', link: '/x' }, token('ali'));
  assert.ok(Buffer.byteLength(JSON.stringify(m)) < 4096);
});
