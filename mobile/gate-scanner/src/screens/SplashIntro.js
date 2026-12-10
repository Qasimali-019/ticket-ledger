/**
 * The opening animation, drawn over the app on a cold start:
 *   dark stadium → the mark pops in → "TicketLedger" slides out from behind it, "Built for Gate Staff" rises
 *   → the letters go back in → the mark takes its colours in "WELCOME TO THE [mark] GATE"
 * The session is restored meanwhile. It leaves when both are finished, or on a tap once the session is ready.
 */
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, Animated, Easing, Pressable, Image, ActivityIndicator, AccessibilityInfo, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Mark } from '../ui/Logo';
import { C } from '../ui/theme';
import { BRAND, WELCOME, TO_THE, GATE } from '../ui/splashGlyphs';

const TOTAL = 4200;
const STILL = 1200; // how long the still version shows when the phone asks for reduced motion
const LEAVE = 320;
const MARK_RATIO = 604 / 760;
const CLEAR = 'rgba(4, 11, 21, 0)'; // C.bg, see-through

const out = Easing.out(Easing.cubic);
const inOut = Easing.inOut(Easing.cubic);
const pop = Easing.out(Easing.back(1.6));

/**
 * One value moved along the shared clock: steps of [start ms, end ms, from, to, easing], in order. The native driver
 * has no easing inside interpolate, so every step is cut into short straight pieces.
 */
function track(clock, steps) {
  const inputRange = [];
  const outputRange = [];
  steps.forEach(([start, end, from, to, ease]) => {
    for (let i = 0; i <= 14; i += 1) {
      inputRange.push(start + ((end - start) * i) / 14);
      outputRange.push(from + (to - from) * ease(i / 14));
    }
  });
  return clock.interpolate({ inputRange, outputRange, extrapolate: 'clamp' });
}

/** One word as separate letters; `cap` is the height of its capitals. `move(letter, index)` gives a letter's own transform. */
function Word({ word, cap, move }) {
  const k = cap / 100;
  const height = word.bottom - word.top;
  return word.letters.map((l, i) => (
    <Animated.View key={i} style={[st.abs, { left: l.x * k, top: word.top * k }, move && { transform: move(l, i) }]}>
      <Svg width={l.w * k} height={height * k} viewBox={`0 ${word.top} ${l.w} ${height}`}>
        <Path d={l.d} fill="#FFFFFF" />
      </Svg>
    </Animated.View>
  ));
}

export default function SplashIntro({ ready, onLeave, onDone }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [clock] = useState(() => new Animated.Value(0));
  const [photo] = useState(() => new Animated.Value(0));
  const [fade] = useState(() => new Animated.Value(1));
  const [finished, setFinished] = useState(false);
  const leaving = useRef(false);

  useEffect(() => {
    let timer;
    let gone = false;
    const play = (still) => {
      if (gone) return;
      if (still) {
        clock.setValue(TOTAL);
        timer = setTimeout(() => setFinished(true), STILL);
      } else {
        Animated.timing(clock, { toValue: TOTAL, duration: TOTAL, easing: Easing.linear, useNativeDriver: true }).start(({ finished: end }) => end && setFinished(true));
      }
    };
    AccessibilityInfo.isReduceMotionEnabled().then(play, () => play(false));
    return () => {
      gone = true;
      clearTimeout(timer);
      clock.stopAnimation();
    };
  }, [clock]);

  const leave = () => {
    if (leaving.current) return;
    leaving.current = true;
    onLeave();
    // Two frames later the screen underneath is drawn, so the fade never shows an empty page
    requestAnimationFrame(() => requestAnimationFrame(() => {
      Animated.timing(fade, { toValue: 0, duration: LEAVE, useNativeDriver: true }).start(onDone);
    }));
  };

  useEffect(() => {
    if (finished && ready) leave();
  });

  // ---------- Sizes: both line-ups are centred and share the one mark ----------
  const full = Math.min(width, 460);
  const markW = full * 0.17;
  const markH = markW * MARK_RATIO;

  const brandCap = full * 0.072;
  const brandW = (BRAND.width * brandCap) / 100;
  const gapA = full * 0.025;
  const markA = (width - (markW + gapA + brandW)) / 2; // left edge of the mark next to the name
  const centre = (width - markW) / 2;

  const blockH = full * 0.135; // "WELCOME / TO THE" is as tall as "GATE"
  const gateW = (GATE.width * blockH) / 100;
  const welcomeCap = blockH * 0.58;
  const welcomeW = (WELCOME.width * welcomeCap) / 100;
  const toTheCap = (welcomeW / TO_THE.width) * 100; // set to the same width as WELCOME
  const toTheTop = blockH - toTheCap;
  const gapB = full * 0.03;
  const welcomeX = (width - (welcomeW + gapB + markW + gapB + gateW)) / 2;
  const markB = welcomeX + welcomeW + gapB;
  const gateX = markB + markW + gapB;

  const midY = height * 0.46;

  // ---------- Motion ----------
  const markX = track(clock, [[950, 1500, centre, markA, inOut], [2550, 3150, markA, markB, inOut]]);
  const markScale = track(clock, [[400, 850, 0, 1, pop]]);
  const colour = track(clock, [[2900, 3250, 0, 1, out]]);
  const nameShow = track(clock, [[2980, 3000, 1, 0, Easing.linear]]);
  // Every letter starts hidden behind the mark. The last one leads on the way out, the first one on the way back,
  // so the letters spread apart instead of piling up
  const letterMove = (l, i) => {
    const go = 1020 + (BRAND.letters.length - 1 - i) * 36;
    const back = 2300 + i * 30;
    const hidden = -(((l.x + l.w) * brandCap) / 100 + gapA + markW / 2);
    return [{ translateX: track(clock, [[go, go + 480, hidden, 0, out], [back, back + 340, 0, hidden, Easing.in(Easing.quad)]]) }];
  };
  const rise = (start, distance) => track(clock, [[start, start + 450, distance, 0, out]]);
  const appear = (start) => track(clock, [[start, start + 300, 0, 1, out]]);

  return (
    <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: C.bg, opacity: fade }]}>
      <Pressable style={{ flex: 1 }} onPress={() => ready && leave()} accessible accessibilityLabel="TicketLedger. Welcome to the gate." accessibilityHint="Opens the app">
        <Animated.View style={[st.abs, { left: 0, right: 0, top: 0, height: height * 0.66, opacity: photo }]}>
          <Image
            source={require('../../assets/splash-stadium.jpg')}
            style={st.photo}
            resizeMode="cover"
            fadeDuration={0}
            onLoad={() => Animated.timing(photo, { toValue: 1, duration: 500, useNativeDriver: true }).start()}
          />
          <LinearGradient colors={[CLEAR, CLEAR, C.bg]} locations={[0, 0.45, 1]} style={StyleSheet.absoluteFill} />
          <LinearGradient colors={[CLEAR, CLEAR, C.bg]} locations={[0, 0.4, 0.85]} start={{ x: 1, y: 0.1 }} end={{ x: 0, y: 0.9 }} style={StyleSheet.absoluteFill} />
        </Animated.View>

        {/* TicketLedger: the window starts at the middle of the mark and moves with it */}
        <Animated.View style={[st.abs, st.window, { left: markW / 2, top: midY - markH, width, height: markH * 2, opacity: nameShow, transform: [{ translateX: markX }] }]}>
          <View style={[st.abs, { left: markW / 2 + gapA, top: markH - brandCap / 2 }]}>
            <Word word={BRAND} cap={brandCap} move={letterMove} />
          </View>
        </Animated.View>

        {/* WELCOME / TO THE rise inside their own windows, GATE comes in from the right */}
        <View style={[st.abs, st.window, { left: welcomeX, top: midY - blockH / 2, width: welcomeW + 2, height: welcomeCap + 1 }]}>
          <Animated.View style={{ transform: [{ translateY: rise(2950, welcomeCap + 4) }] }}><Word word={WELCOME} cap={welcomeCap} /></Animated.View>
        </View>
        <View style={[st.abs, st.window, { left: welcomeX, top: midY - blockH / 2 + toTheTop - 1, width: welcomeW + 2, height: toTheCap + 3 }]}>
          <Animated.View style={{ top: 1, transform: [{ translateY: rise(3070, toTheCap + 6) }] }}><Word word={TO_THE} cap={toTheCap} /></Animated.View>
        </View>
        <Animated.View style={[st.abs, { left: gateX, top: midY - blockH / 2, transform: [{ translateX: track(clock, [[2850, 3400, width - gateX + 10, 0, out]]) }] }]}>
          <Word word={GATE} cap={blockH} />
        </Animated.View>

        {/* The mark: white first, its own colours at the end */}
        <Animated.View style={[st.abs, { left: 0, top: midY - markH / 2, width: markW, height: markH, transform: [{ translateX: markX }, { scale: markScale }] }]}>
          <Mark size={markW} mono />
          <Animated.View style={[st.abs, { left: 0, top: 0, opacity: colour }]}><Mark size={markW} /></Animated.View>
        </Animated.View>

        <View style={[st.foot, { bottom: insets.bottom + 44 }]}>
          <Animated.Text allowFontScaling={false} style={[st.small, { opacity: appear(1350), transform: [{ translateY: rise(1350, 26) }] }]}>Built for</Animated.Text>
          <Animated.Text allowFontScaling={false} style={[st.staff, { opacity: appear(1450), transform: [{ translateY: rise(1450, 32) }] }]}>
            Gate Staff<Text style={{ color: C.green }}>.</Text>
          </Animated.Text>
        </View>

        {finished && !ready ? <ActivityIndicator color={C.green} style={[st.wait, { top: midY + blockH + 40 }]} /> : null}
      </Pressable>
    </Animated.View>
  );
}

const st = StyleSheet.create({
  abs: { position: 'absolute' },
  window: { overflow: 'hidden' },
  photo: { width: '100%', height: '100%', opacity: 0.42 },
  foot: { position: 'absolute', left: 0, right: 0, alignItems: 'center', gap: 4 },
  small: { color: C.sub, fontSize: 13 },
  staff: { color: C.text, fontSize: 20, fontWeight: '800', letterSpacing: -0.3 },
  wait: { position: 'absolute', left: 0, right: 0 },
});
