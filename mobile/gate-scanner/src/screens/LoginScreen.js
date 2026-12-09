/** Sign in (gate staff only). Design: login mock-up, without "or continue with / Staff Access". */
import React, { useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, KeyboardAvoidingView, Platform, ScrollView, Linking } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Logo, { Mark } from '../ui/Logo';
import { Background, Card, PrimaryButton } from '../ui/kit';
import { C } from '../ui/theme';
import { login } from '../lib/api';
import { WEB_URL } from '../lib/config';

export default function LoginScreen() {
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const passRef = useRef(null);

  const submit = async () => {
    if (!email.trim() || !password) {
      setError('Enter your email address and password.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await login(email, password, { rememberMe: remember });
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Could not sign in.');
      setBusy(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <Background />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={[s.page, { paddingTop: insets.top + 40, paddingBottom: insets.bottom + 24 }]} keyboardShouldPersistTaps="handled">
          <View style={s.brand}>
            <Logo size={22} stacked />
            <Text style={s.tagline}>SCAN  <Text style={s.dot}>•</Text>  VERIFY  <Text style={s.dot}>•</Text>  ENJOY</Text>
          </View>

          <Card glow={C.lineGreen} style={s.card}>
            <Text style={s.title}>Welcome Back!</Text>
            <Text style={s.subtitle}>Sign in to continue with TicketLedger</Text>

            <View style={s.field}>
              <Ionicons name="mail-outline" size={24} color={C.sub} />
              <TextInput
                style={s.input}
                placeholder="Email Address"
                placeholderTextColor={C.muted}
                value={email}
                onChangeText={setEmail}
                autoCapitalize="none"
                autoComplete="email"
                keyboardType="email-address"
                textContentType="username"
                returnKeyType="next"
                onSubmitEditing={() => passRef.current?.focus()}
                accessibilityLabel="Email address"
              />
            </View>

            <View style={s.field}>
              <Ionicons name="lock-closed-outline" size={24} color={C.sub} />
              <TextInput
                ref={passRef}
                style={s.input}
                placeholder="Password"
                placeholderTextColor={C.muted}
                value={password}
                onChangeText={setPassword}
                secureTextEntry={!show}
                autoComplete="password"
                textContentType="password"
                returnKeyType="go"
                onSubmitEditing={submit}
                accessibilityLabel="Password"
              />
              <Pressable onPress={() => setShow((v) => !v)} hitSlop={12} accessibilityRole="button" accessibilityLabel={show ? 'Hide password' : 'Show password'}>
                <Ionicons name={show ? 'eye-outline' : 'eye-off-outline'} size={24} color={C.sub} />
              </Pressable>
            </View>

            <View style={s.between}>
              <Pressable onPress={() => setRemember((v) => !v)} style={s.remember} accessibilityRole="checkbox" accessibilityState={{ checked: remember }}>
                <View style={[s.box, remember && s.boxOn]}>{remember ? <Ionicons name="checkmark" size={18} color="#04221A" /> : null}</View>
                <Text style={s.rememberText}>Remember me</Text>
              </Pressable>
              {WEB_URL ? (
                <Pressable onPress={() => Linking.openURL(`${WEB_URL}/forgot-password`)} hitSlop={8} accessibilityRole="link">
                  <Text style={s.forgot}>Forgot Password?</Text>
                </Pressable>
              ) : null}
            </View>

            {error ? (
              <View style={s.error} accessibilityLiveRegion="polite">
                <Ionicons name="alert-circle" size={18} color={C.red} />
                <Text style={s.errorText}>{error}</Text>
              </View>
            ) : null}

            <PrimaryButton title="Sign In" onPress={submit} loading={busy} />
          </Card>

          <View style={s.footer}>
            <View style={s.powered}>
              <Text style={s.poweredBy}>Powered by</Text>
              <Mark size={26} />
              <Text style={s.poweredName}>Ticket<Text style={{ color: C.blue }}>Ledger</Text></Text>
            </View>
            <Text style={s.smarter}>SMARTER EVENT MANAGEMENT</Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const s = StyleSheet.create({
  page: { paddingHorizontal: 22, gap: 34, flexGrow: 1 },
  brand: { alignItems: 'center', gap: 14 },
  tagline: { color: C.sub, fontSize: 15, letterSpacing: 4, fontWeight: '600' },
  dot: { color: C.green },
  card: { padding: 22, gap: 16, borderRadius: 26 },
  title: { color: C.text, fontSize: 30, fontWeight: '800', textAlign: 'center' },
  subtitle: { color: C.sub, fontSize: 16, textAlign: 'center', marginTop: -8, marginBottom: 6 },
  field: { flexDirection: 'row', alignItems: 'center', gap: 14, height: 60, borderRadius: 30, borderWidth: 1, borderColor: C.line, paddingHorizontal: 20, backgroundColor: 'rgba(4, 14, 24, 0.6)' },
  input: { flex: 1, color: C.text, fontSize: 17, height: '100%' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  remember: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  box: { width: 26, height: 26, borderRadius: 7, borderWidth: 1.5, borderColor: C.sub, alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: C.green, borderColor: C.green },
  rememberText: { color: C.text, fontSize: 15 },
  forgot: { color: C.green, fontSize: 15, fontWeight: '700' },
  error: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', backgroundColor: 'rgba(240, 71, 106, 0.12)', borderRadius: 12, padding: 12 },
  errorText: { color: '#FFC2CF', fontSize: 14, flex: 1 },
  footer: { alignItems: 'center', gap: 8, marginTop: 'auto' },
  powered: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  poweredBy: { color: C.sub, fontSize: 14 },
  poweredName: { color: C.text, fontSize: 18, fontWeight: '800' },
  smarter: { color: C.sub, fontSize: 12, letterSpacing: 3 },
});
