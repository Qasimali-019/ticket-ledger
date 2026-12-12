// Strict entry (src/config/strictEntry.js): rotating QR, no printing, ID check, free-move limits, new-device code.
// Runs the API in-process against the database with throwaway data removed at the end. Minting runs in demo mode
// (NFT_DEMO_MODE=on, set below before the app loads), so nothing is sent to a blockchain, and e-mail uses the mock transport.
//   node --test test_strict_entry.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

process.env.NFT_DEMO_MODE = 'on';
// No real e-mail (nodemailer's in-memory transport, as in scripts/test-server-suites.sh); dotenv never overrides these
process.env.SMTP_HOST = 'mock-smtp';
process.env.SMTP_USER = 'mock_user';
process.env.SMTP_PASS = '';
process.env.ADMIN_NOTIFY_EMAILS = '';
delete process.env.STRICT_ENTRY;
delete process.env.TRANSFER_GIFTS_PER_TICKET;
delete process.env.TRANSFER_GIFT_CUTOFF_HOURS;
delete process.env.NEW_DEVICE_LOGIN_CODE;
// No random ID checks unless a test asks for them (test 15), so the green paths are predictable
process.env.ID_SPOT_CHECK_PERCENT = '0';

const { default: app } = await import('./src/app.js');
const { default: prisma } = await import('./src/config/prisma.js');
const { signPass, signRotatingPass, verifyPass, rotatingPasses } = await import('./src/services/qrPassService.js');
const { evaluate, qrFreshness, eventPack, spotCheckFor } = await import('./src/services/checkinService.js');
const { freeMoveHistory, freeMoveState } = await import('./src/services/freeMoveRules.js');
const { stepAt } = await import('./src/config/strictEntry.js');
const { getJwtSecret } = await import('./src/config/auth.js');

const PASSWORD = 'Password@123';
const HOUR = 3600 * 1000;

test('Strict entry', async (t) => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const api = `http://127.0.0.1:${server.address().port}/api`;
  const run = `${Date.now()}`;
  const call = async (method, path, token, body, headers = {}) => {
    const res = await fetch(`${api}${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
  };
  const hash = await bcrypt.hash(PASSWORD, 10);
  const userIds = [];
  const account = async (n, role = 'CUSTOMER', extra = {}) => {
    const u = await prisma.user.create({ data: { name: `Strict ${n}`, email: `se_${n}_${run}@example.com`, passwordHash: hash, role, status: 'ACTIVE', emailVerifiedAt: new Date(), isVerified: true, ...extra } });
    userIds.push(u.id);
    return u;
  };
  const login = async (u) => {
    const r = await call('POST', '/auth/login', null, { email: u.email, password: PASSWORD });
    assert.equal(r.status, 200, r.body?.message);
    return r.body.data.token;
  };

  // Buyers: a full name, phone and CNIC digits (strict entry: needed to buy or receive a ticket)
  const buyer = (digits) => ({ phone: '03001234567', idLast4: digits });
  const qasim = await account('qasim', 'CUSTOMER', buyer('4521'));
  const talal = await account('talal', 'CUSTOMER', buyer('7788'));
  const third = await account('third', 'CUSTOMER', buyer('3344'));
  const fresh = await account('fresh'); // no phone, no CNIC digits
  const owner = await account('owner', 'ORGANIZER');
  const company = await prisma.company.create({ data: { userId: owner.id, companyName: `Strict Org ${run}`, ownerName: owner.name, phone: '+923001112223', email: owner.email, city: 'Lahore', ntnCnic: '1234567-8', documentUrl: '/x.pdf', status: 'APPROVED' } });
  // Starts in 3 days (free moves open) and in 2 hours (gates open, free moves closed)
  const mkEvent = (name, startsIn) => prisma.event.create({ data: { companyId: company.id, name: `${name} ${run}`, description: 'test', type: 'CRICKET_MATCH', status: 'PUBLISHED', date: new Date(Date.now() + startsIn), startsAt: new Date(Date.now() + startsIn), endsAt: new Date(Date.now() + startsIn + 4 * HOUR), time: '19:00', city: 'Lahore', venue: 'Gaddafi Stadium' } });
  const later = await mkEvent('Strict Later', 72 * HOUR);
  const soon = await mkEvent('Strict Soon', 2 * HOUR);
  const tiers = {};
  for (const ev of [later, soon]) tiers[ev.id] = await prisma.ticketTier.create({ data: { eventId: ev.id, name: 'First Class', price: 3000, totalQuantity: 10, availableQuantity: 0 } });
  let seatNo = 0;
  const mkTicket = async (ev, holder) => {
    const order = await prisma.order.create({ data: { userId: holder.id, eventId: ev.id, totalAmount: 3000, status: 'SUCCESSFUL' } });
    seatNo += 1;
    const seat = await prisma.seat.create({ data: { eventId: ev.id, tierId: tiers[ev.id].id, section: 'Pavilion', row: 'A', seatNumber: String(seatNo), status: 'SOLD' } });
    return prisma.ticket.create({ data: { orderId: order.id, eventId: ev.id, seatId: seat.id, userId: holder.id, price: 3000, mintStatus: 'MINTED', mintSimulated: true, tokenId: 900000 + seatNo }, include: { event: true } });
  };

  t.after(async () => {
    await prisma.ticketGift.deleteMany({ where: { senderId: { in: userIds } } });
    await prisma.ticketTransferRequest.deleteMany({ where: { OR: [{ fromUserId: { in: userIds } }, { toUserId: { in: userIds } }] } });
    await prisma.ticketTransferHistory.deleteMany({ where: { OR: [{ fromUserId: { in: userIds } }, { toUserId: { in: userIds } }] } });
    await prisma.auditLog.deleteMany({ where: { OR: [{ companyId: company.id }, { userId: { in: userIds } }] } });
    await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.otpCode.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.custodialWallet.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.checkIn.deleteMany({ where: { eventId: { in: [later.id, soon.id] } } });
    await prisma.ticket.deleteMany({ where: { eventId: { in: [later.id, soon.id] } } });
    await prisma.order.deleteMany({ where: { eventId: { in: [later.id, soon.id] } } });
    await prisma.ticketTier.deleteMany({ where: { eventId: { in: [later.id, soon.id] } } });
    await prisma.seat.deleteMany({ where: { eventId: { in: [later.id, soon.id] } } });
    await prisma.event.deleteMany({ where: { companyId: company.id } });
    await prisma.organizationMember.deleteMany({ where: { companyId: company.id } });
    await prisma.user.updateMany({ where: { id: { in: userIds } }, data: { boxOfficeCompanyId: null, companyId: null } });
    await prisma.company.delete({ where: { id: company.id } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await new Promise((r) => server.close(r));
    await prisma.$disconnect();
  });

  const gateTicket = await mkTicket(soon, qasim);
  const qasimToken = await login(qasim);

  await t.test('1. The wallet gets rotating passes for the current time, and no static pass', async () => {
    const r = await call('GET', '/tickets/wallet', qasimToken);
    assert.equal(r.status, 200, r.body?.message);
    assert.equal(r.body.data.strictEntry.on, true);
    assert.equal(r.body.data.idLast4Set, true);
    const w = r.body.data.tickets.find((x) => x.id === gateTicket.id);
    assert.ok(w.qr.live.codes.length >= 30, 'a batch of passes');
    assert.match(w.qr.code, /^TL3\./);
    const now = stepAt();
    assert.ok(w.qr.live.codes.some((c) => c.step === now), 'includes the current step');
    for (const c of w.qr.live.codes.slice(0, 5)) {
      const v = verifyPass(c.code);
      assert.equal(v.ok, true);
      assert.equal(v.step, c.step);
      assert.equal(v.ticketId, gateTicket.id);
    }
  });

  await t.test('2. The gate admits the current rotating QR and shows the full name and CNIC digits for the ID check', async () => {
    const v = await evaluate(signRotatingPass(gateTicket), soon.id);
    assert.equal(v.result, 'GREEN', v.reason);
    const r = await call('GET', `/tickets/wallet`, qasimToken); // keeps the ticket untouched (evaluate changes nothing)
    assert.equal(r.status, 200);
    const pack = await eventPack(soon.id);
    const row = pack.tickets.find((x) => x.id === gateTicket.id);
    assert.equal(row.holderName, qasim.name);
    assert.equal(row.idLast4, '4521');
    assert.equal(pack.strictEntry.on, true);
    assert.equal(pack.strictEntry.rotationSeconds, 30);
  });

  await t.test('3. A screenshot (a rotating QR more than a minute old) is refused as expired; one from the future as a clock problem', async () => {
    const old = await evaluate(signRotatingPass(gateTicket, stepAt() - 3), soon.id);
    assert.equal(old.result, 'RED');
    assert.equal(old.code, 'QR_EXPIRED');
    const ahead = await evaluate(signRotatingPass(gateTicket, stepAt() + 3), soon.id);
    assert.equal(ahead.code, 'QR_CLOCK');
    // one step either side is clock drift, still fine
    assert.equal((await evaluate(signRotatingPass(gateTicket, stepAt() - 1), soon.id)).result, 'GREEN');
  });

  await t.test('4. Paper (a fixed QR or a typed code) waits for the staff ID check: "ID matches" lets in, "Doesn’t match" refuses', async () => {
    const v = await evaluate(signPass(gateTicket), soon.id);
    assert.equal(v.result, 'YELLOW');
    assert.equal(v.code, 'ID_CHECK');
    assert.equal(v.idCheck, 'PAPER');
    const code = (await prisma.ticket.findUnique({ where: { id: gateTicket.id } })).manualCode;
    if (code) assert.equal((await evaluate(code, soon.id)).code, 'ID_CHECK', 'a typed code is paper too');
    const ok = await evaluate(signPass(gateTicket), soon.id, { idConfirmed: true });
    assert.equal(ok.result, 'GREEN');
    assert.equal(ok.idChecked, true);
    assert.match(ok.reason, /ID checked by staff/);
    const no = await evaluate(signPass(gateTicket), soon.id, { idMismatch: true });
    assert.equal(no.result, 'RED');
    assert.equal(no.code, 'ID_MISMATCH');
    assert.equal(qrFreshness(verifyPass(signPass(gateTicket)), gateTicket), null, 'a fixed QR is not refused as such');
  });

  await t.test('5. An offline scan uploaded later is judged at the time it was scanned', async () => {
    const at = new Date(Date.now() - 10 * 60 * 1000);
    const code = signRotatingPass(gateTicket, stepAt(at.getTime()));
    assert.equal((await evaluate(code, soon.id, { at })).result, 'GREEN');
    assert.equal((await evaluate(code, soon.id)).code, 'QR_EXPIRED');
  });

  await t.test('6. STRICT_ENTRY=off gives the fixed QR and printing back', async () => {
    process.env.STRICT_ENTRY = 'off';
    try {
      assert.equal((await evaluate(signPass(gateTicket), soon.id)).result, 'GREEN', 'no ID check without strict entry');
      const r = await call('GET', '/tickets/wallet', qasimToken);
      const w = r.body.data.tickets.find((x) => x.id === gateTicket.id);
      assert.match(w.qr.code, /^TL2\./);
      assert.equal(w.qr.live, null);
    } finally {
      delete process.env.STRICT_ENTRY;
    }
  });

  await t.test('7. A ticket PDF needs the CNIC digits (printed on it); with them it downloads', async () => {
    const r = await fetch(`${api}/tickets/${gateTicket.id}/pdf`, { headers: { Authorization: `Bearer ${qasimToken}` } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    assert.ok(Buffer.from(await r.arrayBuffer()).toString('latin1').startsWith('%PDF-'));
    // Without the digits there is nothing for staff to check: refused
    await prisma.user.update({ where: { id: qasim.id }, data: { idLast4: null } });
    try {
      const no = await call('GET', `/tickets/${gateTicket.id}/pdf`, qasimToken);
      assert.equal(no.status, 409);
      assert.equal(no.body.code, 'ADD_CNIC');
    } finally {
      await prisma.user.update({ where: { id: qasim.id }, data: { idLast4: '4521' } });
    }
  });

  await t.test('8. Free moves: one transfer per ticket; the receiver can only resell (max 110%)', async () => {
    const tk = await mkTicket(later, qasim);
    const talalToken = await login(talal);
    let w = (await call('GET', '/tickets/wallet', qasimToken)).body.data.tickets.find((x) => x.id === tk.id);
    assert.equal(w.freeMove.allowed, true);
    assert.equal(w.freeMove.left, 1);
    const inv = await call('POST', '/tickets/transfer', qasimToken, { ticketId: tk.id, recipientEmail: talal.email });
    assert.equal(inv.status, 201, inv.body?.message);
    const acc = await call('POST', `/tickets/transfers/${inv.body.data.id}/accept`, talalToken);
    assert.equal(acc.status, 200, acc.body?.message);
    const again = await call('POST', '/tickets/transfer', talalToken, { ticketId: tk.id, recipientEmail: third.email });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'FREE_MOVE_USED');
    const gift = await call('POST', '/bookings/gifts', talalToken, { ticketIds: [tk.id], email: third.email });
    assert.equal(gift.status, 409, 'a gift is a free move too');
    w = (await call('GET', '/tickets/wallet', talalToken)).body.data.tickets.find((x) => x.id === tk.id);
    assert.equal(w.freeMove.allowed, false);
    assert.equal(w.freeMove.code, 'FREE_MOVE_USED');
    assert.equal(w.states.actions.canResell, true, 'resale stays open');
  });

  await t.test('9. Free moves close 24 hours before the event (no deal at the gate)', async () => {
    const tk = await mkTicket(soon, qasim);
    const r = await call('POST', '/tickets/transfer', qasimToken, { ticketId: tk.id, recipientEmail: talal.email });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'FREE_MOVES_CLOSED');
    const gift = await call('POST', '/bookings/gifts', qasimToken, { ticketIds: [tk.id], email: talal.email });
    assert.equal(gift.status, 409);
    assert.match(gift.body.message, /closed 24 hours before/);
  });

  await t.test('10. A ticket bought on resale is never moved free; a box-office claim is not counted', async () => {
    const tk = await mkTicket(later, qasim);
    await prisma.ticketTransferHistory.create({ data: { ticketId: tk.id, fromUserId: third.id, toUserId: qasim.id, transferType: 'P2P_RESALE', price: 3300, oldNonce: 'a', newNonce: 'b' } });
    const r = await call('POST', '/tickets/transfer', qasimToken, { ticketId: tk.id, recipientEmail: talal.email });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'RESALE_TICKET');
    const custody = await account('custody', 'CUSTOMER', { boxOfficeCompanyId: company.id, status: 'DEACTIVATED' });
    const claimed = await mkTicket(later, qasim);
    await prisma.ticketTransferHistory.create({ data: { ticketId: claimed.id, fromUserId: custody.id, toUserId: qasim.id, transferType: 'DIRECT_TRANSFER', price: 0, oldNonce: 'c', newNonce: 'd' } });
    const h = (await freeMoveHistory([claimed.id]))[claimed.id];
    assert.deepEqual(h, { used: 0, resale: false });
    assert.equal(freeMoveState({ event: later }, h).allowed, true);
  });

  await t.test('11. Name and CNIC digits are locked while holding upcoming tickets; adding the digits the first time is fine', async () => {
    const rename = await call('PUT', '/users/profile', qasimToken, { name: 'Talal Ahmed' });
    assert.equal(rename.status, 409);
    assert.equal(rename.body.code, 'IDENTITY_LOCKED');
    const digits = await call('PUT', '/users/profile', qasimToken, { idLast4: '9999' });
    assert.equal(digits.status, 409);
    const freshToken = await login(fresh);
    const first = await call('PUT', '/users/profile', freshToken, { idLast4: '5566' });
    assert.equal(first.status, 200, first.body?.message);
    assert.equal((await prisma.user.findUnique({ where: { id: fresh.id } })).idLast4, '5566');
    await prisma.user.update({ where: { id: fresh.id }, data: { idLast4: null } });
    const bad = await call('PUT', '/users/profile', freshToken, { idLast4: '12a4' });
    assert.equal(bad.status, 400);
  });

  await t.test('12. New device: a customer signing in on a new browser needs the emailed code; the browser is remembered', async () => {
    process.env.NEW_DEVICE_LOGIN_CODE = 'on';
    try {
      const r = await call('POST', '/auth/login', null, { email: qasim.email, password: PASSWORD });
      assert.equal(r.status, 403);
      assert.equal(r.body.needsDeviceCode, true);
      // The emailed code is stored hashed: replace it with a known one (same hash as otpService)
      const otp = await prisma.otpCode.findFirst({ where: { userId: qasim.id, purpose: 'NEW_DEVICE', consumedAt: null }, orderBy: { createdAt: 'desc' } });
      assert.ok(otp, 'a code was issued');
      await prisma.otpCode.update({ where: { id: otp.id }, data: { codeHash: crypto.createHmac('sha256', getJwtSecret()).update('246810').digest('hex') } });
      const wrong = await call('POST', '/auth/verify-device', null, { email: qasim.email, password: PASSWORD, code: '000000' });
      assert.equal(wrong.status, 400);
      const ok = await call('POST', '/auth/verify-device', null, { email: qasim.email, password: PASSWORD, code: '246810' });
      assert.equal(ok.status, 200, ok.body?.message);
      const cookie = (ok.headers.getSetCookie?.() || []).find((c) => c.startsWith('tl_device='));
      assert.ok(cookie, 'device cookie set');
      const again = await call('POST', '/auth/login', null, { email: qasim.email, password: PASSWORD }, { Cookie: cookie.split(';')[0] });
      assert.equal(again.status, 200, 'remembered browser: no code');
      // Organizers and staff are not asked (the rule is about customers' tickets)
      assert.equal((await call('POST', '/auth/login', null, { email: owner.email, password: PASSWORD })).status, 200);
    } finally {
      delete process.env.NEW_DEVICE_LOGIN_CODE;
    }
  });

  await t.test('14. Buying or receiving a ticket needs a full name, phone and CNIC digits', async () => {
    const freshToken = await login(fresh);
    const r = await call('POST', '/bookings/initiate', freshToken, { eventId: later.id, seatIds: [], paymentMethod: 'CARD' });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'PROFILE_INCOMPLETE');
    assert.equal(r.body.purpose, 'BUY');
    assert.deepEqual(r.body.missing.map((m) => m.key).sort(), ['idLast4', 'phone']);
    const status = await call('GET', '/users/profile-status', freshToken);
    assert.equal(status.body.data.buyer.complete, false);
    // An invitation to them can be sent, but accepting waits for the profile
    const tk = await mkTicket(later, third);
    const thirdToken = await login(third);
    const inv = await call('POST', '/tickets/transfer', thirdToken, { ticketId: tk.id, recipientEmail: fresh.email });
    assert.equal(inv.status, 201, inv.body?.message);
    const acc = await call('POST', `/tickets/transfers/${inv.body.data.id}/accept`, freshToken);
    assert.equal(acc.status, 403);
    assert.equal(acc.body.code, 'PROFILE_INCOMPLETE');
  });

  await t.test('15. Phone tickets: an event that checks every ID holds each entry; the random check picks the same entry every time', async () => {
    await prisma.event.update({ where: { id: soon.id }, data: { idCheckAll: true } });
    try {
      const v = await evaluate(signRotatingPass(gateTicket), soon.id);
      assert.equal(v.code, 'ID_CHECK');
      assert.equal(v.idCheck, 'EVENT');
      assert.notEqual((await evaluate(signRotatingPass(gateTicket), soon.id, { direction: 'EXIT' })).code, 'ID_CHECK', 'exits are never held');
    } finally {
      await prisma.event.update({ where: { id: soon.id }, data: { idCheckAll: false } });
    }
    process.env.ID_SPOT_CHECK_PERCENT = '100';
    try {
      assert.equal((await evaluate(signRotatingPass(gateTicket), soon.id)).idCheck, 'SPOT');
    } finally {
      process.env.ID_SPOT_CHECK_PERCENT = '0';
    }
    // About 1 in 10 at the default, decided per ticket entry (rescanning gives the same answer)
    delete process.env.ID_SPOT_CHECK_PERCENT;
    try {
      let picked = 0;
      for (let i = 0; i < 2000; i += 1) if (spotCheckFor({ id: `t-${i}`, entryCount: 0 })) picked += 1;
      assert.ok(picked > 120 && picked < 290, `~10% picked (${picked} of 2000)`);
      const one = { id: 'same-ticket', entryCount: 0 };
      assert.equal(spotCheckFor(one), spotCheckFor(one));
    } finally {
      process.env.ID_SPOT_CHECK_PERCENT = '0';
    }
    const pack = await eventPack(soon.id);
    assert.equal(typeof pack.tickets[0].idSpot, 'boolean');
  });

  await t.test('13. Pass format: a TL3 pass with a tampered step fails the signature', async () => {
    const code = signRotatingPass(gateTicket, stepAt());
    const parts = code.split('.');
    parts[5] = String(Number(parts[5]) + 10);
    assert.equal(verifyPass(parts.join('.')).ok, false);
    const batch = rotatingPasses(gateTicket);
    assert.equal(batch.rotationSeconds, 30);
    assert.equal(batch.codes[1].step, stepAt());
  });
});
