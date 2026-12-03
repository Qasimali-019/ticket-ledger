import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Armchair, BadgeCheck, CalendarCheck, CreditCard, Flag, Music2, QrCode, Repeat2, Rocket, ScanLine as ScanIcon, ShieldCheck, Sparkles, Ticket as TicketIcon, Trophy, ArrowRight, ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, MapPin, RotateCcw, ScanLine } from 'lucide-react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useAuth } from '../context/AuthContext';
import api from '../utils/api';
import { getEventVisual } from '../utils/eventMedia';
import { formatEventDate, formatEventTime } from '../utils/eventTime';
import HomeHeader from '../components/home/HomeHeader';
import markUrl from '../assets/ticketledger-mark.svg';
import BrandLogo from '../components/brand/BrandLogo';
import SiteFooter, { CROWD, organizerAction } from '../components/home/SiteFooter';
import { CATEGORIES, categoryName } from '../components/home/homeData';
import '../components/home/home.css';
import '../components/homeTicket/homeTicket.css';

gsap.registerPlugin(ScrollTrigger);

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const hideBroken = (e) => e.currentTarget.classList.add('is-broken');
const pad = (n) => String(n).padStart(2, '0');

// Cities on the bento map (rough positions inside Pakistan's outline box: x = west→east, y = north→south)
const CITY_PINS = {
  Islamabad: [0.66, 0.28], Rawalpindi: [0.67, 0.3], Peshawar: [0.56, 0.27], Lahore: [0.8, 0.44], Faisalabad: [0.72, 0.47],
  Multan: [0.64, 0.56], Quetta: [0.33, 0.58], Karachi: [0.36, 0.9], Hyderabad: [0.42, 0.86], Sialkot: [0.8, 0.38],
};

const LINES_LEFT = ['Made for the nights', 'you’ll talk about.'];
const LINES_RIGHT = ['Seats you can trust.', 'Tickets you own.'];
// Left of the ticket while the hero scrolls away and the statement lines come in
const LEAD_IN = ['Floodlit finals.', 'Qawwali till late.', 'Encores that shake the stands.'];
// Beside the ball of tickets, one line per stretch of scroll, until the vortex takes over
const BALL_LINES = ['Every seat, one record.', 'Every scan, checked.', 'Every resale, capped.', 'Every ticket, real.'];
const TUNNEL_WORDS = ['FIND', 'BOOK', 'OWN'];
const FRAMES = 9; // nested frames of the closing tunnel
// The first screen: a big statement with ticket stubs scattered across it (each one a way into the app)
const SPLASH_WORDS = ['Matches.', 'Music.', 'Melas.', 'Moments.'];
const SPLASH_STUBS = [
  { title: 'Cricket & PSL', sub: 'Finals, derbies, internationals', to: '/events?type=CRICKET_MATCH', icon: Trophy, tone: 'light', x: 6, y: 20, r: -6 },
  { title: 'Live concerts', sub: 'Stadium tours to studio nights', to: '/events?type=MUSIC_CONCERT', icon: Music2, tone: 'green', x: 50, y: 13, r: 4 },
  { title: 'Seats in 3D', sub: 'See your view before you book', to: '/events', icon: Armchair, tone: 'green', x: 14, y: 46, r: 3 },
  { title: 'Rotating QR', sub: 'A ticket that can’t be copied', to: '/wallet', icon: QrCode, tone: 'light', x: 56, y: 42, r: -4 },
  { title: 'Qawwali & festivals', sub: 'Sufi nights, melas, culture', to: '/events?type=QAWWALI', icon: Sparkles, tone: 'light', x: 9, y: 70, r: -3 },
  { title: 'Fair resale', sub: 'Capped prices, safe transfers', to: '/resale', icon: Repeat2, tone: 'green', x: 46, y: 72, r: -5 },
];
const SPLASH_ICONS = [
  { icon: TicketIcon, x: 3, y: 16, c: 'green', r: -10 }, { icon: ScanIcon, x: 84, y: 12, c: 'blue', r: 8 }, { icon: ShieldCheck, x: 80, y: 32, c: 'violet', r: 10 },
  { icon: CalendarCheck, x: 1, y: 44, c: 'blue', r: -6 }, { icon: CreditCard, x: 76, y: 64, c: 'green', r: -8 }, { icon: Music2, x: 30, y: 88, c: 'violet', r: 6 },
];
const ENV_STEPS = [
  { when: 'Day 1', title: 'Find your night', sub: 'Matches, music, festivals', note: 'Filters by city & date', icon: Flag, color: '#60a5fa' },
  { when: 'Minute 2', title: 'Pick your seat', sub: 'See your view in 3D', note: 'Held for 10 minutes', icon: TicketIcon, color: '#22e06b' },
  { when: 'Minute 5', title: 'Pay & get your QR', sub: 'Card, in one step', note: 'Ticket on the ledger', icon: CreditCard, color: '#2dd4bf' },
  { when: 'Show day', title: 'Scan in at the gate', sub: 'Online or offline', note: 'Resell fairly if plans change', icon: CalendarCheck, color: '#8b5cf6' },
];

/** Days / hours / minutes / seconds to a date, ticking every second. */
function useCountdown(date) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!date || reducedMotion()) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [date]);
  const left = Math.max(0, (date ? new Date(date).getTime() : 0) - now);
  return { d: Math.floor(left / 86400000), h: Math.floor(left / 3600000) % 24, m: Math.floor(left / 60000) % 60, s: Math.floor(left / 1000) % 60 };
}

/** One flip-clock digit pair: the card flips when the value changes. */
const Flip = ({ value, label }) => (
  <span className="tl-ht-flip">
    <span className="tl-ht-flip-card" key={value}>{pad(value)}</span>
    <small>{label}</small>
  </span>
);

/** The flip clock to the next event: ticks on its own, so the rest of the page never re-renders for it. */
function Countdown({ date }) {
  const cd = useCountdown(date);
  return (
    <span className="tl-ht-flips" role="timer" aria-label={date ? `${cd.d} days, ${cd.h} hours to the next event` : 'No upcoming event yet'}>
      <Flip value={cd.d} label="Days" /><Flip value={cd.h} label="Hours" /><Flip value={cd.m} label="Min" /><Flip value={cd.s} label="Sec" />
    </span>
  );
}

/** "Since 2025" in glowing pixels, drawn once. */
function SinceMosaic() {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const g = c.getContext('2d'), W = c.width, H = c.height;
    const off = document.createElement('canvas'); off.width = 64; off.height = 24;
    const o = off.getContext('2d'); o.fillStyle = '#fff'; o.font = '800 20px Plus Jakarta Sans, system-ui, sans-serif'; o.textAlign = 'center'; o.textBaseline = 'middle'; o.fillText('2025', 32, 13);
    const data = o.getImageData(0, 0, 64, 24).data, cell = W / 64;
    const greens = ['#22e06b', '#4ade80', '#bbf7d0', '#14b8a6', '#86efac'];
    for (let y = 0; y < 24; y++) for (let x = 0; x < 64; x++) {
      const on = data[(y * 64 + x) * 4 + 3] > 90;
      g.fillStyle = on ? greens[(x * 7 + y * 3) % greens.length] : `rgba(244,244,241,${0.03 + ((x * 13 + y * 7) % 5) * 0.012})`;
      g.fillRect(x * cell + 0.6, y * cell + 0.6, cell - 1.2, cell - 1.2);
    }
    void H;
  }, []);
  return <canvas ref={ref} width={384} height={144} className="tl-ht-mosaic" aria-hidden="true" />;
}

/** Category photo that turns over on click to show what's on. */
function FlipPhoto({ cat, count, index }) {
  const [back, setBack] = useState(false);
  return (
    <div className={`tl-ht-polaroid${back ? ' is-back' : ''}`} style={{ '--i': index }}>
      <button type="button" className="tl-ht-polaroid-inner" onClick={() => setBack((b) => !b)} aria-pressed={back} aria-label={`${cat.name}: turn over`}>
        <span className="tl-ht-polaroid-front">
          <span className="tl-ht-polaroid-img"><img src={cat.image} alt="" loading="lazy" decoding="async" onError={hideBroken} /></span>
          <b>{cat.name}</b>
          <small><RotateCcw className="w-3 h-3" aria-hidden="true" /> Turn over</small>
        </span>
        <span className="tl-ht-polaroid-back">
          <b>{cat.name}</b>
          <span>{count ? `${count} upcoming` : 'New dates soon'}</span>
          <small>Tap again to turn back</small>
        </span>
      </button>
      <Link to={`/events?type=${cat.type}`} className="tl-ht-polaroid-link" tabIndex={back ? 0 : -1} aria-hidden={back ? undefined : 'true'}>See events <ArrowUpRight className="w-3 h-3" aria-hidden="true" /></Link>
    </div>
  );
}

export default function HomeTicket() {
  const { user, isAuthenticated } = useAuth();
  const rootRef = useRef(null);
  const pageRef = useRef(null);
  const canvasRef = useRef(null);
  const coreRef = useRef(null);
  const galleryTrackRef = useRef(null);
  const worldRef = useRef(null);
  const [events, setEvents] = useState([]);
  const [status, setStatus] = useState('loading');
  const [slide, setSlide] = useState(0);
  const slideRef = useRef(0);
  const footRef = useRef(null);
  const footSpacerRef = useRef(null);

  // Footer reveal: the footer waits fixed behind the page; a spacer as tall as the footer ends the page, so
  // the finale scrolls up and uncovers it (the header switches to its footer tone there). A footer taller
  // than the window stays in the normal flow instead.
  useEffect(() => {
    const foot = footRef.current, spacer = footSpacerRef.current, root = rootRef.current;
    if (!foot || !spacer || !root) return undefined;
    const header = root.querySelector('[data-home-header]');
    // Always revealed (the footer never slides); a footer taller than the window scrolls inside itself
    const fit = () => {
      const h = Math.min(foot.firstElementChild?.offsetHeight || 0, window.innerHeight);
      root.classList.add('tl-ht--reveal');
      spacer.style.height = `${h}px`;
    };
    fit();
    const ro = new ResizeObserver(fit); ro.observe(foot.firstElementChild || foot);
    window.addEventListener('resize', fit);
    const io = new IntersectionObserver(([e]) => {
      foot.classList.toggle('is-on', e.isIntersecting);
      if (header) header.dataset.atFooter = String(e.isIntersecting);
    }, { rootMargin: '0px 0px 0px 0px' });
    io.observe(spacer);
    return () => { ro.disconnect(); io.disconnect(); window.removeEventListener('resize', fit); if (header) delete header.dataset.atFooter; };
  }, []);

  useEffect(() => {
    let alive = true;
    api.get('/events')
      .then((res) => { if (alive) { setEvents(res.data?.data?.events || []); setStatus('ready'); } })
      .catch(() => alive && setStatus('error'));
    return () => { alive = false; };
  }, []);

  const upcoming = useMemo(() => {
    const now = Date.now();
    return events.filter((e) => new Date(e.date).getTime() >= now)
      .sort((a, b) => Number(Boolean(b.featured)) - Number(Boolean(a.featured)) || new Date(a.date) - new Date(b.date));
  }, [events]);
  const next = upcoming[0] || null;
  // The event on the back of the hero ticket: a cultural festival if one is coming up
  const backEvent = useMemo(() => {
    const cultural = ['MUSIC_FESTIVAL', 'QAWWALI', 'THEATRE', 'MUSIC_CONCERT', 'GENERAL_ADMISSION'];
    const e = upcoming.find((x) => cultural.includes(x.type)) || upcoming[0];
    if (!e) return { tag: 'Cultural fest', name: 'Cultural Festival', meta: 'Live across Pakistan', image: '/hero/festival.jpg' };
    return { tag: categoryName(e.type, e.categoryLabel), name: e.name, meta: [formatEventDate(e.date, { weekday: 'short', day: 'numeric', month: 'short' }), e.city].filter(Boolean).join(' · '), image: getEventVisual(e, 0).imageUrl };
  }, [upcoming]);
  const [worldReady, setWorldReady] = useState(false);
  useEffect(() => { if (worldReady) { worldRef.current?.setBackEvent?.(backEvent); worldRef.current?.setPhoneEvent?.({ name: backEvent.name, meta: backEvent.meta }); } }, [worldReady, backEvent]);
  const phoneRef = useRef(null);
  const counts = useMemo(() => upcoming.reduce((acc, e) => ({ ...acc, [e.type]: (acc[e.type] || 0) + 1 }), {}), [upcoming]);
  const cities = useMemo(() => {
    const m = new Map();
    upcoming.forEach((e) => e.city && m.set(e.city, (m.get(e.city) || 0) + 1));
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [upcoming]);
  // Gallery: the next events, or the categories while there are few
  const slides = useMemo(() => {
    const evs = upcoming.slice(0, 8).map((e, i) => ({ key: e.id, to: `/events/${e.id}`, image: getEventVisual(e, i).imageUrl, title: e.name, sub: `${formatEventDate(e.date, { day: 'numeric', month: 'short' })} · ${e.city || categoryName(e.type, e.categoryLabel)}` }));
    if (evs.length >= 5) return evs;
    return [...evs, ...CATEGORIES.slice(0, 6 - evs.length).map((c) => ({ key: c.type, to: `/events?type=${c.type}`, image: c.image, title: c.name, sub: 'Browse events' }))];
  }, [upcoming]);

  // ---------- 3D world + scroll scenes ----------
  useLayoutEffect(() => {
    const root = rootRef.current, host = canvasRef.current;
    if (!root || !host) return undefined;
    const reduce = reducedMotion();
    let world = null, disposed = false;
    import('../components/homeTicket/ticketWorld').then(({ createTicketWorld }) => {
      if (disposed) return;
      try {
        world = createTicketWorld(host, { reduce, getCoreRect: () => coreRef.current?.getBoundingClientRect(), getPhoneRect: () => phoneRef.current?.getBoundingClientRect(), onTear: (torn) => root.classList.toggle('is-torn', torn) });
        worldRef.current = world;
        setWorldReady(true);
      } catch (e) {
        console.error('[HomeTicket] 3D view unavailable', e);
        root.classList.add('tl-ht--no3d');
      }
    });
    if (reduce) {
      root.style.setProperty('--ht-intro', 1);
      return () => { disposed = true; world?.dispose(); };
    }
    root.classList.add('tl-ht--motion');
    // Progress goes on the section itself (not the page root), so each scroll tick restyles only that section
    const set = (name, cssVar) => (self) => { worldRef.current?.setProgress(name, self.progress); if (cssVar) self.trigger.style.setProperty(cssVar, self.progress.toFixed(4)); };
    const ctx = gsap.context(() => {
      // onToggle too: a fast jump past a section still leaves it at exactly 0 or 1
      const pin = (trigger, name, cssVar) => ScrollTrigger.create({ trigger, start: 'top top', end: 'bottom bottom', onUpdate: set(name, cssVar), onRefresh: set(name, cssVar), onToggle: set(name, cssVar) });
      const view = (trigger, name, cssVar) => ScrollTrigger.create({ trigger, start: 'top bottom', end: 'bottom top', onUpdate: set(name, cssVar), onRefresh: set(name, cssVar) });
      pin('.tl-ht-intro', 'intro', '--ht-intro');
      // The statement section on its way up (before it pins): reveals the lead-in lines beside the ticket
      ScrollTrigger.create({ trigger: '.tl-ht-lines', start: 'top bottom', end: 'top top', onUpdate: (self) => self.trigger.style.setProperty('--ht-linesin', self.progress.toFixed(4)), onRefresh: (self) => self.trigger.style.setProperty('--ht-linesin', self.progress.toFixed(4)) });
      pin('.tl-ht-lines', 'lines', '--ht-lines');
      view('.tl-ht-bento', 'bento');
      pin('.tl-ht-shatter', 'shatter', '--ht-shatter');
      pin('.tl-ht-vortex', 'vortex', '--ht-vortex');
      ScrollTrigger.create({
        trigger: '.tl-ht-gallery', start: 'top top', end: 'bottom bottom',
        onUpdate: (self) => {
          worldRef.current?.setProgress('gallery', self.progress);
          const track = galleryTrackRef.current;
          if (track) {
            const max = Math.max(0, track.scrollWidth - track.parentElement.clientWidth);
            track.style.transform = `translate3d(${-self.progress * max}px,0,0)`;
          }
          const idx = Math.round(self.progress * Math.max(0, (track?.children.length || 1) - 1));
          if (idx !== slideRef.current) { slideRef.current = idx; setSlide(idx); } // re-render only when the slide changes
        },
      });
      pin('.tl-ht-floor', 'floor', '--ht-floor');
      pin('.tl-ht-finale', 'tunnel', '--ht-tunnel');
      // The finale is opaque (it hides the footer waiting underneath), so the 3D layer goes on top of it
      view('.tl-ht-wallet', 'wallet');
      gsap.utils.toArray('.tl-ht-bento .tl-ht-tile').forEach((el, i) => {
        gsap.from(el, { y: 50, opacity: 0, duration: 0.9, ease: 'power3.out', delay: (i % 4) * 0.06, scrollTrigger: { trigger: el, start: 'top 90%' } });
      });
    }, root);
    return () => { disposed = true; ctx.revert(); world?.dispose(); worldRef.current = null; root.classList.remove('tl-ht--motion'); };
  }, []);

  // Cards and the gallery change size when events load
  useEffect(() => { if (status !== 'loading') requestAnimationFrame(() => ScrollTrigger.refresh()); }, [status, slides.length]);

  // Previous / next in the gallery: scroll the page to that slide's point in the pinned scene
  const goSlide = (i) => {
    const sec = document.querySelector('.tl-ht-gallery');
    if (!sec) return;
    const n = Math.max(1, slides.length - 1), clampI = Math.max(0, Math.min(slides.length - 1, i));
    const top = sec.getBoundingClientRect().top + window.scrollY + (clampI / n) * (sec.offsetHeight - window.innerHeight);
    if (window.__lenis) window.__lenis.scrollTo(top, { duration: 1.1 }); else window.scrollTo({ top, behavior: 'smooth' });
  };
  const skipTo = (sel) => {
    const el = document.querySelector(sel); if (!el) return;
    if (window.__lenis) window.__lenis.scrollTo(el, { duration: 1.4 }); else el.scrollIntoView({ behavior: 'smooth' });
  };
  const scrollToCategories = useCallback(() => skipTo('#tl-ht-bento'), []);
  const organizer = organizerAction(user, isAuthenticated);
  const posters = upcoming.slice(0, 3);

  return (
    <div ref={rootRef} className="tl-home tl-ht">
      <HomeHeader pageRef={pageRef} onCategories={scrollToCategories} />
      <div ref={canvasRef} className="tl-ht-canvas" aria-hidden="true" />

      <div ref={pageRef} className="tl-ht-page">
        {/* ---------- Intro: the ticket tears, the hero appears ---------- */}
        <section className="tl-ht-intro" aria-labelledby="tl-ht-title">
          <div className="tl-ht-stage tl-ht-intro-stage">
            <div className="tl-ht-crowd" aria-hidden="true">
              <svg viewBox="0 0 1440 120" preserveAspectRatio="xMidYMax slice"><path d={CROWD} /></svg>
              {Array.from({ length: 14 }, (_, i) => <i key={i} style={{ left: `${4 + i * 6.8 + ((i * 37) % 5)}%`, bottom: `${18 + ((i * 53) % 30)}%`, animationDelay: `${(i * 0.37) % 2.4}s` }} />)}
            </div>
            <div className="tl-ht-splash">
              <h2 className="tl-ht-splash-words" aria-label={SPLASH_WORDS.join(' ')}>{SPLASH_WORDS.map((w) => <span key={w} aria-hidden="true">{w}</span>)}</h2>
              {SPLASH_STUBS.map((st, i) => (
                <Link key={st.title} to={st.to} className={`tl-ht-stub is-${st.tone}`} style={{ left: `${st.x}%`, top: `${st.y}%`, '--r': `${st.r}deg`, '--d': `${i * -1.1}s`, '--dx': `${42 - st.x}vw`, '--dy': `${50 - st.y}vh` }}>
                  <span className="tl-ht-stub-ico"><st.icon className="w-4 h-4" aria-hidden="true" /></span>
                  <span className="tl-ht-stub-txt"><b>{st.title}</b><small>{st.sub}</small></span>
                  <ArrowUpRight className="w-4 h-4 tl-ht-stub-go" aria-hidden="true" />
                </Link>
              ))}
              {SPLASH_ICONS.map((ic, i) => (
                <span key={i} className={`tl-ht-gem is-${ic.c}`} style={{ left: `${ic.x}%`, top: `${ic.y}%`, '--r': `${ic.r}deg`, '--d': `${i * -0.9}s`, '--dx': `${48 - ic.x}vw`, '--dy': `${52 - ic.y}vh` }} aria-hidden="true"><ic.icon className="w-6 h-6" /></span>
              ))}
              <p className="tl-ht-splash-hint" aria-hidden="true">Scroll</p>
            </div>
            <p className="tl-ht-intro-tag" aria-hidden="true">{'// Tear it. It’s yours.'}</p>
            <p className="tl-ht-tear-cap" aria-hidden="true">
              <span className="tl-ht-tear-cap-a">Every ticket starts <em>whole.</em></span>
              <span className="tl-ht-tear-cap-b">One tear. One QR. <em>Yours alone.</em></span>
            </p>
            <p className="tl-ht-light-hint" aria-hidden="true">Move your mouse to aim the floodlight</p>
            <div className="tl-ht-hero">
              <div className="tl-ht-hero-copy">
                <span className="tl-ht-line" aria-hidden="true" />
                <h1 id="tl-ht-title" className="tl-ht-h1"><span>Find it.</span><span>Book it.</span><em>Own it.</em></h1>
                <p className="tl-ht-lead">Matches, concerts and festivals across Pakistan. Pick your seat in 3D and carry a ticket that can’t be copied.</p>
                <Link to="/events" className="tl-ht-btn">Explore events <ArrowRight className="w-4 h-4" aria-hidden="true" /></Link>
              </div>
            </div>
          </div>
        </section>

        {/* ---------- Statement lines around the spinning ticket ---------- */}
        <section className="tl-ht-lines" aria-label={`${LINES_LEFT.join(' ')} ${LINES_RIGHT.join(' ')}`}>
          <div className="tl-ht-stage tl-ht-lines-stage" aria-hidden="true">
            <div className="tl-ht-leadin">
              <p className="tl-ht-leadin-kicker">{'// Keep scrolling'}</p>
              {LEAD_IN.map((l, i) => <span key={l} className="tl-ht-leadin-line"><span style={{ '--d': 0.15 + i * 0.18 }}>{l}</span></span>)}
            </div>
            <p className="tl-ht-side tl-ht-side--l">{LINES_LEFT.map((l, i) => <span key={l} className="tl-ht-mask"><span style={{ '--d': i * 0.18 }}>{l}</span></span>)}</p>
            <p className="tl-ht-side tl-ht-side--r">{LINES_RIGHT.map((l, i) => <span key={l} className="tl-ht-mask"><span style={{ '--d': 0.36 + i * 0.18 }}>{l}</span></span>)}</p>
          </div>
        </section>

        {/* ---------- Bento ---------- */}
        <section id="tl-ht-bento" className="tl-ht-bento" aria-labelledby="tl-ht-bento-title">
          <h2 id="tl-ht-bento-title" className="tl-ht-h2">Everything <em>comes together.</em></h2>
          <div className="tl-ht-grid">
            <Link to="/events" className="tl-ht-tile tl-ht-t-posters">
              <span className="tl-ht-stack" aria-hidden="true">
                {(posters.length ? posters : CATEGORIES.slice(0, 3)).map((e, i) => (
                  <span key={e.id || e.type} className="tl-ht-stack-card" style={{ '--i': i }}><img src={e.id ? getEventVisual(e, i).imageUrl : e.image} alt="" loading="lazy" decoding="async" onError={hideBroken} /></span>
                ))}
              </span>
              <span className="tl-ht-tile-title">This season</span>
            </Link>
            <div className="tl-ht-tile tl-ht-t-photos">
              <p className="tl-ht-tile-hint">Tap a photo</p>
              <div className="tl-ht-polaroids">{CATEGORIES.slice(0, 3).map((c, i) => <FlipPhoto key={c.type} cat={c} count={counts[c.type]} index={i} />)}</div>
            </div>
            <div className="tl-ht-tile tl-ht-t-stats">
              <span className="tl-ht-avatar" aria-hidden="true"><BrandLogo variant="mark" /></span>
              <b>@ticketledger</b>
              <small>Live events, every week.</small>
              <span className="tl-ht-statrow">
                <span><b>{status === 'ready' ? upcoming.length : '–'}</b>events</span>
                <span><b>{status === 'ready' ? cities.length : '–'}</b>cities</span>
                <span><b>{CATEGORIES.length}+</b>kinds</span>
              </span>
            </div>
            <div className="tl-ht-tile tl-ht-t-venue">
              <b className="tl-ht-venue-name">{next?.venue || 'Your city'}</b>
              <span>{next ? `${next.city || ''}${next.time ? ` · ${formatEventTime(next.time)}` : ''}` : 'Events across Pakistan'}</span>
              {next ? <Link to={`/events/${next.id}`} className="tl-ht-ulink">Plan your night</Link> : <Link to="/events" className="tl-ht-ulink">Find events</Link>}
            </div>
            <div className="tl-ht-tile tl-ht-t-count">
              <Countdown date={next?.date} />
              <small>{next ? 'Until the next event.' : 'New dates soon.'}</small>
              <Link to={next ? `/events/${next.id}` : '/events'} className="tl-ht-ulink">Save the date</Link>
            </div>
            <div className="tl-ht-tile tl-ht-t-core">
              <svg className="tl-ht-arc" viewBox="0 0 400 220" aria-hidden="true">
                <defs><path id="tl-ht-arcpath" d="M 30 210 A 170 170 0 0 1 370 210" /></defs>
                <path d="M 30 210 A 170 170 0 0 1 370 210" className="tl-ht-arc-line" />
                <text><textPath href="#tl-ht-arcpath" startOffset="50%" textAnchor="middle">FIND · BOOK · OWN · TICKETLEDGER</textPath></text>
              </svg>
              <span ref={coreRef} className="tl-ht-core-slot" aria-hidden="true" />
            </div>
            <div className="tl-ht-tile tl-ht-t-since">
              <small>Since</small>
              <SinceMosaic />
            </div>
            <div className="tl-ht-tile tl-ht-t-scanner">
              <span className="tl-ht-device" aria-hidden="true">
                <span className="tl-ht-device-screen"><ScanLine className="w-6 h-6" /><b>VALID</b><small>Gate 3 · 18:42</small></span>
                <span className="tl-ht-device-pad"><i /><i /></span>
              </span>
              <small>Gate scanning</small>
              <b className="tl-ht-tile-name">In within a second</b>
            </div>
            <Link to={next ? `/events/${next.id}` : '/events'} className="tl-ht-tile tl-ht-t-tickets">
              <span className="tl-ht-admit" aria-hidden="true">
                {[2, 1, 0].map((k) => (
                  <span key={k} className="tl-ht-admit-card" style={{ '--k': k }}>
                    <small>TicketLedger presents</small>
                    <b>{next?.name || 'Your next night out'}</b>
                    <small>{next ? formatEventDate(next.date, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Coming soon'}</small>
                    <span className="tl-ht-admit-stub">ADMIT ONE</span>
                  </span>
                ))}
              </span>
              <span className="tl-ht-tile-foot"><span>Your next ticket</span><span>All events</span></span>
            </Link>
            <div className="tl-ht-tile tl-ht-t-map">
              <span className="tl-ht-map" aria-hidden="true">
                {Object.entries(CITY_PINS).map(([city, [x, y]]) => {
                  const n = cities.find(([c]) => c.toLowerCase() === city.toLowerCase())?.[1] || 0;
                  return <span key={city} className={`tl-ht-pin${n ? ' is-live' : ''}`} style={{ left: `${x * 100}%`, top: `${y * 100}%` }}><i />{n ? <em>{city}</em> : null}</span>;
                })}
              </span>
              <span className="tl-ht-map-card"><b>{cities[0]?.[0] || 'Pakistan'}</b><small>{cities[0] ? `${cities[0][1]} event${cities[0][1] === 1 ? '' : 's'} here` : 'Events across the country'}</small></span>
            </div>
          </div>
        </section>

        {/* ---------- The ticket breaks apart and becomes a ball of tickets ---------- */}
        <section className="tl-ht-shatter" aria-label="Thousands of tickets. Zero fakes.">
          <div className="tl-ht-stage tl-ht-shatter-stage" aria-hidden="true">
            <p className="tl-ht-rip-kicker">Every ticket on the ledger</p>
            <p className="tl-ht-rip-text">Thousands of tickets. <em>Zero fakes.</em></p>
            <p className="tl-ht-ball-lines">{BALL_LINES.map((l, i) => <span key={l} className="tl-ht-ball-line"><span style={{ '--d': 0.4 + i * 0.13 }}>{l}</span></span>)}</p>
          </div>
        </section>

        {/* ---------- Vortex of tickets ---------- */}
        <section className="tl-ht-vortex" aria-label="Follow the tickets">
          <div className="tl-ht-stage tl-ht-vortex-stage">
            <p className="tl-ht-vortex-text" aria-hidden="true">Follow the <em>tickets.</em></p>
            <button type="button" className="tl-ht-skip" onClick={() => skipTo('.tl-ht-gallery')}>Straight to the events</button>
          </div>
        </section>

        {/* ---------- Gallery over the ticket wall ---------- */}
        <section className="tl-ht-gallery" style={{ '--n': slides.length }} aria-labelledby="tl-ht-gallery-title">
          <div className="tl-ht-stage tl-ht-gallery-stage">
            <span className="tl-ht-corner tl-ht-corner--tl" aria-hidden="true" /><span className="tl-ht-corner tl-ht-corner--tr" aria-hidden="true" />
            <span className="tl-ht-corner tl-ht-corner--bl" aria-hidden="true" /><span className="tl-ht-corner tl-ht-corner--br" aria-hidden="true" />
            <div className="tl-ht-gallery-head">
              <h2 id="tl-ht-gallery-title" className="tl-ht-h2">Don’t miss<br /><em>the next one.</em></h2>
              <div className="tl-ht-gallery-nav">
                <span className="tl-ht-count">{pad(slide + 1)} / {pad(slides.length)}</span>
                <button type="button" onClick={() => goSlide(slide - 1)} disabled={slide === 0}><ChevronLeft className="w-4 h-4" aria-hidden="true" /> Previous</button>
                <button type="button" onClick={() => goSlide(slide + 1)} disabled={slide >= slides.length - 1}>Next <ChevronRight className="w-4 h-4" aria-hidden="true" /></button>
              </div>
            </div>
            <div className="tl-ht-gallery-window">
              <div ref={galleryTrackRef} className="tl-ht-gallery-track">
                {slides.map((s, i) => (
                  <Link key={s.key} to={s.to} className={`tl-ht-photo${i === slide ? ' is-active' : ''}`} style={{ '--r': `${((i * 37) % 7) - 3}deg` }}>
                    <span className="tl-ht-photo-img"><img src={s.image} alt="" loading="lazy" decoding="async" onError={hideBroken} /></span>
                    <b>{s.title}</b>
                    <small><CalendarDays className="w-3.5 h-3.5" aria-hidden="true" /> {s.sub}</small>
                  </Link>
                ))}
              </div>
            </div>
            <p className="tl-ht-gallery-foot"><b>Scroll through the season</b> · The matches. The music. The nights that stay.</p>
          </div>
        </section>

        {/* ---------- Floor of tickets ---------- */}
        <section className="tl-ht-floor" aria-labelledby="tl-ht-floor-title">
          <div className="tl-ht-stage tl-ht-floor-stage">
            <h2 id="tl-ht-floor-title" className="tl-ht-h2 tl-ht-floor-title">The best seats <em>are yours.</em></h2>
            <div className="tl-ht-floor-actions">
              <Link to="/events" className="tl-ht-btn">Explore events <ArrowRight className="w-4 h-4" aria-hidden="true" /></Link>
              <Link to={organizer.primary.to} className="tl-ht-ulink">{organizer.primary.label}</Link>
            </div>
          <p className="tl-ht-yourseat" aria-hidden="true"><Armchair className="w-4 h-4" /> Row C · Seat 12 — <b>yours</b></p>
          </div>
        </section>

        {/* ---------- Wallet: a 3D phone with a live ticket ---------- */}
        <section className="tl-ht-wallet" aria-labelledby="tl-ht-wallet-title">
          <div className="tl-ht-wallet-copy">
            <span className="tl-ht-line" aria-hidden="true" />
            <p className="tl-ht-eyebrow">Your ticket wallet</p>
            <h2 id="tl-ht-wallet-title" className="tl-ht-h2">A ticket that’s <em>alive</em></h2>
            <p className="tl-ht-lead">Your QR code redraws itself every few seconds, so only the phone it belongs to gets through the gate. Every ticket’s history is on the ledger.</p>
            <ul className="tl-ht-ticks">
              <li><BadgeCheck className="w-5 h-5" aria-hidden="true" /> Rotating code, no screenshots</li>
              <li><BadgeCheck className="w-5 h-5" aria-hidden="true" /> Works offline at the gate</li>
              <li><BadgeCheck className="w-5 h-5" aria-hidden="true" /> Transfer or resell in two taps</li>
            </ul>
            <Link to={isAuthenticated ? '/wallet' : '/login'} className="tl-ht-btn">Open your wallet <ArrowRight className="w-4 h-4" aria-hidden="true" /></Link>
          </div>
          <div className="tl-ht-phone-wrap" aria-hidden="true">
            <span ref={phoneRef} className="tl-ht-phone-slot" />
            <span className="tl-ht-chip tl-ht-chip--1"><ShieldCheck className="w-4 h-4" /> Verified</span>
            <span className="tl-ht-chip tl-ht-chip--2"><BadgeCheck className="w-4 h-4" /> Gate 3 · Valid</span>
            <span className="tl-ht-chip tl-ht-chip--3"><Repeat2 className="w-4 h-4" /> Resale capped</span>
          </div>
        </section>

        {/* ---------- Envelope: hover (or tap) and the steps come out ---------- */}
        <section className="tl-ht-env-sec" aria-labelledby="tl-ht-env-title">
          <span className="tl-ht-line" aria-hidden="true" />
          <h2 id="tl-ht-env-title" className="tl-ht-h2">From click <em>to the gate</em></h2>
          <div className="tl-ht-env-stage">
            <span className="tl-ht-point tl-ht-point--a"><span className="tl-ht-point-ico"><Flag className="w-4 h-4" aria-hidden="true" /></span><span><b>Point A</b><small>You pick an event · today</small></span></span>
            <span className="tl-ht-point tl-ht-point--b"><span className="tl-ht-point-ico is-green"><Rocket className="w-4 h-4" aria-hidden="true" /></span><span><b>Point B</b><small>You’re in · show day</small></span></span>
            <button type="button" className="tl-ht-env" aria-label="Open: how it works, in four steps" onClick={(e) => e.currentTarget.classList.toggle('is-open')}>
              <span className="tl-ht-env-back" />
              <span className="tl-ht-env-cards">
                {ENV_STEPS.map((st, i) => (
                  <span key={st.title} className="tl-ht-env-card" style={{ '--i': i, '--c': st.color }}>
                    <span className="tl-ht-env-card-top"><span className="tl-ht-env-ico"><st.icon className="w-4 h-4" aria-hidden="true" /></span><small>{st.when}</small><em>{i + 1}</em></span>
                    <b>{st.title}</b>
                    <span className="tl-ht-env-sub">{st.sub}</span>
                    <span className="tl-ht-env-bar"><i style={{ width: `${(i + 1) * 25}%` }} /></span>
                    <span className="tl-ht-env-note"><BadgeCheck className="w-3.5 h-3.5" aria-hidden="true" /> {st.note}</span>
                  </span>
                ))}
              </span>
              <span className="tl-ht-env-front" />
              <span className="tl-ht-env-flap" />
              <span className="tl-ht-env-seal"><img src={markUrl} alt="" /></span>
              <span className="tl-ht-env-hint">Hover to open</span>
            </button>
          </div>
        </section>

        <div className="tl-ht-gap" aria-hidden="true" />

        {/* ---------- Finale: the animated tunnel, the ticket above the title ---------- */}
        <section className="tl-ht-finale" aria-labelledby="tl-ht-finale-title">
          <div className="tl-ht-stage tl-ht-finale-stage">
            <div className="tl-ht-frames" aria-hidden="true">
              {Array.from({ length: FRAMES }, (_, i) => (
                <div key={i} className="tl-ht-frame" style={{ '--i': i, '--n': FRAMES }}>
                  <span className="tl-ht-frame-t">TICKETLEDGER · TICKETLEDGER</span>
                  <span className="tl-ht-frame-b">TICKETLEDGER · TICKETLEDGER</span>
                  <span className={`tl-ht-frame-l tl-ht-word--${TUNNEL_WORDS[i % 3].toLowerCase()}`}>{TUNNEL_WORDS[i % 3]}</span>
                  <span className={`tl-ht-frame-r tl-ht-word--${TUNNEL_WORDS[(i + 1) % 3].toLowerCase()}`}>{TUNNEL_WORDS[(i + 1) % 3]}</span>
                </div>
              ))}
            </div>
            <div className="tl-ht-finale-copy">
              <p className="tl-ht-finale-kicker">Pakistan · Since 2025</p>
              <h2 id="tl-ht-finale-title" className="tl-ht-finale-title"><span>See you</span><em>at the gate?</em></h2>
            </div>
          </div>
        </section>

        <div className="tl-ht-gap" aria-hidden="true" />

        {/* The footer is revealed from underneath as the last section scrolls away */}
        <div ref={footSpacerRef} className="tl-ht-foot-spacer" aria-hidden="true" />
      </div>
      <div ref={footRef} className="tl-ht-footwrap" data-lenis-prevent>
        <SiteFooter onCategories={scrollToCategories} />
      </div>
    </div>
  );
}
