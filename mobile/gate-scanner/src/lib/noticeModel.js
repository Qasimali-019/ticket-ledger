/**
 * The rules for notifications on the phone, without any phone API (tested in tests/logic.test.mjs).
 * A notification is { id, type, title, message, link, createdAt }; types are listed in the API's gateNotices.js.
 */

/** Android channels: staff can mute each one in the phone's settings. The API uses the same ids (pushService.js). */
export const CHANNELS = [
  { id: 'gate-live', name: 'At the gate', description: 'High traffic, supervisor decisions and requests', urgent: true },
  { id: 'duty', name: 'Gate duty', description: 'Your events and gates, changes and reminders', urgent: true },
  { id: 'phone', name: 'This phone', description: 'Scans waiting to upload and scanning without internet', urgent: true },
  { id: 'messages', name: 'Messages', description: 'Messages from TicketLedger and account notices', urgent: false },
];

export function channelFor(type = '') {
  if (/^GATE_(TRAFFIC|EXCEPTION|DEVICE_ACTION)/.test(type)) return 'gate-live';
  if (/^(GATE|STAFF)_/.test(type)) return 'duty';
  return 'messages';
}

/** What is happening at the gate is old news after 15 minutes; anything else can be shown for a day. */
export const isFresh = (n, now = Date.now()) => now - new Date(n.createdAt).getTime() <= (channelFor(n.type) === 'gate-live' ? 15 * 60 * 1000 : 24 * 60 * 60 * 1000);

/** "/staff/events?event=ID&action=SYNC" -> { eventId, action } */
export function parseLink(link) {
  const query = String(link || '').split('?')[1] || '';
  const get = (k) => {
    const m = query.match(new RegExp(`(?:^|&)${k}=([^&]*)`));
    return m ? decodeURIComponent(m[1]) : null;
  };
  return { eventId: get('event'), action: get('action') };
}

/**
 * Which of the server's notifications to show now, when they are fetched instead of pushed. `seen` is the time of
 * the newest one already handled; null on a new phone, which starts from now instead of replaying old ones.
 * Returns { show (oldest first, at most 5), seen }.
 */
export function pickNew(list, seen, now = Date.now()) {
  const time = (n) => new Date(n.createdAt).getTime();
  const newest = list.reduce((t, n) => Math.max(t, time(n)), seen ?? 0);
  if (seen == null) return { show: [], seen: newest || now };
  const show = list.filter((n) => !n.isRead && time(n) > seen && isFresh(n, now)).sort((a, b) => time(a) - time(b)).slice(-5);
  return { show, seen: newest };
}

/** What the app does when a notification arrives (or is opened): reload the events, restart or refresh the scanner. */
export function effectOf(type = '') {
  if (/^GATE_DEVICE_INAPP|^STAFF_(ASSIGNED|REACTIVATED)/.test(type)) return { events: true, restart: true };
  if (/^STAFF_/.test(type)) return { events: true, refresh: true };
  if (/^GATE_(ASSIGNED|CHANGED|POLICY)/.test(type)) return { refresh: true };
  return {};
}

/** The tab a notification opens. */
export function tabFor(type = '') {
  if (/^GATE_EXCEPTION/.test(type)) return 'scan';
  if (/^(GATE_DEVICE|PHONE_UPLOAD)/.test(type)) return 'account';
  return 'home';
}
