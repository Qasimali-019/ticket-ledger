/**
 * The verdict, full screen, right after a scan: readable at arm's length in one glance.
 *   colour + big icon + one word title  →  what to do (let in / stop)
 *   the reason in plain words, then who the ticket belongs to
 *   GREEN closes itself (bar shows the time left); YELLOW / RED stay until "Scan Next", with "Ask Supervisor"
 */
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, Modal, Animated, TextInput, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Background, Card, GhostButton, PrimaryButton, Sheet } from '../ui/kit';
import { C, TONE, fmtTime } from '../ui/theme';

const HOLD_MS = 3500; // same as useGateScanner RESULT_HOLD_MS

const ACTION = {
  GREEN: (v) => (v.direction === 'EXIT' ? 'Guest may leave' : 'Let the guest in'),
  YELLOW: () => 'Do not let in — check with the guest',
  RED: () => 'Do not let in',
};

export default function ResultScreen({ verdict, onClose, onAskSupervisor, onIdAnswer }) {
  const insets = useSafeAreaInsets();
  // A new screen per verdict (the app keys it by the verdict), so every field below starts empty
  const [progress] = useState(() => new Animated.Value(1));
  const [askOpen, setAskOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState('');
  const [sendError, setSendError] = useState('');
  const [answering, setAnswering] = useState(false);

  useEffect(() => {
    if (verdict?.result !== 'GREEN') return undefined;
    const anim = Animated.timing(progress, { toValue: 0, duration: HOLD_MS, useNativeDriver: false });
    anim.start();
    return () => anim.stop();
  }, [verdict, progress]);

  if (!verdict) return null;
  const t = TONE[verdict.result] || TONE.RED;
  const ticket = verdict.ticket || {};
  const name = ticket.holderName || ticket.holder || null;
  // Strict entry: paper, an every-ID event or a random pick: held until staff compare the guest's CNIC
  const idCheck = verdict.code === 'ID_CHECK';
  const title = idCheck ? 'Check ID' : verdict.entry?.label || (verdict.result === 'GREEN' ? 'Entry Granted' : verdict.result === 'YELLOW' ? 'Already Used' : 'Rejected');

  const send = async () => {
    setSending(true);
    setSendError('');
    try {
      const msg = await onAskSupervisor(reason.trim());
      setSent(msg || 'Sent to the supervisor. Ask the guest to wait to one side.');
      setAskOpen(false);
    } catch (err) {
      setSendError(err.response?.data?.message || 'Could not send. Check the connection and try again.');
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal visible animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: C.bg }}>
        <Background tint={t.fg} />
        <ScrollView contentContainerStyle={[r.page, { paddingTop: insets.top + 36, paddingBottom: insets.bottom + 24 }]}>
          <View style={[r.ring, { borderColor: t.line, shadowColor: t.fg }]}>
            <View style={[r.circle, { backgroundColor: t.fg }]}>
              <Ionicons name={verdict.result === 'GREEN' ? 'checkmark' : verdict.result === 'YELLOW' ? 'alert' : 'close'} size={86} color="#04221A" />
            </View>
          </View>

          <View style={{ alignItems: 'center', gap: 8 }} accessible accessibilityLiveRegion="assertive" accessibilityLabel={`${title}. ${ACTION[verdict.result](verdict)}. ${verdict.reason || ''}`}>
            <Text style={[r.title, { color: t.fg }]}>{title}</Text>
            <View style={[r.action, { backgroundColor: t.bg, borderColor: t.line }]}>
              <Text style={[r.actionText, { color: t.fg }]}>{idCheck ? 'Look at their CNIC first' : ACTION[verdict.result](verdict)}</Text>
            </View>
            {verdict.reason ? <Text style={r.reason}>{verdict.reason}</Text> : null}
          </View>

          {name || ticket.code ? (
            <Card glow={t.line} style={r.ticket}>
              <View style={[r.avatar, { backgroundColor: t.bg }]}>
                <Ionicons name="person" size={30} color={C.text} />
              </View>
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={r.name} numberOfLines={1}>{name || 'Ticket holder'}</Text>
                {ticket.code ? <Text style={r.code}>#{ticket.code}</Text> : null}
                <View style={r.tags}>
                  {ticket.type ? <Tag icon="ticket-outline" text={ticket.type} /> : null}
                  {ticket.seat ? <Tag icon="person-outline" text={ticket.seat} /> : null}
                </View>
              </View>
            </Card>
          ) : null}

          {/* Strict entry: compare the name (and CNIC digits) with the guest's ID before letting them in */}
          {ticket.checkId && (verdict.result === 'GREEN' || idCheck) && verdict.direction !== 'EXIT' ? (
            <View style={r.idCheck} accessible accessibilityLabel={`Check ID. Name must match${ticket.idLast4 ? `, CNIC ends ${ticket.idLast4}` : ''}`}>
              <Ionicons name="id-card-outline" size={28} color="#BFDBFE" />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={r.idTitle}>Check ID: name must match</Text>
                {ticket.idLast4 ? <Text style={r.idDigits}>CNIC ends {ticket.idLast4}</Text> : null}
                {ticket.boxOffice ? <Text style={r.idNote}>Box-office paper ticket: the name the buyer gave at the counter</Text> : null}
              </View>
            </View>
          ) : null}

          <View style={r.tags}>
            {verdict.gate ? <Tag icon="navigate-outline" text={`${verdict.gate} · ${verdict.direction === 'EXIT' ? 'Exit' : 'Entry'}`} /> : null}
            <Tag icon="time-outline" text={fmtTime(verdict.entry?.at || new Date().toISOString())} />
            {verdict.offline ? <Tag icon="cloud-offline-outline" text="Checked offline · uploads later" color={C.yellow} /> : null}
          </View>

          {sent ? (
            <Card glow={C.lineGreen} style={r.sent}>
              <Ionicons name="paper-plane" size={22} color={C.green} />
              <Text style={r.sentText}>{sent}</Text>
            </Card>
          ) : null}

          <View style={{ gap: 12, marginTop: 'auto' }}>
            {verdict.result === 'GREEN' ? (
              <View style={r.barTrack} accessibilityLabel="Closing automatically">
                <Animated.View style={[r.bar, { backgroundColor: t.fg, width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }]} />
              </View>
            ) : null}
            {idCheck && onIdAnswer ? (
              <>
                <PrimaryButton title="ID matches: let in" icon="checkmark" loading={answering} onPress={() => { setAnswering(true); onIdAnswer(true); }} />
                <GhostButton title="Doesn’t match" icon="close" onPress={() => { if (!answering) { setAnswering(true); onIdAnswer(false); } }} borderColor={C.red} color={C.red} />
                <Text style={r.idNote}>Your answer is logged under your name.</Text>
              </>
            ) : null}
            <PrimaryButton title="Scan Next" icon="scan" onPress={onClose} />
            {verdict.result !== 'GREEN' && !idCheck && !sent && !verdict.offline ? (
              <GhostButton title="Ask Supervisor" icon="hand-left-outline" onPress={() => setAskOpen(true)} borderColor={t.line} />
            ) : null}
          </View>
        </ScrollView>

        <Sheet visible={askOpen} title="Ask a supervisor" onClose={() => setAskOpen(false)}>
          <Text style={r.sheetText}>Say why this guest should be let in. The supervisor decides; keep the guest to one side.</Text>
          <TextInput style={r.reasonInput} value={reason} onChangeText={setReason} placeholder="e.g. Ticket shown on the organizer’s list" placeholderTextColor={C.muted} multiline maxLength={500} accessibilityLabel="Reason" />
          {sendError ? <Text style={r.err}>{sendError}</Text> : null}
          <PrimaryButton title="Send request" icon="paper-plane" onPress={send} loading={sending} disabled={reason.trim().length < 5} />
        </Sheet>
      </View>
    </Modal>
  );
}

function Tag({ icon, text, color = C.sub }) {
  return (
    <View style={r.tag}>
      <Ionicons name={icon} size={16} color={color} />
      <Text style={[r.tagText, { color }]} numberOfLines={1}>{text}</Text>
    </View>
  );
}

const r = StyleSheet.create({
  page: { flexGrow: 1, paddingHorizontal: 22, gap: 22, alignItems: 'stretch' },
  ring: { alignSelf: 'center', width: 190, height: 190, borderRadius: 95, borderWidth: 2, alignItems: 'center', justifyContent: 'center', shadowOpacity: 0.9, shadowRadius: 40, elevation: 16, backgroundColor: 'rgba(0,0,0,0.15)' },
  circle: { width: 150, height: 150, borderRadius: 75, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 40, fontWeight: '900', textAlign: 'center', letterSpacing: -0.5 },
  action: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 18, paddingVertical: 8 },
  actionText: { fontSize: 17, fontWeight: '800', textAlign: 'center' },
  reason: { color: C.text, fontSize: 18, textAlign: 'center', lineHeight: 25, marginTop: 4 },
  ticket: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  avatar: { width: 62, height: 62, borderRadius: 31, alignItems: 'center', justifyContent: 'center' },
  name: { color: C.text, fontSize: 22, fontWeight: '800' },
  code: { color: C.sub, fontSize: 16 },
  idCheck: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderColor: 'rgba(147, 197, 253, 0.55)', borderRadius: 18, padding: 14, backgroundColor: 'rgba(30, 58, 138, 0.45)' },
  idTitle: { color: '#DBEAFE', fontSize: 17, fontWeight: '800' },
  idDigits: { color: '#FFFFFF', fontSize: 22, fontWeight: '900', letterSpacing: 1 },
  idNote: { color: '#BFDBFE', fontSize: 13 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: C.line, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: 'rgba(8, 24, 36, 0.7)', maxWidth: '100%' },
  tagText: { fontSize: 14, fontWeight: '600', flexShrink: 1 },
  sent: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  sentText: { color: C.text, fontSize: 15, flex: 1 },
  barTrack: { height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.1)', overflow: 'hidden' },
  bar: { height: 6, borderRadius: 3 },
  sheetText: { color: C.sub, fontSize: 15 },
  reasonInput: { minHeight: 110, borderRadius: 16, borderWidth: 1, borderColor: C.line, color: C.text, fontSize: 16, padding: 14, textAlignVertical: 'top', backgroundColor: 'rgba(4, 14, 24, 0.7)' },
  err: { color: C.red, fontSize: 14 },
});
