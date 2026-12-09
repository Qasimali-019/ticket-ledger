/**
 * The device's own database (SQLite, file tl-gate.db), in place of the web scanner's IndexedDB:
 *
 *   kv      small values: 'seq' (this device's last scan sequence number), 'lastOnline'
 *   packs   the offline pack per event (public key + every paid ticket), owned by the staff member who downloaded it
 *   used    this device's own knowledge of check-ins: `${eventId}:${ticketId}` -> { at, gate, inside, entries, exitAt }
 *   scans   one row per scan decided on this device (rules: scanModel.js); never deleted because an upload failed
 *   history every verdict shown on this phone (online and offline), for the History screens and the counts; it
 *           keeps the ticket's short code and holder, never the scanned QR itself
 *
 * synchronous=FULL: a scan saved before its verdict is shown survives a crash or the phone switching off.
 */
import * as SQLite from 'expo-sqlite';

let dbPromise = null;

export function getDb() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync('tl-gate.db');
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY NOT NULL, v TEXT);
        CREATE TABLE IF NOT EXISTS packs (eventId TEXT PRIMARY KEY NOT NULL, ownerId TEXT NOT NULL, data TEXT NOT NULL, savedAt INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS used (k TEXT PRIMARY KEY NOT NULL, v TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS scans (
          scanId TEXT PRIMARY KEY NOT NULL,
          eventId TEXT NOT NULL,
          seq INTEGER NOT NULL UNIQUE,
          syncState TEXT NOT NULL,
          data TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS scans_event_state ON scans (eventId, syncState);
        CREATE TABLE IF NOT EXISTS history (
          id TEXT PRIMARY KEY NOT NULL,
          eventId TEXT NOT NULL,
          userId TEXT NOT NULL,
          at INTEGER NOT NULL,
          result TEXT NOT NULL,
          search TEXT NOT NULL,
          data TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS history_event_at ON history (eventId, userId, at);
      `);
      return db;
    })().catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

export async function kvGet(k) {
  const row = await (await getDb()).getFirstAsync('SELECT v FROM kv WHERE k = ?', [k]);
  return row ? JSON.parse(row.v) : null;
}

export async function kvSet(k, value, conn = null) {
  await (conn || (await getDb())).runAsync('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)', [k, JSON.stringify(value)]);
}

/** Runs fn(txn) in one exclusive transaction (only queries made through txn belong to it). */
export async function inTx(fn) {
  const db = await getDb();
  let value;
  await db.withExclusiveTransactionAsync(async (txn) => {
    value = await fn(txn);
  });
  return value;
}
