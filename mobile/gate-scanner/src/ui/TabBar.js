/** Bottom bar: Home, Scan, History, Account (the active tab glows green). */
import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { C } from './theme';

const TABS = [
  { key: 'home', label: 'Home', icon: 'home', iconOff: 'home-outline' },
  { key: 'scan', label: 'Scan', icon: 'scan', iconOff: 'scan-outline' },
  { key: 'history', label: 'History', icon: 'time', iconOff: 'time-outline' },
  { key: 'account', label: 'Account', icon: 'settings', iconOff: 'settings-outline' },
];

export default function TabBar({ tab, onChange, badge = {} }) {
  const insets = useSafeAreaInsets();
  return (
    <LinearGradient colors={['rgba(10, 30, 44, 0.97)', 'rgba(4, 12, 22, 0.99)']} style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 10) }]}>
      {TABS.map((t) => {
        const on = tab === t.key;
        return (
          <Pressable key={t.key} onPress={() => onChange(t.key)} style={styles.tab} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={t.label}>
            {on ? <View style={styles.glow} /> : null}
            <View>
              <Ionicons name={on ? t.icon : t.iconOff} size={28} color={on ? C.green : C.sub} />
              {badge[t.key] ? <View style={styles.badge}><Text style={styles.badgeText}>{badge[t.key] > 99 ? '99+' : badge[t.key]}</Text></View> : null}
            </View>
            <Text style={[styles.label, on && { color: C.green, fontWeight: '800' }]}>{t.label}</Text>
          </Pressable>
        );
      })}
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', borderTopLeftRadius: 28, borderTopRightRadius: 28, borderTopWidth: 1, borderColor: 'rgba(34, 224, 122, 0.25)', paddingTop: 12 },
  tab: { flex: 1, alignItems: 'center', gap: 4 },
  glow: { position: 'absolute', top: -12, width: 56, height: 3, borderRadius: 2, backgroundColor: C.green, shadowColor: C.green, shadowOpacity: 0.9, shadowRadius: 8, elevation: 4 },
  label: { color: C.sub, fontSize: 13, fontWeight: '600' },
  badge: { position: 'absolute', top: -6, right: -12, minWidth: 20, height: 20, borderRadius: 10, backgroundColor: C.yellow, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  badgeText: { color: '#1A1200', fontSize: 11, fontWeight: '800' },
});
