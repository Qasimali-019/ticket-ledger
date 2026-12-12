/**
 * The gate scanner's behaviour, without any screen: the web scanner (apps/web/src/pages/GateScanner.jsx) for the
 * phone. Screens call this hook and draw what it returns.
 *
 *   const s = useGateScanner({ user, eventId });
 *   s.gates / s.gate / s.chooseGate(name) / s.direction / s.setDirection(d)
 *   s.check(code)           decide a scanned QR or a typed manual code; the verdict appears in s.verdict
 *   s.verdict               { result: 'GREEN' | 'YELLOW' | 'RED', reason, ticket, offline, direction } or null
 *   s.online / s.locked     connection state; locked after 2 hours without a connection
 *   s.counts / s.syncNote   scans on this device by state; the last upload summary
 *   s.syncNow() / s.retryFailed() / s.requestException(reason)
 *   s.revoked / s.deviceAuth / s.packError / s.stats
 *
 * Every scan: one id; tried online first (POST /checkin/scan, 6 s); with no connection it is decided on the phone
 * from the offline pack and saved + signed BEFORE the verdict is shown, then uploaded later (POST /checkin/sync).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as Network from 'expo-network';
import * as Haptics from 'expo-haptics';
import { api } from '../lib/api';
import { kvGet, kvSet } from '../lib/db';
import { addHistory } from '../lib/history';
import { sortEvents } from '../lib/eventList';
import { deviceId as getDeviceId } from '../lib/secure';
import { evaluateOffline, loadPack, markUsedLocally, noteOnline, offlineTooLong, savePack, wipeEventPack } from '../lib/offline';
import { backoffDelay, classifySyncError, newScanId, toUploadItem } from '../lib/scanModel';
import { DEVICE_AUTH_CODES, clearDeviceToken, ensureDeviceToken, loadDeviceToken, signScan } from '../lib/deviceAuth';
import {
  APP_VERSION, applyEvidenceResults, applySyncResults, initScanStore, recordScan, recoverInterrupted, releaseBatch,
  retryFailed as retryFailedScans, scanCounts, scanDiagnostics, takeForEvidence, takeForUpload, withUploadLock,
} from '../lib/scanStore';

const PACK_REFRESH_MS = 3 * 60 * 1000;
const SYNC_EVERY_MS = 30 * 1000;
const HEARTBEAT_MS = 30 * 1000;
const EVENTS_EVERY_MS = 60 * 1000;
const RESULT_HOLD_MS = 3500;

/** A 403 means: this device was revoked, or this account lost the event (other refusals are shown as a verdict). */
const isAccessLoss = (err) => err.response?.status === 403 && (!err.response.data?.code || err.response.data.code === 'DEVICE_REVOKED');

function feedback(result) {
  const t = result === 'GREEN' ? Haptics.NotificationFeedbackType.Success : result === 'YELLOW' ? Haptics.NotificationFeedbackType.Warning : Haptics.NotificationFeedbackType.Error;
  Haptics.notificationAsync(t).catch(() => {});
}

/**
 * The events this gate staff member works at now (GET /checkin/events), cached for offline starts and checked again
 * every minute and when the app is opened: an event that has ended leaves the list by itself. `closing` are events
 * that are over but still have scans waiting on this phone (see lib/eventList.js).
 */
export function useScannerEvents(user) {
  const [events, setEvents] = useState([]);
  const [closing, setClosing] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    if (!user?.id) return;
    const saved = await kvGet(`events:${user.id}`).catch(() => null);
    const before = (await kvGet(`closing:${user.id}`).catch(() => null)) || [];
    let fresh = null;
    try {
      fresh = (await api.get('/checkin/events')).data.data.events;
      setError('');
    } catch (err) {
      setError(err.response ? err.response.data?.message || 'Could not load your events.' : saved ? '' : 'No connection. Connect once to load your events.');
    }
    try {
      const waiting = {};
      for (const e of [...(saved || []), ...before]) waiting[e.id] = (await scanCounts(e.id)).unsynced;
      const sorted = sortEvents({ fresh, saved: saved || [], closing: before, waiting });
      setEvents(sorted.open);
      setClosing(sorted.closing);
      await kvSet(`closing:${user.id}`, sorted.closing);
      await kvSet(`events:${user.id}`, sorted.open);
      for (const e of sorted.gone) await wipeEventPack(e.id); // attendee details don't stay on the phone
    } catch {
      setEvents(fresh || saved || []); // the phone's storage failed: still show what we have
    } finally {
      setLoading(false);
    }
  }, [user?.id]);
  useEffect(() => {
    load();
    const id = setInterval(load, EVENTS_EVERY_MS);
    const app = AppState.addEventListener('change', (s) => s === 'active' && load());
    return () => {
      clearInterval(id);
      app.remove();
    };
  }, [load]);
  return { events, closing, loading, error, reload: load };
}

/** `uploadOnly`: the event is over; only its waiting scans are sent (no ticket list, no scanning). */
export function useGateScanner({ user, eventId, event, uploadOnly = false }) {
  const [device, setDevice] = useState(null);
  const [pack, setPack] = useState(null);
  const [packError, setPackError] = useState('');
  const [online, setOnline] = useState(true);
  const [locked, setLocked] = useState(false);
  const [gate, setGate] = useState('');
  const [direction, setDirection] = useState('ENTRY');
  const [verdict, setVerdict] = useState(null);
  const [checking, setChecking] = useState(false);
  const [counts, setCounts] = useState(null);
  const [stats, setStats] = useState(null);
  const [syncNote, setSyncNote] = useState('');
  const [revoked, setRevoked] = useState(null); // { kept, device }
  const [deviceAuth, setDeviceAuth] = useState(null); // { state, message } when not enrolled
  const [storeError, setStoreError] = useState('');
  const [historyVersion, setHistoryVersion] = useState(0); // bumped after every saved verdict (screens reload)

  const tokenRef = useRef(null);
  const needsResetRef = useRef(false);
  const revokedRef = useRef(false);
  const busyRef = useRef(false);
  const backoffRef = useRef({ failures: 0, nextAt: 0 });
  const lastSyncErrorRef = useRef(null);
  const lastCodeRef = useRef(null);
  const resetTimer = useRef(null);

  const companyId = event?.companyId || pack?.event?.companyId || null;

  useEffect(() => { getDeviceId().then(setDevice, (err) => setStoreError(err.message)); }, []);
  useEffect(() => { initScanStore().catch((err) => setStoreError(err.message || 'This phone can’t store offline scans.')); }, []);

  // ---------- Device credential ----------
  const enroll = useCallback(async (invalidToken = null) => {
    if (!eventId || !device) return null;
    const out = await ensureDeviceToken({ eventId, deviceKey: device, companyId, invalidToken });
    tokenRef.current = out.token || null;
    needsResetRef.current = out.state === 'needs-reset';
    setDeviceAuth(out.state === 'enrolled' ? null : { state: out.state, message: out.message });
    return out.token || null;
  }, [eventId, device, companyId]);

  /** A scanner request: carries X-Device-Token; a credential refusal enrolls (again) and sends it once more. */
  const deviceCall = useCallback(async (config) => {
    if (!tokenRef.current && companyId && device) tokenRef.current = await loadDeviceToken(companyId, device);
    const send = () => api[config.method](config.url, ...(config.method === 'get' ? [] : [config.data]), {
      params: config.params,
      timeout: config.timeout,
      headers: tokenRef.current ? { 'X-Device-Token': tokenRef.current } : {},
    });
    try {
      return await send();
    } catch (err) {
      const code = err.response?.status === 401 ? err.response.data?.code : null;
      if (!DEVICE_AUTH_CODES.includes(code) || needsResetRef.current) throw err;
      if (!(await enroll(code === 'DEVICE_TOKEN_INVALID' ? tokenRef.current : null))) throw err;
      return send();
    }
  }, [companyId, device, enroll]);

  useEffect(() => {
    tokenRef.current = null;
    if (!eventId || !companyId || !device) return;
    loadDeviceToken(companyId, device).then((t) => {
      if (t) tokenRef.current = t;
      else enroll();
    });
  }, [eventId, companyId, device, enroll]);

  // ---------- Queue counts, evidence, access loss ----------
  const refreshQueue = useCallback(async () => {
    if (!eventId) return;
    try {
      setCounts(await scanCounts(eventId));
    } catch (err) {
      setStoreError(err.message || 'This phone can’t store offline scans.');
    }
  }, [eventId]);

  /** Revoked device or access removed: unprocessed scans are handed in (POST /checkin/evidence), never admitted. */
  const handInEvidence = useCallback(async () => {
    if (!eventId || !device) return;
    await withUploadLock(async () => {
      for (;;) {
        const batch = await takeForEvidence(eventId);
        if (!batch.length) break;
        try {
          const res = await api.post('/checkin/evidence', { eventId, deviceId: device, scans: batch.map(toUploadItem) });
          if ((await applyEvidenceResults(batch, res.data.data.results)).unacknowledged) break;
        } catch (err) {
          await releaseBatch(batch, { state: 'PENDING', message: err.response?.data?.message || 'Could not hand in the scans yet; they stay on this phone.' });
          break;
        }
      }
    });
    refreshQueue();
  }, [eventId, device, refreshQueue]);

  const revoke = useCallback(async (deviceRevoked = false) => {
    if (!eventId) return;
    revokedRef.current = true;
    await wipeEventPack(eventId).catch(() => {});
    await handInEvidence().catch(() => {});
    const kept = (await scanCounts(eventId).catch(() => null))?.unsynced || 0;
    if (deviceRevoked) {
      await clearDeviceToken(companyId);
      tokenRef.current = null;
    }
    setPack(null);
    setVerdict(null);
    setRevoked({ kept, device: deviceRevoked });
  }, [eventId, companyId, handInEvidence]);
  const loseAccess = useCallback((err) => revoke(err.response?.data?.code === 'DEVICE_REVOKED'), [revoke]);

  // ---------- Offline pack and stats ----------
  const refreshPack = useCallback(async () => {
    if (!eventId || !device || revokedRef.current || uploadOnly) return;
    try {
      const res = await deviceCall({ method: 'get', url: `/checkin/events/${eventId}/pack`, params: { deviceId: device } });
      await savePack(eventId, res.data.data, user?.id);
      setPack({ ...res.data.data, savedAt: Date.now() });
      setPackError('');
      noteOnline();
      setOnline(true);
    } catch (err) {
      if (isAccessLoss(err)) return loseAccess(err);
      if (!err.response) setOnline(false);
      else setPackError(err.response.data?.message || 'Could not download the offline list.');
      const cached = await loadPack(eventId, user?.id).catch(() => null);
      if (cached) setPack(cached);
    }
    return undefined;
  }, [eventId, device, user?.id, deviceCall, loseAccess, uploadOnly]);

  const loadStats = useCallback(async () => {
    if (!eventId) return;
    try {
      setStats((await api.get(`/checkin/events/${eventId}/stats`)).data.data);
    } catch {
      /* offline: keep what we have */
    }
  }, [eventId]);

  // ---------- Upload queue ----------
  const syncQueue = useCallback(async ({ manual = false } = {}) => {
    if (!eventId || !device || revokedRef.current) return;
    if (!manual && Date.now() < backoffRef.current.nextAt) return;
    let retryLater = false;
    await withUploadLock(async () => {
      await recoverInterrupted(eventId);
      let synced = 0;
      let conflicts = 0;
      let failed = 0;
      let unacknowledged = 0;
      for (;;) {
        const batch = await takeForUpload(eventId);
        if (!batch.length) break;
        try {
          const left = (await scanCounts(eventId)).unsynced;
          const res = await deviceCall({ method: 'post', url: '/checkin/sync', data: { eventId, deviceId: device, pending: left, scans: batch.map(toUploadItem) } });
          const out = await applySyncResults(batch, res.data.data.results);
          synced += out.synced;
          conflicts += out.conflicts;
          failed += out.rejected;
          unacknowledged += out.unacknowledged;
          noteOnline();
          setOnline(true);
          if (out.unacknowledged) {
            retryLater = true;
            break;
          }
        } catch (err) {
          const outcome = classifySyncError(err);
          lastSyncErrorRef.current = outcome.message;
          await releaseBatch(batch, outcome);
          if (outcome.state === 'FAILED') {
            failed += batch.length;
            continue;
          }
          if (isAccessLoss(err)) loseAccess(err);
          else if (!err.response) setOnline(false);
          retryLater = outcome.retry || retryLater;
          break;
        }
      }
      if (synced || failed || unacknowledged) {
        setSyncNote([
          synced && `${synced} offline scan${synced === 1 ? '' : 's'} uploaded`,
          conflicts && `${conflicts} flagged for the organizer (admitted twice while offline)`,
          failed && `${failed} could not be uploaded (kept on this phone)`,
          unacknowledged && `${unacknowledged} not confirmed by the server yet (will be sent again)`,
        ].filter(Boolean).join(' · ') + '.');
      }
      if (synced) loadStats();
    }).catch((err) => setStoreError(err.message || 'This phone can’t store offline scans.'));
    const b = backoffRef.current;
    b.failures = retryLater ? b.failures + 1 : 0;
    b.nextAt = Date.now() + backoffDelay(b.failures);
    if (!retryLater) lastSyncErrorRef.current = null;
    refreshQueue();
  }, [eventId, device, deviceCall, loadStats, loseAccess, refreshQueue]);

  // ---------- Heartbeat (supervisors see each device's gate, waiting scans and list age) ----------
  const queueRef = useRef(0);
  queueRef.current = counts?.unsynced || 0;
  const sendHeartbeat = useCallback(async () => {
    if (!eventId || !device || revokedRef.current) return;
    const d = await scanDiagnostics(eventId).catch(() => null);
    await deviceCall({ method: 'post', url: '/checkin/heartbeat', data: {
      eventId, deviceId: device, gate: gate || undefined, pending: queueRef.current, online: true, packAt: pack?.generatedAt,
      appVersion: APP_VERSION, clientTime: new Date().toISOString(), lastSyncError: lastSyncErrorRef.current, persisted: true,
      ...(d ? { failed: d.failed, conflicts: d.conflicts, stuck: d.stuck, oldestPendingAt: d.oldestPendingAt, lastScanAt: d.lastScanAt || undefined } : {}),
    } }).catch((err) => {
      if (isAccessLoss(err)) loseAccess(err);
    });
  }, [eventId, device, gate, pack?.generatedAt, deviceCall, loseAccess]);

  // ---------- Event opened: gate, list, timers, connectivity ----------
  // (one hook instance per event: the app keys the scanner screens by event, so state starts fresh)
  useEffect(() => {
    if (!eventId) return;
    kvGet(`gate:${eventId}`).then((g) => setGate(g || '')).catch(() => {});
    loadPack(eventId, user?.id).then((p) => p && setPack(p)).catch(() => {});
  }, [eventId, user?.id]);

  const onlineRef = useRef(true);
  onlineRef.current = online;
  useEffect(() => {
    if (!eventId || !device) return undefined;
    refreshPack();
    loadStats();
    refreshQueue();
    syncQueue();
    const packTimer = setInterval(() => onlineRef.current && refreshPack(), PACK_REFRESH_MS);
    const syncTimer = setInterval(() => onlineRef.current && syncQueue(), SYNC_EVERY_MS);
    const beatTimer = setInterval(() => onlineRef.current && sendHeartbeat(), HEARTBEAT_MS);
    const net = Network.addNetworkStateListener((st) => {
      const up = st.isConnected === true && st.isInternetReachable !== false;
      setOnline(up);
      if (up && !onlineRef.current) {
        backoffRef.current = { failures: 0, nextAt: 0 }; // the connection came back: try at once
        syncQueue();
        refreshPack();
        loadStats();
      }
    });
    // Back in the foreground: catch up at once
    const app = AppState.addEventListener('change', (s) => s === 'active' && (syncQueue(), refreshPack()));
    return () => {
      clearInterval(packTimer);
      clearInterval(syncTimer);
      clearInterval(beatTimer);
      net.remove();
      app.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId, device]);

  // Locked after more than 2 hours without a connection
  useEffect(() => {
    let alive = true;
    const check = async () => {
      const tooLong = !online && (await offlineTooLong());
      if (alive) setLocked(tooLong);
    };
    check();
    const id = setInterval(check, 30000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [online]);

  // ---------- Gates from the event's setup ----------
  const configured = useMemo(() => (pack?.gates || []).filter((g) => g.active), [pack]);
  const gates = useMemo(() => (pack?.myGateIds?.length && !pack.supervisor ? configured.filter((g) => pack.myGateIds.includes(g.id)) : configured), [configured, pack]);
  const gateRow = configured.find((g) => g.name === gate) || null;
  const gateOk = !gate ? false : configured.length ? gates.some((g) => g.name === gate) : true;
  const dir = gateRow?.type === 'EXIT' ? 'EXIT' : gateRow?.type === 'ENTRY' ? 'ENTRY' : direction;

  const chooseGate = useCallback((g) => {
    setGate(g);
    if (eventId) kvSet(`gate:${eventId}`, g).catch(() => {});
  }, [eventId]);

  // ---------- Scanning ----------
  const show = useCallback((v) => {
    feedback(v.result);
    setVerdict({ ...v, shownAt: Date.now() });
    clearTimeout(resetTimer.current);
    if (v.result === 'GREEN') resetTimer.current = setTimeout(() => setVerdict(null), RESULT_HOLD_MS);
  }, []);
  useEffect(() => () => clearTimeout(resetTimer.current), []);
  const dismissVerdict = useCallback(() => {
    clearTimeout(resetTimer.current);
    setVerdict(null);
  }, []);

  /** Decides a scan on the phone and saves its record BEFORE the verdict; if it can't be saved the verdict is red. */
  const decideOffline = useCallback(async (code, scanId, idAnswer = {}) => {
    const p = pack || (await loadPack(eventId, user?.id).catch(() => null));
    const row = (p?.gates || []).find((g) => g.name === gate) || null;
    const v = p
      ? await evaluateOffline(p, code, gate, { direction: dir, gateRow: row, ...idAnswer })
      : { result: 'RED', reason: 'No connection and no offline list yet. Reconnect to download it.' };
    try {
      await recordScan({ scanId, eventId, ticketId: v.ticket?.id, code, gate, gateId: row?.id, direction: dir, localResult: v.result, localReason: v.reason, recordedBy: user?.id }, { sign: signScan });
    } catch {
      return { result: 'RED', reason: 'This phone could not save the scan, so it can’t be admitted offline. Do not let the guest in; reconnect or use another device.', direction: dir, offline: true };
    } finally {
      refreshQueue();
    }
    return { ...v, direction: dir, offline: true };
  }, [pack, eventId, gate, dir, refreshQueue, user?.id]);

  // idAnswer: { idConfirmed } or { idMismatch } when staff answer an ID check (the same code is checked again)
  const check = useCallback(async (raw, idAnswer = {}) => {
    const code = String(raw || '').trim();
    if (!code || busyRef.current || locked || revoked || !gateOk || !device) return null;
    busyRef.current = true;
    setChecking(true);
    lastCodeRef.current = code;
    const scanId = newScanId(); // sent online and reused by the offline record, so the server sees one scan
    let v;
    try {
      const res = await deviceCall({ method: 'post', url: '/checkin/scan', data: { code, eventId, gate, gateId: gateRow?.id, direction: dir, deviceId: device, clientScanId: scanId, ...idAnswer }, timeout: 6000 });
      v = res.data.data;
      noteOnline();
      setOnline(true);
      if (v.result === 'GREEN' && v.ticket?.id) {
        markUsedLocally(eventId, v.ticket.id, { at: v.ticket.checkedInAt || new Date().toISOString(), gate: v.ticket.gate || gate, inside: v.ticket.isInside, entries: v.ticket.entryCount, ...(dir === 'EXIT' ? { exitAt: new Date().toISOString() } : {}) }).catch(() => {});
      }
    } catch (err) {
      if (isAccessLoss(err)) {
        busyRef.current = false;
        setChecking(false);
        loseAccess(err);
        return null;
      }
      if (err.response) {
        v = { result: 'RED', reason: err.response.data?.message || 'This ticket could not be checked.' };
      } else {
        setOnline(false);
        v = await decideOffline(code, scanId, idAnswer);
      }
    } finally {
      busyRef.current = false;
      setChecking(false);
    }
    // History on this phone (the offline verdict's ticket gets its short code from the offline list)
    let ticket = v.ticket || null;
    if (ticket && !ticket.code) {
      const row = (pack?.tickets || []).find((t) => t.id === ticket.id);
      ticket = { ...ticket, code: row?.manualCode || `TL-${String(ticket.id).slice(0, 8).toUpperCase()}` };
    }
    const entry = await addHistory({ id: scanId, eventId, userId: user?.id, gate, direction: v.direction || dir, verdict: { ...v, direction: v.direction || dir }, ticket, offline: v.offline }).catch(() => null);
    setHistoryVersion((n) => n + 1);
    const shown = { ...v, direction: v.direction || dir, ticket, entry, gate };
    show(shown);
    return shown;
  }, [locked, revoked, gateOk, device, deviceCall, eventId, gate, gateRow?.id, dir, loseAccess, decideOffline, show, pack, user?.id]);

  /** Strict entry: the staff's answer to an ID check; the last code is checked again with it. */
  const answerIdCheck = useCallback((matches) => check(lastCodeRef.current, matches ? { idConfirmed: true } : { idMismatch: true }), [check]);

  /** Ask a supervisor to admit someone the scanner turned away. */
  const requestException = useCallback(async (reason) => {
    const res = await deviceCall({ method: 'post', url: '/checkin/exceptions', data: {
      eventId, code: lastCodeRef.current || undefined, gate, gateId: gateRow?.id,
      scanResult: `${verdict?.result}: ${verdict?.reason || ''}`.slice(0, 300), reason, deviceId: device,
    } });
    return res.data.message;
  }, [deviceCall, eventId, gate, gateRow?.id, verdict, device]);

  const syncNow = useCallback(() => syncQueue({ manual: true }), [syncQueue]);
  const retryFailed = useCallback(async () => {
    const n = await retryFailedScans(eventId).catch(() => 0);
    await syncQueue({ manual: true });
    return n;
  }, [eventId, syncQueue]);

  return {
    device, pack, packError, online, locked, revoked, deviceAuth, storeError,
    gates, gate, gateOk, chooseGate, direction: dir, directionFixed: gateRow?.type === 'EXIT' || gateRow?.type === 'ENTRY', setDirection,
    check, checking, verdict, dismissVerdict, requestException, answerIdCheck,
    counts, syncNote, syncNow, retryFailed, stats, refreshPack, reEnroll: () => enroll(), historyVersion,
    configuredGates: configured,
  };
}
