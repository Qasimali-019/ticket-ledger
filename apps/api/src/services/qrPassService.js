import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prisma from '../config/prisma.js';
import { passBatchSteps, ROTATION_SECONDS, stepAt, strictEntry } from '../config/strictEntry.js';

/**
 * Signed gate passes.
 *
 * A pass is `TL2.<ticketId>.<eventId>.<qrVersion>.<tokenRef>.<signature>`: the server signs the first five parts
 * with an Ed25519 private key. tokenRef = `<chainId>-<tokenId>` of the ticket's on-chain NFT, or `0` before it is
 * minted (or for a simulated record); the token reference alone proves nothing, the signature over it does.
 * Older `TL1.<ticketId>.<eventId>.<qrVersion>.<signature>` passes stay valid. Gate devices only ever receive the public key, which can verify passes but never
 * create them, so a stolen scanner can't mint tickets. `qrVersion` goes up on every transfer / resale, so the
 * previous owner's QR stops working. The pass carries no personal data.
 *
 * Key: QR_SIGNING_PRIVATE_KEY (PKCS#8 PEM) in production. In development a key is generated once into
 * apps/api/.keys/ (git-ignored) so passes stay valid across restarts.
 */

export const PASS_PREFIX = 'TL2';
export const LEGACY_PASS_PREFIX = 'TL1';
export const ROTATING_PASS_PREFIX = 'TL3';

/** `<chainId>-<tokenId>` for a ticket whose NFT is on-chain, else '0' (never a simulated token id). */
export const tokenRefOf = (ticket) => (ticket && ticket.mintSimulated === false && ticket.tokenId != null && ticket.contractAddress
  ? `${ticket.mintedChainId || Number(process.env.NFT_CHAIN_ID || 80002)}-${ticket.tokenId}`
  : '0');
const KEY_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.keys/qr-ed25519.pem');

let keys = null;
const loadKeys = () => {
  if (keys) return keys;
  let pem = process.env.QR_SIGNING_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!pem) {
    if (process.env.NODE_ENV === 'production') throw new Error('QR_SIGNING_PRIVATE_KEY must be set in production.');
    if (fs.existsSync(KEY_FILE)) {
      pem = fs.readFileSync(KEY_FILE, 'utf8');
    } else {
      const { privateKey } = crypto.generateKeyPairSync('ed25519');
      pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
      fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
      fs.writeFileSync(KEY_FILE, pem, { mode: 0o600 });
    }
  }
  const privateKey = crypto.createPrivateKey(pem);
  const publicKey = crypto.createPublicKey(privateKey);
  keys = {
    privateKey,
    publicKey,
    // Raw 32-byte key (base64url) for the scanner's WebCrypto verification
    publicKeyRaw: publicKey.export({ format: 'jwk' }).x,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }),
  };
  return keys;
};

export const getPublicKey = () => {
  const k = loadKeys();
  return { alg: 'Ed25519', raw: k.publicKeyRaw, pem: k.publicKeyPem };
};

/** The signed pass string for a ticket (generated on demand, never stored). */
export const signPass = (ticket) => {
  const payload = `${PASS_PREFIX}.${ticket.id}.${ticket.eventId}.${ticket.qrVersion}.${tokenRefOf(ticket)}`;
  const sig = crypto.sign(null, Buffer.from(payload), loadKeys().privateKey).toString('base64url');
  return `${payload}.${sig}`;
};

/**
 * The rotating pass for one 30-second step (strict entry, config/strictEntry.js):
 * `TL3.<ticketId>.<eventId>.<qrVersion>.<tokenRef>.<step>.<signature>`. The gate refuses it once its step is more
 * than about a minute from the scanner's clock, so a screenshot or printout stops working.
 */
export const signRotatingPass = (ticket, step = stepAt()) => {
  const payload = `${ROTATING_PASS_PREFIX}.${ticket.id}.${ticket.eventId}.${ticket.qrVersion}.${tokenRefOf(ticket)}.${step}`;
  const sig = crypto.sign(null, Buffer.from(payload), loadKeys().privateKey).toString('base64url');
  return `${payload}.${sig}`;
};

/**
 * The wallet's batch of rotating passes: the current step (and the one before, for a clock a little behind) through
 * `passBatchSteps()` steps ahead. The wallet shows the one for its clock, corrected by `serverTime`.
 */
export const rotatingPasses = (ticket, now = Date.now()) => {
  const first = stepAt(now) - 1;
  const codes = [];
  for (let s = first; s <= first + passBatchSteps(); s += 1) codes.push({ step: s, code: signRotatingPass(ticket, s) });
  return { rotationSeconds: ROTATION_SECONDS, serverTime: new Date(now).toISOString(), codes };
};

/**
 * Checks a scanned string's format and signature. Returns { ok: true, ticketId, eventId, qrVersion, tokenRef, step }
 * (tokenRef null for a TL1 pass, step only for a rotating TL3 pass) or { ok: false, reason }.
 */
export const verifyPass = (raw) => {
  const text = String(raw || '').trim();
  const parts = text.split('.');
  const v3 = parts.length === 7 && parts[0] === ROTATING_PASS_PREFIX;
  const v2 = (parts.length === 6 && parts[0] === PASS_PREFIX) || v3;
  const v1 = parts.length === 5 && parts[0] === LEGACY_PASS_PREFIX;
  if (!v1 && !v2) return { ok: false, reason: 'Not a TicketLedger pass' };
  const [, ticketId, eventId, version] = parts;
  const tokenRef = v2 ? parts[4] : null;
  const step = v3 ? Number(parts[5]) : null;
  const sig = parts[parts.length - 1];
  const qrVersion = Number(version);
  if (!ticketId || !eventId || !Number.isInteger(qrVersion) || qrVersion < 1 || !sig || (v2 && !/^(0|\d+-\d+)$/.test(tokenRef))) return { ok: false, reason: 'Not a TicketLedger pass' };
  if (v3 && (!/^\d{1,12}$/.test(parts[5]) || !Number.isSafeInteger(step))) return { ok: false, reason: 'Not a TicketLedger pass' };
  let valid = false;
  try {
    valid = crypto.verify(null, Buffer.from(parts.slice(0, -1).join('.')), loadKeys().publicKey, Buffer.from(sig, 'base64url'));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'Invalid ticket (signature check failed)' };
  return { ok: true, ticketId, eventId, qrVersion, tokenRef, step, rotating: v3 };
};

// ---------- Manual codes: TL-XXXX-XXXX (no 0/O/1/I/L, so they read back without mistakes) ----------
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const randomCode = () => {
  const bytes = crypto.randomBytes(8);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]);
  return `TL-${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
};

/** Normalises what staff typed ("tl 7k3m 9qx2", "7K3M9QX2") to the stored form. */
export const normaliseManualCode = (raw) => {
  const s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^TL/, '');
  if (s.length !== 8) return null;
  return `TL-${s.slice(0, 4)}-${s.slice(4)}`;
};
export const looksLikeManualCode = (raw) => normaliseManualCode(raw) !== null && !String(raw).includes('.');

/** Gives a ticket a fresh manual code (new tickets, and after every transfer / resale). */
export const assignManualCode = async (ticketId, tx = prisma) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const updated = await tx.ticket.update({ where: { id: ticketId }, data: { manualCode: randomCode() } });
      return updated.manualCode;
    } catch (err) {
      if (err.code !== 'P2002') throw err; // unique clash: try another code
    }
  }
  throw new Error('Could not allocate a manual code');
};

/** Makes sure every given ticket has a manual code (tickets issued before codes existed). */
export const ensureManualCodes = async (tickets) => {
  for (const t of tickets) {
    if (!t.manualCode) t.manualCode = await assignManualCode(t.id);
  }
  return tickets;
};

/**
 * The data passed to the wallet / PDF for a ticket. With strict entry the wallet gets rotating passes (`live`) and
 * `code` is the current one; `staticCode` (the TL2 pass) is only for the box office's paper tickets.
 */
export const passFor = async (ticket, { now = Date.now() } = {}) => {
  if (!ticket.manualCode) await ensureManualCodes([ticket]);
  const base = { manualCode: ticket.manualCode, qrVersion: ticket.qrVersion, tokenRef: tokenRefOf(ticket) };
  if (!strictEntry()) return { ...base, code: signPass(ticket), live: null };
  return { ...base, code: signRotatingPass(ticket, stepAt(now)), live: rotatingPasses(ticket, now) };
};
