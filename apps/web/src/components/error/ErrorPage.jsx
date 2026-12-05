import React, { useId, useLayoutEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, RefreshCw } from 'lucide-react';
import HomeHeader from '../home/HomeHeader';
import { useAuth } from '../../context/AuthContext';
import { useErrorHost } from './errorHost';
import '../home/home.css';
import '../../pages/notfound.css';

// Ticket colours per tone: light edge, body, dark edge
const TONES = {
  green: ['#6ee7a7', '#22c55e', '#15803d'],
  red: ['#fda4af', '#f43f5e', '#be123c'],
  amber: ['#fde68a', '#f59e0b', '#b45309'],
};

/**
 * What each error says and draws. `digits` frame the looped ticket ("4 [0] 4"); without them the ticket
 * stands alone. `glyph` is drawn inside the loop, `strip` is printed on the ticket strip.
 */
const KINDS = {
  404: {
    digits: ['4', '4'], glyph: null, strip: ['TICKET', 'LEDGER'], tone: 'green',
    eyebrow: 'Error 404 · Page not found',
    title: 'This ticket leads nowhere.',
    text: <>The page you’re looking for may have moved<br />or the link may be incorrect.</>,
    foot: 'Your next experience is still out there.',
  },
  403: {
    digits: ['4', '3'], glyph: 'lock', strip: ['NO', ' ENTRY'], tone: 'red',
    eyebrow: 'Error 403 · Access denied',
    title: 'This gate is closed to you.',
    text: 'Your account doesn’t have access to this page.',
    foot: 'Every seat has its gate. This one isn’t yours.',
  },
  500: {
    digits: ['5', '0'], glyph: 'bolt', strip: ['OUT OF', ' ORDER'], tone: 'amber',
    eyebrow: 'Error 500 · Something went wrong',
    title: 'The show hit a technical hitch.',
    text: <>Something broke while loading this page.<br />Try again in a moment.</>,
    foot: 'Our crew is on it.',
  },
  offline: {
    digits: null, glyph: 'signal', strip: ['NO', ' SIGNAL'], tone: 'amber',
    eyebrow: 'You’re offline',
    title: 'Lost the signal.',
    text: <>We can’t reach TicketLedger right now.<br />Check your internet connection, then try again.</>,
    foot: 'Your tickets stay safe in your wallet.',
  },
  review: {
    digits: null, glyph: 'clock', strip: ['IN', ' REVIEW'], tone: 'green',
    eyebrow: 'Awaiting approval',
    title: 'Almost there.',
    text: 'Your organization is waiting for TicketLedger’s approval, so this screen isn’t available yet.',
    foot: 'We’ll email you as soon as it’s approved.',
  },
};

const CREAM = '#f3efe2';
const INK = '#0b2b19';

/** The symbol inside the looped ticket. */
function Glyph({ type, tone }) {
  const [, body] = TONES[tone];
  if (type === 'lock') {
    return (
      <g>
        <path d="M-34 -14v-26a34 34 0 0 1 68 0v26" fill="none" stroke={CREAM} strokeWidth="15" strokeLinecap="round" />
        <rect x="-52" y="-18" width="104" height="84" rx="16" fill={CREAM} />
        <circle cy="16" r="11" fill={INK} />
        <rect x="-4.5" y="18" width="9" height="26" rx="4.5" fill={INK} />
      </g>
    );
  }
  if (type === 'bolt') {
    return <path d="M14 -86 -44 10h38l-14 76 62-104H2Z" fill={CREAM} stroke={INK} strokeOpacity="0.2" strokeWidth="2" strokeLinejoin="round" />;
  }
  if (type === 'signal') {
    return (
      <g fill="none" stroke={CREAM} strokeWidth="13" strokeLinecap="round">
        <path d="M-74 -18a106 106 0 0 1 148 0" opacity="0.45" />
        <path d="M-48 10a68 68 0 0 1 96 0" opacity="0.7" />
        <path d="M-22 38a30 30 0 0 1 44 0" />
        <circle cy="64" r="3" fill={CREAM} />
        <path d="M-70 -70 70 78" stroke={body} strokeWidth="14" />
      </g>
    );
  }
  if (type === 'clock') {
    return (
      <g>
        {Array.from({ length: 12 }, (_, i) => (
          <rect key={i} x="-2" y="-96" width="4" height={i % 3 === 0 ? 18 : 10} rx="2" fill={CREAM} opacity={i % 3 === 0 ? 0.9 : 0.5} transform={`rotate(${i * 30})`} />
        ))}
        <rect x="-4" y="-56" width="8" height="64" rx="4" fill={CREAM} transform="rotate(-50)" />
        <rect x="-3" y="-80" width="6" height="88" rx="3" fill={body} transform="rotate(35)" />
        <circle r="9" fill={CREAM} />
      </g>
    );
  }
  return null;
}

/** "4 [ticket] 4"-style art: the looped green (or red, or amber) ticket, a printed ticket strip and a glow. */
function Art({ kind, label }) {
  const { digits, glyph, strip, tone } = KINDS[kind];
  const [light, body, dark] = TONES[tone];
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const id = (name) => `err-${uid}-${name}`;
  const crossing = !glyph; // the 404 keeps its strip across the zero; the others print it under the symbol
  const loop = digits
    ? { x: 450, y: 205, rx: 112, ry: 150, rot: -8 }
    : { x: 450, y: 190, rx: 140, ry: 140, rot: 0 };
  return (
    <svg className="tl-404-art" viewBox="0 0 900 400" role="img" aria-label={label}>
      <defs>
        <linearGradient id={id('num')} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={CREAM} />
          <stop offset="1" stopColor="#cfc9b8" />
        </linearGradient>
        <linearGradient id={id('tone')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={light} />
          <stop offset="0.55" stopColor={body} />
          <stop offset="1" stopColor={dark} />
        </linearGradient>
        <radialGradient id={id('glow')} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor={body} stopOpacity="0.5" />
          <stop offset="1" stopColor={body} stopOpacity="0" />
        </radialGradient>
        <filter id={id('shadow')} x="-30%" y="-30%" width="160%" height="170%">
          <feDropShadow dx="0" dy="14" stdDeviation="12" floodColor="#000" floodOpacity="0.55" />
        </filter>
      </defs>

      {/* Glow on the floor and behind the ticket */}
      <ellipse cx="450" cy="352" rx="330" ry="26" fill={`url(#${id('glow')})`} />
      <ellipse cx="450" cy="200" rx="150" ry="160" fill={`url(#${id('glow')})`} opacity="0.55" />

      {digits && (
        <g fill={`url(#${id('num')})`} filter={`url(#${id('shadow')})`} fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="330" letterSpacing="-10">
          <text x="70" y="340">{digits[0]}</text>
          <text x="610" y="340">{digits[1]}</text>
        </g>
      )}

      {/* The looped ticket (outer band with perforated edges) */}
      <g transform={`translate(${loop.x} ${loop.y}) rotate(${loop.rot})`} filter={`url(#${id('shadow')})`}>
        <ellipse rx={loop.rx} ry={loop.ry} fill="none" stroke={`url(#${id('tone')})`} strokeWidth="44" />
        <ellipse rx={loop.rx} ry={loop.ry} fill="none" stroke={INK} strokeOpacity="0.25" strokeWidth="2" strokeDasharray="2 12" />
        <ellipse rx={loop.rx + 23} ry={loop.ry + 23} fill="none" stroke={light} strokeOpacity="0.35" strokeWidth="2" strokeDasharray="5 9" />
        <ellipse rx={loop.rx - 23} ry={loop.ry - 23} fill="none" stroke={light} strokeOpacity="0.3" strokeWidth="2" strokeDasharray="5 9" />
        {glyph && <g transform={`rotate(${-loop.rot}) translate(0 -6)`}><Glyph type={glyph} tone={tone} /></g>}
      </g>

      {crossing ? (
        <>
          {/* Ticket strip across the zero */}
          <g transform="translate(450 225) rotate(-20)" filter={`url(#${id('shadow')})`}>
            <path d="M-150 -34h300a8 8 0 0 1 8 8v14a10 10 0 0 0 0 24v14a8 8 0 0 1-8 8h-300a8 8 0 0 1-8-8v-14a10 10 0 0 0 0-24v-14a8 8 0 0 1 8-8Z" fill={`url(#${id('tone')})`} />
            <path d="M-132 -22h196M-132 22h196" stroke={INK} strokeOpacity="0.35" strokeWidth="1.5" />
            <text x="-118" y="9" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="25" letterSpacing="0.5" fill={INK}>{strip[0]}<tspan fill="#0f3d22" fontWeight="700">{strip[1]}</tspan></text>
            {[-20, -10, 0, 10, 20].map((y) => <circle key={y} cx="76" cy={y} r="3" fill={INK} />)}
            {Array.from({ length: 12 }, (_, i) => (
              <rect key={i} x={92 + i * 4.5} y="-22" width={i % 3 === 0 ? 3 : 1.5} height="44" fill={INK} opacity="0.85" />
            ))}
          </g>
          {/* Torn stub flying off */}
          <g transform="translate(800 190) rotate(24)" filter={`url(#${id('shadow')})`}>
            <path d="M0 0h70v14a7 7 0 0 0 0 14v24H0V28a7 7 0 0 0 0-14Z" fill={`url(#${id('tone')})`} />
            <path d="M0 0l6 6-6 6 6 6-6 6 6 6-6 6 6 6-6 6 6 6-6 4" fill="none" stroke={INK} strokeOpacity="0.4" strokeWidth="1.5" />
          </g>
        </>
      ) : (
        /* Printed ticket strip under the symbol */
        <g transform={`translate(450 ${digits ? 322 : 318}) rotate(-6)`} filter={`url(#${id('shadow')})`}>
          <path d="M-210 -34h420a8 8 0 0 1 8 8v14a10 10 0 0 0 0 24v14a8 8 0 0 1-8 8h-420a8 8 0 0 1-8-8v-14a10 10 0 0 0 0-24v-14a8 8 0 0 1 8-8Z" fill={`url(#${id('tone')})`} />
          <path d="M-190 -22h300M-190 22h300" stroke={INK} strokeOpacity="0.35" strokeWidth="1.5" />
          <text x="-178" y="10" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="28" letterSpacing="2" fill={INK}>{strip[0]}<tspan fill={INK} fillOpacity="0.75" fontWeight="700">{strip[1]}</tspan></text>
          {[-20, -10, 0, 10, 20].map((y) => <circle key={y} cx="124" cy={y} r="3" fill={INK} />)}
          {Array.from({ length: 14 }, (_, i) => (
            <rect key={i} x={140 + i * 4.5} y="-22" width={i % 3 === 0 ? 3 : 1.5} height="44" fill={INK} opacity="0.85" />
          ))}
        </g>
      )}
    </svg>
  );
}

const HOME_FOR_ROLE = { SUPER_ADMIN: '/admin/dashboard', ORGANIZER: '/organizer/dashboard', GATE_STAFF: '/staff/events' };

/**
 * Error screens on the 404 stage: 404 (unknown address), 403 (no access), 500 (a page crashed), offline and
 * review (organization not approved yet). Inside a console (organizer studio, admin console, gate console)
 * it sits in the dark sidebar layout; anywhere else it is a full page under the regular site header.
 * `details`: short facts shown as chips (e.g. what access is needed). `actions` replaces the default buttons.
 */
export default function ErrorPage({ kind = '404', eyebrow, title, text, details = [], actions, onRetry, foot }) {
  const k = KINDS[kind] || KINDS[404];
  const navigate = useNavigate();
  const pageRef = useRef(null);
  const { user } = useAuth();
  const host = useErrorHost();
  const take = host?.take;
  const embedded = Boolean(host?.console);

  // Ask the console shell to show this page (in the sidebar layout, or alone)
  useLayoutEffect(() => {
    if (!take) return undefined;
    take(true);
    return () => take(false);
  }, [take]);

  const dashboard = HOME_FOR_ROLE[user?.role] || (user?.organization ? '/organizer/dashboard' : null);
  const primary = onRetry
    ? <button type="button" className="tl-404-btn is-primary" onClick={onRetry}><RefreshCw className="w-5 h-5" aria-hidden="true" /> Try again</button>
    : dashboard && kind !== '404'
      ? <Link to={dashboard} className="tl-404-btn is-primary">Back to dashboard <ArrowRight className="w-5 h-5" aria-hidden="true" /></Link>
      : <Link to="/events" className="tl-404-btn is-primary">Explore events <ArrowRight className="w-5 h-5" aria-hidden="true" /></Link>;
  const secondary = dashboard && (onRetry || kind === '404')
    ? <Link to={dashboard} className="tl-404-btn">Back to dashboard</Link>
    : <Link to="/" className="tl-404-btn">Back to home</Link>;

  const body = (
    <main ref={pageRef} className="tl-404-main">
      <Art kind={k === KINDS[kind] ? kind : '404'} label={eyebrow || k.eyebrow} />
      <p className="tl-404-eyebrow">{eyebrow || k.eyebrow}</p>
      <h1 className="tl-404-title">{title || k.title}</h1>
      <p className="tl-404-text">{text || k.text}</p>
      {details.filter(Boolean).length > 0 && (
        <ul className="tl-404-details">
          {details.filter(Boolean).map((d, i) => <li key={i}>{d}</li>)}
        </ul>
      )}
      <div className="tl-404-actions">
        {actions || <>{primary}{secondary}</>}
      </div>
      <button type="button" className="tl-404-back" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/'))}>
        <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Go back
      </button>
      <footer className="tl-404-foot">
        <p className="tl-404-mark" aria-hidden="true"><span>TICKET<b>LEDGER</b></span></p>
        <p>{foot || k.foot}</p>
      </footer>
    </main>
  );

  if (embedded) {
    return <section className="tl-404 tl-404--embedded" data-tone={k.tone}>{body}</section>;
  }
  return (
    <div className="tl-home tl-404" data-tone={k.tone}>
      <HomeHeader pageRef={pageRef} onCategories={() => navigate('/categories')} tone="dark" />
      {body}
    </div>
  );
}
