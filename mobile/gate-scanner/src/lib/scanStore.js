/**
 * Durable record of every scan decided on this phone: the web scanner's gateScanStore.js on SQLite (db.js `scans`).
 * Rules: scanModel.js. A scan is saved (and signed) BEFORE its verdict is shown; no scan is deleted because an
 * upload failed; SYNCED scans are removed after 30 days, nothing else is ever pruned.
 */
import * as M from './scanModel';
import { getDb, inTx, kvGet, kvSet } from './db';
import { deviceId as getDeviceId } from './secure';
import { APP_VERSION } from './config';

export { APP_VERSION };

const parse = (row) => JSON.parse(row.data);
const put = (conn, r) => conn.runAsync('INSERT OR REPLACE INTO scans (scanId, eventId, seq, syncState, data) VALUES (?, ?, ?, ?, ?)', [r.scanId, r.eventId, r.seq, r.syncState, JSON.stringify(r)]);
const putAll = (records) => (records.length ? inTx(async (txn) => { for (const r of records) await put(txn, r); }) : Promise.resolve());
const inState = async (conn, eventId, states) => (await conn.getAllAsync(
  `SELECT data FROM scans WHERE eventId = ? AND syncState IN (${states.map(() => '?').join(', ')}) ORDER BY seq`,
  [eventId, ...states],
)).map(parse);
const forEvent = async (eventId) => (await (await getDb()).getAllAsync('SELECT data FROM scans WHERE eventId = ? ORDER BY seq', [eventId])).map(parse);

/** The last sequence number used: the counter, or the highest recorded one if the counter was ever lost. */
async function lastSeq(conn) {
  const counter = Number(JSON.parse((await conn.getFirstAsync("SELECT v FROM kv WHERE k = 'seq'"))?.v || '0')) || 0;
  const top = (await conn.getFirstAsync('SELECT MAX(seq) AS m FROM scans'))?.m || 0;
  return Math.max(counter, top);
}

let uploading = false;
/** One upload (or evidence hand-in) at a time. */
export async function withUploadLock(fn) {
  if (uploading) return { skipped: true };
  uploading = true;
  try {
    return await fn();
  } finally {
    uploading = false;
  }
}

let ready = null;
/** Opens the store once: removes SYNCED scans past the retention period. */
export function initScanStore() {
  if (!ready) {
    ready = (async () => {
      const db = await getDb();
      const synced = (await db.getAllAsync("SELECT data FROM scans WHERE syncState = 'SYNCED'")).map(parse);
      const old = synced.filter((r) => M.shouldPrune(r));
      for (const r of old) await db.runAsync('DELETE FROM scans WHERE scanId = ?', [r.scanId]);
      return { persisted: true, pruned: old.length };
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

/**
 * Saves a scan before its verdict is shown. Returns the record. Throws if the phone could not store it (the
 * scanner must then not admit on that verdict). `sign(text)` signs the canonical text (deviceAuth.signScan).
 */
export async function recordScan(input, { sign } = {}) {
  await initScanStore();
  const deviceId = await getDeviceId();
  const record = await inTx(async (txn) => {
    if (input.scanId) {
      const dup = await txn.getFirstAsync('SELECT data FROM scans WHERE scanId = ?', [input.scanId]);
      if (dup) return parse(dup); // the same scan saved twice (retry): keep the first record
    }
    const seq = (await lastSeq(txn)) + 1;
    await kvSet('seq', seq, txn);
    const r = M.newScanRecord({ ...input, seq, deviceId, appVersion: APP_VERSION });
    await put(txn, r);
    return r;
  });
  if (!sign || record.sig || record.syncState !== 'PENDING') return record;
  const sig = await sign(M.canonicalScan(record)).catch(() => null);
  if (!sig) return record;
  const signed = { ...record, sig };
  await inTx((txn) => put(txn, signed));
  return signed;
}

export async function listScans(eventId, { limit = 100 } = {}) {
  await initScanStore();
  return (await forEvent(eventId)).reverse().slice(0, limit);
}

export async function scanCounts(eventId) {
  await initScanStore();
  return M.countStates(await forEvent(eventId));
}

export async function scanDiagnostics(eventId) {
  await initScanStore();
  return M.scanDiagnostics(await forEvent(eventId));
}

/** Everything this phone holds for the event: for a supervisor or support (shared as a JSON file). */
export async function exportScans(eventId) {
  await initScanStore();
  const scans = await forEvent(eventId);
  return { exportedAt: new Date().toISOString(), deviceId: await getDeviceId(), appVersion: APP_VERSION, eventId, lastSeq: (await kvGet('seq')) || 0, counts: M.countStates(scans), scans };
}

/** Scans left UPLOADING by a closed app or a lost connection go back to PENDING. */
export async function recoverInterrupted(eventId) {
  return inTx(async (txn) => {
    const stuck = await inState(txn, eventId, ['UPLOADING']);
    for (const r of stuck) await put(txn, M.recoverInterrupted(r));
    return stuck.length;
  });
}

/** Claims the next batch of PENDING scans (oldest first) as UPLOADING; unuploadable ones become FAILED. */
export async function takeForUpload(eventId, limit = M.BATCH_SIZE) {
  return inTx(async (txn) => {
    const pending = await inState(txn, eventId, ['PENDING']);
    const batch = [];
    const now = new Date().toISOString();
    for (const r of pending) {
      if (batch.length >= limit) break;
      const problem = M.uploadProblem(r);
      if (problem) {
        await put(txn, { ...r, syncState: 'FAILED', lastError: problem, lastAttemptAt: now });
        continue;
      }
      const claimed = { ...r, syncState: 'UPLOADING', attempts: (r.attempts || 0) + 1, lastAttemptAt: now };
      await put(txn, claimed);
      batch.push(claimed);
    }
    return batch;
  });
}

/** Stores the server's per-scan acknowledgements. */
export async function applySyncResults(batch, results) {
  const updated = M.applyAcks(batch, results);
  await putAll(updated);
  return {
    synced: updated.filter((r) => r.syncState === 'SYNCED' || r.syncState === 'CONFLICT').length,
    conflicts: updated.filter((r) => r.syncState === 'CONFLICT').length,
    rejected: updated.filter((r) => r.syncState === 'FAILED').length,
    unacknowledged: updated.filter((r) => r.syncState === 'PENDING').length,
  };
}

/** The upload request failed: the batch goes back to PENDING (retry) or FAILED, with the reason. */
export const releaseBatch = (batch, { state, message }) => putAll(batch.map((r) => ({ ...r, syncState: state, lastError: message })));

/** A revoked device (or staff who lost the event): claims every unprocessed scan to hand in as evidence. */
export async function takeForEvidence(eventId, limit = M.BATCH_SIZE) {
  return inTx(async (txn) => {
    const open = (await inState(txn, eventId, ['PENDING', 'FAILED', 'UPLOADING'])).slice(0, limit);
    const now = new Date().toISOString();
    const claimed = open.map((r) => ({ ...r, syncState: 'UPLOADING', attempts: (r.attempts || 0) + 1, lastAttemptAt: now }));
    for (const r of claimed) await put(txn, r);
    return claimed;
  });
}

export async function applyEvidenceResults(batch, results) {
  const updated = M.applyEvidenceAcks(batch, results);
  await putAll(updated);
  const quarantined = updated.filter((r) => r.syncState === 'QUARANTINED').length;
  return { quarantined, unacknowledged: updated.length - quarantined };
}

/** "Retry failed": FAILED scans of the event go back to PENDING. */
export async function retryFailed(eventId) {
  return inTx(async (txn) => {
    const failed = await inState(txn, eventId, ['FAILED']);
    for (const r of failed) await put(txn, { ...r, syncState: 'PENDING', lastError: null });
    return failed.length;
  });
}
