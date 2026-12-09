/**
 * Shared pieces of the scanner screens: night-stadium background, glass cards, badges, buttons, pills, the event
 * card, stat tiles, the activity row and the bottom sheet.
 */
import React from 'react';
import { View, Text, Pressable, StyleSheet, Image, Modal, ScrollView } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path, Defs, RadialGradient, Stop, Ellipse, LinearGradient as SvgLinear } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { C, R, TONE, fmtEventDate, fmtTime } from './theme';
import { API_URL } from '../lib/config';

// ---------- Background: night sky, floodlight glow, green / blue light waves ----------
export function Background({ children, tint = null }) {
  return (
    <View style={StyleSheet.absoluteFill}>
      <LinearGradient colors={[C.bg2, C.bg, '#030810']} style={StyleSheet.absoluteFill} />
      <Svg style={StyleSheet.absoluteFill} viewBox="0 0 400 860" preserveAspectRatio="xMidYMid slice">
        <Defs>
          <RadialGradient id="glowL" cx="0" cy="0.35" r="0.55">
            <Stop offset="0" stopColor={tint || '#1E6BFF'} stopOpacity="0.32" />
            <Stop offset="1" stopColor="#000" stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id="glowR" cx="1" cy="0.3" r="0.5">
            <Stop offset="0" stopColor={tint || '#22E07A'} stopOpacity="0.2" />
            <Stop offset="1" stopColor="#000" stopOpacity="0" />
          </RadialGradient>
          <SvgLinear id="waveG" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor="#22E07A" stopOpacity="0.55" />
            <Stop offset="1" stopColor="#2F80FF" stopOpacity="0.55" />
          </SvgLinear>
        </Defs>
        <Ellipse cx="0" cy="300" rx="320" ry="300" fill="url(#glowL)" />
        <Ellipse cx="400" cy="260" rx="300" ry="280" fill="url(#glowR)" />
        <Path d="M0 40 C 120 10, 200 120, 400 0" stroke="url(#waveG)" strokeWidth="1.5" fill="none" opacity="0.6" />
        <Path d="M0 790 C 120 740, 240 840, 400 760" stroke="url(#waveG)" strokeWidth="2" fill="none" opacity="0.7" />
        <Path d="M0 815 C 140 770, 260 860, 400 790" stroke="url(#waveG)" strokeWidth="1" fill="none" opacity="0.45" />
      </Svg>
      {children}
    </View>
  );
}

// ---------- Glass card ----------
export function Card({ children, style, glow = null, onPress, accessibilityLabel }) {
  const border = glow ? { borderColor: glow } : null;
  const body = (
    <LinearGradient
      colors={['rgba(16, 40, 58, 0.9)', 'rgba(7, 20, 32, 0.9)']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={[styles.card, border, style]}
    >
      {children}
    </LinearGradient>
  );
  if (!onPress) return body;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel} style={({ pressed }) => pressed && { opacity: 0.85 }}>
      {body}
    </Pressable>
  );
}

// ---------- Badge ("Entry Granted", "Already Used", "Invalid QR") ----------
export function Badge({ result, label, small = false }) {
  const t = TONE[result] || TONE.RED;
  return (
    <View style={[styles.badge, { backgroundColor: t.bg, borderColor: t.line }, small && styles.badgeSmall]}>
      <Ionicons name={t.icon} size={small ? 14 : 16} color={t.fg} />
      <Text style={[styles.badgeText, { color: t.fg }, small && { fontSize: 12 }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

// ---------- Buttons ----------
export function PrimaryButton({ title, onPress, icon = 'chevron-forward', disabled, loading, style }) {
  return (
    <Pressable onPress={onPress} disabled={disabled || loading} accessibilityRole="button" accessibilityState={{ disabled: Boolean(disabled || loading) }} style={({ pressed }) => [{ opacity: disabled ? 0.5 : pressed ? 0.85 : 1 }, style]}>
      <LinearGradient colors={['#14E38A', '#1BA7F0']} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={styles.primary}>
        <Text style={styles.primaryText}>{loading ? 'Please wait…' : title}</Text>
        {icon && !loading ? <Ionicons name={icon} size={22} color="#04221A" /> : null}
      </LinearGradient>
    </Pressable>
  );
}

export function GhostButton({ title, onPress, icon, color = C.text, borderColor = C.line, style }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.ghost, { borderColor }, pressed && { opacity: 0.8 }, style]}>
      {icon ? <Ionicons name={icon} size={20} color={color} /> : null}
      <Text style={[styles.ghostText, { color }]}>{title}</Text>
    </Pressable>
  );
}

// ---------- Gate pill (header) ----------
export function GatePill({ gate, onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={gate ? `Gate: ${gate}. Change gate` : 'Choose your gate'} style={({ pressed }) => [styles.pill, !gate && { borderColor: C.yellow }, pressed && { opacity: 0.8 }]}>
      <View style={[styles.dot, { backgroundColor: gate ? C.green : C.yellow }]} />
      <Text style={styles.pillText} numberOfLines={1}>{gate || 'Choose gate'}</Text>
      <Ionicons name="chevron-down" size={18} color={C.text} />
    </Pressable>
  );
}

// ---------- Event image (organizer's card image, or a stadium-coloured placeholder) ----------
const mediaUrl = (u) => (u && u.startsWith('/uploads/') ? `${API_URL}${u}` : u);
export function EventImage({ event, style }) {
  const uri = mediaUrl(event?.cardImageUrl || event?.bannerUrl);
  if (uri) return <Image source={{ uri }} style={[styles.eventImg, style]} accessibilityIgnoresInvertColors />;
  return (
    <LinearGradient colors={['#0F5132', '#0B2A4A']} style={[styles.eventImg, styles.center, style]}>
      <Ionicons name="trophy" size={34} color="rgba(255,255,255,0.75)" />
    </LinearGradient>
  );
}

/** Whether the event is on today (the "LIVE EVENT" tag). */
export const isLiveToday = (ev) => ev?.date && new Date(ev.date).toDateString() === new Date().toDateString();

export function EventCard({ event, onPress, compact = false, right = null }) {
  if (!event) return null;
  return (
    <Card glow={C.lineGreen} onPress={onPress} accessibilityLabel={onPress ? `${event.name}. Change event` : undefined} style={[styles.eventCard, compact && { padding: 12 }]}>
      <EventImage event={event} style={compact ? { width: 92, height: 76 } : null} />
      <View style={{ flex: 1, gap: 4 }}>
        {isLiveToday(event) ? (
          <View style={styles.live}>
            <Ionicons name="radio" size={13} color={C.green} />
            <Text style={styles.liveText}>LIVE EVENT</Text>
          </View>
        ) : null}
        <Text style={[styles.eventName, compact && { fontSize: 17 }]} numberOfLines={2}>{event.name}</Text>
        <View style={styles.metaRow}>
          <Ionicons name="calendar-outline" size={15} color={C.green} />
          <Text style={styles.meta} numberOfLines={1}>{fmtEventDate(event)}</Text>
        </View>
        <View style={styles.metaRow}>
          <Ionicons name="location-outline" size={15} color={C.green} />
          <Text style={styles.meta} numberOfLines={1}>{[event.venue, event.city].filter(Boolean).join(', ')}</Text>
        </View>
      </View>
      {right}
      {onPress && !right ? <Ionicons name="swap-vertical" size={18} color={C.muted} /> : null}
    </Card>
  );
}

// ---------- Stat tiles ----------
export function StatTiles({ stats, inline = false }) {
  const items = [
    { key: 'total', label: 'Total Scans', value: stats?.total ?? 0, icon: 'ticket', color: C.blue },
    { key: 'valid', label: inline ? 'Valid' : 'Valid Entries', value: stats?.valid ?? 0, icon: 'checkmark-circle', color: C.green },
    { key: 'rejected', label: inline ? 'Invalid' : 'Rejected', value: stats?.rejected ?? 0, icon: 'alert-circle', color: C.red },
  ];
  if (inline) {
    return (
      <Card style={styles.inlineStats}>
        {items.map((it, i) => (
          <View key={it.key} style={[styles.inlineStat, i > 0 && styles.divider]} accessible accessibilityLabel={`${it.label}: ${it.value}`}>
            <Ionicons name={it.icon} size={22} color={it.color} />
            <Text style={styles.statValue}>{it.value.toLocaleString()}</Text>
            <Text style={styles.statLabel}>{it.label}</Text>
          </View>
        ))}
      </Card>
    );
  }
  return (
    <View style={styles.tiles}>
      {items.map((it) => (
        <Card key={it.key} style={styles.tile}>
          <View accessible accessibilityLabel={`${it.label}: ${it.value}`} style={{ alignItems: 'center', gap: 4 }}>
            <Ionicons name={it.icon} size={30} color={it.color} />
            <Text style={styles.statValue}>{it.value.toLocaleString()}</Text>
            <Text style={styles.statLabel}>{it.label}</Text>
          </View>
        </Card>
      ))}
    </View>
  );
}

// ---------- Activity row (Home, Scan) ----------
export function ActivityRow({ entry, onPress, last }) {
  const t = TONE[entry.result] || TONE.RED;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${entry.ticket.name || 'Unknown ticket'}, ${entry.label}, ${fmtTime(entry.at)}`} style={({ pressed }) => [styles.row, !last && styles.rowLine, pressed && { opacity: 0.8 }]}>
      <View style={[styles.avatar, { backgroundColor: t.bg }]}>
        <Ionicons name={entry.ticket.name ? 'person' : 'help'} size={22} color={entry.ticket.name ? C.text : t.fg} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.rowName} numberOfLines={1}>{entry.ticket.name || 'Unknown ticket'}</Text>
        <Text style={styles.rowSub} numberOfLines={1}>{entry.ticket.code ? `#${entry.ticket.code}` : entry.reason}</Text>
      </View>
      <View style={{ alignItems: 'flex-end', gap: 4 }}>
        <Badge result={entry.result} label={entry.label} small />
        <Text style={styles.rowTime}>{fmtTime(entry.at)}</Text>
      </View>
    </Pressable>
  );
}

export function SectionTitle({ icon, title, action, onAction }) {
  return (
    <View style={styles.section}>
      <View style={styles.metaRow}>
        {icon ? <Ionicons name={icon} size={22} color={C.green} /> : null}
        <Text style={styles.sectionTitle}>{title}</Text>
      </View>
      {action ? (
        <Pressable onPress={onAction} accessibilityRole="button" hitSlop={10} style={styles.metaRow}>
          <Text style={styles.sectionAction}>{action}</Text>
          <Ionicons name="arrow-forward" size={16} color={C.sub} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function Empty({ icon = 'scan-outline', text }) {
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={34} color={C.muted} />
      <Text style={styles.emptyText}>{text}</Text>
    </View>
  );
}

// ---------- Bottom sheet (gate / event pickers, help, about) ----------
export function Sheet({ visible, title, onClose, children }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close" />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 18 }]}>
        <View style={styles.grabber} />
        <View style={styles.sheetHead}>
          <Text style={styles.sheetTitle}>{title}</Text>
          <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={26} color={C.sub} />
          </Pressable>
        </View>
        <ScrollView style={{ maxHeight: 520 }} contentContainerStyle={{ gap: 10 }}>{children}</ScrollView>
      </View>
    </Modal>
  );
}

export function Choice({ title, subtitle, selected, onPress, icon }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected }} style={({ pressed }) => [styles.choice, selected && styles.choiceOn, pressed && { opacity: 0.85 }]}>
      {icon ? <Ionicons name={icon} size={22} color={selected ? C.green : C.sub} /> : null}
      <View style={{ flex: 1 }}>
        <Text style={styles.choiceTitle}>{title}</Text>
        {subtitle ? <Text style={styles.choiceSub}>{subtitle}</Text> : null}
      </View>
      <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={22} color={selected ? C.green : C.muted} />
    </Pressable>
  );
}

export const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
  card: { borderRadius: R.card, borderWidth: 1, borderColor: C.line, padding: 16, overflow: 'hidden' },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: R.pill, paddingHorizontal: 12, paddingVertical: 6, alignSelf: 'flex-start' },
  badgeSmall: { paddingHorizontal: 9, paddingVertical: 4, gap: 4 },
  badgeText: { fontWeight: '700', fontSize: 14 },
  primary: { height: 58, borderRadius: R.pill, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  primaryText: { color: '#04221A', fontSize: 19, fontWeight: '800' },
  ghost: { height: 52, borderRadius: R.pill, borderWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 20, backgroundColor: 'rgba(8, 24, 36, 0.6)' },
  ghostText: { fontSize: 17, fontWeight: '700' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: C.lineGreen, borderRadius: R.pill, paddingHorizontal: 14, height: 44, backgroundColor: 'rgba(8, 30, 30, 0.7)', maxWidth: 170 },
  pillText: { color: C.text, fontSize: 16, fontWeight: '700', flexShrink: 1 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  eventImg: { width: 110, height: 92, borderRadius: 14, backgroundColor: '#0B2A4A' },
  eventCard: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14 },
  live: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start', backgroundColor: 'rgba(34, 224, 122, 0.14)', borderRadius: R.pill, paddingHorizontal: 9, paddingVertical: 3 },
  liveText: { color: C.green, fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  eventName: { color: C.text, fontSize: 19, fontWeight: '800' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  meta: { color: C.sub, fontSize: 13, flexShrink: 1 },
  tiles: { flexDirection: 'row', gap: 10 },
  tile: { flex: 1, paddingVertical: 16, paddingHorizontal: 6 },
  statValue: { color: C.text, fontSize: 26, fontWeight: '800' },
  statLabel: { color: C.sub, fontSize: 13 },
  inlineStats: { flexDirection: 'row', paddingVertical: 14, paddingHorizontal: 4 },
  inlineStat: { flex: 1, alignItems: 'center', gap: 2 },
  divider: { borderLeftWidth: 1, borderLeftColor: C.line },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  rowLine: { borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.07)' },
  avatar: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
  rowName: { color: C.text, fontSize: 16, fontWeight: '700' },
  rowSub: { color: C.sub, fontSize: 13, marginTop: 2 },
  rowTime: { color: C.sub, fontSize: 12 },
  section: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 },
  sectionTitle: { color: C.text, fontSize: 20, fontWeight: '800' },
  sectionAction: { color: C.sub, fontSize: 15, fontWeight: '600' },
  empty: { alignItems: 'center', gap: 8, paddingVertical: 26 },
  emptyText: { color: C.muted, fontSize: 15, textAlign: 'center' },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)' },
  sheet: { backgroundColor: '#07182A', borderTopLeftRadius: 26, borderTopRightRadius: 26, borderWidth: 1, borderColor: C.line, paddingHorizontal: 18, paddingTop: 10 },
  grabber: { alignSelf: 'center', width: 44, height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.2)', marginBottom: 8 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  sheetTitle: { color: C.text, fontSize: 20, fontWeight: '800' },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderColor: C.line, borderRadius: 16, padding: 14, backgroundColor: 'rgba(10, 28, 42, 0.8)' },
  choiceOn: { borderColor: C.lineGreen, backgroundColor: 'rgba(34, 224, 122, 0.08)' },
  choiceTitle: { color: C.text, fontSize: 16, fontWeight: '700' },
  choiceSub: { color: C.sub, fontSize: 13, marginTop: 2 },
});
