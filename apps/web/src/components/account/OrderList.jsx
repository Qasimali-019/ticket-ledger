import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle, ArrowRight, Calendar, Check, CheckCircle2, ChevronLeft, ChevronRight, Clock, Eye,
  MapPin, MoreHorizontal, RotateCcw, Search, ShoppingBag, SlidersHorizontal, X, XCircle,
} from 'lucide-react';
import OrderActions, { canManage } from './BookingTools';
import { getEventVisual } from '../../utils/eventMedia';
import { formatEventDate, formatEventTime } from '../../utils/eventTime';
import { haystack, matchesQuery } from './AccountSearch';
import './orders.css';

/*
 * Orders list (My bookings): Purchases / Upcoming / Past events tabs, search, a status filter, compact rows
 * (photo, event, status, amount, actions) and numbered pages. Each row has View (the order's page) and a round actions
 * button that opens a small pop-up: send as a gift, give to my group, change seat, download the invoice.
 */
const PER_PAGE = 8;
// When an event's own photo does not load
const FALLBACK_IMG = 'https://images.unsplash.com/photo-1501386761578-eac5c94b800a?auto=format&fit=crop&w=400&q=70';
const ICON = { ok: CheckCircle2, wait: Clock, done: Check, bad: XCircle, muted: RotateCcw };

/** Status pill and note for an order, from its payment status and whether the event is over. */
export function orderStatus(order, past) {
  const used = (order.tickets || []).some((t) => t.status === 'SCANNED');
  switch (order.status) {
    case 'SUCCESSFUL': return past ? { key: 'COMPLETED', label: 'Completed', note: used ? 'Event attended' : 'Event ended', tone: 'done' } : { key: 'CONFIRMED', label: 'Confirmed', note: 'Ticket ready', tone: 'ok' };
    case 'PENDING': return { key: 'PENDING', label: 'Pending', note: 'Processing payment', tone: 'wait' };
    case 'FAILED': return { key: 'FAILED', label: 'Failed', note: 'Payment issue', tone: 'bad' };
    case 'REFUNDED': return { key: 'REFUNDED', label: 'Refunded', note: 'Money returned', tone: 'muted' };
    case 'PARTIALLY_REFUNDED': return { key: 'REFUNDED', label: 'Part refunded', note: 'Some tickets refunded', tone: 'muted' };
    default: return { key: order.status, label: order.status, note: '', tone: 'muted' };
  }
}

const FILTERS = [['ALL', 'All statuses'], ['CONFIRMED', 'Confirmed'], ['PENDING', 'Pending'], ['COMPLETED', 'Completed'], ['REFUNDED', 'Refunded'], ['FAILED', 'Failed']];
const isPast = (o) => (o.event?.date ? new Date(o.event.date).getTime() + 86400000 < Date.now() : false);
const orderText = (o) => haystack(o.event?.name, o.event?.venue, o.event?.city, o.event?.type, o.id, o.id?.slice(0, 8), o.invoiceNumber, o.paymentMethod, o.status,
  ...(o.tickets || []).map((t) => [t.seat?.section, t.seat?.row && `row ${t.seat.row}`, t.seat?.seatNumber && `seat ${t.seat.seatNumber}`, t.seat?.tier?.name].filter(Boolean).join(' ')));

/** Page numbers with gaps: 1 … 4 5 6 … 12 */
function pageList(page, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i);
  const set = new Set([0, pages - 1, page - 1, page, page + 1].filter((p) => p >= 0 && p < pages));
  const out = [];
  [...set].sort((a, b) => a - b).forEach((p, i, arr) => { if (i && p - arr[i - 1] > 1) out.push(`gap-${p}`); out.push(p); });
  return out;
}

function FilterMenu({ value, onChange }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const down = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const key = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <div ref={ref} className="tl-ol-filter">
      <button type="button" className={`tl-ol-filter-btn${value !== 'ALL' ? ' is-on' : ''}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <SlidersHorizontal className="w-4 h-4" aria-hidden="true" /> {value === 'ALL' ? 'Filter' : FILTERS.find((f) => f[0] === value)?.[1]}
      </button>
      {open && (
        <div className="tl-ol-menu" role="menu">
          {FILTERS.map(([k, l]) => (
            <button key={k} type="button" role="menuitemradio" aria-checked={value === k} onClick={() => { onChange(k); setOpen(false); }}>
              {l}{value === k && <Check className="w-4 h-4" aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function OrderList({ orders, user, gifts, onChanged }) {
  const [tab, setTab] = useState('all'); // all | upcoming | past
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('ALL');
  const [page, setPage] = useState(0);
  const [acting, setActing] = useState(null); // the order whose actions pop-up is open
  const [notice, setNotice] = useState('');
  const top = useRef(null);
  useEffect(() => { setPage(0); }, [tab, query, status]);

  const counts = useMemo(() => ({ all: orders.length, upcoming: orders.filter((o) => !isPast(o)).length, past: orders.filter(isPast).length }), [orders]);
  const shown = useMemo(() => orders.filter((o) => {
    const past = isPast(o);
    if (tab === 'upcoming' && past) return false;
    if (tab === 'past' && !past) return false;
    if (status !== 'ALL' && orderStatus(o, past).key !== status) return false;
    return !query.trim() || matchesQuery(orderText(o), query);
  }), [orders, tab, status, query]);

  const pages = Math.max(1, Math.ceil(shown.length / PER_PAGE));
  const now = Math.min(page, pages - 1);
  const rows = shown.slice(now * PER_PAGE, (now + 1) * PER_PAGE);
  const go = (p) => { setPage(p); top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); };

  return (
    <div className="tl-ol" ref={top}>
      <div className="tl-ol-bar">
        <div className="tl-ol-tabs" role="tablist" aria-label="Orders">
          {[['all', 'Purchases', ShoppingBag], ['upcoming', 'Upcoming', Calendar], ['past', 'Past events', Clock]].map(([k, l, I]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)}>
              <I className="w-4 h-4" aria-hidden="true" /> {l} <span>({counts[k]})</span>
            </button>
          ))}
        </div>
        <div className="tl-ol-tools">
          <label className="tl-ol-search">
            <span className="sr-only">Search your orders</span>
            <input id="orders-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search your orders..." />
            <Search className="w-4 h-4" aria-hidden="true" />
          </label>
          <FilterMenu value={status} onChange={setStatus} />
        </div>
      </div>

      {notice && (
        <p className="tl-ol-notice" role="status"><CheckCircle2 className="w-4 h-4" aria-hidden="true" /> <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} aria-label="Dismiss"><X className="w-4 h-4" aria-hidden="true" /></button></p>
      )}

      {shown.length === 0 ? (
        <p className="tl-ol-empty">
          No orders match these filters.
          <button type="button" onClick={() => { setQuery(''); setStatus('ALL'); setTab('all'); }}>Show all orders</button>
        </p>
      ) : (
        <ul className="tl-ol-list">
          {rows.map((order) => {
            const ev = order.event || {};
            const past = isPast(order);
            const st = orderStatus(order, past);
            const Icon = ICON[st.tone] || AlertCircle;
            const time = formatEventTime(ev.time);
            const pending = order.status === 'PENDING';
            return (
              <li key={order.id} className="tl-ol-row">
                <div className="tl-ol-main">
                  <img className="tl-ol-thumb" src={getEventVisual(ev).imageUrl} alt="" loading="lazy" onError={(e) => { const img = e.currentTarget; if (img.dataset.fallback) img.style.visibility = 'hidden'; else { img.dataset.fallback = '1'; img.src = FALLBACK_IMG; } }} />
                  <div className="tl-ol-event">
                    <h3>{ev.name || 'Event'}</h3>
                    <p><Calendar className="w-3.5 h-3.5" aria-hidden="true" /> {ev.date ? formatEventDate(ev.date, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Date to be announced'}{time ? ` • ${time}` : ''}</p>
                    <p><MapPin className="w-3.5 h-3.5" aria-hidden="true" /> {[ev.venue, ev.city].filter(Boolean).join(', ')}</p>
                  </div>
                  <div className={`tl-ol-status is-${st.tone}`}>
                    <span className="tl-ol-status-icon" aria-hidden="true"><Icon className="w-4 h-4" /></span>
                    <span><strong>{st.label}</strong><small>{st.note}</small></span>
                  </div>
                  <div className="tl-ol-amount">
                    <strong>PKR {Number(order.totalAmount || 0).toLocaleString()}</strong>
                    <small>Order #{order.invoiceNumber || order.id.slice(0, 8).toUpperCase()}</small>
                  </div>
                  <div className="tl-ol-actions">
                    <Link to={`/bookings/${order.id}/confirmation`} className={`tl-ol-btn${pending ? ' is-track' : ''}`}>
                      {pending ? <>Track order <ArrowRight className="w-4 h-4" aria-hidden="true" /></> : <><Eye className="w-4 h-4" aria-hidden="true" /> View</>}
                    </Link>
                    {canManage(order) && (
                      <button type="button" className="tl-ol-act" onClick={() => setActing(order)} aria-haspopup="dialog" aria-label={`Actions for ${ev.name || 'this order'}`} title="Gift, group, change seat, invoice">
                        <MoreHorizontal className="w-5 h-5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {acting && <OrderActions order={acting} userId={user?.id} gifts={gifts} onClose={() => setActing(null)} onDone={(text) => { setNotice(text); onChanged?.(); }} />}

      {shown.length > 0 && (
        <nav className="tl-ol-pager" aria-label="Order pages">
          <p aria-live="polite">Showing {now * PER_PAGE + 1} – {Math.min(shown.length, (now + 1) * PER_PAGE)} of {shown.length} order{shown.length === 1 ? '' : 's'}</p>
          <div>
            <button type="button" onClick={() => go(now - 1)} disabled={now === 0} aria-label="Previous page"><ChevronLeft className="w-4 h-4" aria-hidden="true" /></button>
            {pageList(now, pages).map((p) => (typeof p === 'string'
              ? <span key={p} className="tl-ol-gap" aria-hidden="true">…</span>
              : <button key={p} type="button" className={p === now ? 'is-on' : ''} aria-current={p === now ? 'page' : undefined} onClick={() => go(p)}>{p + 1}</button>))}
            <button type="button" onClick={() => go(now + 1)} disabled={now >= pages - 1} aria-label="Next page"><ChevronRight className="w-4 h-4" aria-hidden="true" /></button>
          </div>
        </nav>
      )}
    </div>
  );
}

