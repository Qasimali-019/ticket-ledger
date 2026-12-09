/**
 * Scan: the camera sits inside the glowing frame. A QR is read once (the same code is ignored for a few seconds
 * and while a result is open); a printed code can be typed instead. Design: scanner mock-up.
 */
import React, { useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ScrollView, TextInput, Linking } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { Card, Empty, EventCard, GhostButton, PrimaryButton, SectionTitle, Sheet, StatTiles } from '../ui/kit';
import { C, TONE, fmtTime, initials } from '../ui/theme';
import { Header, gateStatus, useHistorySummary } from './common';

const SAME_CODE_MS = 4000;

function Corners({ color }) {
  const c = { borderColor: color };
  return (
    <>
      <View style={[f.corner, f.tl, c]} />
      <View style={[f.corner, f.tr, c]} />
      <View style={[f.corner, f.bl, c]} />
      <View style={[f.corner, f.br, c]} />
    </>
  );
}

function UserMenu({ user, gate, app }) {
  const [open, setOpen] = useState(false);
  const go = (fn) => () => {
    setOpen(false);
    fn();
  };
  return (
    <View style={{ zIndex: 20 }}>
      <Pressable onPress={() => setOpen((v) => !v)} style={f.user} accessibilityRole="button" accessibilityLabel={`${user?.name}, ${gate || 'no gate'}. Menu`}>
        <View style={f.userAvatar}>
          <Text style={f.userInitials}>{initials(user?.name)}</Text>
          <View style={f.onlineDot} />
        </View>
        <View style={{ maxWidth: 110 }}>
          <Text style={f.userName} numberOfLines={1}>{user?.name}</Text>
          <Text style={f.userGate} numberOfLines={1}>{gate || 'No gate'}</Text>
        </View>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={18} color={C.text} />
      </Pressable>
      {open ? (
        <View style={f.menu}>
          {[
            { icon: 'person-outline', label: 'My Account', on: () => app.setTab('account') },
            { icon: 'bar-chart-outline', label: 'Scan History', on: () => app.setTab('history') },
            { icon: 'navigate-outline', label: 'Change Gate', on: app.openGates },
            { icon: 'log-out-outline', label: 'Logout', on: app.logout },
          ].map((m) => (
            <Pressable key={m.label} onPress={go(m.on)} style={f.menuItem} accessibilityRole="menuitem">
              <Ionicons name={m.icon} size={22} color={C.sub} />
              <Text style={f.menuText}>{m.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function RecentScan({ entry, onPress }) {
  const t = TONE[entry.result] || TONE.RED;
  return (
    <Card onPress={onPress} accessibilityLabel={`Ticket ${entry.ticket.code || 'unknown'}, ${entry.label}, ${fmtTime(entry.at)}`} style={f.recent}>
      <View style={[f.recentIcon, { backgroundColor: t.fg }]}>
        <Ionicons name={entry.result === 'GREEN' ? 'checkmark' : entry.result === 'YELLOW' ? 'time' : 'close'} size={24} color="#04221A" />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={f.recentTitle} numberOfLines={1}>{entry.ticket.code ? `Ticket #${entry.ticket.code}` : 'Unknown ticket'}</Text>
        <Text style={f.recentSub} numberOfLines={1}><Text style={{ color: t.fg }}>{entry.label}</Text> • {fmtTime(entry.at)}</Text>
      </View>
      <Text style={f.recentGate} numberOfLines={1}>{entry.gate || ''}</Text>
      <Ionicons name="chevron-forward" size={20} color={C.sub} />
    </Card>
  );
}

export default function ScanScreen({ app }) {
  const { scanner, event, user } = app;
  const [permission, requestPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const [manual, setManual] = useState(false);
  const [code, setCode] = useState('');
  const last = useRef({ code: null, at: 0 });
  const { stats, items } = useHistorySummary({ eventId: event?.id, userId: user?.id, version: scanner.historyVersion, recent: 3 });

  const status = gateStatus(scanner);
  const blocked = Boolean(scanner.revoked || scanner.locked || !scanner.gateOk || scanner.storeError);
  const paused = blocked || Boolean(scanner.verdict) || scanner.checking || manual;

  const onScanned = ({ data }) => {
    if (paused || !data) return;
    const now = Date.now();
    if (data === last.current.code && now - last.current.at < SAME_CODE_MS) return;
    last.current = { code: data, at: now };
    scanner.check(data);
  };

  const submitManual = async () => {
    const value = code.trim();
    if (!value) return;
    setManual(false);
    setCode('');
    await scanner.check(value);
  };

  let frame;
  if (blocked) {
    frame = (
      <View style={f.frameMsg}>
        <Ionicons name={status.icon} size={44} color={status.tone === 'RED' ? C.red : C.yellow} />
        <Text style={f.frameTitle}>{status.title}</Text>
        <Text style={f.frameText}>{status.text}</Text>
        {!scanner.gateOk && !scanner.revoked && !scanner.locked ? <GhostButton title="Choose gate" icon="navigate" onPress={app.openGates} borderColor={C.lineGreen} /> : null}
      </View>
    );
  } else if (!permission) {
    frame = <View style={f.frameMsg}><Text style={f.frameText}>Starting the camera…</Text></View>;
  } else if (!permission.granted) {
    frame = (
      <View style={f.frameMsg}>
        <Ionicons name="camera-outline" size={44} color={C.green} />
        <Text style={f.frameTitle}>Camera needed</Text>
        <Text style={f.frameText}>Allow the camera to scan ticket QR codes.</Text>
        <GhostButton title={permission.canAskAgain ? 'Allow camera' : 'Open settings'} icon="camera" borderColor={C.lineGreen} onPress={permission.canAskAgain ? requestPermission : () => Linking.openSettings()} />
      </View>
    );
  } else {
    frame = (
      <>
        <CameraView style={StyleSheet.absoluteFill} facing="back" enableTorch={torch} barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={paused ? undefined : onScanned} />
        <View style={f.camShade} pointerEvents="none">
          <Text style={f.camTitle}>{scanner.checking ? 'Checking ticket…' : 'Scan Ticket QR Code'}</Text>
          <Text style={f.camText}>{scanner.direction === 'EXIT' ? 'Exit scan · ' : ''}Hold the ticket within the frame</Text>
        </View>
      </>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <Header right={<UserMenu user={user} gate={scanner.gate} app={app} />} />
      <ScrollView contentContainerStyle={f.page} keyboardShouldPersistTaps="handled">
        <EventCard event={event} compact onPress={app.events.length > 1 ? app.openEvents : undefined} />

        <View style={f.frame} accessibilityLabel="QR scanner">
          {frame}
          <Corners color={blocked ? C.muted : C.green} />
        </View>

        <View style={f.tools}>
          <ToolButton icon={torch ? 'flashlight' : 'flashlight-outline'} label={torch ? 'Light on' : 'Light'} on={torch} onPress={() => setTorch((v) => !v)} disabled={blocked || !permission?.granted} />
          <ToolButton icon="keypad-outline" label="Type code" onPress={() => setManual(true)} disabled={blocked} />
          {!scanner.directionFixed ? (
            <ToolButton icon={scanner.direction === 'EXIT' ? 'exit-outline' : 'enter-outline'} label={scanner.direction === 'EXIT' ? 'Exit' : 'Entry'} on={scanner.direction === 'EXIT'} onPress={() => scanner.setDirection(scanner.direction === 'EXIT' ? 'ENTRY' : 'EXIT')} disabled={blocked} />
          ) : null}
        </View>

        <StatTiles stats={stats} inline />

        <SectionTitle title="Recent Scans" action={items.length ? 'View All' : null} onAction={() => app.setTab('history')} />
        {items.length ? items.map((e) => <RecentScan key={e.id} entry={e} onPress={() => app.openDetail(e)} />) : <Empty text="Scanned tickets appear here." />}
      </ScrollView>

      <Sheet visible={manual} title="Type the ticket code" onClose={() => setManual(false)}>
        <Text style={f.sheetText}>Enter the code printed under the ticket’s QR, like TL-AB12-CD34.</Text>
        <TextInput
          style={f.codeInput}
          value={code}
          onChangeText={(v) => setCode(v.toUpperCase())}
          placeholder="TL-XXXX-XXXX"
          placeholderTextColor={C.muted}
          autoCapitalize="characters"
          autoCorrect={false}
          autoFocus
          returnKeyType="go"
          onSubmitEditing={submitManual}
          accessibilityLabel="Ticket code"
        />
        <PrimaryButton title="Check ticket" onPress={submitManual} disabled={!code.trim()} />
      </Sheet>
    </View>
  );
}

function ToolButton({ icon, label, onPress, on, disabled }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled: Boolean(disabled), selected: Boolean(on) }} style={({ pressed }) => [f.tool, on && f.toolOn, (pressed || disabled) && { opacity: disabled ? 0.4 : 0.8 }]}>
      <Ionicons name={icon} size={22} color={on ? C.green : C.text} />
      <Text style={[f.toolText, on && { color: C.green }]}>{label}</Text>
    </Pressable>
  );
}

const CORNER = 46;
const f = StyleSheet.create({
  page: { paddingHorizontal: 18, paddingBottom: 30, gap: 16 },
  user: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: C.lineGreen, borderRadius: 999, paddingLeft: 6, paddingRight: 14, height: 54, backgroundColor: 'rgba(8, 30, 30, 0.75)' },
  userAvatar: { width: 42, height: 42, borderRadius: 21, backgroundColor: '#0F3D5C', alignItems: 'center', justifyContent: 'center' },
  userInitials: { color: C.text, fontWeight: '800', fontSize: 15 },
  onlineDot: { position: 'absolute', right: 0, bottom: 0, width: 12, height: 12, borderRadius: 6, backgroundColor: C.green, borderWidth: 2, borderColor: C.bg },
  userName: { color: C.text, fontWeight: '700', fontSize: 15 },
  userGate: { color: C.sub, fontSize: 13 },
  menu: { position: 'absolute', top: 62, right: 0, width: 220, backgroundColor: '#0A1E2E', borderRadius: 18, borderWidth: 1, borderColor: C.line, paddingVertical: 6, elevation: 12, shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 16 },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 18, paddingVertical: 13 },
  menuText: { color: C.text, fontSize: 16 },
  frame: { height: 330, borderRadius: 28, overflow: 'hidden', backgroundColor: 'rgba(6, 24, 30, 0.85)', borderWidth: 1, borderColor: 'rgba(34, 224, 122, 0.25)' },
  corner: { position: 'absolute', width: CORNER, height: CORNER, borderWidth: 0 },
  tl: { top: 10, left: 10, borderTopWidth: 6, borderLeftWidth: 6, borderTopLeftRadius: 24 },
  tr: { top: 10, right: 10, borderTopWidth: 6, borderRightWidth: 6, borderTopRightRadius: 24 },
  bl: { bottom: 10, left: 10, borderBottomWidth: 6, borderLeftWidth: 6, borderBottomLeftRadius: 24 },
  br: { bottom: 10, right: 10, borderBottomWidth: 6, borderRightWidth: 6, borderBottomRightRadius: 24 },
  camShade: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingVertical: 16, paddingHorizontal: 20, backgroundColor: 'rgba(3, 12, 20, 0.55)', alignItems: 'center' },
  camTitle: { color: C.text, fontSize: 22, fontWeight: '800' },
  camText: { color: C.sub, fontSize: 15, marginTop: 2 },
  frameMsg: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 28 },
  frameTitle: { color: C.text, fontSize: 21, fontWeight: '800', textAlign: 'center' },
  frameText: { color: C.sub, fontSize: 15, textAlign: 'center' },
  tools: { flexDirection: 'row', gap: 10 },
  tool: { flex: 1, height: 50, borderRadius: 999, borderWidth: 1, borderColor: C.line, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: 'rgba(8, 24, 36, 0.7)' },
  toolOn: { borderColor: C.lineGreen, backgroundColor: 'rgba(34, 224, 122, 0.1)' },
  toolText: { color: C.text, fontSize: 15, fontWeight: '700' },
  recent: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14 },
  recentIcon: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
  recentTitle: { color: C.text, fontSize: 16, fontWeight: '700' },
  recentSub: { color: C.sub, fontSize: 14, marginTop: 2 },
  recentGate: { color: C.sub, fontSize: 14, maxWidth: 80 },
  sheetText: { color: C.sub, fontSize: 15 },
  codeInput: { height: 62, borderRadius: 18, borderWidth: 1, borderColor: C.lineGreen, color: C.text, fontSize: 24, fontWeight: '800', letterSpacing: 2, textAlign: 'center', backgroundColor: 'rgba(4, 14, 24, 0.7)' },
});
