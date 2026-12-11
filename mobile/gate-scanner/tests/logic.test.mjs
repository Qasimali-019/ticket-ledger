/**
 * The phone's scan rules against the API's own code: run with `npm test` (Node 22+). Covers what must match the
 * server byte for byte: the canonical scan text, the scan signature (ECDSA P-256, IEEE P1363) and pass
 * signatures (Ed25519), plus the base64url helpers they use.
 */
import test from 'node:test';
import assert from 'node:assert';
import crypto from 'node:crypto';
import { p256 } from '@noble/curves/nist.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { toB64url, fromB64url, utf8, toHex, fromHex } from '../src/lib/bytes.js';
import * as M from '../src/lib/scanModel.js';
import * as N from '../src/lib/noticeModel.js';
import { hasEnded, sortEvents } from '../src/lib/eventList.js';
import { presentation } from '../../../apps/api/src/services/pushService.js';
import { canonicalScan as serverCanonical, checkScanSignature } from '../../../apps/api/src/services/scanSignature.js';

test('base64url and hex helpers match Node', () => {
  for (let n = 0; n < 70; n++) {
    const b = crypto.randomBytes(n);
    assert.strictEqual(toB64url(b), b.toString('base64url'));
    assert.deepStrictEqual(Buffer.from(fromB64url(b.toString('base64url'))), b);
    assert.deepStrictEqual(Buffer.from(fromHex(toHex(b))), b);
  }
  assert.deepStrictEqual(Buffer.from(utf8('Gate “A” – ✓')), Buffer.from('Gate “A” – ✓'));
});

test('a scan signed on the phone verifies on the server; a changed record does not', () => {
  const sk = p256.utils.randomSecretKey();
  const pub = p256.getPublicKey(sk, false);
  const jwk = { kty: 'EC', crv: 'P-256', x: toB64url(pub.slice(1, 33)), y: toB64url(pub.slice(33)) };
  const r = M.newScanRecord({ seq: 7, deviceId: 'gate-x', eventId: 'ev1', code: 'TL2.t.ev1.1.r.sig', gate: 'Gate “A”', gateId: 'g1', direction: 'ENTRY', localResult: 'GREEN' });
  const upload = { ...M.toUploadItem(r) };
  assert.strictEqual(M.canonicalScan(r), serverCanonical('ev1', upload), 'canonical text matches the server');
  upload.sig = toB64url(p256.sign(utf8(M.canonicalScan(r)), sk));
  assert.strictEqual(checkScanSignature(jwk, 'ev1', upload), 'valid');
  assert.strictEqual(checkScanSignature(jwk, 'ev1', { ...upload, localResult: 'RED' }), 'invalid');
});

test('pass signatures from the server verify with the offline pack key', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'jwk' }).x; // the pack's publicKey.raw
  const payload = 'TL2.ticket1.ev1.3.ref';
  const sig = crypto.sign(null, Buffer.from(payload), privateKey).toString('base64url');
  assert.ok(ed25519.verify(fromB64url(sig), utf8(payload), fromB64url(raw)));
  assert.ok(!ed25519.verify(fromB64url(sig), utf8('TL2.ticket2.ev1.3.ref'), fromB64url(raw)));
});

test('acknowledgements and backoff follow the web scanner rules', () => {
  const r = { ...M.newScanRecord({ seq: 1, deviceId: 'd', eventId: 'e', code: 'TL-ABCD-1234', localResult: 'GREEN' }), syncState: 'UPLOADING' };
  const [ok] = M.applyAcks([r], [{ clientId: r.scanId, status: 'ACCEPTED' }]);
  assert.strictEqual(ok.syncState, 'SYNCED');
  assert.strictEqual(ok.code, null, 'code removed once the server holds the scan');
  const [again] = M.applyAcks([r], []);
  assert.strictEqual(again.syncState, 'PENDING');
  assert.strictEqual(M.classifySyncError(new Error('offline')).retry, true);
  assert.ok(M.backoffDelay(1, () => 0.5) === 30000);
});

test('an ended event leaves the app; with scans still waiting it stays in the background until they are sent', () => {
  const now = Date.parse('2026-12-11T18:00:00Z');
  const e1 = { id: 'e1', date: '2026-12-11T00:00:00Z', endsAt: '2026-12-11T17:00:00Z' };
  const e2 = { id: 'e2', date: '2026-12-11T00:00:00Z', endsAt: '2026-12-11T22:00:00Z' };
  const ids = (r) => [r.open, r.closing, r.gone].map((l) => l.map((e) => e.id).join());
  assert.deepStrictEqual(ids(sortEvents({ fresh: [e2], saved: [e1, e2], now })), ['e2', '', 'e1'], 'online: the server decides');
  assert.deepStrictEqual(ids(sortEvents({ fresh: [e2], saved: [e1, e2], waiting: { e1: 3 }, now })), ['e2', 'e1', '']);
  assert.deepStrictEqual(ids(sortEvents({ fresh: [e2], saved: [e2], closing: [e1], waiting: { e1: 1 }, now })), ['e2', 'e1', ''], 'still closing at the next check');
  assert.deepStrictEqual(ids(sortEvents({ fresh: null, saved: [e1, e2], now })), ['e2', '', 'e1'], 'offline: by the clock');
  assert.deepStrictEqual(ids(sortEvents({ fresh: [e1], saved: [], closing: [e1], now })), ['e1', '', ''], 'extended by the organizer: open again');
  assert.strictEqual(hasEnded({ date: '2026-12-11T00:00:00Z' }, now), false, 'lists saved by the first version have no end');
  assert.strictEqual(hasEnded({ date: '2026-12-09T00:00:00Z' }, now), true);
  assert.deepStrictEqual(N.effectOf('STAFF_EVENT_ENDED_INAPP'), { events: true, refresh: true }, 'the notice makes the app look again');
});

test('notifications: same Android channel as the server, and every channel exists', () => {
  const types = ['GATE_TRAFFIC_INAPP', 'GATE_EXCEPTION_INAPP', 'GATE_DEVICE_ACTION_INAPP', 'GATE_DEVICE_INAPP', 'GATE_ASSIGNED_INAPP', 'GATE_CHANGED_INAPP', 'GATE_POLICY_INAPP', 'STAFF_ASSIGNED', 'STAFF_EVENT_CANCELLED', 'STAFF_DUTY_REMINDER', 'PLATFORM_BROADCAST', 'PASSWORD_CHANGED'];
  for (const t of types) {
    assert.strictEqual(N.channelFor(t), presentation(t).channelId, t);
    assert.ok(N.CHANNELS.some((c) => c.id === N.channelFor(t)), t);
  }
});

test('notifications fetched by the app: nothing old on a new phone, nothing twice, no stale traffic warnings', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const n = (id, min, type = 'STAFF_ASSIGNED', isRead = false) => ({ id, type, isRead, createdAt: new Date(now - min * 60000).toISOString() });
  const first = N.pickNew([n('a', 5), n('b', 60)], null, now);
  assert.deepStrictEqual(first.show, []);
  const list = [n('e', 1, 'GATE_TRAFFIC_INAPP'), n('d', 2), n('c', 3, 'STAFF_ASSIGNED', true), n('a', 5), n('b', 60)];
  const next = N.pickNew(list, first.seen, now);
  assert.deepStrictEqual(next.show.map((x) => x.id), ['d', 'e']);
  assert.deepStrictEqual(N.pickNew(list, next.seen, now).show, []);
  assert.deepStrictEqual(N.pickNew([n('t', 20, 'GATE_TRAFFIC_INAPP'), n('s', 20)], now - 3600000, now).show.map((x) => x.id), ['s']);
});

test('notifications: links, tabs and effects', () => {
  assert.deepStrictEqual(N.parseLink('/staff/events?event=e1&action=SYNC'), { eventId: 'e1', action: 'SYNC' });
  assert.deepStrictEqual(N.parseLink(null), { eventId: null, action: null });
  assert.strictEqual(N.tabFor('GATE_EXCEPTION_INAPP'), 'scan');
  assert.strictEqual(N.tabFor('GATE_DEVICE_ACTION_INAPP'), 'account');
  assert.strictEqual(N.effectOf('GATE_DEVICE_INAPP').restart, true);
  assert.strictEqual(N.effectOf('GATE_DEVICE_ACTION_INAPP').restart, undefined);
});
