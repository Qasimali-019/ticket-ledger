import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, CheckCircle2, Eye, EyeOff, RefreshCw, ShieldCheck, TicketPlus, Zap } from 'lucide-react';
import airUniversityLogo from '../../assets/air-university-logo.png';
import HomeHeader from '../home/HomeHeader';
import '../home/home.css';
import './auth.css';

// Floodlit stadium (the app's own hero photo), tinted green in CSS for the page and the left panel
const STADIUM = '/hero/football.jpg';

/** The paper ticket inside a glowing green orbit ring, on the stadium panel. */
function TicketArt() {
  const ring = { fill: 'none', stroke: '#4ade80', strokeWidth: 3, strokeLinecap: 'round' };
  return (
    <svg className="tl-auth-art" viewBox="0 0 520 330" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="auth-paper" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fbfcfa" />
          <stop offset="1" stopColor="#dfe5df" />
        </linearGradient>
        <filter id="auth-ring-glow" x="-20%" y="-60%" width="140%" height="220%">
          <feGaussianBlur stdDeviation="5" />
        </filter>
        <filter id="auth-shadow" x="-30%" y="-30%" width="160%" height="180%">
          <feDropShadow dx="0" dy="22" stdDeviation="18" floodColor="#000" floodOpacity="0.55" />
        </filter>
      </defs>
      {/* Back half of the ring, behind the ticket */}
      <g transform="rotate(-12 260 185)">
        <path d="M30 185A230 72 0 0 1 490 185" {...ring} strokeWidth="8" opacity="0.5" filter="url(#auth-ring-glow)" />
        <path d="M30 185A230 72 0 0 1 490 185" {...ring} opacity="0.85" />
      </g>
      {/* Paper ticket */}
      <g transform="translate(118 88) rotate(-14)" filter="url(#auth-shadow)">
        <path d="M18 0h284a18 18 0 0 1 18 18v48a16 16 0 0 0 0 32v50a18 18 0 0 1-18 18H18A18 18 0 0 1 0 148V98a16 16 0 0 0 0-32V18A18 18 0 0 1 18 0Z" fill="url(#auth-paper)" />
        <path d="M236 14v138" stroke="#2f3a33" strokeWidth="2" strokeDasharray="7 7" opacity="0.5" />
        <svg x="28" y="26" width="38" height="30" viewBox="131 211 760 604">
          <MarkPaths outline="#0b1a10" />
        </svg>
        <text x="72" y="50" fontFamily="'Plus Jakarta Sans', sans-serif" fontWeight="800" fontSize="24" letterSpacing="-0.8" fill="#0b1a10">TicketLedger</text>
        {Array.from({ length: 22 }, (_, i) => (
          <rect key={i} x={30 + i * 7 + (i % 4)} y="80" width={i % 3 === 0 ? 4 : 2} height="46" fill="#111a14" />
        ))}
      </g>
      {/* Check badge on the stub */}
      <g transform="translate(392 152)">
        <circle r="27" fill="#16a34a" stroke="#ffffff" strokeWidth="3" />
        <path d="M-11 1l8 8 15-16" fill="none" stroke="#fff" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      {/* Front half of the ring, over the ticket */}
      <g transform="rotate(-12 260 185)">
        <path d="M490 185A230 72 0 0 1 30 185" {...ring} strokeWidth="9" opacity="0.55" filter="url(#auth-ring-glow)" />
        <path d="M490 185A230 72 0 0 1 30 185" {...ring} stroke="#86efac" />
      </g>
    </svg>
  );
}

/** The TicketLedger mark's three shapes; `outline` colours the two outline pieces. */
function MarkPaths({ outline = '#ffffff', gradientId = 'auth-mark-gradient' }) {
  return (
    <>
      <defs>
        <linearGradient id={gradientId} x1="238.56" y1="512.87" x2="882.95" y2="512.87" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#0175fe" />
          <stop offset="1" stopColor="#3d3ffc" />
        </linearGradient>
      </defs>
      <path fill={outline} d="M139.15,521.13v-116.25s-.48-10,9.5-25.09c5.12-7.75,12.3-13.92,20.61-18.06l284.8-142.04c.29-.14.58-.24.9-.3.14-.02.31-.05.5-.08,11.54-1.67,21.8,7.51,21.8,19.17v26.6s-.53,16.38-11.87,30.78c-3.84,4.87-8.94,8.59-14.57,11.19l-216.58,100.11s-11.52,5.25-20.54,18.74c-5.95,8.89-8.83,19.49-8.87,30.19l-.45,110.48c-.01,2.54-2.77,4.11-4.95,2.82l-53.83-31.65c-.18-.1-.34-.22-.5-.36-1.15-1.03-5.96-5.99-5.96-16.25Z" />
      <path fill={`url(#${gradientId})`} d="M880.95,559.42l-28.97-77.29c-79.04,21.64-103.71-49.01-103.71-49.01-22.05-74.07,52.79-107.91,52.79-107.91l-30.63-83.9c-.99-2.7-2.29-5.29-3.98-7.61-13.57-18.59-32.59-15.86-38.87-14.32-1.16.28-2.29.69-3.38,1.18l-464.6,209.81c-3.35,1.51-6.45,3.54-9.05,6.13-7.3,7.28-10.18,16.14-11.3,21.45-.48,2.28-.7,4.61-.7,6.95v98.78s203.37-98.65,203.37-98.65l2.02,342.44,423.89-205.82c.32-.15.64-.32.94-.5,16.55-9.7,14.63-30.14,13.36-37.38-.26-1.48-.67-2.93-1.19-4.33ZM549.57,404.85l-11.52-30.38c-2.71-7.2.89-15.24,8.09-17.97,1.61-.6,3.27-.89,4.91-.89,5.62,0,10.95,3.42,13.06,8.99l11.49,30.38c2.74,7.2-.89,15.24-8.09,17.97-7.17,2.74-15.24-.89-17.94-8.09ZM583.77,487.82l-11.49-30.38c-2.74-7.2.89-15.24,8.09-17.97,1.61-.6,3.27-.89,4.91-.89,5.62,0,10.92,3.42,13.03,8.99l11.52,30.38c2.71,7.2-.92,15.24-8.09,17.97-7.2,2.71-15.24-.89-17.97-8.09ZM617.22,569.36l-11.52-30.38c-2.74-7.17.89-15.24,8.09-17.94,1.64-.63,3.3-.92,4.94-.92,5.62,0,10.92,3.45,13,9.02l11.52,30.38c2.74,7.2-.89,15.24-8.09,17.94-7.2,2.74-15.24-.89-17.94-8.09ZM669.12,659.02c-7.2,2.71-15.24-.89-17.97-8.09l-11.52-30.38c-2.71-7.2.92-15.24,8.09-17.97,1.64-.62,3.3-.89,4.94-.89,5.62,0,10.92,3.42,13.03,8.99l11.52,30.38c2.71,7.2-.92,15.24-8.09,17.97Z" />
      <path fill={outline} d="M238.24,691.4v-65.99c0-7.88,2.25-15.67,6.89-22.04,3-4.12,7.23-8.32,13.12-11.45l150.44-79.05v293.45l-154.75-88.9s-13.08-5.61-15.46-21.86c-.2-1.37-.24-2.77-.24-4.15Z" />
    </>
  );
}

/** TicketLedger mark (from assets/ticketledger-mark.svg) with the outline drawn in white for the dark panel. */
function TicketLedgerMark({ className }) {
  return (
    <svg className={className} viewBox="131 211 760 604" aria-hidden="true" focusable="false">
      <MarkPaths gradientId="auth-mark-gradient-logo" />
    </svg>
  );
}

/** "TicketLedger — in collaboration with — Air University" lock-up. */
function CoBrand() {
  return (
    <div className="tl-auth-cobrand" role="img" aria-label="TicketLedger in collaboration with Air University">
      <div className="tl-auth-cobrand-tl">
        <div className="tl-auth-cobrand-word">
          <TicketLedgerMark className="tl-auth-cobrand-mark" />
          <span>Ticket<b>Ledger</b></span>
        </div>
        <p className="tl-auth-cobrand-with">In collaboration with</p>
      </div>
      <span className="tl-auth-cobrand-rule" aria-hidden="true" />
      <img className="tl-auth-cobrand-au" src={airUniversityLogo} alt="" width="360" height="296" />
    </div>
  );
}

/** Light streaks sweeping round the card, as in the stadium design. */
function LightStreaks() {
  return (
    <svg className="tl-auth-streaks" viewBox="0 0 1600 1000" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="auth-streak" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#22c55e" stopOpacity="0" />
          <stop offset="0.5" stopColor="#4ade80" stopOpacity="0.9" />
          <stop offset="1" stopColor="#22c55e" stopOpacity="0" />
        </linearGradient>
        <filter id="auth-streak-glow" x="-10%" y="-50%" width="120%" height="200%">
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </defs>
      <path d="M-40 760C300 980 1150 1000 1640 720" stroke="url(#auth-streak)" strokeWidth="10" fill="none" filter="url(#auth-streak-glow)" opacity="0.7" />
      <path d="M-40 760C300 980 1150 1000 1640 720" stroke="url(#auth-streak)" strokeWidth="2" fill="none" />
      <path d="M-40 850C420 1010 1100 1020 1640 820" stroke="url(#auth-streak)" strokeWidth="1.2" fill="none" opacity="0.5" />
      <path d="M1100 -20C1400 60 1560 200 1640 360" stroke="url(#auth-streak)" strokeWidth="1.5" fill="none" opacity="0.45" />
    </svg>
  );
}

const PROMISES = [
  { icon: ShieldCheck, top: 'Secure', bottom: '& Trusted' },
  { icon: Zap, top: 'Fast', bottom: 'Booking' },
  { icon: TicketPlus, top: 'Easy', bottom: 'Transfer' },
];

/**
 * Sign-in / sign-up layout shared by every auth screen (login, signup, verify, password reset, invites):
 * only the menu button on top, a green-tinted stadium behind everything, and a glowing two-panel card:
 * the stadium panel (lock-up, promise, ticket, three promises) and the dark glass form panel.
 * On phones the stadium panel shrinks to a banner. `formClass` styles one screen's form panel (sign-up).
 */
export default function AuthShell({ eyebrow = 'Welcome to TicketLedger', title, subtitle, children, footer, formClass = '' }) {
  return (
    <div className="tl-home tl-auth">
      <div className="tl-auth-bg" aria-hidden="true">
        <img src={STADIUM} alt="" className="tl-auth-bg-photo" />
        <span className="tl-auth-bg-tint" />
        <LightStreaks />
      </div>
      <HomeHeader tone="dark" minimal />
      <main className="tl-auth-main">
        <div className="tl-auth-wrap">
          <div className="tl-auth-card">
            <section className="tl-auth-promo" aria-label="TicketLedger">
              <img src={STADIUM} alt="" className="tl-auth-promo-photo" aria-hidden="true" />
              <span className="tl-auth-promo-tint" aria-hidden="true" />
              <div className="tl-auth-promo-inner">
                <CoBrand />
                <p className="tl-auth-lead">
                  Book, keep and transfer your <b>verified</b> tickets.
                  <svg className="tl-auth-swoosh" viewBox="0 0 300 16" aria-hidden="true" focusable="false">
                    <path d="M4 12C80 2 200 0 296 8" fill="none" stroke="#22c55e" strokeWidth="3" strokeLinecap="round" />
                  </svg>
                </p>
                <TicketArt />
                <ul className="tl-auth-promises">
                  {PROMISES.map(({ icon: Icon, top, bottom }) => (
                    <li key={top}>
                      <Icon className="tl-auth-promise-icon" aria-hidden="true" />
                      <span>{top}<br />{bottom}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </section>

            <section className={`tl-auth-form ${formClass}`.trim()}>
              <div className="tl-auth-form-inner">
                {eyebrow && (
                  <p className="tl-auth-kicker">
                    <span className="tl-auth-kicker-dot" aria-hidden="true" />
                    {eyebrow}
                  </p>
                )}
                <h1 className="tl-auth-title">{title}</h1>
                {subtitle && <p className="tl-auth-sub">{subtitle}</p>}
                <div className="tl-auth-body">{children}</div>
                {footer && <div className="tl-auth-foot">{footer}</div>}
              </div>
            </section>
          </div>
          <footer className="tl-auth-legal">
            <p>© {new Date().getFullYear()} TicketLedger. All rights reserved.</p>
            <nav aria-label="Legal">
              <Link to="/privacy">Privacy</Link>
              <span aria-hidden="true">•</span>
              <Link to="/terms">Terms</Link>
            </nav>
          </footer>
        </div>
      </main>
    </div>
  );
}

export function Alert({ tone = 'error', children }) {
  if (!children) return null;
  const Icon = tone === 'error' ? AlertCircle : CheckCircle2;
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`tl-auth-alert is-${tone === 'error' ? 'error' : 'ok'}`}>
      <Icon className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

/**
 * Labelled input with a leading icon; password fields get a show / hide toggle. `labelHidden` keeps the label for
 * screen readers only (the placeholder names the field); `prefix` is fixed text before the input (+92).
 */
export function Field({ label, labelHidden = false, hint, prefix, icon: Icon, error, type = 'text', id, ...inputProps }) {
  const [shown, setShown] = useState(false);
  const autoId = useRef(`auth-${Math.random().toString(36).slice(2, 8)}`).current;
  const inputId = id || autoId;
  const isPassword = type === 'password';
  return (
    <div className="tl-auth-field">
      <label htmlFor={inputId} className={labelHidden ? 'sr-only' : undefined}>
        {Icon && !labelHidden && <Icon className="tl-auth-label-icon" aria-hidden="true" />}
        {label}
        {hint && <span> {hint}</span>}
      </label>
      <div className={`tl-auth-input${error ? ' has-error' : ''}`}>
        {Icon && <Icon className="w-5 h-5" aria-hidden="true" />}
        {prefix && <span className="tl-auth-prefix">{prefix}</span>}
        <input id={inputId} type={isPassword && shown ? 'text' : type} aria-invalid={Boolean(error)} aria-describedby={error ? `${inputId}-error` : undefined} {...inputProps} />
        {isPassword && (
          <button type="button" className="tl-auth-eye" onClick={() => setShown((s) => !s)} aria-label={shown ? 'Hide password' : 'Show password'}>
            {shown ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
          </button>
        )}
      </div>
      {error && <p id={`${inputId}-error`} className="tl-auth-error" role="alert">{error}</p>}
    </div>
  );
}

export function SubmitButton({ loading, loadingText, children, disabled, arrow = true }) {
  return (
    <button type="submit" disabled={loading || disabled} className="tl-auth-submit">
      {loading ? (
        <>
          <RefreshCw className="w-5 h-5 animate-spin" aria-hidden="true" />
          <span>{loadingText}</span>
        </>
      ) : (
        <>
          {children}
          {arrow && <ArrowRight className="w-5 h-5" aria-hidden="true" />}
        </>
      )}
    </button>
  );
}

/** Six single-digit boxes; supports typing, backspace and pasting the whole code. */
export function OtpInput({ value, onChange, disabled }) {
  const refs = useRef([]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] || '');

  const setDigits = (next) => onChange(next.join('').slice(0, 6));

  const handleChange = (index, raw) => {
    const clean = raw.replace(/\D/g, '');
    if (clean.length > 1) {
      // Pasted or autofilled code
      const next = clean.slice(0, 6).split('');
      setDigits(next);
      refs.current[Math.min(next.length, 5)]?.focus();
      return;
    }
    const next = [...digits];
    next[index] = clean;
    setDigits(next);
    if (clean && index < 5) refs.current[index + 1]?.focus();
  };

  const handleKeyDown = (index, e) => {
    if (e.key === 'Backspace' && !digits[index] && index > 0) refs.current[index - 1]?.focus();
  };

  return (
    <div className="tl-auth-otp-row" role="group" aria-label="6-digit code">
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => (refs.current[i] = el)}
          type="text"
          inputMode="numeric"
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          maxLength={6}
          value={d}
          disabled={disabled}
          onChange={(e) => handleChange(i, e.target.value)}
          onKeyDown={(e) => handleKeyDown(i, e)}
          aria-label={`Digit ${i + 1}`}
          className="tl-auth-otp"
        />
      ))}
    </div>
  );
}
