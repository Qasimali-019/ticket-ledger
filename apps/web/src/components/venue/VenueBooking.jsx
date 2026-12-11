import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import { ArrowLeft, Box, List, Map as MapIcon, Menu, Minus, Plus, RefreshCw, Users, X } from 'lucide-react';
import { tablesOf } from '@venue-core';
import VenueMap from './VenueMap';
import MyTicketsPanel, { MyTicketsButton, MyTicketsFab } from './BookingSummary';
import { venue3dKind, venueWords } from './venue3dKind';
import SeatPopover from './SeatPopover';
import { getEventVisual } from '../../utils/eventMedia';
import { SEAT_STATES, formatPkr, generated, geometryBox, reducedMotion, tierPalette } from './venueTheme';
import './venue.css';
import './venue3d.css';

// The 3D stadium (Three.js) only downloads when someone opens it
const Venue3D = lazy(() => import('./Venue3D'));
const VIEW_KEY = 'tl-venue-view';
// Checked once per page load, and the test context is released at once: browsers keep only a few 3D contexts
// alive and drop the oldest, so creating one per render would cost the stadium its own context
let webglSupport = null;
const canWebGL = () => {
  if (webglSupport !== null) return webglSupport;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    webglSupport = Boolean(gl);
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    webglSupport = false;
  }
  return webglSupport;
};
import '../booking/booking.css';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';
const MAX_TICKETS = 10;
// A seat picked while signed out is held after signing in (same event, within 30 minutes)
const PENDING_KEY = 'tl-pending-hold';
const PENDING_TTL_MS = 30 * 60 * 1000;
const CODE = { S: 'sold', H: 'held', B: 'blocked' };

function LegendSeat({ state }) {
  const k = 3.5;
  const sym = {
    mine: `M${-k} 0 L${-k * 0.25} ${k * 0.7} L${k} ${-k * 0.6}`,
    sold: `M${-k} ${-k}L${k} ${k}M${k} ${-k}L${-k} ${k}`,
    blocked: `M${-k} ${k}L${k} ${-k}`,
    held: `M0 ${-k}V0L${k * 0.7} ${k * 0.5}`,
  }[state];
  return (
    <svg viewBox="-8 -8 16 16" aria-hidden="true" className={`tl-vm-svg is-legend`}>
      <g className={`tl-vm-seat is-${state}`} style={{ '--tier': '#16a34a' }}>
        <g className="tl-vm-chair">
          <rect className="tl-vm-chair-back" x="-6" y="-6.6" width="12" height="2.8" rx="1.3" />
          <rect className="tl-vm-chair-seat" x="-5.5" y="-3.4" width="11" height="8.9" rx="2" />
        </g>
        {sym && <path className="tl-vm-sym" d={sym} style={{ strokeWidth: 1.6 }} />}
      </g>
    </svg>
  );
}

export function SeatLegend() {
  return (
    <div className="tl-vm-legend" aria-label="Seat legend">
      {['available', 'mine', 'held', 'sold', 'blocked'].map((s) => (
        <span key={s}>
          <LegendSeat state={s} /> {SEAT_STATES[s].label}
        </span>
      ))}
    </div>
  );
}

/**
 * Attendee booking on an organizer's published venue plan (or the organizer's preview of a draft).
 * Select a section by its shape → the camera zooms to that exact section → choose seats, a table or a
 * quantity. Holds are only shown as yours once the server (or preview) confirms them.
 */
/**
 * `slots` (optional): { view, tickets } DOM nodes in the page hero. When given, the 2D/3D switch and the My tickets
 * button render there instead of in the bar above the plan.
 */
/**
 * `immersive`: the 3D stadium fills the whole screen (no site header, hero or footer). Only a pavilion menu
 * (top left) and two bottom buttons, Back to 3D Plan and My Tickets, sit over it. `onImmersive` tells the page
 * when that mode is on (choosing the 2D plan from the menu returns to the normal page).
 */
export default function VenueBooking({ adapter, isAuthenticated = true, userId = null, preview = false, eventId, onLoaded, slots = null, immersive: allowImmersive = false, onImmersive }) {
  const navigate = useNavigate();
  const location = useLocation();
  const mapRef = useRef(null);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [focusId, setFocusId] = useState(null);
  const [pending, setPending] = useState(() => new Set());
  const [notice, setNotice] = useState(null); // { tone, text }
  const [announce, setAnnounce] = useState('');
  const [tip, setTip] = useState(null);
  const [roving, setRoving] = useState(null);
  const [listOpen, setListOpen] = useState(false);
  const [pop, setPop] = useState(null); // seat or table whose popover is open: { type, key }
  // Opened from the site-wide My Tickets button on another page (?tickets=1)
  const [ticketsOpen, setTicketsOpen] = useState(() => new URLSearchParams(location.search).get('tickets') === '1');
  const stadiumRef = useRef(null); // the 3D view's camera controls (goSeat), for My Tickets
  const [stadiumReady, setStadiumReady] = useState(0);
  // Came from the site-wide My Tickets button: on the 3D page, open the first held seat's card once it is built
  const wantCardRef = useRef(ticketsOpen);
  const showHeldRef = useRef(null);
  const heldIdx = useRef(-1);
  const [cardKey, setCardKey] = useState(null); // the held seat whose card the 3D view shows, if any
  const openSeatWhenHeld = useRef(null); // a seat reserved after sign-in: open its view once it shows as yours
  const [menuOpen, setMenuOpen] = useState(false);
  const [validating, setValidating] = useState(false);
  const [now, setNow] = useState(Date.now());
  const offset = useRef(0);
  const refetchTimer = useRef(null);
  const prevMine = useRef(new Map());

  const say = useCallback((text, tone = 'info') => {
    setAnnounce(text);
    setNotice({ text, tone });
  }, []);

  const load = useCallback(async () => {
    try {
      const d = await adapter.load();
      offset.current = new Date(d.serverTime).getTime() - Date.now();
      // Tell the customer when a hold lapsed on its own
      const nextMine = new Map((d.mine || []).map((m) => [m.key, m]));
      const lost = [...prevMine.current.values()].filter((m) => !nextMine.has(m.key));
      const expired = lost.filter((m) => new Date(m.lockedUntil).getTime() <= Date.now() + offset.current + 1000);
      if (expired.length) say(`${expired.length === 1 ? 'A hold' : `${expired.length} holds`} expired and ${expired.length === 1 ? 'was' : 'were'} released.`, 'warn');
      prevMine.current = nextMine;
      // Keeps the site-wide hold countdown (HoldBar) in step with this page
      window.dispatchEvent(new Event('tl:holds-changed'));
      setData(d);
      setLoadError('');
      onLoaded?.(d);
      return d;
    } catch (e) {
      setLoadError(e.message);
      return null;
    }
  }, [adapter, say, onLoaded]);

  useEffect(() => {
    load();
  }, [load]);

  const scheduleRefetch = useCallback(() => {
    clearTimeout(refetchTimer.current);
    refetchTimer.current = setTimeout(load, 700);
  }, [load]);

  // Live updates: patch the map immediately, then reconcile counts and holds with the server
  useEffect(() => {
    if (!adapter.live || !eventId) return undefined;
    const socket = io(API_BASE_URL, { transports: ['websocket', 'polling'] });
    let connectedOnce = false;
    const patch = (changes) => {
      setData((d) => {
        if (!d?.unavailable) return d;
        const unavailable = { ...d.unavailable };
        for (const c of changes) {
          if (!c.key) continue;
          if (c.lockedByUserId && c.lockedByUserId === userId) continue;
          if (c.status === 'AVAILABLE') delete unavailable[c.key];
          else unavailable[c.key] = c.status === 'SOLD' ? 'S' : c.status === 'BLOCKED' ? 'B' : 'H';
        }
        return { ...d, unavailable };
      });
      scheduleRefetch();
    };
    socket.on('connect', () => {
      if (connectedOnce) load(); // reconnect: refresh availability and our holds
      connectedOnce = true;
    });
    socket.on('seat:status_change', (p) => p.eventId === eventId && patch([p]));
    socket.on('seat:status_batch', (p) => p.eventId === eventId && patch(p.seats || []));
    socket.on('venue:published', (p) => p.eventId === eventId && load());
    return () => {
      socket.disconnect();
      clearTimeout(refetchTimer.current);
    };
  }, [adapter, eventId, userId, load, scheduleRefetch]);

  // Hold countdown (from the server's own expiry times; never restarted by navigation). Seats already in
  // a checkout keep the same reservation, so they count too.
  const mine = useMemo(() => data?.mine || [], [data]);
  const earliest = useMemo(() => {
    const t = mine.map((m) => new Date(m.lockedUntil).getTime());
    return t.length ? Math.min(...t) : null;
  }, [mine]);
  useEffect(() => {
    if (!earliest) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [earliest]);
  const secondsLeft = earliest ? Math.max(0, Math.round((earliest - (now + offset.current)) / 1000)) : null;
  useEffect(() => {
    if (secondsLeft === 0) load();
  }, [secondsLeft, load]);

  // Keep the same plan object until the published version changes: every refresh (holds, live updates) returns a
  // fresh copy, and a new object would make the 3D stadium rebuild and the 2D map regenerate every seat
  const layoutRef = useRef({ key: null, data: null });
  const layoutKey = data?.layout ? `${data.layout.id}:${data.layout.version}` : null;
  if (layoutKey !== layoutRef.current.key) layoutRef.current = { key: layoutKey, data: data?.layout?.data || null };
  const layout = layoutRef.current.data;
  // The map area takes the drawn plan's own proportions (plus the camera's fit padding), so the whole
  // venue fills the available width instead of shrinking into a fixed, shallow box
  const planRatio = useMemo(() => {
    if (!layout) return null;
    const b = geometryBox(layout);
    return `${Math.round(b.w * 1.12)} / ${Math.round(b.h * 1.12)}`;
  }, [layout]);
  const tiers = useMemo(() => tierPalette(data?.event?.tiers || []), [data]);
  const sectionById = useMemo(() => Object.fromEntries((layout?.sections || []).map((s) => [s.id, s])), [layout]);
  const focused = focusId ? sectionById[focusId] : null;
  const mineByKey = useMemo(() => new Map(mine.map((m) => [m.key, m])), [mine]);

  // Per-section availability and the text shown on the plan
  const sectionInfo = useCallback(
    (s) => {
      const st = data?.sections?.[s.id] || { total: 0, available: 0 };
      const tier = tiers[s.tierId];
      const whole = s.booking === 'tables' && tablesOf(s).mode === 'whole';
      let available = st.available;
      let unit = 'seat';
      if (s.booking === 'ga') unit = 'place';
      if (whole) {
        unit = 'table';
        const g = generated(s);
        available = g.tables.filter((t) => t.seatKeys.every((k) => !data?.unavailable?.[k] && !mineByKey.has(k))).length;
      }
      const mineHere = mine.filter((m) => m.sectionId === s.id).length;
      const status = !st.total ? 'unavailable' : available === 0 && !mineHere ? 'soldout' : 'available';
      const price = tier ? (whole ? `${formatPkr(tier.price)} / seat` : formatPkr(tier.price)) : '';
      return {
        status,
        available,
        total: st.total,
        mine: mineHere,
        unit,
        price,
        tier,
        sub: status === 'soldout' ? 'Sold out' : status === 'unavailable' ? 'Not on sale' : price,
      };
    },
    [data, tiers, mine, mineByKey]
  );

  const describeSection = useCallback(
    (s, meta) => `${s.name}${s.level > 1 ? `, level ${s.level}` : ''}. ${meta.status === 'soldout' ? 'Sold out' : meta.status === 'unavailable' ? 'Not on sale' : `${meta.price}, ${meta.available} ${meta.unit}${meta.available === 1 ? '' : 's'} available`}. Press Enter to open.`,
    []
  );

  // Seat states for the focused section only (level of detail)
  const seatStates = useMemo(() => {
    if (!focused || !data) return null;
    const out = {};
    const prefix = `${focused.id}/`;
    for (const [k, code] of Object.entries(data.unavailable || {})) if (k.startsWith(prefix)) out[k] = CODE[code];
    for (const m of mine) if (m.sectionId === focused.id) out[m.key] = 'mine';
    for (const k of pending) if (k.startsWith(prefix)) out[k] = 'pending';
    return out;
  }, [focused, data, mine, pending]);

  const tableStates = useMemo(() => {
    if (!focused || focused.booking !== 'tables' || tablesOf(focused).mode !== 'whole') return null;
    const out = {};
    for (const t of generated(focused).tables) {
      const states = t.seatKeys.map((k) => seatStates?.[k] || 'available');
      out[t.key] = pending.has(t.key) ? 'pending' : states.every((x) => x === 'mine') ? 'mine' : states.includes('sold') ? 'sold' : states.includes('held') || states.includes('mine') ? 'held' : states.includes('blocked') ? 'blocked' : 'available';
    }
    return out;
  }, [focused, seatStates, pending]);

  const priceOf = (s) => tiers[s?.tierId]?.price || 0;
  const describeSeat = useCallback(
    ({ seat, table, state }) => {
      const p = formatPkr(priceOf(focused));
      if (table) {
        const n = table.seatKeys.length;
        return `${table.label}, ${n} seats, ${formatPkr(priceOf(focused) * n)} for the table. ${SEAT_STATES[state]?.label || state}.`;
      }
      const where = seat.tableKey ? `${seat.row}, seat ${seat.number}` : `Row ${seat.row}, seat ${seat.number}`;
      return `${where}, ${p}. ${SEAT_STATES[state]?.label || state}.`;
    },
    [focused, tiers]
  );

  // Signed-out visitors: remember what they picked, sign in, then it is held for them on return
  const requireLogin = (pendingHold) => {
    if (preview || isAuthenticated) return false;
    if (pendingHold && eventId) {
      try {
        sessionStorage.setItem(PENDING_KEY, JSON.stringify({ eventId, ...pendingHold, at: Date.now() }));
      } catch {
        // storage unavailable: they just pick again after signing in
      }
    }
    say('Sign in to hold seats. Your selection is kept.', 'info');
    navigate('/login', { state: { from: location.pathname, notice: pendingHold ? `Sign in to reserve ${pendingHold.label}.` : undefined } });
    return true;
  };

  const run = async (busyKey, fn, okText) => {
    setPending((p) => new Set(p).add(busyKey));
    try {
      await fn();
      await load();
      if (okText) say(okText, 'ok');
      return true;
    } catch (e) {
      say(e.message, 'error');
      await load();
      return false;
    } finally {
      setPending((p) => {
        const n = new Set(p);
        n.delete(busyKey);
        return n;
      });
    }
  };

  const toggleSeat = (key) => {
    if (!focused) return;
    const seat = generated(focused).seats.find((s) => s.key === key);
    if (!seat) return;
    setRoving(key);
    const state = seatStates?.[key] || (seat.blocked ? 'blocked' : 'available');
    const label = seat.tableKey ? `${seat.row}, seat ${seat.number}` : `Row ${seat.row}, seat ${seat.number}`;
    if (state === 'pending') return;
    if (state !== 'available' && state !== 'mine') return say(`${label} is ${SEAT_STATES[state].label.toLowerCase()}.`, 'info');
    // Available or yours: show the seat's details first; nothing is reserved until "Select"
    setTip(null);
    setPop({ type: 'seat', key, was: state });
  };

  const toggleTable = (tableKey) => {
    const t = generated(focused).tables.find((x) => x.key === tableKey);
    if (!t) return;
    setRoving(tableKey);
    const state = tableStates?.[tableKey];
    if (state === 'pending') return;
    if (state !== 'available' && state !== 'mine') return say(`${t.label} is ${state === 'sold' ? 'sold' : 'not available'}.`, 'info');
    setTip(null);
    setPop({ type: 'table', key: tableKey, was: state });
  };

  // ---------- Seat popover ----------
  const popInfo = useMemo(() => {
    if (!pop || !focused) return null;
    const tier = tiers[focused.tierId];
    if (pop.type === 'table') {
      const t = generated(focused).tables.find((x) => x.key === pop.key);
      if (!t) return null;
      const raw = tableStates?.[pop.key];
      const state = raw === 'pending' ? pop.was : raw;
      const inCheckout = state === 'mine' && t.seatKeys.some((k) => mineByKey.get(k)?.inCheckout);
      return {
        title: `${focused.name}, ${t.label}`,
        facts: [['Section', focused.name], ['Table', t.number], ['Seats', t.seatKeys.length]],
        tier,
        price: (tier?.price || 0) * t.seatKeys.length,
        state: inCheckout ? 'checkout' : state === 'mine' ? 'mine' : state === 'available' ? 'available' : 'none',
        note: inCheckout ? 'This table is in your unfinished checkout.' : state === 'mine' ? 'Reserved for you. The whole table is sold together.' : `The whole table is sold together: ${t.seatKeys.length} × ${formatPkr(tier?.price)}.`,
        keys: t.seatKeys,
        label: t.label,
      };
    }
    const seat = generated(focused).seats.find((s) => s.key === pop.key);
    if (!seat) return null;
    const raw = seatStates?.[pop.key] || (seat.blocked ? 'blocked' : 'available');
    const state = raw === 'pending' ? pop.was : raw;
    const hold = mineByKey.get(pop.key);
    return {
      title: `${focused.name}, row ${seat.row}, seat ${seat.number}`,
      facts: [['Section', focused.name], [seat.tableKey ? 'Table' : 'Row', seat.row], ['Seat', seat.number]],
      tier,
      price: tier?.price || 0,
      state: hold?.inCheckout ? 'checkout' : state === 'mine' ? 'mine' : state === 'available' ? 'available' : 'none',
      note: hold?.inCheckout ? 'This seat is in your unfinished checkout.' : state === 'mine' ? 'Reserved for you.' : state === 'available' ? null : `${SEAT_STATES[state]?.label || 'Not available'}.`,
      keys: [pop.key],
      label: seat.tableKey ? `${seat.row}, seat ${seat.number}` : `Row ${seat.row}, seat ${seat.number}`,
    };
  }, [pop, focused, tiers, tableStates, seatStates, mineByKey]);

  const closePop = useCallback(() => {
    const key = pop?.key;
    setPop(null);
    if (key) requestAnimationFrame(() => mapRef.current?.svg()?.querySelector(`[data-seat="${CSS.escape(key)}"], [data-table="${CSS.escape(key)}"]`)?.focus({ preventScroll: true }));
  }, [pop]);

  // The seat was taken or released elsewhere while its popover was open
  useEffect(() => {
    if (pop && popInfo && popInfo.state === 'none') {
      say(`${popInfo.label} is no longer available.`, 'warn');
      setPop(null);
    }
  }, [pop, popInfo, say]);

  const selectFromPop = async () => {
    if (!popInfo) return;
    const body = pop.type === 'table' ? { tableKey: pop.key } : { key: pop.key };
    if (requireLogin({ body, label: popInfo.label })) return;
    if (mine.length + popInfo.keys.length > MAX_TICKETS) return say(`You can hold at most ${MAX_TICKETS} tickets at a time.`, 'warn');
    await run(pop.key, () => adapter.hold(body), `${popInfo.label} added to My tickets.`);
    closePop();
  };

  const removeFromPop = async () => {
    if (!popInfo) return;
    await run(pop.key, () => adapter.release(popInfo.keys), `${popInfo.label} removed from My tickets.`);
    closePop();
  };

  const setGa = (section, quantity) => {
    if (requireLogin({ body: { sectionId: section.id, quantity }, label: `${quantity} place${quantity === 1 ? '' : 's'} in ${section.name}` })) return;
    run(`ga:${section.id}`, () => adapter.hold({ sectionId: section.id, quantity }), quantity ? `${quantity} place${quantity === 1 ? '' : 's'} held in ${section.name}.` : `Places in ${section.name} released.`);
  };

  // Back from sign-in: hold what was picked before (unless someone else took it meanwhile)
  const resumed = useRef(false);
  useEffect(() => {
    if (preview || !isAuthenticated || !data || resumed.current) return;
    resumed.current = true;
    let pending = null;
    try {
      pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
      sessionStorage.removeItem(PENDING_KEY);
    } catch {
      pending = null;
    }
    if (!pending || pending.eventId !== eventId || Date.now() - pending.at > PENDING_TTL_MS || !pending.body) return;
    const section = pending.body.sectionId
      ? sectionById[pending.body.sectionId]
      : sectionById[(pending.body.key || pending.body.tableKey || '').split('/')[0]];
    if (section) openSection(section);
    if (pending.body.key) openSeatWhenHeld.current = pending.body.key; // 3D: show the seat's view and card
    else if (pending.body.tableKey && section) openSeatWhenHeld.current = generated(section).tables.find((t) => t.key === pending.body.tableKey)?.seatKeys[0] || null;
    run(`resume:${pending.label}`, () => adapter.hold(pending.body), `${pending.label} reserved for you.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview, isAuthenticated, data, eventId]);

  // ---------- Navigation between overview and a section ----------
  const openSection = useCallback(
    (s, { fromKeyboard = false } = {}) => {
      if (!s) return;
      setFocusId(s.id);
      setTip(null);
      const g = generated(s);
      const first = s.booking === 'tables' && tablesOf(s).mode === 'whole' ? g.tables[0]?.key : g.seats.find((x) => !x.blocked)?.key;
      setRoving(first || null);
      setAnnounce(`${s.name} opened. ${s.booking === 'ga' ? 'Choose a quantity.' : 'Use the arrow keys to move between seats, Enter to select, Escape to return to the full venue.'}`);
      mapRef.current?.fitSection(s.id, { duration: reducedMotion() ? 0 : 0.95 }).then(() => {
        if (fromKeyboard && first) mapRef.current?.svg()?.querySelector(`[data-seat="${CSS.escape(first)}"], [data-table="${CSS.escape(first)}"]`)?.focus();
      });
    },
    []
  );
  const backToVenue = useCallback(() => {
    setFocusId(null);
    setRoving(null);
    setAnnounce('Showing the full venue.');
    mapRef.current?.fitAll({ duration: reducedMotion() ? 0 : 0.85 });
  }, []);

  // Keep the map's camera on the section when the plan re-publishes and the section still exists
  useEffect(() => {
    if (focusId && layout && !sectionById[focusId]) backToVenue();
  }, [layout, focusId, sectionById, backToVenue]);

  // Arrow-key navigation between seats (rows follow the plan's own geometry)
  const onMapKeyDown = (e) => {
    if (e.key === 'Escape' && focused) {
      e.preventDefault();
      return backToVenue();
    }
    if (!focused || !roving) return;
    const g = generated(focused);
    const isTable = tableStates != null;
    const target = e.target.closest?.('[data-seat],[data-table]');
    if ((e.key === 'Enter' || e.key === ' ') && target) {
      e.preventDefault();
      return isTable ? toggleTable(roving) : toggleSeat(roving);
    }
    const dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const d = dirs[e.key];
    if (!d) return;
    e.preventDefault();
    let next;
    if (isTable) {
      const i = g.tables.findIndex((t) => t.key === roving);
      next = g.tables[Math.min(g.tables.length - 1, Math.max(0, i + d[0] + d[1] * (tablesOf(focused).columns || 1)))]?.key;
    } else {
      const cur = g.seats.find((s) => s.key === roving);
      if (!cur) return;
      if (d[0]) next = g.seats.find((s) => s.rowIndex === cur.rowIndex && s.position === cur.position + d[0])?.key;
      else {
        const row = g.seats.filter((s) => s.rowIndex === cur.rowIndex + d[1]);
        if (row.length) {
          const curRow = g.seats.filter((s) => s.rowIndex === cur.rowIndex).length;
          const pos = Math.round((cur.position / Math.max(1, curRow - 1)) * (row.length - 1));
          next = row.find((s) => s.position === pos)?.key;
        }
      }
    }
    if (next) {
      setRoving(next);
      requestAnimationFrame(() => mapRef.current?.svg()?.querySelector(`[data-seat="${CSS.escape(next)}"], [data-table="${CSS.escape(next)}"]`)?.focus());
    }
  };

  const removeLine = (line) => {
    const busy = line.keys[0];
    if (line.type === 'ga') return setGa(sectionById[line.sectionId], 0);
    return run(busy, () => adapter.release(line.keys), `${line.section} selection removed.`);
  };

  // "Get tickets": re-read holds from the server, make sure every selected ticket is still reserved for
  // this customer, then open the existing checkout (which loads seats and prices from the server again).
  const getTickets = async () => {
    if (preview || validating) return;
    if (!isAuthenticated) return requireLogin();
    setValidating(true);
    const before = new Set(mine.map((m) => m.key));
    const d = await load();
    setValidating(false);
    if (!d) return say('We couldn’t check your reservation. Please try again.', 'error');
    const fresh = d.mine || [];
    const serverNow = new Date(d.serverTime).getTime();
    const lapsed = fresh.filter((m) => new Date(m.lockedUntil).getTime() <= serverNow + 5000);
    const lost = [...before].filter((k) => !fresh.some((m) => m.key === k));
    if (!fresh.length) return say('Your reservation has expired, so the seats were released. Please select your seats again.', 'warn');
    if (lost.length) return say(`${lost.length === 1 ? 'One ticket' : `${lost.length} tickets`} in your selection ${lost.length === 1 ? 'is' : 'are'} no longer reserved for you. Please review My tickets before continuing.`, 'warn');
    if (lapsed.length) return say('Part of your reservation has just expired. Remove those tickets or select them again.', 'warn');
    if (fresh.length > MAX_TICKETS) return say(`You can buy at most ${MAX_TICKETS} tickets per order.`, 'warn');
    navigate(`/events/${eventId}/checkout`, { state: { eventId, from: 'seats' } });
  };

  // ---------- 3D view: cricket, football and hockey grounds (stadium), court and ring arenas (arena) and seated stage / screen venues (hall) ----------
  const kind3d = venue3dKind(layout);
  const has3d = Boolean(kind3d && canWebGL());
  const words = venueWords(layout);
  const [view3d, setView3d] = useState(() => {
    try {
      return localStorage.getItem(VIEW_KEY) !== '2d';
    } catch {
      return true;
    }
  });
  const show3d = has3d && view3d;
  const immersive = allowImmersive && !preview && show3d;
  useEffect(() => {
    onImmersive?.(immersive);
  }, [immersive, onImmersive]);
  // Full screen: the page behind must not scroll
  useEffect(() => {
    if (!immersive) return undefined;
    const html = document.documentElement;
    const prev = html.style.overflow;
    html.style.overflow = 'hidden';
    return () => {
      html.style.overflow = prev;
    };
  }, [immersive]);
  // Held tickets the 3D view can show as a seat card (standing places have no seat to fly to)
  const heldSeatKeys = useMemo(() => mine.filter((m) => m.kind !== 'GA_SLOT').map((m) => m.key), [mine]);
  useEffect(() => {
    const k = openSeatWhenHeld.current;
    if (!k || !immersive || !stadiumReady || !heldSeatKeys.includes(k)) return;
    openSeatWhenHeld.current = null;
    showHeldRef.current?.(k);
  }, [immersive, stadiumReady, heldSeatKeys]);
  useEffect(() => {
    if (!immersive || !stadiumReady || !wantCardRef.current || !heldSeatKeys.length) return;
    wantCardRef.current = false;
    setTicketsOpen(false);
    showHeldRef.current?.(heldSeatKeys[0]);
  }, [immersive, stadiumReady, heldSeatKeys]);
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (e) => e.key === 'Escape' && setMenuOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);
  const chooseView = (want3d) => {
    setView3d(want3d);
    try {
      localStorage.setItem(VIEW_KEY, want3d ? '3d' : '2d');
    } catch {
      // not remembered: fine
    }
    setPop(null);
    setTip(null);
    // Back on the 2D plan: frame the section that was open in 3D
    if (!want3d && focusId) requestAnimationFrame(() => mapRef.current?.fitSection(focusId, { duration: 0 }));
  };
  // State of any seat on the ground (the 2D map only needs the open section's)
  const stateOf = useCallback(
    (key, seat) => {
      if (pending.has(key)) return 'pending';
      if (mineByKey.has(key)) return 'mine';
      const u = data?.unavailable?.[key];
      if (u) return CODE[u];
      return seat?.blocked ? 'blocked' : 'available';
    },
    [data, mineByKey, pending]
  );
  const open3dSection = (s) => {
    setFocusId(s.id);
    setTip(null);
    setAnnounce(`${s.name} opened.${s.booking === 'ga' ? ' Choose how many places you want.' : ''}`);
  };
  const select3dSeat = async (key, label) => {
    if (requireLogin({ body: { key }, label })) return false;
    if (mine.length + 1 > MAX_TICKETS) {
      say(`You can hold at most ${MAX_TICKETS} tickets at a time.`, 'warn');
      return false;
    }
    return run(key, () => adapter.hold({ key }), `${label} reserved for you for 10 minutes.`);
  };
  // A table sold whole: every chair at it is held together
  const select3dTable = async (tableKey, label, seats) => {
    if (requireLogin({ body: { tableKey }, label })) return false;
    if (mine.length + seats > MAX_TICKETS) {
      say(`You can hold at most ${MAX_TICKETS} tickets at a time.`, 'warn');
      return false;
    }
    return run(tableKey, () => adapter.hold({ tableKey }), `${label} (${seats} seats) reserved for you for 10 minutes.`);
  };
  const remove3dSeat = (key) => run(key, () => adapter.release([key]), 'Seat removed from My tickets.');

  if (loadError && !data) {
    return (
      <div className="tl-bk-panel tl-bk-empty" role="alert">
        <p className="tl-bk-h3">We couldn’t load the venue plan</p>
        <p className="tl-bk-muted">{loadError}</p>
        <button type="button" onClick={load} className="tl-bk-btn">
          <RefreshCw className="w-4 h-4" aria-hidden="true" /> Try again
        </button>
      </div>
    );
  }
  if (!data || !layout) {
    return <div className="tl-vb-skeleton" aria-busy="true" aria-label="Loading venue plan" />;
  }

  const info = focused ? sectionInfo(focused) : null;
  const gaHeld = focused?.booking === 'ga' ? mine.filter((m) => m.sectionId === focused.id).length : 0;
  const gaMax = focused?.booking === 'ga' ? Math.min(gaHeld + (info?.available || 0), gaHeld + MAX_TICKETS - mine.length) : 0;
  // The quantity the server sets covers only places that are not in an unfinished checkout yet
  const gaOpen = focused?.booking === 'ga' ? mine.filter((m) => m.sectionId === focused.id && !m.inCheckout).length : 0;
  const stepGa = (by) => setGa(focused, gaOpen + by);
  const places = focused?.booking === 'ga' ? { held: gaHeld, canRemove: gaOpen > 0, canAdd: gaHeld < gaMax } : null;
  const tierList = Object.values(tiers).filter((t) => layout.sections.some((s) => s.tierId === t.id));
  const popImage = data.event ? getEventVisual(data.event).imageUrl : null;

  const tierColorOf = (id) => tiers[id]?.color || null;
  const gatesFor = (tierId) => (data.event?.gates || []).filter((g) => !g.allowedTierIds?.length || g.allowedTierIds.includes(tierId)).map((g) => g.name);
  // My tickets → View seat: fly to that stand, then (3D, assigned seats) to the seat itself, which opens its card
  const viewHeld = (sectionId, line) => {
    setTicketsOpen(false);
    const sec = sectionById[sectionId];
    if (!sec) return;
    if (!show3d) {
      openSection(sec);
      return;
    }
    if (sectionId !== focusId) open3dSection(sec);
    if (line?.type === 'seat' || line?.type === 'tableSeat') setTimeout(() => stadiumRef.current?.goSeat(line.id), sectionId !== focusId ? 80 : 0);
  };
  // 3D: My Tickets = the seat card of a held ticket (the button steps through them; the card has ‹ › too)
  const showHeld = (key) => {
    const m = mineByKey.get(key);
    if (!m) return;
    heldIdx.current = heldSeatKeys.indexOf(key);
    viewHeld(m.sectionId, { type: 'seat', id: key });
  };
  showHeldRef.current = showHeld;
  // My Tickets opens the card (the last one looked at, else the first) and closes it when it is open
  const onMyTickets = () => {
    if (!heldSeatKeys.length) return setTicketsOpen((o) => !o); // only standing places held: the list
    if (cardKey) {
      // Back to the seat's section (the page may have another one open after stepping through held seats)
      const sec = mineByKey.get(cardKey)?.sectionId || focusId;
      if (sec !== focusId && sectionById[sec]) return open3dSection(sectionById[sec]);
      return stadiumRef.current?.goSection(sec, 'seat');
    }
    const last = heldSeatKeys[heldIdx.current];
    return showHeld(last || heldSeatKeys[0]);
  };

  const viewSwitch = has3d ? (
    <div className="tl-v3-switch" role="group" aria-label="Map view">
      <button type="button" aria-pressed={show3d} onClick={() => chooseView(true)}><Box className="w-4 h-4" aria-hidden="true" /> {words.view}</button>
      <button type="button" aria-pressed={!show3d} onClick={() => chooseView(false)}><MapIcon className="w-4 h-4" aria-hidden="true" /> 2D plan</button>
    </div>
  ) : null;
  const ticketsControl = (
    <div className="tl-vb-mine-wrap">
      <MyTicketsButton count={mine.length} open={ticketsOpen} onToggle={() => setTicketsOpen((o) => !o)} secondsLeft={secondsLeft} controls="tl-vb-panel" />
      {ticketsOpen && (
        <MyTicketsPanel
          id="tl-vb-panel"
          mine={mine}
          secondsLeft={secondsLeft}
          busyKeys={pending}
          preview={preview}
          validating={validating}
          onRemove={removeLine}
          onGetTickets={getTickets}
          tierColorOf={tierColorOf}
          gatesFor={gatesFor}
          onFocusSection={viewHeld}
          onClose={() => setTicketsOpen(false)}
        />
      )}
    </div>
  );

  if (immersive) {
    return (
      <div className="tl-vb tl-imm">
        <div className="tl-v3-stage tl-imm-stage">
          <Suspense fallback={<div className="tl-imm-loading" aria-busy="true" aria-label={words.loading} />}>
            <Venue3D
              layout={layout}
              tiers={tiers}
              event={data.event}
              focusId={focusId}
              stateOf={stateOf}
              sectionInfo={sectionInfo}
              mineCount={mine.length}
              maxTickets={MAX_TICKETS}
              secondsLeft={secondsLeft}
              busy={pending.size > 0}
              onOpenSection={open3dSection}
              onBackToVenue={backToVenue}
              onSelectSeat={select3dSeat}
              onSelectTable={select3dTable}
              onRemoveSeat={remove3dSeat}
              onGetTickets={getTickets}
              places={places}
              onStepPlaces={stepGa}
              heldKeys={heldSeatKeys}
              onShowHeld={showHeld}
              onSeatCard={setCardKey}
              onReady={(c) => { stadiumRef.current = c; setStadiumReady((n) => n + 1); }}
            />
          </Suspense>
        </div>

        {/* Top left: Back, then the pavilion menu */}
        <div className="tl-imm-top">
        <button type="button" className="tl-imm-back" onClick={() => (focused ? backToVenue() : navigate(`/events/${eventId}`))}>
          <ArrowLeft className="w-4 h-4" aria-hidden="true" /> <span>{focused ? 'Back to 3D Plan' : 'Back to event'}</span>
        </button>
        <div className="tl-imm-menu">
          <button type="button" className="tl-imm-menu-btn" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen} aria-controls="tl-imm-list">
            {menuOpen ? <X className="w-5 h-5" aria-hidden="true" /> : <Menu className="w-5 h-5" aria-hidden="true" />}
            <span>{focused ? focused.name : words.parts}</span>
          </button>
          {menuOpen && (
            <>
              <div className="tl-imm-menu-backdrop" onClick={() => setMenuOpen(false)} aria-hidden="true" />
              <nav id="tl-imm-list" className="tl-imm-panel" aria-label={words.parts}>
                <div className="tl-imm-panel-head">
                  <small>{data.event?.name}</small>
                  <b>{words.choose}</b>
                </div>
                <ul>
                  {layout.sections.map((s) => {
                    const m = sectionInfo(s);
                    const off = m.status !== 'available';
                    return (
                      <li key={s.id}>
                        <button
                          type="button"
                          className={s.id === focusId ? 'is-active' : undefined}
                          aria-current={s.id === focusId ? 'true' : undefined}
                          onClick={() => {
                            setMenuOpen(false);
                            open3dSection(s);
                          }}
                        >
                          <i style={{ background: m.tier?.color || '#64748b' }} aria-hidden="true" />
                          <span className="tl-imm-name">
                            <b>{s.name}</b>
                            <small>{off ? m.sub : `${m.available.toLocaleString('en-PK')} ${m.unit}${m.available === 1 ? '' : 's'} available`}</small>
                          </span>
                          <span className="tl-imm-price">{m.price}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <button type="button" className="tl-imm-2d" onClick={() => { setMenuOpen(false); chooseView(false); }}>
                  <MapIcon className="w-4 h-4" aria-hidden="true" /> Use the 2D seat plan instead
                </button>
              </nav>
            </>
          )}
        </div>
        </div>

        {notice && (notice.tone === 'warn' || notice.tone === 'error') && (
          <p className={`tl-imm-toast is-${notice.tone}`} role={notice.tone === 'error' ? 'alert' : undefined}>
            {notice.text}
            <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss"><X className="w-4 h-4" aria-hidden="true" /></button>
          </p>
        )}

        {/* The site-wide My Tickets button (same spot on every page), shown while seats are held */}
        {(mine.length > 0 || ticketsOpen) && (
          <div className="tl-imm-tickets">
            <MyTicketsFab
              count={mine.length}
              secondsLeft={mine.length ? secondsLeft : null}
              urgent={secondsLeft != null && secondsLeft < 60}
              open={Boolean(cardKey) || ticketsOpen}
              onClick={onMyTickets}
              aria-label={`My Tickets: ${mine.length} held. ${heldSeatKeys.length > 1 ? 'Shows your seats one by one' : 'Shows your seat'}`}
            />
            {/* The list only for places the 3D view has no seat card for (standing areas) */}
            {ticketsOpen && !heldSeatKeys.length && (
              <MyTicketsPanel
                id="tl-vb-panel"
                className="is-floating"
                mine={mine}
                secondsLeft={secondsLeft}
                busyKeys={pending}
                validating={validating}
                onRemove={removeLine}
                onGetTickets={getTickets}
                tierColorOf={tierColorOf}
                gatesFor={gatesFor}
                onFocusSection={viewHeld}
                onClose={() => setTicketsOpen(false)}
              />
            )}
          </div>
        )}
        <p className="tl-sr" role="status" aria-live="polite">{announce}</p>
      </div>
    );
  }

  return (
    <div className="tl-vb">
      {slots?.view && viewSwitch && createPortal(viewSwitch, slots.view)}
      {slots?.tickets && createPortal(ticketsControl, slots.tickets)}
      {!slots && (
        <div className="tl-vb-top">
          {viewSwitch}
          {ticketsControl}
        </div>
      )}

      {!show3d && !focused && tierList.length > 0 && (
        <ul className="tl-vb-tiers" aria-label="Price categories">
          {tierList.map((t) => (
            <li key={t.id}>
              <span className="tl-vb-dot" style={{ background: t.color }} aria-hidden="true" /> {t.name} <strong>{formatPkr(t.price)}</strong>
            </li>
          ))}
        </ul>
      )}
      {tableStates && <p className="tl-vb-hint-line"><Users className="w-3.5 h-3.5" aria-hidden="true" /> Tables are sold whole: choose a table to see its {tablesOf(focused).seatsPerTable} seats and price.</p>}

      {show3d && (
        <div className="tl-v3-stage">
          <Suspense fallback={<div className="tl-vb-skeleton" aria-busy="true" aria-label={words.loading} />}>
            <Venue3D
              layout={layout}
              tiers={tiers}
              event={data.event}
              focusId={focusId}
              stateOf={stateOf}
              sectionInfo={sectionInfo}
              mineCount={mine.length}
              maxTickets={MAX_TICKETS}
              secondsLeft={secondsLeft}
              busy={pending.size > 0}
              onOpenSection={open3dSection}
              onBackToVenue={backToVenue}
              onSelectSeat={select3dSeat}
              onSelectTable={select3dTable}
              onRemoveSeat={remove3dSeat}
              onGetTickets={getTickets}
              places={places}
              onStepPlaces={stepGa}
            />
          </Suspense>
        </div>
      )}
      {!show3d && (
      <div className={`tl-vb-stage${pop ? ' has-pop' : ''}`} style={{ aspectRatio: planRatio }}>
        <VenueMap
          ref={mapRef}
          layout={layout}
          tiers={tiers}
          mode="book"
          fitTo="geometry"
          focusId={focusId}
          dim
          sectionMeta={sectionInfo}
          describeSection={describeSection}
          seatStates={seatStates}
          tableStates={tableStates}
          rovingKey={roving}
          describeSeat={describeSeat}
          onSectionClick={(s, e) => (s.id === focusId ? null : openSection(s, { fromKeyboard: e?.type === 'keydown' }))}
          onSeatClick={toggleSeat}
          onTableClick={toggleTable}
          onBackgroundClick={() => focused && null}
          onHover={(s, pt) => setTip(s && s.id !== focusId && !pop ? { s, pt } : null)}
          onKeyDown={onMapKeyDown}
          ariaLabel={`${data.event.name} venue plan`}
        />
        {tip && (() => {
          const m = sectionInfo(tip.s);
          return (
            <div className="tl-vm-tip" style={{ left: tip.pt.x, top: tip.pt.y }} role="presentation">
              <div className="tl-vm-tip-name">{tip.s.name}</div>
              <div className="tl-vm-tip-row"><span>{m.tier?.name || 'Price'}</span><strong>{m.price || '—'}</strong></div>
              <div className="tl-vm-tip-row">
                <span>Available</span>
                <strong>{m.status === 'soldout' ? 'Sold out' : m.status === 'unavailable' ? 'Not on sale' : `${m.available.toLocaleString('en-PK')} ${m.unit}${m.available === 1 ? '' : 's'}`}</strong>
              </div>
            </div>
          );
        })()}
        {/* Inside a section: a minimal way back, plus the quantity picker for standing zones */}
        {focused && (
          <div className="tl-vb-mapnav">
            <button type="button" onClick={backToVenue} className="tl-vb-backlink" aria-label={`Back to full venue (leave ${focused.name})`}>
              <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Full venue view
            </button>
            {focused.booking === 'ga' && (
              <div className="tl-vb-stepper" role="group" aria-label={`Tickets for ${focused.name}`}>
                <button type="button" onClick={() => stepGa(-1)} disabled={gaOpen <= 0 || pending.has(`ga:${focused.id}`)} aria-label="One fewer ticket">
                  <Minus className="w-4 h-4" aria-hidden="true" />
                </button>
                <span aria-live="polite">{pending.has(`ga:${focused.id}`) ? '…' : gaHeld} <small>selected</small></span>
                <button type="button" onClick={() => stepGa(1)} disabled={gaHeld >= gaMax || pending.has(`ga:${focused.id}`)} aria-label="One more ticket">
                  <Plus className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        )}
        {/* Anchored to the map viewport (not the drawing), so they stay put while the plan pans or zooms */}
        <div className="tl-vb-zoom" role="group" aria-label="Map zoom">
          <div className="tl-vb-zoom-pair">
            <button type="button" onClick={() => mapRef.current?.zoomIn()} aria-label="Zoom in" title="Zoom in"><Plus className="w-4 h-4" aria-hidden="true" /></button>
            <button type="button" onClick={() => mapRef.current?.zoomOut()} aria-label="Zoom out" title="Zoom out"><Minus className="w-4 h-4" aria-hidden="true" /></button>
          </div>
        </div>
        <span className="tl-vb-hint tl-vb-hide-sm">Drag to move · Ctrl + scroll to zoom</span>
        {popInfo && (
          <SeatPopover
            key={pop.key}
            info={popInfo}
            image={popImage}
            busy={pending.has(pop.key)}
            onSelect={selectFromPop}
            onRemove={removeFromPop}
            onClose={closePop}
          />
        )}
      </div>
      )}

      {/* Only problems are shown on the page; confirmations ("Row F, seat 7 reserved…") are announced to screen readers */}
      {notice && (notice.tone === 'warn' || notice.tone === 'error') && <p className={`tl-bk-notice is-${notice.tone}`} role={notice.tone === 'error' ? 'alert' : undefined}>{notice.text}</p>}
      <div className="tl-vb-foot">
        {!show3d && <SeatLegend />}
        <button type="button" className="tl-bk-link" onClick={() => setListOpen((o) => !o)} aria-expanded={listOpen}>
          <List className="w-3.5 h-3.5" aria-hidden="true" /> {listOpen ? 'Hide section list' : 'Browse sections as a list'}
        </button>
      </div>
      {listOpen && (
        <ul className="tl-vb-list" aria-label="Sections">
          {layout.sections.map((s) => {
            const m = sectionInfo(s);
            return (
              <li key={s.id}>
                <button type="button" onClick={() => openSection(s, { fromKeyboard: true })}>
                  <strong>{s.name}</strong>
                  <span>{m.price} · {m.status === 'soldout' ? 'Sold out' : `${m.available} ${m.unit}${m.available === 1 ? '' : 's'} available`}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="tl-sr" role="status" aria-live="polite">{announce}</p>
    </div>
  );
}
