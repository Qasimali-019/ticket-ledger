/** One scan from the history. Design: history detail mock-up, without "View Ticket QR". */
import React from 'react';
import { View, Text, Pressable, StyleSheet, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Card, EventImage, GatePill } from '../ui/kit';
import { C, TONE, fmtDate, fmtEventDate, fmtTime } from '../ui/theme';
import { Header } from './common';

const TITLES = { GREEN: 'Ticket scanned successfully', YELLOW: 'This ticket was scanned before', RED: 'This ticket was not accepted' };

function note(entry) {
  if (entry.result === 'GREEN' && entry.direction === 'EXIT') return 'The guest’s exit was recorded.';
  if (entry.result === 'GREEN') return 'This ticket has been marked as used and cannot be reused.';
  return entry.reason || 'Not accepted at the gate.';
}

export default function DetailScreen({ app, entry }) {
  const { scanner, event } = app;
  const t = TONE[entry.result] || TONE.RED;
  const chip = entry.result === 'GREEN' ? 'Valid Ticket' : entry.result === 'YELLOW' ? 'Used Ticket' : 'Not Valid';
  const facts = [
    { icon: 'person-outline', label: 'Seat', value: entry.ticket.seat || 'General admission' },
    { icon: 'ticket-outline', label: 'Ticket Type', value: entry.ticket.type || '—' },
    { icon: entry.direction === 'EXIT' ? 'exit-outline' : 'enter-outline', label: 'Entry Type', value: `${entry.gate || 'Gate'} ${entry.direction === 'EXIT' ? 'Exit' : 'Entry'}` },
    { icon: 'time-outline', label: 'Scan Time', value: `${fmtDate(entry.at)} • ${fmtTime(entry.at)}` },
  ];
  return (
    <View style={{ flex: 1 }}>
      <Header
        left={(
          <Pressable onPress={app.closeDetail} style={d.back} accessibilityRole="button" accessibilityLabel="Back">
            <Ionicons name="arrow-back" size={24} color={C.text} />
          </Pressable>
        )}
        right={<GatePill gate={scanner.gate} onPress={app.openGates} />}
      />
      <ScrollView contentContainerStyle={d.page}>
        <View style={{ paddingTop: 34 }}>
          <Card glow={t.line} style={d.hero}>
            <Text style={d.heroTitle}>{entry.label}</Text>
            <Text style={d.heroSub}>{TITLES[entry.result]}</Text>
          </Card>
          <View style={[d.heroIcon, { backgroundColor: t.fg, shadowColor: t.fg }]}>
            <Ionicons name={entry.result === 'GREEN' ? 'checkmark' : entry.result === 'YELLOW' ? 'time' : 'close'} size={44} color="#04221A" />
          </View>
        </View>

        <Card style={{ gap: 16 }}>
          <View style={d.person}>
            <View style={[d.avatar, { backgroundColor: t.bg }]}>
              <Ionicons name={entry.ticket.name ? 'person' : 'help'} size={40} color={entry.ticket.name ? C.text : t.fg} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={d.name} numberOfLines={2}>{entry.ticket.name || 'Unknown ticket'}</Text>
              {entry.ticket.code ? <Text style={d.code}>#{entry.ticket.code}</Text> : null}
            </View>
            <View style={[d.chip, { borderColor: t.line }]}>
              <Ionicons name={t.icon} size={16} color={t.fg} />
              <Text style={[d.chipText, { color: t.fg }]}>{chip}</Text>
            </View>
          </View>
          <View style={d.hr} />
          <View style={d.eventRow}>
            <EventImage event={event} style={{ width: 96, height: 86 }} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={d.eventLabel}>EVENT</Text>
              <Text style={d.eventName} numberOfLines={2}>{event?.name}</Text>
              <View style={d.metaRow}><Ionicons name="calendar-outline" size={16} color={C.green} /><Text style={d.meta}>{fmtEventDate(event)}</Text></View>
              <View style={d.metaRow}><Ionicons name="location-outline" size={16} color={C.green} /><Text style={d.meta} numberOfLines={1}>{[event?.venue, event?.city].filter(Boolean).join(', ')}</Text></View>
            </View>
          </View>
        </Card>

        <Card style={d.grid}>
          {facts.map((f, i) => (
            <View key={f.label} style={[d.fact, i % 2 === 1 && d.factRight, i < 2 && d.factTop]}>
              <Ionicons name={f.icon} size={24} color={C.green} />
              <View style={{ flex: 1 }}>
                <Text style={d.factLabel}>{f.label}</Text>
                <Text style={d.factValue}>{f.value}</Text>
              </View>
            </View>
          ))}
        </Card>

        <Card glow={t.line} style={d.note}>
          <Ionicons name={entry.result === 'GREEN' ? 'shield-checkmark' : 'information-circle'} size={40} color={t.fg} />
          <View style={d.noteLine} />
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={d.noteText}>{note(entry)}</Text>
            {entry.offline ? <Text style={d.noteSub}>Checked without internet on this phone; uploaded to the server when connected.</Text> : null}
          </View>
        </Card>
      </ScrollView>
    </View>
  );
}

const d = StyleSheet.create({
  page: { paddingHorizontal: 18, paddingBottom: 30, gap: 16 },
  back: { width: 46, height: 46, borderRadius: 23, borderWidth: 1, borderColor: C.line, alignItems: 'center', justifyContent: 'center' },
  hero: { alignItems: 'center', paddingTop: 52, paddingBottom: 22, borderRadius: 24 },
  heroIcon: { position: 'absolute', top: 0, alignSelf: 'center', width: 76, height: 76, borderRadius: 38, alignItems: 'center', justifyContent: 'center', shadowOpacity: 0.8, shadowRadius: 18, elevation: 10 },
  heroTitle: { color: C.text, fontSize: 32, fontWeight: '800', textAlign: 'center' },
  heroSub: { color: C.sub, fontSize: 16, marginTop: 4 },
  person: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  avatar: { width: 76, height: 76, borderRadius: 38, alignItems: 'center', justifyContent: 'center' },
  name: { color: C.text, fontSize: 24, fontWeight: '800' },
  code: { color: C.sub, fontSize: 17, marginTop: 2 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, alignSelf: 'flex-start' },
  chipText: { fontSize: 13, fontWeight: '700' },
  hr: { height: 1, backgroundColor: C.line },
  eventRow: { flexDirection: 'row', gap: 14, alignItems: 'center' },
  eventLabel: { color: C.sub, fontSize: 12, letterSpacing: 2 },
  eventName: { color: C.text, fontSize: 19, fontWeight: '800' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  meta: { color: C.sub, fontSize: 14, flexShrink: 1 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', padding: 0 },
  fact: { width: '50%', flexDirection: 'row', gap: 10, padding: 16, alignItems: 'flex-start' },
  factRight: { borderLeftWidth: 1, borderLeftColor: C.line },
  factTop: { borderBottomWidth: 1, borderBottomColor: C.line },
  factLabel: { color: C.sub, fontSize: 13 },
  factValue: { color: C.text, fontSize: 15, fontWeight: '600', marginTop: 2 },
  note: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 18 },
  noteLine: { width: 1, alignSelf: 'stretch', backgroundColor: C.line },
  noteText: { color: C.text, fontSize: 16 },
  noteSub: { color: C.sub, fontSize: 13 },
});
