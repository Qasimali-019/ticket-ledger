/**
 * Phone notifications (Expo push service, which hands them to Google for Android and Apple for iPhone).
 *
 * Every in-app notification of a person with a registered phone (PushDevice) is also sent to that phone: the hook
 * in config/prisma.js calls pushNotifications() for each row written, so a feature only writes the notification.
 * Today only the gate staff app registers phones. Sending happens after the response and never fails the request.
 *
 * Optional: EXPO_ACCESS_TOKEN, needed only when "enhanced push security" is switched on in the Expo account.
 */
const SEND_URL = 'https://exp.host/--/api/v2/push/send';
const RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';
const BATCH = 100; // Expo's limit per request
const RECEIPTS_AFTER_MS = 15 * 60 * 1000;
const MAX_PHONES = 5; // per person, the most recently used ones

export const isPushToken = (t) => typeof t === 'string' && /^Expo(nent)?PushToken\[[\w-]{10,64}\]$/.test(t);

/**
 * How a notification type arrives on the phone. `channelId` is an Android channel the app creates (staff can mute
 * each one in the phone's settings); `ttl` is how long it is still worth delivering to a phone that was off.
 */
export function presentation(type = '') {
  if (/^GATE_(TRAFFIC|EXCEPTION|DEVICE_ACTION)/.test(type)) return { channelId: 'gate-live', ttl: 15 * 60 };
  if (/^(GATE|STAFF)_/.test(type)) return { channelId: 'duty', ttl: 24 * 3600 };
  return { channelId: 'messages', ttl: 24 * 3600 };
}

/** The push message for one notification row and one phone. */
export function toMessage(row, token) {
  const { channelId, ttl } = presentation(row.type);
  const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  return {
    to: token,
    title: cut(String(row.title), 120),
    body: cut(String(row.message || ''), 600), // Google and Apple refuse more than 4 KB in all
    data: { notificationId: row.id || null, type: row.type || null, link: row.link ? String(row.link).slice(0, 500) : null },
    sound: 'default',
    priority: 'high',
    channelId,
    ttl,
  };
}

const wait = (ms) => new Promise((r) => { setTimeout(r, ms).unref?.(); });

async function post(url, body) {
  for (let attempt = 0; ; attempt += 1) {
    let status = 0;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(process.env.EXPO_ACCESS_TOKEN ? { Authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` } : {}) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
      const out = await res.json().catch(() => null);
      if (res.ok) return out?.data;
      if (status !== 429 && status < 500) throw Object.assign(new Error(out?.errors?.[0]?.message || `Expo answered ${status}`), { final: true });
    } catch (e) {
      if (e.final) throw e;
    }
    if (attempt === 2) throw new Error(`Expo push service unreachable (${status || 'no answer'})`);
    await wait(2000 * 4 ** attempt);
  }
}

// Replaced in tests, so nothing leaves the machine
let transport = post;
export const setPushTransport = (fn) => { transport = fn || post; };

const forget = (db, tokens) => (tokens.length ? db.pushDevice.deleteMany({ where: { token: { in: tokens } } }) : null);

/** Expo's later answer: did Google / Apple take it? Phones that removed the app are forgotten. */
async function checkReceipts(db, sent) {
  const receipts = (await transport(RECEIPTS_URL, { ids: [...sent.keys()] })) || {};
  const gone = [];
  for (const [id, r] of Object.entries(receipts)) {
    if (r.status !== 'error') continue;
    if (r.details?.error === 'DeviceNotRegistered') gone.push(sent.get(id));
    else console.warn(`[Push] not delivered: ${r.details?.error || ''} ${r.message || ''}`);
  }
  await forget(db, gone.filter(Boolean));
}

/** Sends rows ({ id, userId, type, title, message, link }) to their owners' phones. Returns { sent, removed }. */
export async function deliverPush(db, rows) {
  const ids = [...new Set(rows.map((r) => r.userId))];
  const devices = await db.pushDevice.findMany({ where: { userId: { in: ids }, user: { pushNotifications: true } }, orderBy: { lastSeenAt: 'desc' }, select: { userId: true, token: true } });
  if (!devices.length) return { sent: 0, removed: 0 };
  const phones = new Map();
  for (const d of devices) phones.set(d.userId, [...(phones.get(d.userId) || []), d.token].slice(0, MAX_PHONES));
  const messages = rows.flatMap((r) => (phones.get(r.userId) || []).map((token) => toMessage(r, token)));
  const tickets = new Map();
  const gone = [];
  let sent = 0;
  for (let i = 0; i < messages.length; i += BATCH) {
    const batch = messages.slice(i, i + BATCH);
    const out = (await transport(SEND_URL, batch)) || [];
    out.forEach((t, k) => {
      if (t.status === 'ok') {
        sent += 1;
        if (t.id) tickets.set(t.id, batch[k].to);
      } else if (t.details?.error === 'DeviceNotRegistered') gone.push(batch[k].to);
      else console.warn(`[Push] refused: ${t.details?.error || ''} ${t.message || ''}`);
    });
  }
  await forget(db, gone);
  const list = [...tickets];
  for (let i = 0; i < list.length; i += 1000) {
    setTimeout(() => checkReceipts(db, new Map(list.slice(i, i + 1000))).catch((e) => console.warn('[Push] receipts:', e.message)), RECEIPTS_AFTER_MS).unref();
  }
  return { sent, removed: gone.length };
}

let missingTableWarned = false;
/** The notification hook (config/prisma.js): fire and forget. */
export function pushNotifications(db, rows) {
  const list = (Array.isArray(rows) ? rows : [rows]).filter((r) => r?.userId && r.title);
  if (!list.length || !db?.pushDevice) return; // prisma client not regenerated yet
  setImmediate(() => {
    deliverPush(db, list).catch((e) => {
      if (e.code !== 'P2021') console.warn('[Push] skipped:', e.message);
      else if (!missingTableWarned) {
        missingTableWarned = true;
        console.warn('[Push] waiting for migration 20261210120000_push_notifications (npx prisma migrate deploy)');
      }
    });
  });
}

// ── Phones ─────────────────────────────────────────────────────────────────────────────────────────────

/** The signed-in person uses this phone now (a shared phone stops notifying whoever used it before). */
export const registerPhone = (db, userId, { token, platform }) => db.pushDevice.upsert({
  where: { token },
  update: { userId, platform, lastSeenAt: new Date() },
  create: { userId, token, platform },
});

/** On log out: only the person's own registration is removed. */
export const removePhone = (db, userId, token) => db.pushDevice.deleteMany({ where: { userId, token } });
