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
