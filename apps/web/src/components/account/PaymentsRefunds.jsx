import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownLeft, ArrowUpRight, Banknote, CheckCircle2, Clock, Copy, CreditCard, LifeBuoy, ReceiptText, RotateCcw, Smartphone, TriangleAlert } from 'lucide-react';
import api from '../../utils/api';
import './payments.css';

/**
 * Payments & refunds (profile tab). TicketLedger holds no balance: every payment is taken by the gateway and
 * every refund goes back to the method it was paid with. This lists both so the customer can check where their
 * money is, with the gateway's reference to quote to their bank / JazzCash / EasyPaisa.
 * Data: GET /bookings/my-bookings (orders) and GET /bookings/refunds.
 */

const PAID = ['SUCCESSFUL', 'REFUNDED', 'PARTIALLY_REFUNDED'];
const METHOD = {
  STRIPE: { label: 'Card', Icon: CreditCard, note: 'Card refunds go back to the card you paid with and take 5–10 working days to appear on your statement.' },
  SAFEPAY: { label: 'Safepay', Icon: CreditCard, note: 'Safepay refunds go back to the card, bank account or wallet you paid with through Safepay.' },
  JAZZCASH: { label: 'JazzCash', Icon: Smartphone, note: 'JazzCash refunds go back to the JazzCash account you paid from.' },
  EASYPAISA: { label: 'EasyPaisa', Icon: Smartphone, note: 'EasyPaisa refunds go back to the EasyPaisa account you paid from.' },
  MOCK: { label: 'Test payment', Icon: Banknote, note: 'Test payments are not real money; their refunds are marked done straight away.' },
};
const REFUND_STATUS = {
  PENDING: { label: 'Requested', tone: 'wait' },
  PROCESSING: { label: 'On its way', tone: 'wait' },
  SUCCEEDED: { label: 'Refunded', tone: 'ok' },
  FAILED: { label: 'Delayed', tone: 'bad' },
};
const ORDER_STATUS = {
  SUCCESSFUL: { label: 'Paid', tone: 'ok' },
  REFUNDED: { label: 'Refunded', tone: 'muted' },
  PARTIALLY_REFUNDED: { label: 'Partly refunded', tone: 'muted' },
  PENDING: { label: 'Not paid yet', tone: 'wait' },
  FAILED: { label: 'Payment failed', tone: 'bad' },
};
const REASON = {
  EVENT_CANCELLED: 'Event cancelled',
  RESCHEDULE_OPT_OUT: 'Couldn’t make the new date',
  POSTPONED_OPT_OUT: 'Event postponed',
  ADMIN: 'Issued by TicketLedger',
};

const rs = (n) => `Rs. ${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const day = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const seatText = (s) => (s ? [s.section, s.row && `Row ${s.row}`, s.seatNumber && `Seat ${s.seatNumber}`].filter(Boolean).join(' · ') : '');

function Ref({ value }) {
  const [copied, setCopied] = useState(false);
  if (!value) return null;
  const copy = () => {
    navigator.clipboard?.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {});
  };
  return (
    <button type="button" className="tl-pr-ref" onClick={copy} title="Copy reference">
      <span>Ref {value}</span>
      {copied ? <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
      <span className="sr-only" aria-live="polite">{copied ? 'Copied' : ''}</span>
    </button>
  );
}

export default function PaymentsRefunds() {
  const [orders, setOrders] = useState(null);
  const [refunds, setRefunds] = useState(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all'); // all | payments | refunds

  useEffect(() => {
    let live = true;
    Promise.all([api.get('/bookings/my-bookings'), api.get('/bookings/refunds')])
      .then(([o, r]) => {
        if (!live) return;
        setOrders(o.data?.data?.orders || []);
        setRefunds(r.data?.data?.refunds || []);
      })
      .catch(() => { if (live) { setError('Could not load your payments. Try again in a moment.'); setOrders([]); setRefunds([]); } });
    return () => { live = false; };
  }, []);

  const loading = orders === null || refunds === null;

  const { totals, rows, methodsUsed } = useMemo(() => {
    const paid = (orders || []).filter((o) => PAID.includes(o.status));
    const rf = refunds || [];
    const sum = (list, f) => list.reduce((a, x) => a + Number(f(x) || 0), 0);
    const back = rf.filter((r) => r.status === 'SUCCEEDED');
    const onWay = rf.filter((r) => r.status !== 'SUCCEEDED');
    const orderById = Object.fromEntries((orders || []).map((o) => [o.id, o]));
    const list = [
      ...(orders || []).filter((o) => o.status !== 'PENDING').map((o) => ({
        kind: 'payment',
        id: `o-${o.id}`,
        at: o.createdAt,
        amount: Number(o.totalAmount),
        title: o.event?.name || 'Booking',
        sub: `${o.tickets?.length || 0} ticket${o.tickets?.length === 1 ? '' : 's'}${o.invoiceNumber ? ` · ${o.invoiceNumber}` : ''}`,
        status: ORDER_STATUS[o.status] || { label: o.status, tone: 'muted' },
        method: o.paymentMethod,
        reference: o.paymentRef || o.paymentTxId,
        orderId: o.id,
      })),
      ...rf.map((r) => ({
        kind: 'refund',
        id: `r-${r.id}`,
        at: r.processedAt || r.createdAt,
        amount: Number(r.amount),
        title: r.event?.name || 'Refund',
        sub: [REASON[r.reason] || 'Refund', seatText(r.ticket?.seat)].filter(Boolean).join(' · '),
        status: REFUND_STATUS[r.status] || { label: r.status, tone: 'muted' },
        method: r.method || orderById[r.orderId]?.paymentMethod,
        reference: r.providerRef,
        orderId: r.orderId,
        failed: r.status === 'FAILED',
        failureReason: r.failureReason,
        paidBack: r.status === 'SUCCEEDED' ? r.processedAt : null,
      })),
    ].sort((a, b) => new Date(b.at) - new Date(a.at));
    return {
      totals: { paid: sum(paid, (o) => o.totalAmount), back: sum(back, (r) => r.amount), onWay: sum(onWay, (r) => r.amount), onWayCount: onWay.length },
      rows: list,
      methodsUsed: [...new Set(list.map((x) => x.method).filter((m) => METHOD[m]))],
    };
  }, [orders, refunds]);

  const shown = rows.filter((r) => filter === 'all' || (filter === 'payments' ? r.kind === 'payment' : r.kind === 'refund'));
  const failedCount = rows.filter((r) => r.failed).length;

  return (
    <div className="tl-pr">
      <div className="tl-pr-intro">
        <p>Every payment you made and every refund sent back to you. TicketLedger doesn’t keep a balance: refunds always go back to the card or mobile account you paid with.</p>
      </div>

      <div className="tl-ov-stats">
        <section className="tl-ov-stat">
          <h3>Total paid</h3>
          <div className="tl-ov-stat-row">
            <span className="tl-ov-stat-icon"><ArrowUpRight className="w-5 h-5" aria-hidden="true" /></span>
            <strong>{loading ? '…' : rs(totals.paid)}</strong>
          </div>
          <ReceiptText className="tl-ov-art" aria-hidden="true" />
        </section>
        <section className="tl-ov-stat">
          <h3>Refunded to you</h3>
          <div className="tl-ov-stat-row">
            <span className="tl-ov-stat-icon"><ArrowDownLeft className="w-5 h-5" aria-hidden="true" /></span>
            <strong>{loading ? '…' : rs(totals.back)}</strong>
          </div>
          <RotateCcw className="tl-ov-art" aria-hidden="true" />
        </section>
        <section className={`tl-ov-stat${totals.onWayCount ? ' tl-pr-stat-wait' : ''}`}>
          <h3>On its way back</h3>
          <div className="tl-ov-stat-row">
            <span className="tl-ov-stat-icon"><Clock className="w-5 h-5" aria-hidden="true" /></span>
            <div>
              <strong>{loading ? '…' : rs(totals.onWay)}</strong>
              {!loading && <small className="tl-pr-stat-note">{totals.onWayCount ? `${totals.onWayCount} refund${totals.onWayCount === 1 ? '' : 's'} in progress` : 'Nothing pending'}</small>}
            </div>
          </div>
          <Clock className="tl-ov-art" aria-hidden="true" />
        </section>
      </div>

      {failedCount > 0 && (
        <div className="tl-pr-alert" role="alert">
          <TriangleAlert className="w-5 h-5" aria-hidden="true" />
          <span><b>{failedCount === 1 ? 'One refund is delayed.' : `${failedCount} refunds are delayed.`}</b> We retry automatically. If it hasn’t arrived in a few days, contact support from the refund below.</span>
        </div>
      )}

      <section className="tl-ov-panel" aria-labelledby="pr-activity">
        <div className="tl-ov-panel-head">
          <h3 id="pr-activity"><ReceiptText className="w-5 h-5" aria-hidden="true" /> Activity</h3>
          <div className="tl-pr-tabs" role="tablist" aria-label="Show">
            {[['all', 'All'], ['payments', 'Payments'], ['refunds', 'Refunds']].map(([k, l]) => (
              <button key={k} type="button" role="tab" aria-selected={filter === k} className={filter === k ? 'is-on' : ''} onClick={() => setFilter(k)}>{l}</button>
            ))}
          </div>
        </div>

        {error && <p className="tl-pr-error" role="alert">{error}</p>}

        {loading ? (
          <p className="tl-ov-muted">Loading your payments…</p>
        ) : shown.length === 0 ? (
          <div className="tl-ov-empty">
            <span className="tl-ov-empty-art" aria-hidden="true"><ReceiptText className="w-10 h-10" /></span>
            <strong>{filter === 'refunds' ? 'No refunds' : 'No payments yet'}</strong>
            <p>{filter === 'refunds' ? 'If an event is cancelled or moved, your refund shows up here.' : 'Tickets you pay for will show up here.'}</p>
            {filter !== 'refunds' && <Link to="/events" className="tl-ov-edit">Explore events</Link>}
          </div>
        ) : (
          <ul className="tl-pr-list">
            {shown.map((r) => {
              const M = METHOD[r.method];
              return (
                <li key={r.id} className={`tl-pr-row is-${r.kind}${r.failed ? ' is-failed' : ''}`}>
                  <span className="tl-pr-icon" aria-hidden="true">{r.kind === 'refund' ? <ArrowDownLeft className="w-5 h-5" /> : <ArrowUpRight className="w-5 h-5" />}</span>
                  <span className="tl-pr-main">
                    <strong>{r.title}</strong>
                    <small>{r.kind === 'refund' ? 'Refund' : 'Payment'} · {day(r.at)}{r.sub ? ` · ${r.sub}` : ''}</small>
                    <span className="tl-pr-meta">
                      {M && <span className="tl-pr-method"><M.Icon className="w-3.5 h-3.5" aria-hidden="true" /> {M.label}</span>}
                      <Ref value={r.reference} />
                      {r.paidBack && <span className="tl-pr-method"><CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> Sent back {day(r.paidBack)}</span>}
                    </span>
                    {r.failed && (
                      <span className="tl-pr-fail">
                        {r.failureReason ? `${r.failureReason}. ` : ''}
                        <Link to={`/support?new=REFUND${r.orderId ? `&orderId=${r.orderId}` : ''}&subject=${encodeURIComponent(`Refund not received: ${r.title}`)}`}>
                          <LifeBuoy className="w-3.5 h-3.5" aria-hidden="true" /> Contact support
                        </Link>
                      </span>
                    )}
                  </span>
                  <span className="tl-pr-side">
                    <b className="tl-pr-amount">{r.kind === 'refund' ? '+ ' : '− '}{rs(r.amount)}</b>
                    <span className={`tl-pr-status is-${r.status.tone}`}>{r.status.label}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {methodsUsed.length > 0 && (
        <section className="tl-ov-panel" aria-labelledby="pr-how">
          <div className="tl-ov-panel-head">
            <h3 id="pr-how"><Clock className="w-5 h-5" aria-hidden="true" /> Where refunds go</h3>
          </div>
          <ul className="tl-pr-notes">
            {methodsUsed.map((m) => {
              const M = METHOD[m];
              return <li key={m}><M.Icon className="w-4 h-4" aria-hidden="true" /> <span><b>{M.label}.</b> {M.note}</span></li>;
            })}
            <li><ReceiptText className="w-4 h-4" aria-hidden="true" /> <span><b>Checking a refund.</b> Quote the reference shown on the refund to your bank or wallet provider; it’s the ID they see on their side.</span></li>
          </ul>
        </section>
      )}
    </div>
  );
}
