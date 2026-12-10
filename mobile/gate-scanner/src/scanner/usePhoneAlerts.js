/**
 * Notifications the phone makes itself, so they also come without internet and with the app closed:
 *   - no connection for 90 minutes (scanning locks after 2 hours), and when it has locked
 *   - scans still waiting to upload 10 minutes after the app was left
 *   - scans the server would not take
 * The first two are planned ahead and cancelled as soon as they no longer apply.
 */
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { kvGet } from '../lib/db';
import { cancel, show } from '../lib/notices';

const MIN = 60 * 1000;
const plural = (n) => `${n} scan${n === 1 ? '' : 's'}`;

export function usePhoneAlerts({ scanner, event }) {
  const { online, gate, revoked } = scanner;
  const waiting = scanner.counts?.unsynced || 0;
  const failed = scanner.counts?.FAILED || 0;
  const date = event?.date;

  const watch = !online && !revoked && Boolean(gate) && Boolean(date);
  useEffect(() => {
    if (!watch || Math.abs(new Date(date).getTime() - Date.now()) > 24 * 60 * MIN) return undefined; // not the event day
    let alive = true;
    kvGet('lastOnline').catch(() => null).then((last) => {
      const since = Number(last) || Date.now();
      const plan = (id, after, title, message) => alive && since + after > Date.now() && show({ id, type: 'PHONE_OFFLINE', channelId: 'phone', title, message, at: new Date(since + after) });
      plan('offline-soon', 90 * MIN, 'No internet for 90 minutes', 'Scanning locks in 30 minutes. Connect this phone to keep scanning.');
      plan('offline-locked', 120 * MIN, 'Scanning is locked', 'This phone had no internet for 2 hours. Connect it to scan again.');
    });
    return () => {
      alive = false;
      cancel('offline-soon');
      cancel('offline-locked');
    };
  }, [watch, date]);

  const waitingRef = useRef(0);
  useEffect(() => {
    waitingRef.current = waiting;
    if (!waiting) cancel('upload-waiting');
  }, [waiting]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') cancel('upload-waiting');
      else if (s === 'background' && waitingRef.current) {
        show({ id: 'upload-waiting', type: 'PHONE_UPLOAD', channelId: 'phone', title: `${plural(waitingRef.current)} not uploaded yet`, message: 'Open the app with internet to upload them.', at: new Date(Date.now() + 10 * MIN) });
      }
    });
    return () => sub.remove();
  }, []);

  const failedRef = useRef(0);
  useEffect(() => {
    if (failed > failedRef.current) show({ id: 'upload-failed', type: 'PHONE_UPLOAD', channelId: 'phone', title: `${plural(failed)} could not be uploaded`, message: 'They are safe on this phone. Open Account › Help & Support to try again.' });
    failedRef.current = failed;
  }, [failed]);
}
