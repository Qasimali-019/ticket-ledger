/** Home: gate, event, counts, gate status and recent activity. Design: home mock-up. */
import React from 'react';
import { ScrollView, View, StyleSheet } from 'react-native';
import { ActivityRow, Card, Empty, EventCard, GatePill, SectionTitle, StatTiles } from '../ui/kit';
import { Header, StatusBanner, useHistorySummary } from './common';

export default function HomeScreen({ app }) {
  const { scanner, event, user } = app;
  const { stats, items } = useHistorySummary({ eventId: event?.id, userId: user?.id, version: scanner.historyVersion, recent: 3 });
  return (
    <View style={{ flex: 1 }}>
      <Header right={<GatePill gate={scanner.gate} onPress={app.openGates} />} />
      <ScrollView contentContainerStyle={st.page}>
        <EventCard event={event} onPress={app.events.length > 1 ? app.openEvents : undefined} />
        <StatTiles stats={stats} />
        <StatusBanner scanner={scanner} />
        <SectionTitle icon="pulse" title="Recent Activity" action={items.length ? 'View All' : null} onAction={() => app.setTab('history')} />
        <Card style={{ paddingVertical: 4 }}>
          {items.length ? items.map((e, i) => <ActivityRow key={e.id} entry={e} last={i === items.length - 1} onPress={() => app.openDetail(e)} />) : <Empty text="No scans yet. Open Scan to check the first ticket." />}
        </Card>
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  page: { paddingHorizontal: 18, paddingBottom: 30, gap: 16 },
});
