/**
 * Account: who is signed in, the event and gate, Help & Support (upload status and device tools), About, Log Out.
 * Design: account mock-up, without Personal Details, Security and Notifications.
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet, ScrollView, Alert } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Card, EventImage, GatePill, GhostButton, Sheet } from '../ui/kit';
import { C, fmtEventDate, fmtTime, initials } from '../ui/theme';
import { APP_VERSION } from '../lib/config';
import { Header } from './common';

function Row({ icon, title, subtitle, onPress }) {
  return (
    <Card onPress={onPress} accessibilityLabel={`${title}. ${subtitle}`} style={a.row}>
      <View style={a.rowIcon}><Ionicons name={icon} size={30} color={C.green} /></View>
      <View style={{ flex: 1 }}>
        <Text style={a.rowTitle}>{title}</Text>
        <Text style={a.rowSub}>{subtitle}</Text>
      </View>
      <Ionicons name="chevron-forward" size={24} color={C.sub} />
    </Card>
  );
}

function Fact({ label, value, color = C.text }) {
  return (
    <View style={a.fact}>
      <Text style={a.factLabel}>{label}</Text>
      <Text style={[a.factValue, { color }]} selectable>{value}</Text>
    </View>
  );
}

export default function AccountScreen({ app }) {
  const { scanner, event, user } = app;
  const [help, setHelp] = useState(false);
  const [about, setAbout] = useState(false);
  const [busy, setBusy] = useState('');
  const counts = scanner.counts || {};
  const waiting = counts.unsynced || 0;
  const gateLetter = scanner.gate ? scanner.gate.replace(/^gate\s*/i, '').slice(0, 3) : '—';

  const run = (label, fn) => async () => {
    setBusy(label);
    try {
      await fn();
    } finally {
      setBusy('');
    }
  };

  const logout = () => {
    Alert.alert(
      'Log out?',
      waiting ? `${waiting} scan(s) haven’t uploaded yet. They stay on this phone and upload after you sign in again.` : 'You’ll need to sign in again to scan.',
      [{ text: 'Cancel', style: 'cancel' }, { text: 'Log Out', style: 'destructive', onPress: app.logout }],
    );
  };

  return (
    <View style={{ flex: 1 }}>
      <Header right={<GatePill gate={scanner.gate} onPress={app.openGates} />} />
      <ScrollView contentContainerStyle={a.page}>
        <View style={a.profile}>
          <View style={a.avatarRing}>
            <View style={a.avatar}><Text style={a.initials}>{initials(user?.name)}</Text></View>
            <View style={a.verified}><Ionicons name="checkmark" size={20} color="#04221A" /></View>
          </View>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={a.name} numberOfLines={2}>{user?.name}</Text>
            <Text style={a.role}>Gate Staff</Text>
            <View style={[a.status, !scanner.online && { borderColor: C.yellow }]}>
              <View style={[a.dot, { backgroundColor: scanner.online ? C.green : C.yellow }]} />
              <Text style={[a.statusText, !scanner.online && { color: C.yellow }]}>{scanner.online ? 'Active' : 'Offline'}</Text>
            </View>
          </View>
        </View>

        {event ? (
          <Card glow={C.lineGreen} onPress={app.events.length > 1 ? app.openEvents : undefined} accessibilityLabel={`${event.name}, ${scanner.gate || 'no gate'}`} style={a.event}>
            <EventImage event={event} style={{ width: 96, height: 86 }} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={a.eventName} numberOfLines={2}>{event.name}</Text>
              <View style={a.meta}><Ionicons name="calendar-outline" size={15} color={C.green} /><Text style={a.metaText} numberOfLines={1}>{fmtEventDate(event)}</Text></View>
              <View style={a.meta}><Ionicons name="location-outline" size={15} color={C.green} /><Text style={a.metaText} numberOfLines={1}>{[event.venue, event.city].filter(Boolean).join(', ')}</Text></View>
            </View>
            <View style={a.gateBox}>
              <Text style={a.gateLabel}>Gate</Text>
              <Text style={a.gateLetter} numberOfLines={1} adjustsFontSizeToFit>{gateLetter}</Text>
            </View>
          </Card>
        ) : null}

        <Row icon="help-circle" title="Help & Support" subtitle={waiting ? `${waiting} scan(s) waiting to upload` : 'Upload status and device help'} onPress={() => setHelp(true)} />
        <Row icon="information-circle-outline" title="About TicketLedger" subtitle={`App version ${APP_VERSION.replace('gate-mobile-', '')}`} onPress={() => setAbout(true)} />

        <Pressable onPress={logout} style={({ pressed }) => [a.logout, pressed && { opacity: 0.8 }]} accessibilityRole="button">
          <Ionicons name="log-out-outline" size={26} color={C.red} />
          <Text style={a.logoutText}>Log Out</Text>
        </Pressable>
      </ScrollView>

      <Sheet visible={help} title="Help & Support" onClose={() => setHelp(false)}>
        <Card style={{ gap: 2 }}>
          <Fact label="Connection" value={scanner.online ? 'Online' : 'Offline (scanning from the ticket list)'} color={scanner.online ? C.green : C.yellow} />
          <Fact label="Waiting to upload" value={String(waiting)} color={waiting ? C.yellow : C.text} />
          <Fact label="Could not upload" value={String(counts.FAILED || 0)} color={counts.FAILED ? C.red : C.text} />
          <Fact label="Flagged for organizer" value={String(counts.CONFLICT || 0)} />
          <Fact label="Ticket list" value={scanner.pack?.savedAt ? `Updated ${fmtTime(new Date(scanner.pack.savedAt).toISOString())} · ${scanner.pack.tickets?.length || 0} tickets` : 'Not downloaded yet'} />
          {scanner.syncNote ? <Fact label="Last upload" value={scanner.syncNote} /> : null}
        </Card>
        <GhostButton title={busy === 'sync' ? 'Uploading…' : 'Upload now'} icon="cloud-upload-outline" borderColor={C.lineGreen} onPress={run('sync', scanner.syncNow)} />
        {counts.FAILED ? <GhostButton title={busy === 'retry' ? 'Retrying…' : 'Retry failed uploads'} icon="refresh" borderColor={C.yellow} onPress={run('retry', scanner.retryFailed)} /> : null}
        <GhostButton title={busy === 'pack' ? 'Downloading…' : 'Download ticket list again'} icon="download-outline" onPress={run('pack', scanner.refreshPack)} />
        <Text style={a.helpText}>
          Scans made without internet are saved on this phone and upload by themselves when the connection is back. If something
          looks wrong, tell your gate supervisor and give them this device ID:
        </Text>
        <Text style={a.deviceId} selectable>{scanner.device || '…'}</Text>
      </Sheet>

      <Sheet visible={about} title="About TicketLedger" onClose={() => setAbout(false)}>
        <Card style={{ gap: 2 }}>
          <Fact label="App" value="TicketLedger Gate Scanner" />
          <Fact label="Version" value={APP_VERSION.replace('gate-mobile-', '')} />
          <Fact label="Device ID" value={scanner.device || '…'} />
        </Card>
        <Text style={a.helpText}>Checks TicketLedger tickets at the gate, with or without internet. Every scan is signed by this phone so the organizer can trust offline scans.</Text>
      </Sheet>
    </View>
  );
}

const a = StyleSheet.create({
  page: { paddingHorizontal: 18, paddingBottom: 30, gap: 14 },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 22, paddingVertical: 8 },
  avatarRing: { width: 128, height: 128, borderRadius: 64, borderWidth: 3, borderColor: C.cyan, alignItems: 'center', justifyContent: 'center', shadowColor: C.cyan, shadowOpacity: 0.6, shadowRadius: 18, elevation: 8 },
  avatar: { width: 112, height: 112, borderRadius: 56, backgroundColor: '#0F3D5C', alignItems: 'center', justifyContent: 'center' },
  initials: { color: C.text, fontSize: 46, fontWeight: '800' },
  verified: { position: 'absolute', right: 2, bottom: 6, width: 36, height: 36, borderRadius: 18, backgroundColor: C.green, borderWidth: 3, borderColor: C.bg, alignItems: 'center', justifyContent: 'center' },
  name: { color: C.text, fontSize: 30, fontWeight: '800' },
  role: { color: C.sub, fontSize: 20 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', borderWidth: 1, borderColor: C.lineGreen, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 6, backgroundColor: 'rgba(34, 224, 122, 0.1)', marginTop: 4 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  statusText: { color: C.green, fontSize: 16, fontWeight: '700' },
  event: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14 },
  eventName: { color: C.text, fontSize: 19, fontWeight: '800' },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  metaText: { color: C.sub, fontSize: 13, flexShrink: 1 },
  gateBox: { alignItems: 'center', borderLeftWidth: 1, borderLeftColor: C.line, paddingLeft: 14, minWidth: 64 },
  gateLabel: { color: C.text, fontSize: 15 },
  gateLetter: { color: C.green, fontSize: 40, fontWeight: '900' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 18 },
  rowIcon: { width: 56, height: 56, borderRadius: 28, backgroundColor: 'rgba(34, 224, 122, 0.12)', alignItems: 'center', justifyContent: 'center' },
  rowTitle: { color: C.text, fontSize: 19, fontWeight: '700' },
  rowSub: { color: C.sub, fontSize: 14, marginTop: 2 },
  logout: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 12, height: 60, paddingHorizontal: 70, borderRadius: 999, borderWidth: 1.5, borderColor: 'rgba(240, 71, 106, 0.7)', backgroundColor: 'rgba(240, 71, 106, 0.08)', marginTop: 8 },
  logoutText: { color: C.red, fontSize: 19, fontWeight: '700' },
  fact: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 8 },
  factLabel: { color: C.sub, fontSize: 14 },
  factValue: { color: C.text, fontSize: 14, fontWeight: '600', flexShrink: 1, textAlign: 'right' },
  helpText: { color: C.sub, fontSize: 14, lineHeight: 20 },
  deviceId: { color: C.text, fontSize: 13, fontFamily: 'monospace', padding: 12, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.05)' },
});
