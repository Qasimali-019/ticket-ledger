/** Pieces several screens share: the header, the gate status banner and the history loader. */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Logo from '../ui/Logo';
import { Card } from '../ui/kit';
import { C } from '../ui/theme';
import { historyStats, listHistory } from '../lib/history';

export function Header({ right, left }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[h.bar, { paddingTop: insets.top + 10 }]}>
      <View style={h.side}>
        {left}
        <Logo size={24} />
      </View>
      {right}
    </View>
  );
}

/** What the gate needs the staff member to know right now, most urgent first. */
export function gateStatus(s) {
  const waiting = s.counts?.unsynced || 0;
  if (s.storeError) return { tone: 'RED', icon: 'warning', title: 'This phone can’t save scans', text: 'Offline scanning is off. Restart the app or use another phone.' };
  if (s.revoked) return { tone: 'RED', icon: 'lock-closed', title: s.revoked.device ? 'This phone was removed from the gate' : 'You no longer have access to this event', text: s.revoked.kept ? `${s.revoked.kept} scan(s) kept for your supervisor.` : 'Ask your supervisor.' };
  if (s.locked) return { tone: 'RED', icon: 'cloud-offline', title: 'Scanning locked', text: 'Offline for over 2 hours. Reconnect to keep scanning.' };
  if (s.deviceAuth?.state === 'needs-reset') return { tone: 'YELLOW', icon: 'key', title: 'Phone needs a reset', text: 'Ask your supervisor to reset this device in Gate management.' };
  if (s.deviceAuth?.state === 'revoked') return { tone: 'RED', icon: 'lock-closed', title: 'This phone was revoked', text: 'Ask your supervisor.' };
  if (!s.gate) return { tone: 'YELLOW', icon: 'navigate', title: 'Choose your gate', text: 'Tap the gate button at the top to start scanning.' };
  if (!s.gateOk) return { tone: 'YELLOW', icon: 'navigate', title: 'Gate not assigned to you', text: 'Pick one of your gates at the top.' };
  if (!s.online) return { tone: 'YELLOW', icon: 'cloud-offline', title: 'Offline mode', text: waiting ? `Scanning from the offline list. ${waiting} scan(s) will upload when you reconnect.` : 'Scanning from the offline list.' };
  if (s.counts?.FAILED) return { tone: 'YELLOW', icon: 'cloud-upload', title: `${s.counts.FAILED} scan(s) not uploaded`, text: 'Open Account › Help & Support to retry.' };
  if (waiting) return { tone: 'BLUE', icon: 'cloud-upload', title: 'Uploading offline scans', text: `${waiting} scan(s) waiting to upload.` };
  if (!s.pack) return { tone: 'YELLOW', icon: 'download', title: 'Getting the ticket list…', text: s.packError || 'Needed for scanning without internet.' };
  return { tone: 'GREEN', icon: 'checkmark', title: 'Gate Operating Smoothly', text: 'All systems are running fine' };
}

const BANNER = { GREEN: C.green, YELLOW: C.yellow, RED: C.red, BLUE: C.cyan };

export function StatusBanner({ scanner }) {
  const st = gateStatus(scanner);
  const color = BANNER[st.tone];
  return (
    <Card glow={color} style={h.banner}>
      <View style={[h.bannerIcon, { backgroundColor: color }]}>
        <Ionicons name={st.icon} size={30} color="#04221A" />
      </View>
      <View style={{ flex: 1 }} accessible accessibilityLiveRegion="polite" accessibilityLabel={`${st.title}. ${st.text}`}>
        <Text style={h.bannerTitle}>{st.title}</Text>
        <Text style={h.bannerText}>{st.text}</Text>
      </View>
    </Card>
  );
}

/** Counts and the latest scans of this event on this phone, reloaded after every new verdict. */
export function useHistorySummary({ eventId, userId, version, recent = 3 }) {
  const [stats, setStats] = useState(null);
  const [items, setItems] = useState([]);
  const load = useCallback(async () => {
    if (!eventId) return;
    const [st, list] = await Promise.all([historyStats({ eventId, userId }), listHistory({ eventId, userId, limit: recent })]);
    setStats(st);
    setItems(list.items);
  }, [eventId, userId, recent]);
  useEffect(() => { load().catch(() => {}); }, [load, version]);
  return { stats, items };
}

const h = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingBottom: 14, zIndex: 10, elevation: 10 },
  side: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 16, padding: 18 },
  bannerIcon: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center' },
  bannerTitle: { color: C.text, fontSize: 18, fontWeight: '800' },
  bannerText: { color: C.sub, fontSize: 14, marginTop: 3 },
});
