/**
 * Scanner device credential and scan signing: the web scanner's gateDeviceAuth.js for the phone.
 *
 * - Device token (server-issued, API deviceAuthService): one per organization, in secure storage, sent as
 *   X-Device-Token on every scanner request together with the device id.
 * - Signing key: an ECDSA P-256 key made on this phone, private half in secure storage, public half registered at
 *   enrollment. Every scan record is signed (scanModel.canonicalScan); the API verifies it on upload
 *   (scanSignature.js, IEEE P1363 r||s, the format @noble/curves produces).
 */
import { p256 } from '@noble/curves/nist.js';
import { api } from './api';
import { getSecret, setSecret, deleteSecret } from './secure';
import { toB64url, utf8, toHex, fromHex } from './bytes';

export const DEVICE_AUTH_CODES = ['DEVICE_TOKEN_INVALID', 'DEVICE_TOKEN_REQUIRED', 'DEVICE_ENROLLMENT_REQUIRED'];

// ---------- Signing key ----------
let keyPromise = null;
function signingKey() {
  if (!keyPromise) {
    keyPromise = (async () => {
      const hex = await getSecret('tl.sign');
      if (hex) return fromHex(hex);
      const sk = p256.utils.randomSecretKey();
      await setSecret('tl.sign', toHex(sk));
      return sk;
    })().catch((err) => {
      keyPromise = null;
      throw err;
    });
  }
  return keyPromise;
}

/** The public signing key as the enrollment endpoint takes it (JWK), or null if the key can't be made. */
export async function publicSigningJwk() {
  try {
    const pub = p256.getPublicKey(await signingKey(), false); // 0x04 | x | y
    return { kty: 'EC', crv: 'P-256', x: toB64url(pub.slice(1, 33)), y: toB64url(pub.slice(33)) };
  } catch {
    return null;
  }
}

/** Signs a scan record's canonical text; null when the device can't sign (the scan is then uploaded unsigned). */
export async function signScan(text) {
  try {
    return toB64url(p256.sign(utf8(text), await signingKey()));
  } catch {
    return null;
  }
}

// ---------- Device token ----------
const tokenKey = (companyId) => `tl.devtok.${companyId}`;

async function loadRecord(companyId) {
  if (!companyId) return null;
  try {
    return JSON.parse((await getSecret(tokenKey(companyId))) || 'null');
  } catch {
    return null;
  }
}

export async function loadDeviceToken(companyId, deviceKey) {
  const rec = await loadRecord(companyId);
  return rec && rec.deviceKey === deviceKey ? rec.token : null;
}

const saveDeviceToken = (companyId, deviceKey, token, keyRegistered) => setSecret(tokenKey(companyId), JSON.stringify({ deviceKey, token, keyRegistered, savedAt: Date.now() }));

export const clearDeviceToken = (companyId) => (companyId ? deleteSecret(tokenKey(companyId)) : Promise.resolve());

/** A device enrolled before it could sign registers its key once, by rotating its token. */
async function registerSigningKey({ eventId, deviceKey, token }) {
  const key = await publicSigningJwk();
  if (!key) return token;
  try {
    const res = await api.post('/checkin/devices/enroll', { eventId, deviceId: deviceKey, signingKey: key }, { headers: { 'X-Device-Token': token } });
    await saveDeviceToken(res.data.data.companyId, deviceKey, res.data.data.token, true);
    return res.data.data.token;
  } catch {
    return token; // tried again next time; the current token still works
  }
}

let chain = Promise.resolve();
/**
 * Makes sure this phone holds a valid token for the event's organization. `invalidToken`: the token the server
 * just refused. Returns { token, companyId, state } with state 'enrolled' | 'needs-reset' | 'revoked' | 'offline' |
 * 'error' (same as the web scanner).
 */
export function ensureDeviceToken(args) {
  const run = async ({ eventId, deviceKey, companyId, invalidToken = null }) => {
    const rec = await loadRecord(companyId);
    const stored = rec && rec.deviceKey === deviceKey ? rec.token : null;
    if (stored && stored !== invalidToken) {
      const token = rec.keyRegistered ? stored : await registerSigningKey({ eventId, deviceKey, token: stored });
      return { token, companyId, state: 'enrolled' };
    }
    if (stored && companyId) await clearDeviceToken(companyId);
    try {
      const key = await publicSigningJwk();
      const res = await api.post('/checkin/devices/enroll', { eventId, deviceId: deviceKey, ...(key ? { signingKey: key } : {}) });
      const { token, companyId: cid } = res.data.data;
      await saveDeviceToken(cid, deviceKey, token, Boolean(key));
      return { token, companyId: cid, state: 'enrolled' };
    } catch (err) {
      const code = err.response?.data?.code;
      if (code === 'DEVICE_ALREADY_ENROLLED') {
        const cid = err.response.data.companyId;
        const mine = cid && cid !== companyId ? await loadDeviceToken(cid, deviceKey) : null;
        if (mine && mine !== invalidToken) return { token: mine, companyId: cid, state: 'enrolled' };
        return { token: null, companyId: cid || companyId, state: 'needs-reset', message: err.response.data.message };
      }
      if (code === 'DEVICE_REVOKED') return { token: null, companyId, state: 'revoked' };
      return { token: null, companyId, state: err.response ? 'error' : 'offline', message: err.response?.data?.message };
    }
  };
  // One enrollment at a time (the web scanner uses a cross-tab lock for this)
  const next = chain.then(() => run(args));
  chain = next.catch(() => {});
  return next;
}
