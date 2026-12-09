/**
 * Scan history on this phone (db.js `history`): every verdict shown, online or offline, per event and staff member.
 * It feeds the Home / Scan counts, Recent Activity and the History screens, so they work without a connection.
 */
import { getDb } from './db';

/** What the badge says for a verdict. */
export function verdictLabel(v) {
  if (!v) return '';
  if (v.result === 'GREEN') return v.direction === 'EXIT' ? 'Exit Recorded' : v.reentry ? 'Re-entry Allowed' : 'Entry Granted';
  if (v.result === 'YELLOW') return /left|outside|re-entry/i.test(v.reason || '') ? 'Not Allowed' : 'Already Used';
  if (v.code === 'WRONG_GATE' || /wrong gate/i.test(v.reason || '')) return 'Wrong Gate';
  if (/not a ticketledger|signature|not in this event/i.test(v.reason || '')) return 'Invalid QR';
  return 'Rejected';
}

/**
 * Saves one verdict. `ticket`: { id, holder, holderName, type, seat, code } (any may be missing for an unreadable QR).
 * The raw scanned code is never stored (a QR or manual code works like a key).
 */
export async function addHistory({ id, eventId, userId, gate, direction, verdict, ticket, offline }) {
  const at = Date.now();
  const t = ticket || {};
  const entry = {
    id, eventId, gate: gate || null, direction: direction || 'ENTRY', at: new Date(at).toISOString(),
    result: verdict.result, reason: verdict.reason || '', label: verdictLabel(verdict), offline: Boolean(offline),
    ticket: { id: t.id || null, name: t.holderName || t.holder || null, type: t.type || null, seat: t.seat || null, code: t.code || null },
  };
  const search = [entry.ticket.name, entry.ticket.code, entry.ticket.seat, entry.ticket.type, entry.label].filter(Boolean).join(' ').toLowerCase();
  await (await getDb()).runAsync(
    'INSERT OR REPLACE INTO history (id, eventId, userId, at, result, search, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, eventId, userId || '', at, entry.result, search, JSON.stringify(entry)],
  );
  return entry;
}

/** Newest first. filter: 'ALL' | 'GREEN' | 'YELLOW' | 'RED'; search matches name, ticket code, seat, type. */
export async function listHistory({ eventId, userId, search = '', filter = 'ALL', limit = 20, offset = 0 }) {
  const where = ['eventId = ?', 'userId = ?'];
  const args = [eventId, userId || ''];
  if (filter !== 'ALL') {
    where.push('result = ?');
    args.push(filter);
  }
  const q = search.trim().toLowerCase();
  if (q) {
    where.push("instr(search, ?) > 0");
    args.push(q);
  }
  const rows = await (await getDb()).getAllAsync(`SELECT data FROM history WHERE ${where.join(' AND ')} ORDER BY at DESC LIMIT ? OFFSET ?`, [...args, limit + 1, offset]);
  const items = rows.slice(0, limit).map((r) => JSON.parse(r.data));
  return { items, more: rows.length > limit };
}

/** Counts for the event: total scans, valid (green), rejected (red); already used (yellow) counts in total only. */
export async function historyStats({ eventId, userId }) {
  const rows = await (await getDb()).getAllAsync('SELECT result, COUNT(*) AS n FROM history WHERE eventId = ? AND userId = ? GROUP BY result', [eventId, userId || '']);
  const by = Object.fromEntries(rows.map((r) => [r.result, r.n]));
  return { total: (by.GREEN || 0) + (by.YELLOW || 0) + (by.RED || 0), valid: by.GREEN || 0, used: by.YELLOW || 0, rejected: by.RED || 0 };
}
