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
import { getUser, logout, onSessionChange, restoreSession } from './src/lib/api';
import { kvGet, kvSet } from './src/lib/db';
import { useGateScanner, useScannerEvents } from './src/scanner/useGateScanner';
import LoginScreen from './src/screens/LoginScreen';
import HomeScreen from './src/screens/HomeScreen';
import ScanScreen from './src/screens/ScanScreen';
import HistoryScreen from './src/screens/HistoryScreen';
import DetailScreen from './src/screens/DetailScreen';
import AccountScreen from './src/screens/AccountScreen';
import ResultScreen from './src/screens/ResultScreen';

const GATE_TYPE = { ENTRY: 'Entry only', EXIT: 'Exit only' };

/** The event to open: the one used last, else today's / the next one, else the first. */
function pickEvent(events, saved) {
  if (saved && events.some((e) => e.id === saved)) return saved;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const next = events.filter((e) => new Date(e.date) >= today).sort((a, b) => new Date(a.date) - new Date(b.date))[0];
  return (next || events[0])?.id || null;
}

/** Signed in: loads the assigned events and picks one; everything else lives in EventApp (fresh per event). */
function Signed({ user }) {
  const { events, loading, error, reload } = useScannerEvents(user);
  const [eventId, setEventId] = useState(null);
  const event = useMemo(() => events.find((e) => e.id === eventId) || null, [events, eventId]);

  useEffect(() => {
    if (!events.length) return;
    kvGet(`event:${user.id}`).then((saved) => setEventId((cur) => (cur && events.some((e) => e.id === cur) ? cur : pickEvent(events, saved)))).catch(() => setEventId(pickEvent(events, null)));
  }, [events, user.id]);

  const chooseEvent = (id) => {
    setEventId(id);
    kvSet(`event:${user.id}`, id).catch(() => {});
  };

  if (!event) {
    return (
      <View style={st.center}>
        <Logo size={26} />
        {loading ? <ActivityIndicator color={C.green} size="large" /> : (
          <>
            <Empty icon="calendar-outline" text={error || 'No events are assigned to you yet. Ask your organizer to add you to an event’s gate staff.'} />
            <GhostButton title="Try again" icon="refresh" onPress={reload} borderColor={C.lineGreen} />
            <GhostButton title="Log Out" icon="log-out-outline" onPress={logout} color={C.red} borderColor="rgba(240, 71, 106, 0.6)" />
          </>
        )}
      </View>
    );
  }
  return <EventApp key={event.id} user={user} event={event} events={events} chooseEvent={chooseEvent} />;
}

function EventApp({ user, event, events, chooseEvent }) {
  const eventId = event.id;
  const [tab, setTab] = useState('home');
  const [detail, setDetail] = useState(null);
  const [gatesOpen, setGatesOpen] = useState(false);
  const [eventsOpen, setEventsOpen] = useState(false);
  const [customGate, setCustomGate] = useState('');
  const scanner = useGateScanner({ user, eventId, event });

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
    logout,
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

      <ResultScreen key={scanner.verdict?.shownAt || 'none'} verdict={scanner.verdict} onClose={scanner.dismissVerdict} onAskSupervisor={scanner.requestException} />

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
        {booting ? (
          <View style={st.center}>
            <Logo size={28} stacked />
            <ActivityIndicator color={C.green} size="large" />
          </View>
        ) : user ? <Signed key={user.id} user={user} /> : <LoginScreen />}
      </View>
    </SafeAreaProvider>
  );
}

const st = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 22, padding: 30 },
  sheetText: { color: C.sub, fontSize: 15 },
  gateInput: { height: 58, borderRadius: 16, borderWidth: 1, borderColor: C.lineGreen, color: C.text, fontSize: 18, paddingHorizontal: 16, backgroundColor: 'rgba(4, 14, 24, 0.7)' },
});
