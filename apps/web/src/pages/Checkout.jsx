import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Calendar, Check, ChevronRight, Clock, Lock, MapPin, RefreshCw, ShieldCheck, Tag, Trash2, X } from 'lucide-react';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, CardElement, useStripe, useElements } from '@stripe/react-stripe-js';
import { useDialog } from '../components/ui/DialogProvider';
import api from '../utils/api';
import usePaymentMethods, { firstAvailable } from '../hooks/usePaymentMethods';
import SafepayTestCard from '../components/payments/SafepayTestCard';
import { useAuth } from '../context/AuthContext';
import BookingShell, { BookingSteps } from '../components/booking/BookingShell';
import OrderConfirmedModal from '../components/booking/OrderConfirmedModal';
import PaymentProcessing from '../components/booking/PaymentProcessing';
import { formatClock, lineTitle, summaryLines } from '../components/venue/BookingSummary';
import { formatPkr } from '../components/venue/venueTheme';
import { getEventVisual } from '../utils/eventMedia';
import { useEventExtras } from '../components/event-detail/EventExtras';
import { formatEventDate, formatEventTime } from '../utils/eventTime';

const stripePromise = loadStripe(
  import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY ||
  'pk_test_51UNHhM4Ve73zHzr5tqCqRRooaoF8dNMnKcv6aQyRV2d8tbZhf4QvO2q6w65A1YCr1lhVkcd1OOY0wZRwfDedBiUy00w2gURSW4'
);

// Payment options; which ones can be used comes from the server (GET /api/payments/methods)
const METHODS = [
  // Hidden for now: only Safepay is offered. Uncomment a line to offer that method again (the server still supports them).
  // { value: 'STRIPE', label: 'Card', note: 'Visa / Mastercard, processed by Stripe' },
  { value: 'SAFEPAY', label: 'Safepay', note: 'Card, bank account or wallet on Safepay’s secure page' },
  // { value: 'MOCK', label: 'Test payment', note: 'Development only · no money is charged' },
  // { value: 'JAZZCASH', label: 'JazzCash', note: 'Mobile wallet' },
  // { value: 'EASYPAISA', label: 'EasyPaisa', note: 'Mobile wallet' },
];
// const PREFERRED = ['STRIPE', 'SAFEPAY', 'MOCK']; // restore together with the methods above
const PREFERRED = ['SAFEPAY'];
const WALLETS = new Set(['JAZZCASH', 'EASYPAISA']);
const digits = (v) => v.replace(/\D/g, '');
// "+92 300 1234567" and "0300-1234567" → "03001234567"
const normalizePhone = (v) => {
  const d = digits(v);
  return d.length === 12 && d.startsWith('92') ? `0${d.slice(2)}` : d;
};

/** Seats this customer holds, straight from the server (prices are the server's tier prices). */
async function loadReservation(eventId) {
  const { data } = await api.get(`/venues/event/${eventId}`);
  const d = data.data;
  if (d.layout) return { event: d.event, mine: d.mine || [], serverTime: d.serverTime, legacy: false };
  // Events still on the older seat grid
  const legacy = (await api.get(`/seats/event/${eventId}`)).data.data;
  return {
    event: legacy.event || d.event,
    mine: legacy.seats
      .filter((s) => s.isLockedByMe)
      .map((s) => ({ id: s.id, key: s.id, sectionId: s.section, section: s.section, row: s.row, seatNumber: s.seatNumber, kind: 'SEAT', lockedUntil: s.lockedUntil, tier: s.tier })),
    serverTime: new Date().toISOString(),
    legacy: true,
  };
}

// A discount code from a recovery reminder link (/events/:id?code=…) waits here until checkout
const codeKey = (eventId) => `tl_discount_${eventId}`;
const savedCode = (eventId) => {
  try {
    return sessionStorage.getItem(codeKey(eventId)) || '';
  } catch {
    return '';
  }
};
const saveCode = (eventId, code) => {
  try {
    if (code) sessionStorage.setItem(codeKey(eventId), code);
    else sessionStorage.removeItem(codeKey(eventId));
  } catch {
    /* storage unavailable */
  }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Payment processing stages, coloured in one by one as each is confirmed

const newAttemptKey = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `co-${Date.now()}-${Math.random().toString(36).slice(2)}`);

function paymentDetailsFor(method, params, form) {
  if (method === 'JAZZCASH') return { otpCode: form.otp, ppTxnRefNo: params.ppTxnRefNo };
  if (method === 'EASYPAISA') return { otpCode: form.otp, epOrderId: params.epOrderId };
  // The server checks the order's own PaymentIntent with Stripe; nothing from here is taken as proof of payment
  if (method === 'STRIPE') return { paymentIntentId: params.paymentIntentId };
  return { paymentTxId: params.mockTxId };
}

function validate(method, form) {
  const errors = {};
  const phone = normalizePhone(form.phone);
  if (WALLETS.has(method) || form.phone.trim()) {
    if (!/^03\d{9}$/.test(phone)) errors.phone = 'Enter a Pakistani mobile number like 03001234567.';
  }
  if (WALLETS.has(method) && !/^\d{6}$/.test(form.otp)) errors.otp = 'Enter the 6-digit code.';
  if (method === 'STRIPE') {
    if (!form.cardName.trim()) errors.cardName = 'Enter the name on the card.';
  }
  return errors;
}

// Row and seat columns of the review table, and the short seat list on the payment step
const seatPos = (l) => (l.type === 'ga' ? { row: '—', seat: 'General admission' } : l.type === 'table' ? { row: l.table, seat: 'Whole table' } : { row: l.row, seat: l.seat });
const seatShort = (l) => (l.type === 'ga' ? `${l.section} × ${l.qty}` : l.type === 'table' ? `${l.table} (whole table)` : l.type === 'tableSeat' ? `${l.row} · ${l.seat}` : `${l.row}${l.seat}`);

function Field({ id, label, error, hint, wide, ...input }) {
  return (
    <label className={`tl-co-field${wide ? ' tl-co-field--wide' : ''}`} htmlFor={id}>
      <span className="tl-bk-label">{label}</span>
      <input id={id} aria-invalid={error ? 'true' : undefined} aria-describedby={error ? `${id}-err` : hint ? `${id}-hint` : undefined} {...input} />
      {error ? <span id={`${id}-err`} className="tl-co-field-error">{error}</span> : hint ? <span id={`${id}-hint`} className="tl-bk-muted">{hint}</span> : null}
    </label>
  );
}


function CheckoutContent() {
  const stripe = useStripe();
  const elements = useElements();
  const [stripeFocused, setStripeFocused] = useState(false);
  const mountTime = useRef(Date.now());
  const clickCount = useRef(0);

  useEffect(() => {
    const handleGlobalClick = () => { clickCount.current++; };
    window.addEventListener('click', handleGlobalClick);
    window.simulateBot = () => {
      window.__simulateBot = true;
      console.log(' [TicketLedger Security] Bot attack telemetry triggered.');
      const btn = document.querySelector('button[type="submit"]');
      if (btn) btn.click();
    };
    return () => {
      window.removeEventListener('click', handleGlobalClick);
      delete window.simulateBot;
      delete window.__simulateBot;
    };
  }, []);

  const { id: paramId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const dialog = useDialog();
  const [removing, setRemoving] = useState(null); // line id being removed, or 'all'
  const eventId = paramId || location.state?.eventId || new URLSearchParams(location.search).get('event');

  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [loadError, setLoadError] = useState('');
  const [snap, setSnap] = useState(null);
  const [now, setNow] = useState(Date.now());
  const offset = useRef(0);

  const available = usePaymentMethods();
  const [method, setMethod] = useState(null);
  // The first method the server can take a payment with (card first); never one it refuses
  useEffect(() => {
    if (available && !available[method]?.available) setMethod(firstAvailable(available, PREFERRED));
  }, [available, method]);
  const [form, setForm] = useState({
    phone: user?.phone || '',
    otp: '',
    cardName: user?.name || '',
    cardNumber: '4242 4242 4242 4242',
    cardExpiry: '12/28',
    cardCvc: '123',
  });
  const [fieldErrors, setFieldErrors] = useState({});
  const [phase, setPhase] = useState('idle'); // idle | reserving | paying
  const [step, setStep] = useState('review');
  const [procStage, setProcStage] = useState(0); // 0 paying · 1 verifying · 2 issuing · 3 all confirmed // review (seats, prices, total) → payment (method, pay)
  const [problem, setProblem] = useState(null); // { tone, kind, text }
  const [serverTotal, setServerTotal] = useState(null);
  const [confirmed, setConfirmed] = useState(null); // { order, receipt } once the payment is confirmed
  const inFlight = useRef(false);
  const orderRef = useRef(null); // { id, method, keys, code, total, params }
  const leavingRef = useRef(false); // on the way to Safepay: keep the processing overlay up
  // Back from Safepay with the browser's back button (page restored from cache): clear the overlay
  useEffect(() => {
    const onShow = (e) => {
      if (e.persisted && leavingRef.current) {
        leavingRef.current = false;
        inFlight.current = false;
        setPhase('idle');
      }
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);
  // One Idempotency-Key per checkout attempt (same seats and code): a retry after a timeout or a double click
  // reaches the same order on the server instead of creating another
  const attemptRef = useRef(null); // { sig, key }
  // Discount code: what is typed, and what the server accepted for these seats
  const [codeInput, setCodeInput] = useState(() => new URLSearchParams(location.search).get('code') || savedCode(eventId));
  const [discount, setDiscount] = useState(null); // { code, discount, total, label }
  const [codeError, setCodeError] = useState('');
  const [applying, setApplying] = useState(false);
  const autoApplied = useRef(false);
  // The event's terms: accepted with a checkbox when the organizer set some
  const extras = useEventExtras(eventId);
  const terms = extras?.policies?.terms || null;
  const [acceptTerms, setAcceptTerms] = useState(false);
  const formRef = useRef(null);
  const problemRef = useRef(null);

  const refresh = useCallback(async () => {
    if (!eventId) return null;
    try {
      const d = await loadReservation(eventId);
      offset.current = new Date(d.serverTime).getTime() - Date.now();
      setSnap(d);
      setStatus('ready');
      return d;
    } catch (e) {
      setLoadError(e.response?.data?.message || 'We couldn’t load your reservation.');
      setStatus('error');
      return null;
    }
  }, [eventId]);

  useEffect(() => {
    if (isAuthenticated) refresh();
  }, [isAuthenticated, refresh]);

  useEffect(() => {
    if (user) setForm((f) => ({ ...f, phone: f.phone || user.phone || '', cardName: f.cardName || user.name || '' }));
  }, [user]);

  const mine = useMemo(() => snap?.mine || [], [snap]);
  const lines = useMemo(() => summaryLines(mine), [mine]);
  const subtotal = lines.reduce((n, l) => n + l.total, 0);
  // The server's price for these seats: discount (code or group), service fee, tax, total
  const [pricing, setPricing] = useState(null);
  const expectedTotal = pricing?.total ?? (discount ? discount.total : subtotal);
  const total = serverTotal ?? expectedTotal;
  const keys = useMemo(() => mine.map((m) => m.id).sort().join(','), [mine]);

  // Check a code with the server for the seats held now
  const applyCode = useCallback(async (raw, { quiet = false } = {}) => {
    const code = String(raw || '').trim().toUpperCase();
    if (!code || !mine.length) return;
    setApplying(true);
    setCodeError('');
    try {
      const { data } = await api.post('/bookings/quote', { eventId, seatIds: mine.map((m) => m.id), code });
      const d = data.data;
      setPricing(d);
      setDiscount({ code: d.code, discount: d.discount, total: d.total, applied: d.codeApplied !== false, label: d.type === 'PERCENT' ? `${d.value}% off` : `${formatPkr(d.value)} off` });
      setCodeInput(d.code);
      saveCode(eventId, d.code);
    } catch (err) {
      setDiscount(null);
      if (!quiet || err.response?.status === 400) setCodeError(err.response?.data?.message || 'We couldn’t check this code. Try again.');
    } finally {
      setApplying(false);
    }
  }, [eventId, mine]);
  // Price without a code (group discount, fees and tax still apply)
  const quote = useCallback(async () => {
    if (!mine.length) return;
    try {
      const { data } = await api.post('/bookings/quote', { eventId, seatIds: mine.map((m) => m.id) });
      setPricing(data.data);
    } catch {
      setPricing(null);
    }
  }, [eventId, mine]);
  const removeCode = () => {
    quote();
    setDiscount(null);
    setCodeInput('');
    setCodeError('');
    saveCode(eventId, '');
  };
  // A code from the reminder link is applied once the seats are known; a change of seats re-prices it
  useEffect(() => {
    if (!mine.length) return;
    if (!autoApplied.current) {
      autoApplied.current = true;
      if (codeInput) applyCode(codeInput, { quiet: true });
      else quote();
      return;
    }
    if (discount) applyCode(discount.code, { quiet: true });
    else quote();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);

  // Reservation countdown from the server's own expiry times
  const earliest = useMemo(() => {
    const t = mine.map((m) => new Date(m.lockedUntil).getTime()).filter(Number.isFinite);
    return t.length ? Math.min(...t) : null;
  }, [mine]);
  useEffect(() => {
    if (!earliest) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [earliest]);
  const secondsLeft = earliest ? Math.max(0, Math.round((earliest - (now + offset.current)) / 1000)) : null;
  const expired = secondsLeft === 0;

  // A new selection, method or code invalidates the server's quote
  useEffect(() => setServerTotal(null), [keys, method, discount?.code]);

  useEffect(() => {
    if (problem) problemRef.current?.focus();
  }, [problem]);

  if (!authLoading && !isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location.pathname, notice: 'Log in to complete your order. Your seats stay reserved until the timer ends.' }} />;
  }

  // Remove tickets from the order: the seats go back on sale (an unpaid checkout for them is retired)
  const release = async (lineKeys, id) => {
    if (removing || phase !== 'idle') return;
    setRemoving(id);
    setProblem(null);
    try {
      if (snap?.legacy) {
        for (const seatId of lineKeys) await api.post('/seats/unlock', { seatId });
      } else {
        await api.post(`/venues/event/${eventId}/holds/release`, { keys: lineKeys });
      }
      orderRef.current = null; // the next Confirm order prices a fresh order
      window.dispatchEvent(new Event('tl:holds-changed'));
      await refresh();
    } catch (err) {
      setProblem({ tone: 'error', kind: 'remove', text: err.response?.data?.message || 'We couldn’t remove that ticket. Please try again.' });
    } finally {
      setRemoving(null);
    }
  };
  const trackedCheckoutRef = useRef(false);
  useEffect(() => {
    if (eventId && mine.length > 0 && isAuthenticated && !trackedCheckoutRef.current) {
      trackedCheckoutRef.current = true;
      api.post('/behavior/track', {
        action: 'checkout_started',
        eventId,
        metadata: { seatCount: mine.length, cartValue: total },
      }).catch(() => { });
    }
  }, [eventId, mine.length, isAuthenticated, total]);

  const removeLine = (l) => release(l.keys, l.id);
  const discardAll = async () => {
    const ok = await dialog.confirm({
      tone: 'error',
      title: 'Discard all tickets?',
      message: `Your ${mine.length} reserved ticket${mine.length === 1 ? '' : 's'} will be released for other fans. You can choose seats again any time.`,
      confirmLabel: 'Discard tickets',
      cancelLabel: 'Keep them',
    });
    if (ok) {
      api.post('/behavior/track', {
        action: 'checkout_abandoned',
        eventId,
        metadata: { seatCount: mine.length, cartValue: total, reason: 'user_discarded_tickets' },
      }).catch(() => { });
      release(lines.flatMap((l) => l.keys), 'all');
    }
  };

  const setField = (k) => (e) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    if (fieldErrors[k]) setFieldErrors((fe) => ({ ...fe, [k]: undefined }));
  };

  const submit = async (e) => {
    e.preventDefault();
    if (inFlight.current || phase !== 'idle') return; // no double submissions
    if (expired) return setProblem({ tone: 'error', kind: 'expired', text: 'Your reservation has expired, so these seats were released.' });
    const errors = validate(method, form);
    setFieldErrors(errors);
    const first = Object.keys(errors)[0];
    if (first) {
      formRef.current?.querySelector(`#co-${first}`)?.focus();
      return;
    }

    if (terms && !acceptTerms) {
      setProblem({ tone: 'error', kind: 'validation', text: 'Please accept the event terms to continue.' });
      return;
    }
    inFlight.current = true;
    setProblem(null);
    let stage = 'initiate';
    try {
      let order = orderRef.current;
      const code = discount?.code || '';
      if (!order || order.method !== method || order.keys !== keys || order.code !== code) {
        setPhase('reserving');
        const durationSec = Math.max(0.1, (Date.now() - mountTime.current) / 1000);
        const clicksPerMin = Math.round((clickCount.current / Math.max(1, durationSec)) * 60) || 28;
        const isBotAttack = new URLSearchParams(window.location.search).has('bot') || window.__simulateBot === true;

        const telemetry = isBotAttack
          ? {
            checkoutDurationSeconds: 0.4,
            clicksPerMinute: 240,
            rapidSeatAttempts: 6,
            deviceSwitches: 2,
          }
          : {
            checkoutDurationSeconds: Number(durationSec.toFixed(1)),
            clicksPerMinute: Math.min(180, clicksPerMin),
            rapidSeatAttempts: 1,
            deviceSwitches: 0,
          };

        const sig = `${keys}|${code}`;
        if (attemptRef.current?.sig !== sig) attemptRef.current = { sig, key: newAttemptKey() };
        const { data } = await api.post('/bookings/initiate', {
          eventId,
          seatIds: mine.map((m) => m.id),
          paymentMethod: method,
          customerPhone: normalizePhone(form.phone) || undefined,
          discountCode: code || undefined,
          acceptTerms: terms ? acceptTerms : undefined,
          telemetry,
        }, { headers: { 'Idempotency-Key': attemptRef.current.key } });
        const d = data.data;
        if (d.alreadyPaid && !d.paymentParams) {
          // This exact checkout was already paid: show its confirmation
          navigate(`/bookings/${d.orderId}/confirmation`, { replace: true, state: { eventId } });
          return;
        }
        order = { id: d.orderId, method, keys, code, total: Number(d.totalAmount), params: d.paymentParams };
        orderRef.current = order;
        // The server prices the order; if that differs from what was shown, stop and let the customer review
        if (Math.abs(order.total - expectedTotal) > 0.009) {
          setServerTotal(order.total);
          setProblem({ tone: 'warn', kind: 'price', text: `The total was recalculated by the server: ${formatPkr(order.total)} (shown before: ${formatPkr(expectedTotal)}). Review the order and press Confirm order again to pay.` });
          return;
        }
      }

      stage = 'confirm';
      setProcStage(0);
      setPhase('paying');

      // Safepay: pay on Safepay's hosted page; it sends the customer back to /payment/safepay/return, where the
      // server checks the order's own tracker with Safepay. Nothing here counts as proof of payment.
      if (method === 'SAFEPAY' && !order.params?.alreadyPaid) {
        if (!order.params?.checkoutUrl) throw new Error('Safepay did not return a checkout page.');
        setPhase('redirecting');
        leavingRef.current = true;
        await wait(600);
        window.location.assign(order.params.checkoutUrl);
        return;
      }

      let paymentDetails = method === 'SAFEPAY' ? {} : paymentDetailsFor(method, order.params, form);

      // Handle real Stripe Sandbox checkout only when the API created a real PaymentIntent
      // (only that path returns paymentIntentId; the simulated fallback's clientSecret is unknown to Stripe)
      // Already paid at Stripe (a retry after the card went through): only the confirmation is left
      if (method === 'STRIPE' && order.params?.alreadyPaid) {
        paymentDetails = { paymentIntentId: order.params.paymentIntentId };
      } else if (method === 'STRIPE' && stripe && elements) {
        const cardElement = elements.getElement(CardElement);
        if (cardElement && order.params?.paymentIntentId && order.params?.clientSecret) {
          const stripeRes = await stripe.confirmCardPayment(order.params.clientSecret, {
            payment_method: {
              card: cardElement,
              billing_details: {
                name: form.cardName || user?.name || 'Customer',
                email: user?.email,
                phone: normalizePhone(form.phone) || undefined,
              },
            },
          });

          if (stripeRes.error) {
            setProblem({
              tone: 'error',
              kind: 'payment',
              text: stripeRes.error.message || 'Stripe card authorization failed. Please check the details and try again.',
            });
            inFlight.current = false;
            setPhase('idle');
            return;
          }

          // The server confirms the order only after checking this PaymentIntent with Stripe itself
          paymentDetails = { paymentIntentId: stripeRes.paymentIntent.id };
        }
      }

      // Paid at the gateway: the server now verifies it
      await wait(450);
      setProcStage(1);
      let res;
      try {
        res = await api.post('/bookings/confirm', { orderId: order.id, paymentDetails }, { timeout: 45000 });
      } catch (err) {
        // No answer from the server: the payment's outcome is unknown, so show the order's live status
        if (!err.response) {
          navigate(`/bookings/${order.id}/confirmation`, { replace: true, state: { eventId, pending: true } });
          return;
        }
        throw err;
      }
      const d = res.data.data;
      if (d.order?.status === 'SUCCESSFUL') {
        // Verified: tickets and QR codes issued; each stage shows Confirmed, then the "You're going" pop-up
        setProcStage(2);
        await wait(650);
        setProcStage(3);
        await wait(750);
        setConfirmed({ order: d.order, receipt: d.paymentReceipt });
        window.dispatchEvent(new Event('tl:holds-changed'));
      } else {
        navigate(`/bookings/${order.id}/confirmation`, { replace: true, state: { eventId, order: d.order, receipt: d.paymentReceipt } });
      }
    } catch (err) {
      const code = err.response?.status;
      const msg = err.response?.data?.message || 'Something went wrong. Please try again.';
      if (!err.response) {
        setProblem({ tone: 'error', kind: 'network', text: 'We couldn’t reach TicketLedger. Check your connection and try again — nothing has been charged.' });
      } else if (stage === 'initiate' && err.response?.data?.code === 'PAYMENT_ALREADY_RECEIVED' && err.response.data.orderId) {
        // An earlier checkout of these seats was paid: confirm that one instead of charging again
        orderRef.current = null;
        try {
          const done = await api.post('/bookings/confirm', { orderId: err.response.data.orderId, paymentDetails: {} }, { timeout: 45000 });
          setConfirmed({ order: done.data.data.order, receipt: done.data.data.paymentReceipt });
          window.dispatchEvent(new Event('tl:holds-changed'));
        } catch {
          navigate(`/bookings/${err.response.data.orderId}/confirmation`, { replace: true, state: { eventId, pending: true } });
        }
      } else if (stage === 'initiate' && err.response?.data?.field === 'discountCode') {
        setDiscount(null);
        setCodeError(msg);
        setProblem({ tone: 'error', kind: 'validation', text: `${msg} Remove the code or try another to continue.` });
      } else if (stage === 'initiate') {
        if (err.response?.data?.blockedByRules || err.response?.data?.blockedByAI) {
          const anomalies = err.response?.data?.data?.anomalyFactors?.join(' • ') || '';
          setProblem({ tone: 'error', kind: 'blocked', text: `🚨 ${msg} ${anomalies ? `(Signals: ${anomalies})` : ''}` });
        }
        else if (code === 409) {
          setProblem({ tone: 'error', kind: 'reservation', text: msg });
          await refresh();
        } else setProblem({ tone: 'error', kind: 'validation', text: msg });
      } else if (code === 409 || /cancelled or expired/i.test(msg)) {
        orderRef.current = null;
        setProblem({ tone: 'error', kind: 'expired', text: msg });
        await refresh();
      } else {
        // Payment declined: the order stays open, so trying again re-uses it
        setProblem({ tone: 'error', kind: 'payment', text: `Payment wasn’t completed: ${msg} Your seats are still reserved — check the details and try again, or choose another payment method.` });
      }
    } finally {
      // Leaving for Safepay: the overlay stays until the browser has navigated away
      if (!leavingRef.current) {
        inFlight.current = false;
        setPhase('idle');
      }
    }
  };

  // ---------- Render ----------
  const event = snap?.event;
  const time = formatEventTime(event?.time);
  const busy = phase !== 'idle';
  const urgent = secondsLeft != null && secondsLeft < 60;
  const seatsHref = `/events/${eventId}/seats`;

  const header = (
    <>
      <Link to={eventId ? seatsHref : '/events'} className="tl-bk-back">
        <ArrowLeft className="w-4 h-4" aria-hidden="true" /> {eventId ? 'Back to seats' : 'Explore events'}
      </Link>
      <header className="tl-bk-head tl-bk-rise">
        <div>
          <p className="tl-bk-kicker">{step === 'review' ? 'Step 1 · Review booking' : 'Step 2 · Payment'}</p>
          <h1 className="tl-bk-title">{step === 'review' ? 'Review' : 'Payment'}</h1>
        </div>
        <BookingSteps current={step} />
      </header>
    </>
  );

  if (!eventId || status === 'error' || (status === 'ready' && mine.length === 0)) {
    return (
      <BookingShell dark>
        {header}
        <section className="tl-bk-panel tl-co-status" aria-labelledby="co-empty">
          <h2 id="co-empty" className="tl-co-status-title">{status === 'error' ? 'Checkout unavailable' : 'No reserved tickets'}</h2>
          <p>{status === 'error' ? loadError : 'Your reservation may have expired, or no seats have been selected yet. Choose seats to start a new order.'}</p>
          <div className="tl-co-actions">
            {eventId && <Link to={seatsHref} className="tl-bk-btn">Choose seats</Link>}
            {status === 'error' && <button type="button" className="tl-bk-btn tl-bk-btn--ghost" onClick={refresh}><RefreshCw className="w-4 h-4" aria-hidden="true" /> Try again</button>}
            <Link to="/events" className="tl-bk-btn tl-bk-btn--ghost">Explore events</Link>
          </div>
        </section>
      </BookingShell>
    );
  }

  if (status === 'loading' || authLoading) {
    return (
      <BookingShell dark>
        {header}
        <div className="tl-co-grid" aria-busy="true">
          <div className="tl-vb-skeleton" style={{ height: 520 }} />
          <div className="tl-vb-skeleton" style={{ height: 360 }} />
        </div>
        <p className="tl-sr" role="status">Loading your reservation…</p>
      </BookingShell>
    );
  }

  const reviewing = step === 'review';
  const methodLabel = METHODS.find((m) => m.value === method)?.label;
  const goToPayment = (e) => {
    e?.preventDefault();
    if (expired) return setProblem({ tone: 'error', kind: 'expired', text: 'Your reservation has expired, so these seats were released.' });
    setProblem(null);
    setStep('payment');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const backToReview = () => {
    if (busy) return;
    setProblem(null);
    setStep('review');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const eventPanel = (
    <section className="tl-bk-panel" aria-labelledby="co-event">
      <h2 id="co-event" className="tl-bk-h2">Event</h2>
      <div className="tl-co-event">
        <img src={getEventVisual(event).imageUrl} alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
        <div>
          <p className="tl-co-event-name">{event?.name}</p>
          <div className="tl-co-event-meta">
            {event?.date && <span><Calendar className="w-3.5 h-3.5 inline -mt-0.5" aria-hidden="true" /> {formatEventDate(event.date)}{time && ` · ${time}`}</span>}
            <span><MapPin className="w-3.5 h-3.5 inline -mt-0.5" aria-hidden="true" /> {event?.venue}{event?.city ? `, ${event.city}` : ''}</span>
          </div>
        </div>
      </div>
    </section>
  );

  const timer = (
    <div className={`tl-co-reserve${expired ? ' is-expired' : urgent ? ' is-urgent' : ''}`} role="timer" aria-live={urgent || expired ? 'polite' : 'off'}>
      <span><Clock className="w-4 h-4 inline -mt-0.5" aria-hidden="true" /> {expired ? 'Reservation expired' : 'Seats reserved for'}</span>
      {!expired && <strong className="tl-co-mono">{formatClock(secondsLeft)}</strong>}
    </div>
  );

  // Price breakdown, discount code and total payable: the same on both steps
  const priceBlock = (
    <>
      <dl className="tl-co-sum">
        <div><dt>Tickets ({mine.length})</dt><dd>{formatPkr(subtotal)}</dd></div>
        {discount && discount.applied && <div><dt>Discount ({discount.code} · {discount.label})</dt><dd>−{formatPkr(discount.discount)}</dd></div>}
        {pricing?.groupDiscount > 0 && <div><dt>Group discount ({pricing.group?.percent}% for {pricing.group?.minTickets}+ tickets)</dt><dd>−{formatPkr(pricing.groupDiscount)}</dd></div>}
        <div><dt>Service fee</dt><dd>{formatPkr(pricing?.serviceFee || 0)}</dd></div>
        {pricing?.tax > 0 && <div><dt>{pricing.taxLabel} ({pricing.taxPercent}%)</dt><dd>{formatPkr(pricing.tax)}</dd></div>}
        <div><dt>NFT minting &amp; network gas</dt><dd>Included</dd></div>
        {serverTotal != null && serverTotal !== expectedTotal && <div><dt>Price adjustment (server)</dt><dd>{formatPkr(serverTotal - expectedTotal)}</dd></div>}
      </dl>
      <div className="tl-co-code">
        {discount ? (
          <p className="tl-co-code-applied">
            <span><Tag className="w-4 h-4 inline -mt-0.5" aria-hidden="true" /> <b>{discount.code}</b> {discount.applied ? <>applied · you save {formatPkr(discount.discount)}</> : <>not used: your group discount saves more</>}</span>
            <button type="button" className="tl-bk-link" onClick={removeCode} disabled={busy}>Remove</button>
          </p>
        ) : (
          <div className="tl-co-code-row">
            <label className="tl-sr" htmlFor="co-code">Discount code</label>
            <input
              id="co-code"
              placeholder="Discount code"
              autoComplete="off"
              value={codeInput}
              onChange={(e) => { setCodeInput(e.target.value.toUpperCase()); setCodeError(''); }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyCode(codeInput); } }}
              aria-invalid={codeError ? 'true' : undefined}
              aria-describedby={codeError ? 'co-code-err' : undefined}
              disabled={busy}
            />
            <button type="button" className="tl-bk-btn tl-bk-btn--ghost" onClick={() => applyCode(codeInput)} disabled={busy || applying || !codeInput.trim()}>
              {applying ? 'Checking…' : 'Apply'}
            </button>
          </div>
        )}
        {codeError && <p id="co-code-err" className="tl-co-field-error">{codeError}</p>}
      </div>
      <p className="tl-co-total"><span>Total payable</span><strong>{formatPkr(total)}</strong></p>
    </>
  );

  const notices = (
    <>
      {problem && (
        <div
          ref={problemRef}
          tabIndex={-1}
          className={`tl-bk-notice is-${problem.tone}`}
          role="alert"
          style={problem.kind === 'blocked' ? {
            background: '#fef2f2',
            border: '1.5px solid #ef4444',
            color: '#991b1b',
            padding: '14px',
            borderRadius: '8px',
            fontWeight: 500,
            fontSize: '13px',
            lineHeight: '1.5',
          } : {}}
        >
          {problem.text}
          {(problem.kind === 'expired' || problem.kind === 'reservation') && (
            <div><Link to={seatsHref} className="tl-bk-link">Choose seats again</Link></div>
          )}
        </div>
      )}
      {expired && !problem && (
        <div className="tl-bk-notice is-error" role="alert">
          Your reservation ended and the seats were released. <div><Link to={seatsHref} className="tl-bk-link">Choose seats again</Link></div>
        </div>
      )}
    </>
  );

  return (
    <BookingShell dark>
      {header}
      <form ref={formRef} onSubmit={reviewing ? goToPayment : submit} noValidate className="tl-co-grid">
        {reviewing ? (
          <div className="tl-bk-rise" key="review">
            {eventPanel}

            {/* Seats: section, row, seat number, quantity and price per line */}
            <section className="tl-bk-panel" aria-labelledby="co-tickets">
              <h2 id="co-tickets" className="tl-bk-h2">
                Your seats <small>{mine.length} ticket{mine.length === 1 ? '' : 's'}</small>
              </h2>
              <div className="tl-co-seats" role="table" aria-label="Your seats">
                <div className="tl-co-seats-row is-head" role="row">
                  <span role="columnheader">Section</span>
                  <span role="columnheader">Row</span>
                  <span role="columnheader">Seat</span>
                  <span role="columnheader">Qty</span>
                  <span role="columnheader" className="is-end">Price</span>
                  <span aria-hidden="true" />
                </div>
                {lines.map((l) => {
                  const pos = seatPos(l);
                  return (
                    <div key={l.id} role="row" className={`tl-co-seats-row${removing === l.id || removing === 'all' ? ' is-removing' : ''}`}>
                      <span role="cell" data-label="Section"><i style={{ background: l.tier.color || '#22e06b' }} aria-hidden="true" /><b>{l.section}</b><small>{l.tier.name}</small></span>
                      <span role="cell" data-label="Row">{pos.row}</span>
                      <span role="cell" data-label="Seat">{pos.seat}</span>
                      <span role="cell" data-label="Qty">{l.qty}{l.qty > 1 && <small> × {formatPkr(l.unit)}</small>}</span>
                      <span role="cell" data-label="Price" className="is-end"><b>{formatPkr(l.total)}</b></span>
                      <span role="cell" className="is-end">
                        <button
                          type="button"
                          className="tl-co-remove"
                          onClick={() => removeLine(l)}
                          disabled={Boolean(removing) || busy}
                          aria-label={`Remove ${lineTitle(l)}${l.qty > 1 ? ` (${l.qty} tickets)` : ''}`}
                          title="Remove"
                        >
                          <X className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="tl-co-ticket-actions">
                <Link to={seatsHref} className="tl-bk-link">Change seats</Link>
                <button type="button" className="tl-co-discard" onClick={discardAll} disabled={Boolean(removing) || busy}>
                  <Trash2 className="w-4 h-4" aria-hidden="true" /> {removing === 'all' ? 'Discarding…' : 'Discard all'}
                </button>
              </div>
            </section>
          </div>
        ) : (
          <div className="tl-bk-rise" key="payment">
            {/* What is being paid for, with a way back to the review */}
            <section className="tl-bk-panel tl-co-recap" aria-label="Your booking">
              <div>
                <p className="tl-co-event-name">{event?.name}</p>
                <p className="tl-bk-muted">
                  {event?.date ? `${formatEventDate(event.date)}${time ? ` · ${time}` : ''} · ` : ''}
                  {mine.length} ticket{mine.length === 1 ? '' : 's'} · {lines.map(seatShort).join(', ')}
                </p>
              </div>
              <button type="button" className="tl-bk-btn tl-bk-btn--ghost" onClick={backToReview} disabled={busy}>
                <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Edit booking
              </button>
            </section>

            {/* Attendee */}
            <fieldset className="tl-bk-panel" disabled={busy} aria-labelledby="co-attendee">
              <h2 id="co-attendee" className="tl-bk-h2">Attendee details</h2>
              <div className="tl-co-fields">
                <Field id="co-name" label="Name" value={user?.name || ''} readOnly />
                <Field id="co-email" label="Email" value={user?.email || ''} readOnly hint="Tickets and the receipt are sent here." />
                <Field
                  id="co-phone"
                  label={WALLETS.has(method) ? 'Mobile wallet number' : 'Mobile number (optional)'}
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="03001234567"
                  value={form.phone}
                  onChange={setField('phone')}
                  error={fieldErrors.phone}
                  wide
                />
              </div>
              <p className="tl-bk-muted" style={{ marginTop: 12 }}>All tickets in this order are issued to your TicketLedger account{user?.name ? ` (${user.name})` : ''}.</p>
            </fieldset>

            {/* Payment */}
            <fieldset className="tl-bk-panel" disabled={busy}>
              <legend className="tl-sr">Payment method</legend>
              <h2 className="tl-bk-h2" aria-hidden="true">Payment method</h2>
              <div className="tl-co-methods" role="radiogroup" aria-label="Payment method">
                {METHODS.filter((m) => m.value !== 'MOCK' || available?.MOCK?.available).map((m) => {
                  const off = !available?.[m.value]?.available;
                  return (
                    <label key={m.value} className="tl-co-method" aria-disabled={off || undefined} style={off ? { opacity: 0.55 } : undefined}>
                      <input type="radio" name="method" value={m.value} disabled={off} checked={method === m.value} onChange={() => { setMethod(m.value); setFieldErrors({}); setProblem(null); }} />
                      <span className="tl-co-radio" aria-hidden="true" />
                      <span><strong>{m.label}</strong><small>{off ? (available ? (m.value === 'JAZZCASH' || m.value === 'EASYPAISA' ? 'Coming soon' : available[m.value]?.reason || 'Not available') : 'Checking…') : m.note}</small></span>
                    </label>
                  );
                })}
              </div>
              {available && !method && <p className="tl-co-gateway" role="alert">No payment method is available right now. Please try again later.</p>}
              {WALLETS.has(method) && (
                <div className="tl-co-gateway">
                  <p className="tl-bk-muted">{method === 'JAZZCASH' ? 'JazzCash' : 'EasyPaisa'} sends an authorisation request to the number above. Sandbox code: 123456.</p>
                  <Field id="co-otp" label={method === 'JAZZCASH' ? 'MPIN / SMS code' : 'Authorisation code'} type="password" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="tl-co-mono" value={form.otp} onChange={setField('otp')} error={fieldErrors.otp} />
                </div>
              )}
              {method === 'STRIPE' && (
                <div className="tl-co-gateway">
                  <Field
                    id="co-cardName"
                    label="Name on card"
                    autoComplete="cc-name"
                    value={form.cardName}
                    onChange={setField('cardName')}
                    error={fieldErrors.cardName}
                    wide
                  />
                  <label className="tl-co-field tl-co-field--wide" htmlFor="co-stripe-card">
                    <span className="tl-bk-label">Card details (Stripe Sandbox)</span>
                    <div className={`tl-stripe-element-wrapper${stripeFocused ? ' is-focused' : ''}`}>
                      <CardElement
                        id="co-stripe-card"
                        onFocus={() => setStripeFocused(true)}
                        onBlur={() => setStripeFocused(false)}
                        options={{
                          hidePostalCode: true,
                          style: {
                            base: {
                              fontSize: '15px',
                              color: '#f2f6f4',
                              iconColor: '#22e06b',
                              fontFamily: 'Plus Jakarta Sans, Inter, system-ui, sans-serif',
                              '::placeholder': { color: 'rgba(226, 236, 232, 0.45)' },
                            },
                            invalid: { color: '#fb7185', iconColor: '#fb7185' },
                          },
                        }}
                      />
                    </div>
                    <span className="tl-stripe-badge">
                      ⚡ Sandbox Card: <strong>4242 4242 4242 4242</strong> · Any future MM/YY · CVC 123
                    </span>
                  </label>
                </div>
              )}
              {method === 'SAFEPAY' && <p className="tl-co-gateway tl-bk-muted">You’ll be taken to Safepay’s secure page to pay{available?.SAFEPAY?.test ? ' (sandbox: no real money moves)' : ''}. Your tickets are issued after TicketLedger confirms the payment with Safepay.</p>}
              {method === 'SAFEPAY' && <SafepayTestCard methods={available} />}
              {method === 'MOCK' && <p className="tl-co-gateway tl-bk-muted">Sandbox payment for testing: the order is confirmed immediately without charging anything.</p>}
            </fieldset>
          </div>
        )}

        {/* Booking summary: price breakdown and total payable, then the step's action */}
        <aside className="tl-co-aside tl-bk-rise" aria-labelledby="co-summary">
          <section className="tl-bk-panel">
            <h2 id="co-summary" className="tl-bk-h2">{reviewing ? 'Price breakdown' : 'Order summary'}</h2>
            {timer}
            {priceBlock}
            {notices}

            {reviewing ? (
              <div className="tl-co-confirm">
                <button type="submit" className="tl-bk-btn tl-bk-btn--block tl-bk-btn--lg" disabled={expired || Boolean(removing)}>
                  <span>Proceed to payment</span>
                  <ChevronRight className="w-5 h-5" aria-hidden="true" />
                </button>
                <p className="tl-co-fine">Nothing is charged yet. You choose how to pay on the next step.</p>
              </div>
            ) : (
              <>
                {terms && (
                  <label className="tl-co-terms">
                    <input type="checkbox" checked={acceptTerms} onChange={(e) => setAcceptTerms(e.target.checked)} disabled={busy} />
                    <span>I accept the <details><summary>event terms</summary><span style={{ whiteSpace: 'pre-wrap', display: 'block', marginTop: 6 }}>{terms}</span></details>{extras?.policies?.ageRestriction ? ` (${extras.policies.ageRestriction}+ only)` : ''}</span>
                  </label>
                )}
                <div className="tl-co-confirm">
                  <button type="submit" className="tl-bk-btn tl-bk-btn--block tl-bk-btn--lg" disabled={busy || expired || !method} aria-busy={busy}>
                    {busy ? (
                      <>
                        <span>{phase === 'reserving' ? 'Creating your order…' : 'Processing payment…'}</span>
                        <span className="tl-bk-spin" aria-hidden="true" />
                      </>
                    ) : (
                      <>
                        <span>Pay now</span>
                        <span><Lock className="w-4 h-4 inline -mt-0.5" aria-hidden="true" /> {formatPkr(total)}</span>
                      </>
                    )}
                  </button>
                  <button type="button" className="tl-co-back" onClick={backToReview} disabled={busy}>
                    <ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back to review
                  </button>
                  <p className="tl-sr" role="status" aria-live="polite">{busy ? (phase === 'reserving' ? 'Creating your order' : 'Processing payment. Please keep this page open.') : ''}</p>
                  <p className="tl-co-fine">
                    Pressing Pay now pays {formatPkr(total)}{methodLabel ? ` with ${methodLabel}` : ''}. Tickets with unique QR codes are issued only after the payment gateway confirms the payment. Resale is capped at 110% of face value.
                  </p>
                </div>
              </>
            )}
          </section>
        </aside>
      </form>

      {/* Payment processing: each stage turns green and shows Confirmed as it completes */}
      {phase === 'paying' && !confirmed && (
        <PaymentProcessing stage={procStage} text={procStage >= 3 ? 'Your tickets are ready.' : `Paying ${formatPkr(total)} through the payment gateway. Please keep this page open.`} />
      )}
      {/* Safepay: the same stages while the customer is taken to Safepay's secure page */}
      {phase === 'redirecting' && (
        <PaymentProcessing stage={0} steps={['Payment on Safepay', 'Verify with Safepay', 'Issue tickets & QR codes']} title="Taking you to Safepay" text={`Opening Safepay's secure page to pay ${formatPkr(total)}. You'll come back here once you've paid.`} />
      )}

      {confirmed && (
        <OrderConfirmedModal order={confirmed.order} receipt={confirmed.receipt} onClose={() => navigate(`/events/${eventId}`, { replace: true })} />
      )}
    </BookingShell>
  );
}

export default function Checkout() {
  return (
    <Elements stripe={stripePromise}>
      <CheckoutContent />
    </Elements>
  );
}
