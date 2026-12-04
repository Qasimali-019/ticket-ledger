import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Check, Clock, CreditCard, Info, QrCode, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import api from '../utils/api';
import BookingShell, { BookingSteps } from '../components/booking/BookingShell';
import PaymentProcessing from '../components/booking/PaymentProcessing';

const SAFEPAY_STEPS = ['Payment on Safepay', 'Verify with Safepay', 'Issue tickets & QR codes'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/*
 * Safepay return page. Safepay sends the customer back here after its hosted checkout:
 *   /payment/safepay/:type/:id            (redirect_url; type = order | cart)
 *   /payment/safepay/:type/:id/cancelled  (cancel_url)
 * Safepay appends ?tracker=... to these; it is ignored. The page only asks the server to confirm: the server
 * fetches the order's OWN stored tracker from Safepay and checks state, amount, currency and environment.
 * The older query form (/payment/safepay/return?type=&id=) is still read, for checkouts opened before.
 */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function useReturnTarget() {
  const p = useParams();
  const [q] = useSearchParams();
  const rawType = p.type || q.get('type') || '';
  const rawId = p.id || q.get('id') || '';
  return {
    type: rawType.startsWith('cart') ? 'cart' : rawType.startsWith('resale') ? 'resale' : 'order',
    // The id may carry Safepay's appended "?tracker=..." in the older query form: take the UUID only
    id: (rawId.match(UUID) || [''])[0].toLowerCase(),
    cancelled: Boolean(p.cancelled) || (q.get('cancelled') || '').startsWith('1'),
  };
}

export default function SafepayReturn({ cancelled: cancelledRoute = false }) {
  const navigate = useNavigate();
  const target = useReturnTarget();
  const { type, id } = target;
  const cancelled = cancelledRoute || target.cancelled;
  const [state, setState] = useState(cancelled ? { kind: 'cancelled' } : { kind: 'checking' });
  const tries = useRef(0);
  // Processing stages: 1 = paid on Safepay, verifying with Safepay; 2 = issuing tickets; 3 = all confirmed
  const [stage, setStage] = useState(1);
  const timer = useRef(null);

  const confirm = useCallback(async () => {
    clearTimeout(timer.current);
    if (!id) return setState({ kind: 'error', text: 'This return link is missing its order number. Your payment, if made, is safe: check My bookings.' });
    setState((s) => ({ kind: 'checking', text: s.kind === 'checking' ? s.text : undefined }));
    setStage(1);
    try {
      if (type === 'resale') {
        const r = await api.post(`/resale/purchases/${id}/confirm`, {}, { timeout: 120000 });
        setStage(2); await wait(650); setStage(3); await wait(750);
        return setState({ kind: 'cartDone', data: { message: r.data.message, data: { confirmed: [], lapsed: [] } } });
      }
      if (type === 'cart') {
        const r = await api.post('/bookings/cart/confirm', { groupId: id, paymentDetails: {} }, { timeout: 60000 });
        window.dispatchEvent(new Event('tl:holds-changed'));
        setStage(2); await wait(650); setStage(3); await wait(750);
        return setState({ kind: 'cartDone', data: r.data });
      }
      const r = await api.post('/bookings/confirm', { orderId: id, paymentDetails: {} }, { timeout: 45000 });
      window.dispatchEvent(new Event('tl:holds-changed'));
      const d = r.data.data;
      setStage(2); await wait(650); setStage(3); await wait(750);
      navigate(`/bookings/${id}/confirmation`, { replace: true, state: { order: d.order, receipt: d.paymentReceipt } });
    } catch (err) {
      const data = err.response?.data;
      // Still processing at Safepay: check again a few times before asking the customer to wait
      if (data?.retryable && tries.current < 4) {
        tries.current += 1;
        timer.current = setTimeout(confirm, 3000);
        return setState({ kind: 'checking', text: 'Safepay is still processing your payment. This usually takes a few seconds.' });
      }
      setState({
        kind: 'error',
        text: !err.response ? 'We couldn’t reach TicketLedger. Check your connection and try again.' : (data?.message || 'We couldn’t confirm your payment yet.'),
      });
    }
  }, [id, type, navigate]);

  useEffect(() => {
    if (!cancelled) confirm();
    return () => clearTimeout(timer.current);
  }, [cancelled, confirm]);

  const again = () => { tries.current = 0; confirm(); };
  const backTo = type === 'cart' ? { to: '/cart', label: 'Back to cart' } : type === 'resale' ? { to: '/resale', label: 'Back to fan resale' } : { to: '/my-bookings', label: 'My bookings' };
  const ref = id ? `#${id.slice(0, 8).toUpperCase()}` : '';
  const TITLES = { checking: 'Confirming your payment', cancelled: 'Payment not completed', error: 'Payment not confirmed', cartDone: 'Payment confirmed' };

  return (
    <BookingShell dark>
      <header className="tl-bk-head tl-bk-rise">
        <div>
          <p className="tl-bk-kicker">Safepay · {type === 'cart' ? 'Cart checkout' : type === 'resale' ? 'Resale purchase' : 'Order'} {ref}</p>
          <h1 className="tl-bk-title">{TITLES[state.kind]}</h1>
        </div>
        <BookingSteps current={state.kind === 'cartDone' ? 'confirmation' : 'checkout'} />
      </header>

      {state.kind === 'checking' && (
        <>
          <section className="tl-bk-panel tl-co-status is-pending" aria-busy="true" aria-labelledby="sp-title">
            <span className="tl-co-status-icon" aria-hidden="true"><Clock className="w-6 h-6" /></span>
            <h2 id="sp-title" className="tl-co-status-title">Checking with Safepay</h2>
            <p>Please keep this page open and don’t pay again.</p>
          </section>
          <PaymentProcessing
            stage={stage}
            steps={SAFEPAY_STEPS}
            text={stage >= 3 ? 'Your tickets are ready.' : state.text || 'We’re confirming your payment directly with Safepay. Please keep this page open and don’t pay again.'}
          />
        </>
      )}

      {state.kind === 'cancelled' && (
        <section className="tl-bk-panel tl-co-status is-pending" aria-labelledby="sp-title">
          <span className="tl-co-status-icon" aria-hidden="true"><CreditCard className="w-6 h-6" /></span>
          <h2 id="sp-title" className="tl-co-status-title">You left Safepay before paying</h2>
          <p>Nothing was charged. Your seats stay reserved until the hold runs out, so you can go back and pay, or choose another payment method.</p>
          <div className="tl-co-actions">
            <Link to={backTo.to} className="tl-bk-btn"><ArrowLeft className="w-4 h-4" aria-hidden="true" /> {backTo.label}</Link>
            <button type="button" className="tl-bk-btn tl-bk-btn--ghost" onClick={again}><RefreshCw className="w-4 h-4" aria-hidden="true" /> I paid: check again</button>
          </div>
        </section>
      )}

      {state.kind === 'error' && (
        <section className="tl-bk-panel tl-co-status is-error" aria-labelledby="sp-title">
          <span className="tl-co-status-icon" aria-hidden="true"><XCircle className="w-6 h-6" /></span>
          <h2 id="sp-title" className="tl-co-status-title">We couldn’t confirm this payment yet</h2>
          <p role="alert">{state.text}</p>
          <p className="tl-bk-muted">If money left your account, don’t pay again: a confirmed payment is matched to your order, and an unused one is refunded.</p>
          <div className="tl-co-actions">
            <button type="button" className="tl-bk-btn" onClick={again}><RefreshCw className="w-4 h-4" aria-hidden="true" /> Check again</button>
            <Link to={backTo.to} className="tl-bk-btn tl-bk-btn--ghost">{backTo.label}</Link>
          </div>
        </section>
      )}

      {state.kind === 'cartDone' && (
        <section className="tl-bk-panel tl-co-status is-ok" aria-labelledby="sp-title">
          <span className="tl-co-status-icon" aria-hidden="true"><Check className="w-6 h-6" /></span>
          <h2 id="sp-title" className="tl-co-status-title">Paid with Safepay</h2>
          <p role="status">{state.data.message}</p>
          <ul className="tl-co-lines">
            {state.data.data.confirmed.map((c) => <li key={c.id} className="tl-co-line"><span><b>{c.event}</b> · confirmed</span><span className="tl-co-mono">{c.invoiceNumber}</span></li>)}
            {state.data.data.lapsed.map((c) => <li key={c.id} className="tl-co-line"><span><b>{c.event}</b> · reservation expired{c.refunded ? ', refunded' : ''}</span></li>)}
          </ul>
          <div className="tl-co-actions">
            <Link to="/wallet" className="tl-bk-btn"><QrCode className="w-4 h-4" aria-hidden="true" /> Open my tickets</Link>
            <Link to="/my-bookings" className="tl-bk-btn tl-bk-btn--ghost">My bookings</Link>
          </div>
        </section>
      )}

      <p className="tl-bs-foot" style={{ marginTop: 16 }}>
        {state.kind === 'error' ? <Info className="w-4 h-4" aria-hidden="true" /> : <ShieldCheck className="w-4 h-4" aria-hidden="true" />}
        {' '}TicketLedger confirms every payment directly with Safepay. Returning to this page never counts as payment on its own.
      </p>
    </BookingShell>
  );
}
