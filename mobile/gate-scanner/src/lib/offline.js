/**
 * Offline support for the gate scanner: the web scanner's gateOffline.js for the phone, with SQLite (db.js) in
 * place of IndexedDB. evaluateOffline is copied unchanged (same checks, in the same order, as the web scanner and
 * the server's checkinService): keep them in step.
 *
 * Passes are verified with the offline pack's public key (Ed25519), which can check passes but never make them.
 * If the device has been offline for more than 2 hours, scanning locks until it reconnects.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { getDb, kvGet, kvSet } from './db';
import { fromB64url, utf8 } from './bytes';

export const OFFLINE_LIMIT_MS = 2 * 60 * 60 * 1000;

// ---------- Offline pack (one per event, owned by the staff member who downloaded it) ----------
export async function savePack(eventId, pack, ownerId) {
  await (await getDb()).runAsync('INSERT OR REPLACE INTO packs (eventId, ownerId, data, savedAt) VALUES (?, ?, ?, ?)', [eventId, ownerId, JSON.stringify(pack), Date.now()]);
}
export async function loadPack(eventId, ownerId) {
  const row = await (await getDb()).getFirstAsync('SELECT ownerId, data, savedAt FROM packs WHERE eventId = ?', [eventId]);
  return row && row.ownerId === ownerId ? { ...JSON.parse(row.data), savedAt: row.savedAt } : null;
}

// ---------- This device's check-ins ----------
export async function markUsedLocally(eventId, ticketId, info) {
  await (await getDb()).runAsync('INSERT OR REPLACE INTO used (k, v) VALUES (?, ?)', [`${eventId}:${ticketId}`, JSON.stringify(info)]);
}
export async function usedLocally(eventId, ticketId) {
  const row = await (await getDb()).getFirstAsync('SELECT v FROM used WHERE k = ?', [`${eventId}:${ticketId}`]);
  return row ? JSON.parse(row.v) : undefined;
}

/**
 * Access to an event (or this device) was revoked: delete the event's ticket list and the device's check-ins, so
 * it can't decide scans any more. Scan records are KEPT (evidence; handed in to supervisors, never admissions).
 */
export async function wipeEventPack(eventId) {
  const db = await getDb();
  await db.runAsync('DELETE FROM packs WHERE eventId = ?', [eventId]);
  const prefix = `${eventId}:`;
  await db.runAsync('DELETE FROM used WHERE substr(k, 1, ?) = ?', [prefix.length, prefix]);
}

// ---------- Connectivity ----------
export const noteOnline = () => kvSet('lastOnline', Date.now()).catch(() => {});
export const lastOnline = async () => Number(await kvGet('lastOnline').catch(() => 0)) || 0;
export async function offlineTooLong() {
  const last = await lastOnline();
  return Boolean(last) && Date.now() - last > OFFLINE_LIMIT_MS;
}

// ---------- Pass parsing and local verification ----------
export const normaliseManualCode = (raw) => {
  const s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^TL/, '');
  return s.length === 8 ? `TL-${s.slice(0, 4)}-${s.slice(4)}` : null;
};
export const isManualCode = (raw) => !String(raw).includes('.') && normaliseManualCode(raw) !== null;

/** Signature check with the pack's public key (Ed25519). Returns true / false. */
const verifySignature = (pack, payload, sig) => {
  try {
    return ed25519.verify(fromB64url(sig), utf8(payload), fromB64url(pack.publicKey.raw));
  } catch {
    return false;
  }
};

const timeOf = (d) => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** Re-entries still allowed for a ticket that is outside (same rule as the server's checkinService). */
const reentriesLeft = (event, entries) => {
  if (!event?.reentryPolicy || event.reentryPolicy === 'NONE') return 0;
  if (event.reentryPolicy === 'UNLIMITED') return Infinity;
  return Math.max(0, (event.maxReentries ?? 0) - Math.max(0, (entries || 1) - 1));
};

/**
 * Decides a scan on the device, from the pack (same order of checks as the server): signature, event, QR
 * version, cancelled, the gate's ticket types, then entry / exit and the re-entry policy. The device keeps each
 * ticket's presence (inside / outside, number of entries) so its own later scans are decided correctly.
 * opts: { direction: 'ENTRY' | 'EXIT', gateRow: the pack's gate (or null) }
 */
export async function evaluateOffline(pack, raw, gate, { direction = 'ENTRY', gateRow = null } = {}) {
  const eventId = pack.event.id;
  const text = String(raw || '').trim();
  let ticket = null;
  let version = null;

  if (isManualCode(text)) {
    const code = normaliseManualCode(text);
    ticket = pack.tickets.find((t) => t.manualCode === code) || null;
    if (!ticket) return { result: 'RED', reason: 'No ticket has this code' };
    version = ticket.qrVersion;
  } else {
    // TL2.<ticket>.<event>.<qrVersion>.<tokenRef>.<sig> (current) or TL1.<ticket>.<event>.<qrVersion>.<sig> (older)
    const parts = text.split('.');
    const v2 = parts.length === 6 && parts[0] === 'TL2';
    if (!v2 && !(parts.length === 5 && parts[0] === 'TL1')) return { result: 'RED', reason: 'Not a TicketLedger pass' };
    const [, ticketId, passEvent, v] = parts;
    const sig = parts[parts.length - 1];
    const ok = verifySignature(pack, parts.slice(0, -1).join('.'), sig);
    if (ok === false) return { result: 'RED', reason: 'Invalid ticket (signature check failed)' };
    if (passEvent !== eventId) return { result: 'RED', reason: 'Ticket is for a different event' };
    ticket = pack.tickets.find((t) => t.id === ticketId) || null;
    if (!ticket) return { result: 'RED', reason: 'Invalid ticket (not in this event’s list)' };
    version = Number(v);
  }

  const view = { id: ticket.id, type: ticket.type, seat: ticket.seat, holder: ticket.holder };
  if (version !== ticket.qrVersion) return { result: 'RED', reason: 'Old QR: this ticket was transferred', ticket: view };
  if (ticket.status === 'CANCELLED') return { result: 'RED', reason: 'Ticket refunded / cancelled', ticket: view };
  // Event timing (same rule as the server, services/eventTiming.js): no entry after the end or before gates open
  const win = pack.entryWindow;
  if (direction !== 'EXIT' && win) {
    const t = Date.now();
    const fmt = (iso) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    if (win.ended || t >= Date.parse(win.end)) return { result: 'RED', reason: `Event ended (${fmt(win.end)}): this ticket has expired`, ticket: view };
    if (t < Date.parse(win.gatesOpen)) return { result: 'RED', reason: `Too early: gates open ${fmt(win.gatesOpen)}`, ticket: view };
  }

  const now = new Date().toISOString();
  const local = await usedLocally(eventId, ticket.id);
  const used = local || (ticket.status === 'USED' ? { at: ticket.checkedInAt, gate: ticket.gate, inside: ticket.isInside !== false, entries: ticket.entryCount || 1, exitAt: ticket.lastExitAt } : null);
  const inside = used && used.inside !== false;

  if (direction === 'EXIT') {
    if (!used) return { result: 'RED', reason: "This ticket hasn't entered yet", ticket: view };
    if (!inside) return { result: 'YELLOW', reason: used.exitAt ? `Already left at ${timeOf(used.exitAt)}` : 'Already outside', ticket: view, firstScan: used };
    await markUsedLocally(eventId, ticket.id, { ...used, inside: false, exitAt: now });
    return { result: 'GREEN', reason: reentriesLeft(pack.event, used.entries) ? 'Exit recorded. Re-entry allowed' : 'Exit recorded. No re-entry with this ticket', ticket: view };
  }

  if (gateRow?.allowedTierIds?.length && !gateRow.allowedTierIds.includes(ticket.tierId)) {
    const names = (pack.gates || []).filter((g) => g.active && g.type !== 'EXIT' && (!g.allowedTierIds.length || g.allowedTierIds.includes(ticket.tierId))).map((g) => g.name);
    return { result: 'RED', code: 'WRONG_GATE', reason: `Wrong gate: ${ticket.type} tickets enter at ${names.join(', ') || 'another gate'}`, ticket: view };
  }

  if (used) {
    if (inside || !used.exitAt) {
      return { result: 'YELLOW', reason: used.at ? `Already scanned at ${timeOf(used.at)}${used.gate ? `, ${used.gate}` : ''}` : 'Already scanned', ticket: view, firstScan: used };
    }
    if (reentriesLeft(pack.event, used.entries) > 0) {
      await markUsedLocally(eventId, ticket.id, { ...used, inside: true, entries: (used.entries || 1) + 1 });
      return { result: 'GREEN', reason: 'Re-entry allowed', reentry: true, ticket: view };
    }
    return { result: 'YELLOW', reason: pack.event.reentryPolicy === 'LIMITED' ? 'Re-entry limit reached' : `Left at ${timeOf(used.exitAt)}: no re-entry for this event`, ticket: view, firstScan: used };
  }

  await markUsedLocally(eventId, ticket.id, { at: now, gate, inside: true, entries: 1 });
  return { result: 'GREEN', reason: 'Entry allowed', ticket: view };
}
