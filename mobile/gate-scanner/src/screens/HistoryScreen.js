/** Scan History: search, filter by result, newest first, Load More. Design: history mock-up. */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, FlatList } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Badge, Card, Choice, Empty, GatePill, GhostButton, Sheet } from '../ui/kit';
import { C, TONE, fmtDate, fmtTime } from '../ui/theme';
import { listHistory } from '../lib/history';
import { Header } from './common';

const PAGE = 20;
const FILTERS = [
  { key: 'ALL', label: 'All scans', icon: 'list' },
  { key: 'GREEN', label: 'Valid (entry granted)', icon: 'checkmark-circle' },
  { key: 'YELLOW', label: 'Already used', icon: 'time' },
  { key: 'RED', label: 'Rejected / invalid', icon: 'close-circle' },
];

function HistoryCard({ entry, onPress }) {
  const t = TONE[entry.result] || TONE.RED;
  const meta = [entry.ticket.code && `#${entry.ticket.code}`, entry.ticket.seat].filter(Boolean).join('  •  ');
  return (
    <Card glow={t.line} onPress={onPress} accessibilityLabel={`${entry.ticket.name || 'Unknown ticket'}, ${entry.label}, ${fmtTime(entry.at)}`} style={s.card}>
      <View style={[s.dot, { backgroundColor: t.fg }]} />
      <View style={[s.avatar, { backgroundColor: t.bg }]}>
        <Ionicons name={entry.ticket.name ? 'person' : 'help'} size={28} color={entry.ticket.name ? C.text : t.fg} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={s.name} numberOfLines={1}>{entry.ticket.name || 'Unknown ticket'}</Text>
        <Text style={s.meta} numberOfLines={2}>{meta || entry.reason}</Text>
      </View>
      <View style={s.right}>
        <Badge result={entry.result} label={entry.label} small />
        <View style={s.timeRow}>
          <Ionicons name="time-outline" size={16} color={C.sub} />
          <View>
            <Text style={s.time}>{fmtTime(entry.at)}</Text>
            <Text style={s.date}>{fmtDate(entry.at)}</Text>
          </View>
        </View>
      </View>
      <Ionicons name="chevron-forward" size={20} color={C.sub} />
    </Card>
  );
}

export default function HistoryScreen({ app }) {
  const { scanner, event, user } = app;
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('ALL');
  const [items, setItems] = useState([]);
  const [more, setMore] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);

  const load = useCallback(async (offset = 0) => {
    if (!event?.id) return;
    const res = await listHistory({ eventId: event.id, userId: user?.id, search, filter, limit: PAGE, offset });
    setItems((prev) => (offset ? [...prev, ...res.items] : res.items));
    setMore(res.more);
  }, [event?.id, user?.id, search, filter]);

  useEffect(() => { load(0).catch(() => {}); }, [load, scanner.historyVersion]);

  const head = (
    <View style={{ gap: 18, marginBottom: 6 }}>
      <View style={s.titleRow}>
        <Ionicons name="time-outline" size={58} color={C.green} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Scan History</Text>
          <Text style={s.subtitle}>Review all scanned tickets and activity.</Text>
        </View>
      </View>
      <View style={s.searchRow}>
        <View style={s.search}>
          <Ionicons name="search" size={22} color={C.sub} />
          <TextInput style={s.searchInput} value={search} onChangeText={setSearch} placeholder="Search by name, ticket ID or seat…" placeholderTextColor={C.muted} returnKeyType="search" autoCorrect={false} accessibilityLabel="Search scans" />
          {search ? (
            <Pressable onPress={() => setSearch('')} hitSlop={10} accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={20} color={C.muted} />
            </Pressable>
          ) : null}
        </View>
        <Pressable onPress={() => setFilterOpen(true)} style={[s.filterBtn, filter !== 'ALL' && { borderColor: C.green }]} accessibilityRole="button" accessibilityLabel={`Filter: ${FILTERS.find((x) => x.key === filter).label}`}>
          <Ionicons name="options-outline" size={26} color={filter !== 'ALL' ? C.green : C.cyan} />
        </Pressable>
      </View>
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <Header right={<GatePill gate={scanner.gate} onPress={app.openGates} />} />
      <FlatList
        data={items}
        keyExtractor={(e) => e.id}
        renderItem={({ item }) => <HistoryCard entry={item} onPress={() => app.openDetail(item)} />}
        ListHeaderComponent={head}
        ListEmptyComponent={<Empty icon="time-outline" text={search || filter !== 'ALL' ? 'No scans match.' : 'No scans on this phone yet for this event.'} />}
        ListFooterComponent={more ? <GhostButton title="Load More" icon="refresh" onPress={() => load(items.length)} style={{ alignSelf: 'center', marginTop: 4 }} /> : null}
        contentContainerStyle={s.page}
        keyboardShouldPersistTaps="handled"
      />
      <Sheet visible={filterOpen} title="Show" onClose={() => setFilterOpen(false)}>
        {FILTERS.map((x) => (
          <Choice key={x.key} title={x.label} icon={x.icon} selected={filter === x.key} onPress={() => { setFilter(x.key); setFilterOpen(false); }} />
        ))}
      </Sheet>
    </View>
  );
}

const s = StyleSheet.create({
  page: { paddingHorizontal: 18, paddingBottom: 30, gap: 14 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  title: { color: C.text, fontSize: 34, fontWeight: '800' },
  subtitle: { color: C.sub, fontSize: 15, marginTop: 2 },
  searchRow: { flexDirection: 'row', gap: 10 },
  search: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, height: 56, borderRadius: 18, borderWidth: 1, borderColor: C.line, paddingHorizontal: 16, backgroundColor: 'rgba(6, 18, 30, 0.8)' },
  searchInput: { flex: 1, color: C.text, fontSize: 15, height: '100%' },
  filterBtn: { width: 56, height: 56, borderRadius: 18, borderWidth: 1, borderColor: C.line, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(6, 18, 30, 0.8)' },
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 18 },
  dot: { position: 'absolute', top: 8, left: 8, width: 8, height: 8, borderRadius: 4 },
  avatar: { width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center' },
  name: { color: C.text, fontSize: 18, fontWeight: '700' },
  meta: { color: C.sub, fontSize: 13, marginTop: 4 },
  right: { gap: 8, alignItems: 'flex-start', borderLeftWidth: 1, borderLeftColor: C.line, paddingLeft: 10 },
  timeRow: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
  time: { color: C.text, fontSize: 15, fontWeight: '600' },
  date: { color: C.sub, fontSize: 12 },
});
