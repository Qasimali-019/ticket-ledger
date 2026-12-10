import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import usePaymentMethods from '../hooks/usePaymentMethods';
import SafepayTestCard from '../components/payments/SafepayTestCard';
import api from '../utils/api';
import { Link, useNavigate, useNavigationType } from 'react-router-dom';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { useAuth } from '../context/AuthContext';
import {
  ShieldCheck, Tag, Search, Filter, ArrowUpRight, CheckCircle2, AlertTriangle, CalendarDays, MapPin, Ticket as TicketIcon, CreditCard, Lock, Wallet, X,
} from 'lucide-react';
import HomeHeader from '../components/home/HomeHeader';
import AccountHero from '../components/account/AccountHero';
import { HeroWave, NeonBrandTicket } from '../components/account/StageArt';
import '../components/account/account.css';
import '../components/account/accountStage.css';
import '../components/account/bookings.css';
import SiteFooter from '../components/home/SiteFooter';
import { HERO_IMAGE } from '../components/home/homeData';
import { getEventVisual } from '../utils/eventMedia';
import { formatEventDate, formatEventTime } from '../utils/eventTime';
import { initAccountMotion } from '../components/account/accountMotion';
import { RESALE_CITIES } from '../components/resale/resaleContent';
import '../components/home/home.css';
import '../components/resale/resale.css';

const API_BASE = `${import.meta.env.VITE_API_URL || 'http://localhost:5000'}/api`;
const SCROLL_KEY = 'tl-resale-scroll';
const PER_LOAD = 4;
const hideBroken = (e) => e.currentTarget.classList.add('is-broken');
const rupees = (n) => `Rs. ${Number(n).toLocaleString()}`;

const markupLabel = (pct) => (pct > 0 ? `+${pct}% on face value` : pct < 0 ? `${pct}% below face value` : 'At face value');

/** One listing, in the same card as the Tickets pages: the event, the seat, the price against its face value. */
function ResaleCard({ item, index, isOwner, onBuy }) {
  const { event, seat, seller } = item;
  return (
    <article className="tl-nb">
      <div className="tl-nb-photo">
        <img src={getEventVisual(event, index).image} alt="" loading="lazy" decoding="async" onError={hideBroken} />
      </div>
      <div className="tl-nb-body">
        <p className="tl-nb-tags">
          <span className="tl-nb-status">Within 110% cap</span>
          {isOwner && <span className="tl-nb-status is-listed">Your listing</span>}
        </p>
        <h3>{event?.name}</h3>
        <p className="tl-nb-line"><CalendarDays aria-hidden="true" /> {event?.date ? formatEventDate(event.date, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Date to be announced'}{event?.time ? ` • ${formatEventTime(event.time)}` : ''}</p>
        <p className="tl-nb-line"><MapPin aria-hidden="true" /> {[event?.venue, event?.city].filter(Boolean).join(', ')}</p>
        <dl className="tl-nb-facts">
          <div><dt>{seat?.tierName || 'Standard'}</dt><dd><TicketIcon aria-hidden="true" /> Row {seat?.row || 'GA'}, Seat {seat?.seatNumber}</dd></div>
          <div><dt>Resale price</dt><dd>{rupees(item.resalePrice)}</dd></div>
        </dl>
        <p className="tl-rs-terms">Face value {rupees(item.originalPrice)} · limit {rupees(item.maxAllowedCeiling)} · {markupLabel(item.markupPercent)}</p>
        <div className="tl-rs-card-foot">
          <p>Sold by <strong>{isOwner ? 'you' : seller?.name || 'Verified Fan'}</strong></p>
          {isOwner ? <Link to="/my-nfts" className="tl-nb-open">Manage</Link> : <button type="button" className="tl-nb-open" onClick={onBuy}>Buy Ticket</button>}
        </div>
      </div>
    </article>
  );
}

export default function ResaleMarketplace() {
  const { user, token, isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const rootRef = useRef(null);
  const pageRef = useRef(null);
  const requestRef = useRef(0);

  const [listings, setListings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCity, setSelectedCity] = useState('');
  const [maxPriceFilter, setMaxPriceFilter] = useState('');
  // Whether the listings on screen were fetched with any filter (the inputs may hold unapplied edits)
  const [filtersApplied, setFiltersApplied] = useState(false);

  // Purchase modal states
  const [selectedListing, setSelectedListing] = useState(null);
  const [purchasing, setPurchasing] = useState(false);
  const [purchaseSuccess, setPurchaseSuccess] = useState(null);
  const [purchaseError, setPurchaseError] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('SAFEPAY');
  // Synchronous guard: a double click fires twice before `purchasing` re-renders the button as disabled
  const purchasingRef = useRef(false);

  const [visible, setVisible] = useState(PER_LOAD);

  // Fetch listings. `overrides` lets Reset fetch with cleared filters before the state update lands.
  // Only the newest request may update the page, so quick filter changes can't show stale results.
  const fetchListings = async (overrides = {}) => {
    const { search = searchQuery, city = selectedCity, maxPrice = maxPriceFilter } = overrides;
    const id = ++requestRef.current;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (search) params.append('search', search);
      if (city) params.append('city', city);
      if (maxPrice) params.append('maxPrice', maxPrice);

      const res = await fetch(`${API_BASE}/resale/market?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Failed to fetch resale tickets');
      if (id === requestRef.current) {
        setListings(data.data?.listings || []);
        setFiltersApplied(Boolean(search || city || maxPrice));
      }
    } catch (err) {
      if (id === requestRef.current) setError(err.message);
    } finally {
      if (id === requestRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    fetchListings();
  }, [selectedCity]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    fetchListings();
  };

  const handleReset = () => {
    setSearchQuery('');
    setMaxPriceFilter('');
    // Changing the city refetches through the effect above; otherwise fetch here with the cleared values
    if (selectedCity) setSelectedCity('');
    else fetchListings({ search: '', city: '', maxPrice: '' });
  };

  const handleBuyTicket = async () => {
    if (!isAuthenticated) {
      navigate('/login');
      return;
    }

    if (!selectedListing || purchasingRef.current) return;

    purchasingRef.current = true;
    setPurchasing(true);
    setPurchaseError('');

    try {
      const res = await fetch(`${API_BASE}/resale/buy/${selectedListing.id}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ paymentMethod }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || 'Secondary ticket purchase failed');
      }

      // Paid on Safepay's page; the server verifies the payment, then moves the ticket and its NFT
      // (pages/SafepayReturn.jsx, type "resale")
      const checkoutUrl = data.data?.paymentParams?.checkoutUrl;
      if (checkoutUrl) {
        window.location.assign(checkoutUrl);
        return;
      }
      setPurchaseSuccess(data.data);
      fetchListings();
    } catch (err) {
      setPurchaseError(err.message);
      // The listing may have just sold or been cancelled; show current availability behind the dialog
      fetchListings();
    } finally {
      purchasingRef.current = false;
      setPurchasing(false);
    }
  };

  const openPurchase = (item) => {
    if (!isAuthenticated) {
      navigate('/login');
      return;
    }
    setSelectedListing(item);
    setPurchaseSuccess(null);
    setPurchaseError('');
  };

  // Header behaviour at the footer, as on the account pages; nothing on this page locks while scrolling
  useLayoutEffect(() => {
    const mm = initAccountMotion(rootRef.current, { scenes: false });
    return () => mm.revert();
  }, []);

  // A fresh visit starts at the top. Back/forward (and reload) return to the previous position once the
  // listings have loaded and the scenes are measured, so the page never lands mid-scene at the wrong spot.
  const pendingRestoreRef = useRef(null);
  useEffect(() => {
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    const saved = Number(sessionStorage.getItem(SCROLL_KEY));
    const reload = performance.getEntriesByType('navigation')[0]?.type === 'reload';
    if ((navigationType === 'POP' || reload) && saved > 0) pendingRestoreRef.current = saved;
    else window.scrollTo({ top: 0, behavior: 'instant' });
    const save = () => sessionStorage.setItem(SCROLL_KEY, String(Math.round(window.scrollY)));
    window.addEventListener('pagehide', save);
    return () => {
      save();
      window.removeEventListener('pagehide', save);
      window.history.scrollRestoration = previous;
    };
  }, []);

  // Loaded cards change the page height: measure again, then go back to the saved position
  useEffect(() => {
    if (loading) return undefined;
    const frame = requestAnimationFrame(() => {
      ScrollTrigger.refresh();
      if (pendingRestoreRef.current != null) {
        window.scrollTo({ top: pendingRestoreRef.current, behavior: 'instant' });
        pendingRestoreRef.current = null;
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [loading, listings.length, visible, error]);

  const scrollToListings = useCallback(() => {
    const el = document.getElementById('listings');
    if (!el) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY, behavior: reduce ? 'instant' : 'smooth' });
    el.focus({ preventScroll: true });
  }, []);

  const lowestPrice = useMemo(
    () => (listings.length ? Math.min(...listings.map((l) => Number(l.resalePrice))) : null),
    [listings]
  );

  return (
    <div ref={rootRef} className="tl-home tl-resale tl-acct tl-acct--stage is-one-line">
      {/* Categories live on Explore Events, so the menu's Categories item goes there */}
      <HomeHeader pageRef={pageRef} onCategories={() => navigate('/events')} />

      <div ref={pageRef}>
        <AccountHero
          title={['Fan', 'resale']}
          tagline="Sell safely. Buy fairly."
          intro="Fan-to-fan tickets, capped at 110% of face value."
          image={HERO_IMAGE.src}
          heroArt={<><NeonBrandTicket /><HeroWave /></>}
          stats={loading && listings.length === 0 ? [] : [
            { value: error ? '—' : listings.length, label: filtersApplied ? 'Matching Tickets' : 'Tickets Listed', icon: TicketIcon },
            { value: !error && lowestPrice != null ? rupees(lowestPrice) : '—', label: 'Lowest Price', icon: Tag },
          ]}
          actions={
            <>
              <Link to="/wallet" className="tl-stage-btn">List a Ticket</Link>
              <button type="button" className="tl-stage-btn is-outline" onClick={scrollToListings}>Browse Tickets</button>
              <Link to="/my-nfts" className="tl-stage-btn is-outline">My Listings</Link>
            </>
          }
        />

        {/* ---------- 2. Live listings ---------- */}
        <section id="listings" className="tl-acct-section tl-acct-section--dark tl-rs-market" tabIndex={-1} aria-labelledby="tl-rs-market-title">
          <div className="tl-acct-section-head">
            <p className="tl-eyebrow">On sale now</p>
            <h2 id="tl-rs-market-title" className="tl-acct-section-title">Tickets from fans</h2>
            <p className="tl-acct-section-aside">Every price is capped at 110% of face value. Listings disappear as soon as they sell or the seller takes them down.</p>
          </div>

          <form className="tl-filter-bar tl-rs-filters" onSubmit={handleSearchSubmit} role="search" aria-label="Filter resale tickets">
            <label className="tl-pill tl-pill--wide">
              <Search className="w-4 h-4" aria-hidden="true" />
              <span className="tl-pill-text">
                <span className="tl-pill-label">search</span>
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="event, team, artist or venue"
                />
              </span>
            </label>
            <label className="tl-pill">
              <MapPin className="w-4 h-4" aria-hidden="true" />
              <span className="tl-pill-text">
                <span className="tl-pill-label">where</span>
                <select value={selectedCity} onChange={(e) => setSelectedCity(e.target.value)}>
                  <option value="">all of Pakistan</option>
                  {RESALE_CITIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </span>
            </label>
            <label className="tl-pill">
              <Wallet className="w-4 h-4" aria-hidden="true" />
              <span className="tl-pill-text">
                <span className="tl-pill-label">max price (PKR)</span>
                <input
                  type="number"
                  min="0"
                  inputMode="numeric"
                  value={maxPriceFilter}
                  onChange={(e) => setMaxPriceFilter(e.target.value)}
                  placeholder="any"
                />
              </span>
            </label>
            <div className="tl-rs-filter-actions">
              <button type="submit" className="tl-pill tl-pill--action">
                <Filter className="w-4 h-4" aria-hidden="true" /> Apply
              </button>
              <button type="button" className="tl-rs-reset" onClick={handleReset}>
                Reset
              </button>
            </div>
          </form>

          <p className="tl-rs-count" aria-live="polite">
            {loading ? 'Loading resale tickets…' : error ? '' : `${listings.length} ${listings.length === 1 ? 'ticket' : 'tickets'} available`}
          </p>

          {isAuthenticated && <WaitlistOffers listings={listings} onBuy={openPurchase} onChange={() => fetchListings()} />}

          {error && (
            <div className="tl-rs-alert" role="alert">
              <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span>{error}</span>
              <button type="button" className="tl-rs-alert-retry" onClick={() => fetchListings()}>Try again</button>
            </div>
          )}

          {loading && listings.length === 0 ? (
            <div className="tl-nb-grid" aria-busy="true" aria-label="Loading resale tickets">
              {[0, 1].map((i) => <div key={i} className="tl-nb tl-skeleton tl-rs-loading-card" aria-hidden="true" />)}
            </div>
          ) : !error && listings.length === 0 ? (
            <div className="tl-stage-empty">
              <span className="tl-stage-empty-icon" aria-hidden="true"><TicketIcon /></span>
              <h3>No resale tickets {filtersApplied ? 'match these filters' : 'right now'}</h3>
              <p>Check back later, or find tickets from the box office.</p>
              <Link to="/events" className="tl-stage-btn">Browse All Events</Link>
            </div>
          ) : listings.length > 0 ? (
            <>
              <div className={`tl-nb-grid tl-rs-grid${loading ? ' is-refreshing' : ''}`} aria-busy={loading}>
                {listings.slice(0, visible).map((item, i) => (
                  <ResaleCard key={item.id} item={item} index={i} isOwner={user?.id === item.seller?.id} onBuy={() => openPurchase(item)} />
                ))}
              </div>
              {listings.length > visible && (
                <div className="tl-nb-more">
                  <button type="button" className="tl-stage-btn is-outline" onClick={() => setVisible((n) => n + PER_LOAD)}>Load More</button>
                  <p role="status">Showing {visible} of {listings.length}</p>
                </div>
              )}
            </>
          ) : null}
        </section>

        <SiteFooter />
      </div>

      {selectedListing && (
        <PurchaseDialog
          listing={selectedListing}
          purchasing={purchasing}
          purchaseSuccess={purchaseSuccess}
          purchaseError={purchaseError}
          paymentMethod={paymentMethod}
          setPaymentMethod={setPaymentMethod}
          onConfirm={handleBuyTicket}
          onClose={() => setSelectedListing(null)}
        />
      )}
    </div>
  );
}

/**
 * Waitlist turns (scope 6.8): a listed ticket is reserved for the waitlisted customers one at a time, for a
 * limited window. Shows the signed-in customer's live offers with Buy and Pass (passing moves it to the next person).
 */
function WaitlistOffers({ listings, onBuy, onChange }) {
  const [offers, setOffers] = useState([]);
  const [busy, setBusy] = useState(null);
  const load = useCallback(() => {
    api.get('/resale/offers').then((r) => setOffers((r.data?.data?.offers || []).filter((o) => o.status === 'OFFERED' && new Date(o.expiresAt) > new Date()))).catch(() => setOffers([]));
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!offers.length) return null;
  const pass = async (id) => {
    setBusy(id);
    try { await api.post(`/resale/offers/${id}/decline`); } finally { setBusy(null); load(); onChange(); }
  };
  return (
    <div className="tl-rs-offers" role="region" aria-label="Tickets reserved for you">
      {offers.map((o) => {
        const listing = listings.find((l) => l.id === o.listing.id);
        const ev = o.listing.ticket?.event;
        const until = new Date(o.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        return (
          <div key={o.id} className="tl-rs-alert tl-rs-offer" role="status">
            <ShieldCheck className="w-5 h-5 shrink-0" aria-hidden="true" />
            <span><b>Your waitlist turn:</b> a ticket for {ev?.name} is reserved for you at {rupees(o.listing.resalePrice)} until {until}.</span>
            {listing && <button type="button" className="tl-btn tl-btn--green" onClick={() => onBuy(listing)}>Buy now</button>}
            <button type="button" className="tl-btn tl-btn--ghost" disabled={busy === o.id} onClick={() => pass(o.id)}>Pass to next</button>
          </div>
        );
      })}
    </div>
  );
}

// Resale is paid through Safepay (services/resaleService.js). The earlier options, hidden rather than deleted:
// { value: 'TEST_INSTANT', label: '1-Click Test', icon: <CreditCard className="w-4 h-4" aria-hidden="true" /> },
// { value: 'JAZZCASH', label: 'JazzCash', icon: <span className="tl-rs-pay-mark">JC</span> },
// { value: 'EASYPAISA', label: 'EasyPaisa', icon: <span className="tl-rs-pay-mark">EP</span> },
const PAYMENT_OPTIONS = [
  { value: 'SAFEPAY', label: 'Safepay', icon: <CreditCard className="w-4 h-4" aria-hidden="true" /> },
];

/**
 * Purchase confirmation. Locks page scroll on <body> (the same lock the header menu uses, so sticky scenes
 * stay in place), traps focus, closes on Escape unless a purchase is in flight, and returns focus on close.
 */
function PurchaseDialog({ listing, purchasing, purchaseSuccess, purchaseError, paymentMethod, setPaymentMethod, onConfirm, onClose }) {
  const available = usePaymentMethods();
  const dialogRef = useRef(null);

  useEffect(() => {
    const returnTo = document.activeElement;
    const body = document.body;
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;
    const prevOverflow = body.style.overflow;
    const prevPadding = body.style.paddingRight;
    body.style.overflow = 'hidden';
    if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;
    dialogRef.current?.querySelector('[data-autofocus]')?.focus({ preventScroll: true });
    return () => {
      body.style.overflow = prevOverflow;
      body.style.paddingRight = prevPadding;
      returnTo?.focus?.({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !purchasing) {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const items = [...dialogRef.current.querySelectorAll('a[href], button:not([disabled])')];
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [purchasing, onClose]);

  const seatLine = `${listing.seat?.tierName} · Row ${listing.seat?.row} · Seat #${listing.seat?.seatNumber}`;

  return (
    <div className="tl-rs-modal" onMouseDown={(e) => e.target === e.currentTarget && !purchasing && onClose()}>
      <div ref={dialogRef} className="tl-rs-dialog" role="dialog" aria-modal="true" aria-labelledby="tl-rs-dialog-title">
        <div className="tl-rs-dialog-head">
          <div>
            <p className="tl-eyebrow"><ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" /> Fan resale purchase</p>
            <h2 id="tl-rs-dialog-title">{purchaseSuccess ? 'Ticket transferred' : 'Buy this ticket'}</h2>
          </div>
          <button type="button" className="tl-rs-close" onClick={onClose} disabled={purchasing} aria-label="Close">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {purchaseSuccess ? (
          <div className="tl-rs-dialog-body">
            <div className="tl-rs-success">
              <CheckCircle2 className="w-8 h-8" aria-hidden="true" />
              <p>
                The ticket is now in your account. The seller’s QR code no longer works and a new signed QR has been issued to you.
              </p>
            </div>
            <dl className="tl-rs-summary">
              <div><dt>Event</dt><dd>{purchaseSuccess.ticket?.event?.name || listing.event.name}</dd></div>
              <div><dt>Seat</dt><dd>{seatLine}</dd></div>
              <div><dt>Paid</dt><dd>{rupees(listing.resalePrice)}</dd></div>
            </dl>
            <div className="tl-rs-dialog-actions">
              <Link to="/wallet" className="tl-btn tl-btn--green" data-autofocus>
                View my tickets <ArrowUpRight className="w-4 h-4" aria-hidden="true" />
              </Link>
              <button type="button" className="tl-btn tl-btn--ghost" onClick={onClose}>Done</button>
            </div>
          </div>
        ) : (
          <div className="tl-rs-dialog-body">
            <div className="tl-rs-summary-head">
              <strong>{listing.event.name}</strong>
              <span><MapPin className="w-3.5 h-3.5" aria-hidden="true" /> {listing.event.venue}, {listing.event.city}</span>
              <span>{seatLine}</span>
            </div>

            <dl className="tl-rs-summary">
              <div><dt>Face value</dt><dd>{rupees(listing.originalPrice)}</dd></div>
              <div><dt>Resale price</dt><dd>{rupees(listing.resalePrice)}</dd></div>
              <div><dt>Markup</dt><dd>{listing.markupPercent > 0 ? '+' : ''}{listing.markupPercent}% (capped at +10%)</dd></div>
              <div className="tl-rs-summary-total"><dt>Total due</dt><dd>{rupees(listing.resalePrice)}</dd></div>
            </dl>

            <fieldset className="tl-rs-pay">
              <legend>Payment method</legend>
              <div className="tl-rs-pay-grid">
                {/* Card, bank account or wallet on Safepay's secure page; the ticket moves after the server verified it */}
                {PAYMENT_OPTIONS.map((opt) => {
                  const off = !available?.[opt.value]?.available;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={paymentMethod === opt.value}
                      className="tl-rs-pay-opt"
                      onClick={() => setPaymentMethod(opt.value)}
                      disabled={purchasing || off}
                      title={off ? 'Not available right now' : undefined}
                    >
                      {opt.icon}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {purchaseError && (
              <div className="tl-rs-alert" role="alert">
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{purchaseError}</span>
              </div>
            )}

            <p className="tl-bk-muted">You pay on Safepay. The ticket and its NFT move to you once the payment is confirmed, and the seller’s QR stops working.</p>
            <SafepayTestCard methods={available} />
            {available && !available.SAFEPAY?.available && <p className="tl-bk-muted" role="status">Buying resale tickets is not available right now.</p>}
            <button type="button" disabled={purchasing || !available?.SAFEPAY?.available} onClick={onConfirm} className="tl-btn tl-btn--green tl-rs-confirm" data-autofocus>
              {purchasing ? (
                <>
                  <span className="tl-rs-spinner" aria-hidden="true" />
                  <span>Opening Safepay…</span>
                </>
              ) : (
                <>
                  <Lock className="w-4 h-4" aria-hidden="true" />
                  <span>Pay with Safepay · {rupees(listing.resalePrice)}</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
