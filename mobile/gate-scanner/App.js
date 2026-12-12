/**
 * TicketLedger Gate Scanner. Signed out: Login. Signed in: Home / Scan / History / Account tabs for the chosen
 * event, the result screen after every scan, and pickers for the event and the gate.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, BackHandler, ActivityIndicator, TextInput } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Background, Choice, Empty, GhostButton, PrimaryButton, Sheet } from './src/ui/kit';
import Logo from './src/ui/Logo';
import TabBar from './src/ui/TabBar';
import { C, fmtEventDate } from './src/ui/theme';
import { getUser, onSessionChange, restoreSession } from './src/lib/api';
import { kvGet, kvSet } from './src/lib/db';
import { onNotice, signOut, startNotices } from './src/lib/notices';
import { effectOf, parseLink, tabFor } from './src/lib/noticeModel';
import { useGateScanner, useScannerEvents } from './src/scanner/useGateScanner';
import { usePhoneAlerts } from './src/scanner/usePhoneAlerts';
import LoginScreen from './src/screens/LoginScreen';
import HomeScreen from './src/screens/HomeScreen';
import ScanScreen from './src/screens/ScanScreen';
import HistoryScreen from './src/screens/HistoryScreen';
import DetailScreen from './src/screens/DetailScreen';
import AccountScreen from './src/screens/AccountScreen';
import ResultScreen from './src/screens/ResultScreen';
import SplashIntro from './src/screens/SplashIntro';

const GATE_TYPE = { ENTRY: 'Entry only', EXIT: 'Exit only' };

/** The event to open: the one used last, else today's / the next one, else the first. */
function pickEvent(events, saved) {
  if (saved && events.some((e) => e.id === saved)) return saved;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const next = events.filter((e) => new Date(e.date) >= today).sort((a, b) => new Date(a.date) - new Date(b.date))[0];
  return (next || events[0])?.id || null;
}

/** An event that is over, with scans still on this phone: sends them without showing anything, then lets it go. */
function UploadLeftovers({ user, event, onDone }) {
  const { device, counts, retryFailed } = useGateScanner({ user, eventId: event.id, event, uploadOnly: true });
  useEffect(() => { if (device) retryFailed(); }, [device]); // eslint-disable-line react-hooks/exhaustive-deps
  const left = counts ? counts.unsynced : null;
  useEffect(() => { if (left === 0) onDone(); }, [left, onDone]);
  return null;
}

/** Signed in: loads the assigned events and picks one; everything else lives in EventApp (fresh per event). */
function Signed({ user }) {
  const { events, closing, loading, error, reload } = useScannerEvents(user);
  const [eventId, setEventId] = useState(null);
  // The chosen event; when it is no longer listed (it ended, or was taken away), the next one
  const event = useMemo(() => events.find((e) => e.id === eventId) || (eventId ? events.find((e) => e.id === pickEvent(events, null)) : null) || null, [events, eventId]);
  const leftovers = closing.map((e) => <UploadLeftovers key={e.id} user={user} event={e} onDone={reload} />);

  useEffect(() => {
    if (!events.length) return;
    kvGet(`event:${user.id}`).then((saved) => setEventId((cur) => (cur && events.some((e) => e.id === cur) ? cur : pickEvent(events, saved)))).catch(() => setEventId(pickEvent(events, null)));
  }, [events, user.id]);

  const chooseEvent = useCallback((id) => {
    setEventId(id);
    kvSet(`event:${user.id}`, id).catch(() => {});
  }, [user.id]);

  // Notifications: an opened one goes to its event; changes to the duty reload the events (and the scanner)
  const [notice, setNotice] = useState(null);
  const [restarts, setRestarts] = useState(0);
  useEffect(() => startNotices(user.id), [user.id]);
  useEffect(() => onNotice((n) => {
    const { eventId: about, action } = parseLink(n.link);
    const effect = effectOf(n.type);
    if (effect.events) reload();
    if (effect.restart) setRestarts((x) => x + 1);
    if (n.opened && about) chooseEvent(about);
    setNotice({ ...n, about, action, refresh: effect.refresh });
  }), [reload, chooseEvent]);

  const noticeDone = useCallback(() => setNotice(null), []);

  if (!event) {
    return (
      <View style={st.center}>
        {leftovers}
        <Logo size={26} />
        {loading ? <ActivityIndicator color={C.green} size="large" /> : (
          <>
            <Empty icon="calendar-outline" text={error || 'No event to work at right now. Finished events close by themselves; a new one shows here when an organizer adds you to its gate staff.'} />
            {closing.length > 0 && <Text style={st.sheetText}>Sending the last scans of {closing.map((e) => e.name).join(', ')}. Keep the app open with internet.</Text>}
            <GhostButton title="Try again" icon="refresh" onPress={reload} borderColor={C.lineGreen} />
            <GhostButton title="Log Out" icon="log-out-outline" onPress={signOut} color={C.red} borderColor="rgba(240, 71, 106, 0.6)" />
          </>
        )}
      </View>
    );
  }
  return (
    <>
      {leftovers}
      <EventApp key={`${event.id}:${restarts}`} user={user} event={event} events={events} chooseEvent={chooseEvent} notice={notice} noticeDone={noticeDone} />
    </>
  );
}

function EventApp({ user, event, events, chooseEvent, notice, noticeDone }) {
  const eventId = event.id;
  const [tab, setTab] = useState('home');
  const [detail, setDetail] = useState(null);
  const [gatesOpen, setGatesOpen] = useState(false);
  const [eventsOpen, setEventsOpen] = useState(false);
  const [customGate, setCustomGate] = useState('');
  const scanner = useGateScanner({ user, eventId, event });
  usePhoneAlerts({ scanner, event });

  // A notification arrived or was opened: do what it asks, then show the right tab
  const { refreshPack, syncNow, retryFailed, device } = scanner;
  useEffect(() => {
    if (!notice || !device) return;
    const mine = !notice.about || notice.about === eventId;
    if (!mine && notice.opened) return; // its event is being opened; that screen takes it from here
    if (mine && notice.refresh) refreshPack();
    if (mine && notice.action === 'SYNC') syncNow();
    if (mine && notice.action === 'RETRY_FAILED') retryFailed();
    if (notice.opened) {
      setDetail(null);
      setTab(tabFor(notice.type));
    }
    noticeDone();
  }, [notice, device, eventId, refreshPack, syncNow, retryFailed, noticeDone]);

  // No gate yet once the gate list is known: ask for it straight away
  useEffect(() => {
    if (scanner.pack && !scanner.gate && !scanner.revoked) setGatesOpen(true);
  }, [scanner.pack, scanner.gate, scanner.revoked]);

  // Android back: close the detail, then go back to Home
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (detail) {
        setDetail(null);
        return true;
      }
      if (tab !== 'home') {
        setTab('home');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [detail, tab]);

  const app = {
    user, event, events, scanner,
    setTab: (t) => { setDetail(null); setTab(t); },
    openGates: () => setGatesOpen(true),
    openEvents: () => setEventsOpen(true),
    openDetail: setDetail,
    closeDetail: () => setDetail(null),
    logout: signOut,
  };

  let screen;
  if (detail) screen = <DetailScreen app={app} entry={detail} />;
  else if (tab === 'scan') screen = <ScanScreen app={app} />;
  else if (tab === 'history') screen = <HistoryScreen app={app} />;
  else if (tab === 'account') screen = <AccountScreen app={app} />;
  else screen = <HomeScreen app={app} />;

  const gates = scanner.gates;
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1 }}>{screen}</View>
      <TabBar tab={detail ? 'history' : tab} onChange={app.setTab} badge={{ account: scanner.counts?.unsynced || 0 }} />

      <ResultScreen key={scanner.verdict?.shownAt || 'none'} verdict={scanner.verdict} onClose={scanner.dismissVerdict} onAskSupervisor={scanner.requestException} onIdAnswer={scanner.answerIdCheck} />

      <Sheet visible={gatesOpen} title="Choose your gate" onClose={() => setGatesOpen(false)}>
        {gates.length ? gates.map((g) => (
          <Choice key={g.id} icon="navigate" title={g.name} subtitle={GATE_TYPE[g.type] || 'Entry and exit'} selected={scanner.gate === g.name} onPress={() => { scanner.chooseGate(g.name); setGatesOpen(false); }} />
        )) : scanner.pack ? (
          <>
            <Text style={st.sheetText}>This event has no gate list. Type the name of the gate you are working at.</Text>
            <TextInput style={st.gateInput} value={customGate} onChangeText={setCustomGate} placeholder="e.g. Gate A" placeholderTextColor={C.muted} maxLength={60} accessibilityLabel="Gate name" />
            <PrimaryButton title="Use this gate" disabled={!customGate.trim()} onPress={() => { scanner.chooseGate(customGate.trim()); setGatesOpen(false); }} />
          </>
        ) : (
          <Empty icon="cloud-download-outline" text={scanner.packError || 'Loading the gates… connect to the internet once to download them.'} />
        )}
      </Sheet>

      <Sheet visible={eventsOpen} title="Choose event" onClose={() => setEventsOpen(false)}>
        {events.map((e) => (
          <Choice key={e.id} icon="calendar" title={e.name} subtitle={`${fmtEventDate(e)} · ${[e.venue, e.city].filter(Boolean).join(', ')}`} selected={e.id === eventId} onPress={() => { setEventsOpen(false); chooseEvent(e.id); }} />
        ))}
      </Sheet>
    </View>
  );
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState(null);
  // The opening animation: the app is put underneath when it starts to fade ('leaving'), so no sheet opens over it
  const [intro, setIntro] = useState('playing');

  const start = useCallback(async () => {
    try {
      await restoreSession();
    } finally {
      setUser(getUser());
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    const off = onSessionChange(setUser);
    start();
    return off;
  }, [start]);

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <View style={{ flex: 1, backgroundColor: C.bg }}>
        <Background />
        {intro === 'playing' ? null : user ? <Signed key={user.id} user={user} /> : <LoginScreen />}
        {intro === 'done' ? null : <SplashIntro ready={!booting} onLeave={() => setIntro('leaving')} onDone={() => setIntro('done')} />}
      </View>
    </SafeAreaProvider>
  );
}

const st = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 22, padding: 30 },
  sheetText: { color: C.sub, fontSize: 15 },
  gateInput: { height: 58, borderRadius: 16, borderWidth: 1, borderColor: C.lineGreen, color: C.text, fontSize: 18, paddingHorizontal: 16, backgroundColor: 'rgba(4, 14, 24, 0.7)' },
});
