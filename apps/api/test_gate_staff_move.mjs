// Gate staff between organizers: on duty they can't be taken; once their events have ended another organizer can
// invite them, and accepting moves them. The gate scanner app stops listing an event when it ends.
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import bcrypt from 'bcryptjs';
import app from './src/app.js';
import prisma from './src/config/prisma.js';
import { runDutyEnded } from './src/services/gateNotices.js';
import { getLastSentEmail } from './src/services/emailService.js';

const PASSWORD = 'Password@123';
const HOUR = 3600000;

test('gate staff move to another organizer after their events have ended', async (t) => {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const api = `http://127.0.0.1:${server.address().port}/api`;
  const run = `${Date.now()}`;
  const call = async (method, path, token, body, headers = {}) => {
    const res = await fetch(`${api}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const hash = await bcrypt.hash(PASSWORD, 10);
  const userIds = [], companyIds = [], eventIds = [];
  const account = async (n, role) => {
    const u = await prisma.user.create({ data: { name: `Move ${n}`, email: `move_${n}_${run}@example.com`.toLowerCase(), passwordHash: hash, role, status: 'ACTIVE', emailVerifiedAt: new Date(), isVerified: true } });
    userIds.push(u.id);
    return { ...u, token: (await call('POST', '/auth/login', null, { email: u.email, password: PASSWORD })).body.data.token };
  };
  const org = async (n) => {
    const owner = await account(`owner${n}`, 'ORGANIZER');
    const c = await prisma.company.create({ data: { userId: owner.id, companyName: `Move Org ${n} ${run}`, ownerName: owner.name, phone: '+923001112223', email: owner.email, city: 'Lahore', ntnCnic: '1234567-8', documentUrl: '/x.pdf', status: 'APPROVED' } });
    companyIds.push(c.id);
    await prisma.organizationMember.create({ data: { companyId: c.id, userId: owner.id, role: 'OWNER' } });
    await prisma.user.update({ where: { id: owner.id }, data: { companyId: c.id } });
    return { owner, company: c };
  };
  const event = async (o, name, from, to) => {
    const startsAt = new Date(Date.now() + from * HOUR), endsAt = new Date(Date.now() + to * HOUR);
    const e = await prisma.event.create({ data: { companyId: o.company.id, name: `${name} ${run}`, description: 't', type: 'MUSIC_CONCERT', status: 'PUBLISHED', approvedAt: new Date(), date: startsAt, time: '19:00', startsAt, endsAt, city: 'Lahore', venue: `${name} Hall ${run}` } });
    eventIds.push(e.id);
    return e;
  };
  t.after(async () => {
    await prisma.eventReminderDelivery.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
    await prisma.staffInvite.deleteMany({ where: { companyId: { in: companyIds } } });
    await prisma.auditLog.deleteMany({ where: { OR: [{ companyId: { in: companyIds } }, { userId: { in: userIds } }] } });
    await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.behaviorEvent.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.organizationMember.deleteMany({ where: { companyId: { in: companyIds } } });
    await prisma.user.updateMany({ where: { id: { in: userIds } }, data: { companyId: null } });
    await prisma.company.deleteMany({ where: { id: { in: companyIds } } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await new Promise((r) => server.close(r));
    await prisma.$disconnect();
  });

  const A = await org('A'), B = await org('B');
  const guard = await account('guard', 'GATE_STAFF');
  const one = await event(A, 'Event One', -2, 1); // on now, one hour left
  const two = await event(B, 'Event Two', -1, 5); // the new event, on now
  const memberA = await prisma.organizationMember.create({ data: { companyId: A.company.id, userId: guard.id, role: 'GATE_STAFF' } });
  await prisma.user.update({ where: { id: guard.id }, data: { companyId: A.company.id } });
  await prisma.staffEventAssignment.create({ data: { staffId: guard.id, eventId: one.id, assignedById: A.owner.id } });

  const invite = () => call('POST', '/staff/invites', B.owner.token, { email: guard.email, eventId: two.id });
  const phone = async () => (await call('GET', '/checkin/events', guard.token, null, { 'X-TL-Client': 'gate-mobile' })).body.data.events;
  const end = (e) => prisma.event.update({ where: { id: e.id }, data: { endsAt: new Date(Date.now() - 60000) } });

  await t.test('on duty: the event is on the phone, and no other organizer can take them', async () => {
    const list = await phone();
    assert.deepEqual(list.map((e) => [e.id, e.endsAt]), [[one.id, one.endsAt.toISOString()]]);
    const r = await invite();
    assert.equal(r.status, 409);
    assert.match(r.body.message, /on gate duty for another organizer until .+ at \d+:\d\d (AM|PM)\. You can invite them after that\./);
    const team = await call('POST', '/org/invitations', B.owner.token, { email: guard.email, role: 'GATE_STAFF', eventIds: [two.id] });
    assert.equal(team.status, 409, 'the Team page follows the same rule');
  });

  await end(one);

  await t.test('the event ends: it leaves the phone, staff are told once, the website keeps it under past events', async () => {
    assert.deepEqual(await phone(), []);
    assert.deepEqual((await call('GET', '/checkin/events', guard.token)).body.data.events.map((e) => e.id), [one.id]);
    await Promise.all([runDutyEnded(new Date(), { eventId: one.id }), runDutyEnded(new Date(), { eventId: one.id })]);
    await runDutyEnded(new Date(), { eventId: one.id });
    assert.equal(await prisma.notification.count({ where: { userId: guard.id, type: 'STAFF_EVENT_ENDED_INAPP' } }), 1);
  });

  let token;
  await t.test('the other organizer can now invite them; nothing changes until they accept', async () => {
    const r = await invite();
    assert.equal(r.status, 201, r.body.message);
    token = getLastSentEmail().inviteToken;
    assert.equal((await call('GET', `/auth/invite/${token}`)).body.data.leaves, A.company.companyName);
    assert.equal((await prisma.organizationMember.findUnique({ where: { id: memberA.id } })).status, 'ACTIVE');
  });

  await t.test('put on a new duty meanwhile: accepting waits until that is over', async () => {
    const extra = await event(A, 'Event Extra', 2, 4);
    await prisma.staffEventAssignment.create({ data: { staffId: guard.id, eventId: extra.id, assignedById: A.owner.id } });
    const r = await call('POST', '/auth/accept-invite', guard.token, { token });
    assert.equal(r.status, 409);
    assert.match(r.body.message, /You are on gate duty for Move Org A/);
    assert.equal((await prisma.staffInvite.findFirst({ where: { companyId: B.company.id } })).status, 'PENDING', 'the invitation can still be used');
    await prisma.event.update({ where: { id: extra.id }, data: { status: 'CANCELLED' } });
  });

  await t.test('accepting moves them: one open membership, the new event on the phone, nothing of the old organizer', async () => {
    const r = await call('POST', '/auth/accept-invite', guard.token, { token });
    assert.equal(r.status, 200, r.body.message);
    const open = await prisma.organizationMember.findMany({ where: { userId: guard.id, status: { not: 'REMOVED' } } });
    assert.deepEqual(open.map((m) => m.companyId), [B.company.id]);
    const old = await prisma.organizationMember.findUnique({ where: { id: memberA.id } });
    assert.deepEqual([old.status, old.statusReason], ['REMOVED', 'Joined another organizer after their events ended']);
    assert.deepEqual((await phone()).map((e) => e.id), [two.id]);
    assert.equal((await call('GET', `/checkin/events/${one.id}/stats`, guard.token)).status, 403);
    assert.equal(await prisma.notification.count({ where: { userId: A.owner.id, type: 'ORG_GATE_STAFF_LEFT_INAPP' } }), 1);
    assert.equal(await prisma.auditLog.count({ where: { companyId: A.company.id, action: 'ORG_MEMBER_REMOVED', targetId: memberA.id } }), 1);
  });

  await t.test('the first organizer can have them back once that event ends too', async () => {
    const next = await event(A, 'Event Next', 24, 27);
    const back = () => call('POST', '/staff/invites', A.owner.token, { email: guard.email, eventId: next.id });
    assert.equal((await back()).status, 409);
    await end(two);
    assert.equal((await back()).status, 201);
    const again = getLastSentEmail().inviteToken;
    assert.equal((await call('POST', '/auth/accept-invite', guard.token, { token: again })).status, 200);
    assert.deepEqual((await phone()).map((e) => e.id), [next.id]);
  });

  await t.test('other roles still belong to one organization until they are removed', async () => {
    await prisma.organizationMember.updateMany({ where: { userId: guard.id, status: 'ACTIVE' }, data: { role: 'ADMIN' } });
    const r = await invite();
    assert.equal(r.status, 409);
    assert.equal(r.body.message, 'This person already belongs to another organization.');
  });
});
