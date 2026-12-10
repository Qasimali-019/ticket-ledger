/**
 * Notifications on this phone.
 *
 * Push: the installed app registers its push token with the API, which then sends every notification to the phone,
 * also while the app is closed. Needs the EAS project id (app.json, extra.eas.projectId) and is not available in
 * Expo Go. Without a token the app asks the API every 30 seconds while it is open and shows what is new itself, so
 * the notifications look the same; only a closed app stays quiet.
 *
 * Screens listen with onNotice(fn): fn({ type, link, notificationId, opened }) when one arrives or is tapped.
 */
import { AppState, Platform } from 'react-native';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { api, logout } from './api';
import { kvGet, kvSet } from './db';
import { CHANNELS, channelFor, pickNew } from './noticeModel';

const POLL_MS = 30 * 1000;

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

// ---------- Listeners ----------
const listeners = new Set();
let waiting = null; // a tap that started the app, until a screen is ready for it

export function onNotice(fn) {
  listeners.add(fn);
  if (waiting) {
    const w = waiting;
    waiting = null;
    fn(w);
  }
  return () => listeners.delete(fn);
}

const dataOf = (notification) => notification?.request?.content?.data || {};
function emit(notice) {
  if (!listeners.size && notice.opened) waiting = notice;
  listeners.forEach((fn) => fn(notice));
}

const markRead = (id) => api.patch(`/notifications/${id}/read`).catch(() => {});
let lastOpened = null;
function opened(response) {
  if (!response || response.notification.request.identifier === lastOpened) return;
  lastOpened = response.notification.request.identifier;
  const data = dataOf(response.notification);
  if (data.notificationId) markRead(data.notificationId);
  Notifications.clearLastNotificationResponse();
  emit({ ...data, opened: true });
}

// ---------- Showing one from the app itself ----------
export function show({ id, type, title, message, link, notificationId = null, channelId = channelFor(type), at = null }) {
  return Notifications.scheduleNotificationAsync({
    identifier: id,
    content: { title, body: message, sound: 'default', data: { notificationId, type, link: link || null } },
    trigger: at ? { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, channelId } : Platform.OS === 'android' ? { channelId } : null,
  }).catch(() => null);
}
export const cancel = (id) => Notifications.cancelScheduledNotificationAsync(id).catch(() => {});

// ---------- Push token ----------
let pushToken = null;

async function allowed() {
  if (Platform.OS === 'android') {
    // eslint-disable-next-line import/namespace -- exported through "export *", which the rule can't follow
    const { MAX, DEFAULT } = Notifications.AndroidImportance;
    // Channels first: Android 13+ shows its permission question only when the app has one
    const made = await Promise.allSettled(CHANNELS.map((c) => Notifications.setNotificationChannelAsync(c.id, {
      name: c.name,
      description: c.description,
      importance: c.urgent ? MAX : DEFAULT,
      ...(c.urgent ? { vibrationPattern: [0, 250, 150, 250] } : {}),
      lightColor: '#22E07A',
    })));
    // Without its channel a notification still shows, in Android's general one (Expo Go can't always make them)
    const failed = made.find((r) => r.status === 'rejected');
    if (failed) console.warn('[notices] channels:', failed.reason?.message);
  }
  const now = await Notifications.getPermissionsAsync();
  if (now.granted) return true;
  return now.canAskAgain ? (await Notifications.requestPermissionsAsync()).granted : false;
}

/** Registers this phone for push. Returns true when the API will push to it. */
async function register() {
  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId || Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return false;
  try {
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    await api.post('/notifications/push-device', { token, platform: Platform.OS });
    pushToken = token;
    return true;
  } catch {
    return false; // no connection yet, or no push credentials: the app keeps asking the API instead
  }
}

// ---------- Without push: ask the API while the app is open ----------
async function poll(userId) {
  const key = `notices:${userId}`;
  const res = await api.get('/notifications', { params: { filter: 'UNREAD', limit: 20 } });
  const { show: fresh, seen } = pickNew(res.data.data.notifications, await kvGet(key));
  await kvSet(key, seen); // before showing: a notification is never shown twice
  for (const n of fresh) await show({ ...n, notificationId: n.id });
}

/** Starts notifications for the signed-in person. Returns a function that stops them. */
export function startNotices(userId) {
  let stopped = false;
  let busy = false;
  let canShow = false;
  const tick = async () => {
    if (stopped || busy || !canShow || pushToken || AppState.currentState !== 'active') return;
    busy = true;
    try {
      if (!(await register()) && !stopped) await poll(userId);
    } catch {
      /* offline: next time */
    } finally {
      busy = false;
    }
  };
  const subs = [
    Notifications.addNotificationReceivedListener((n) => emit({ ...dataOf(n), opened: false })),
    Notifications.addNotificationResponseReceivedListener(opened),
    AppState.addEventListener('change', (s) => s === 'active' && tick()),
  ];
  opened(Notifications.getLastNotificationResponse());
  const timer = setInterval(tick, POLL_MS);
  allowed().then((ok) => {
    canShow = ok;
    tick();
  }).catch((e) => console.warn('[notices] not available:', e.message));
  return () => {
    stopped = true;
    pushToken = null;
    clearInterval(timer);
    subs.forEach((s) => s.remove());
    // The next person on this phone doesn't see this person's notifications
    Notifications.cancelAllScheduledNotificationsAsync().catch(() => {});
    Notifications.dismissAllNotificationsAsync().catch(() => {});
  };
}

/** Log out: this phone stops getting the person's notifications first. */
export async function signOut() {
  if (pushToken) {
    await api.delete('/notifications/push-device', { data: { token: pushToken } })
      // No connection: end the token itself, so nothing more arrives here
      .catch(() => Notifications.unregisterForNotificationsAsync().catch(() => {}));
  }
  await logout();
}
