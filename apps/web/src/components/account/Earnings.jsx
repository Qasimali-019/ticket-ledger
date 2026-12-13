import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownLeft, Banknote, CalendarClock, ChevronRight, Landmark, PauseCircle, RotateCcw, ShieldCheck, Wallet } from 'lucide-react';
import api from '../../utils/api';
import Pager, { pageOf } from '../dash/Pager';
import PayoutDetailsModal from '../finance/PayoutDetailsModal';
import './payments.css';
import '../finance/finance.css';

/**
 * Earnings (profile tab, organization owners and finance managers). TicketLedger holds no balance: payouts go
 * straight to the organization's bank or wallet. This lists every money movement (payouts sent and coming, the
 * reserve held back from each, refunds taken from it, reserves paid back) with the account they go to; a click
 * opens the full details (PayoutDetailsModal) with a PDF receipt.
 * Data: GET /org/earnings, GET /org/finance (the same payout details as Organization → Payout details).
 */

const pkr = (n) => `PKR ${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const day = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const SCHEDULE = { AFTER_EVENT: 'after each event (3 days after it ends)', WEEKLY: 'weekly, on Mondays', MONTHLY: 'monthly, on the 1st' };
const FIN_STATUS = {
  VERIFIED: { label: 'Verified', tone: 'ok' },
  PENDING: { label: 'Waiting for check', tone: 'wait' },
  REJECTED: { label: 'Rejected', tone: 'bad' },
  UNVERIFIED: { label: 'Not set up', tone: 'bad' },
};
const KIND = {
  PAYOUT_SENT: { label: 'Payout sent', Icon: ArrowDownLeft, tone: 'ok', sign: '+ ' },
  PAYOUT_COMING: { label: 'Payout coming', Icon: CalendarClock, tone: 'wait', sign: '' },
  RESERVE_HELD: { label: 'Reserve held', Icon: ShieldCheck, tone: 'muted', sign: '' },
  RESERVE_REFUNDS: { label: 'Refunds taken from reserve', Icon: RotateCcw, tone: 'bad', sign: '' },
  RESERVE_RELEASED: { label: 'Reserve paid back', Icon: ArrowDownLeft, tone: 'ok', sign: '+ ' },
};
const STATUS = { SCHEDULED: 'Scheduled', PROCESSING: 'Being paid', ON_HOLD: 'On hold', FAILED: 'Delayed', PAID: 'Paid', HELD: 'Held', DUE: 'Being released', USED_UP: 'Used', CANCELLED: 'Cancelled' };

function subline(e, schedule) {
  if (e.kind === 'PAYOUT_SENT') return `${day(e.at)} to ${e.destination || 'your account'}${e.reference ? ` · Ref ${e.reference}` : ''}`;
  if (e.kind === 'PAYOUT_COMING') return e.holdReason ? e.holdReason : `Due ${day(e.at)}${e.destination ? ` to ${e.destination}` : ''}`;
  if (e.kind === 'RESERVE_HELD') return e.status === 'PAID' ? `Held ${day(e.at)}, paid back` : e.status === 'USED_UP' ? `Held ${day(e.at)}, used for refunds` : `Held ${day(e.at)} · paid back ${day(e.payableOn)} (${schedule === 'AFTER_EVENT' ? 'released' : 'next payout day'})`;
  if (e.kind === 'RESERVE_REFUNDS') return 'Refunds to customers after this event was paid out';
  return `${day(e.at)}${e.reference ? ` · Ref ${e.reference}` : ''}`;
}

export default function Earnings() {
  const [data, setData] = useState(null);
  const [finance, setFinance] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const [page, setPage] = useState(0);

  useEffect(() => {
    let live = true;
    Promise.all([api.get('/org/earnings'), api.get('/org/finance')])
      .then(([e, f]) => { if (live) { setData(e.data.data); setFinance(f.data.data.finance); } })
      .catch((err) => live && setError(err.response?.status === 403 || err.response?.status === 404
        ? 'Earnings are shown to the owners and finance managers of an organization.'
        : err.response?.data?.message || 'Could not load your earnings.'));
    return () => { live = false; };
  }, []);

  const paged = useMemo(() => pageOf(data?.entries || [], page, 10), [data, page]);

  if (error) return <section className="tl-ov-panel"><p className="tl-ov-muted">{error}</p></section>;
  if (!data || !finance) return <section className="tl-ov-panel"><p className="tl-ov-muted">Loading your earnings…</p></section>;
  const t = data.totals;
  const fs = FIN_STATUS[finance.status] || FIN_STATUS.UNVERIFIED;
  const account = finance.configured ? (finance.payoutMethod === 'BANK_TRANSFER' ? `${finance.bankName || 'Bank'} ${finance.iban}` : `${finance.payoutMethod === 'JAZZCASH' ? 'JazzCash' : 'EasyPaisa'} ${finance.walletNumber}`) : null;

  return (
    <>
      <section className="tl-ov-panel" aria-labelledby="earn-head">
        <div className="tl-ov-panel-head">
          <h3 id="earn-head"><Wallet className="w-5 h-5" aria-hidden="true" /> Earnings</h3>
        </div>
        <p className="tl-re-intro">
          What TicketLedger has paid your organization for its events, and what is still to come. Money goes straight to the account below;
          TicketLedger keeps {data.reserve.percent}% of each event&apos;s payout as a reserve for refunds that come later and pays it back {data.reserve.days} days after the event.
        </p>

        <div className="tl-re-totals tl-earn-totals">
          <span><small>Paid to you</small><b>{pkr(t.paid)}</b></span>
          <span><small>On the way</small><b>{pkr(t.onTheWay)}</b></span>
          <span><small>Held by TicketLedger ({data.reserve.percent}%)</small><b>{pkr(t.held)}</b>{t.nextRelease && <small>Next: {pkr(t.nextRelease.amount)} on {day(t.nextRelease.on)}</small>}</span>
          <span className={t.onHold > 0 ? 'is-hold' : undefined}><small>On hold</small><b>{pkr(t.onHold)}</b></span>
        </div>

        {/* The same payout details as Organization → Payout details: one account, changed in one place */}
        <div className="tl-re-account">
          <Landmark className="w-5 h-5" aria-hidden="true" />
          <span>
            <small>Payouts go to</small>
            <b>{account || 'No payout details yet'}</b>
            <small>{finance.accountTitle ? `${finance.accountTitle} · ` : ''}paid {SCHEDULE[finance.payoutSchedule] || SCHEDULE.AFTER_EVENT}</small>
          </span>
          <span className={`tl-pr-status is-${fs.tone}`}>{fs.label}</span>
          <Link className="tl-re-link" to="/organizer/organization?tab=finance">{finance.configured ? 'Change' : 'Add'}</Link>
        </div>
        {finance.deposit && <p className="tl-pr-alert" role="status"><Banknote className="w-4 h-4 inline" aria-hidden="true" /> TicketLedger sent a test deposit to this account. Enter its amount and code under <Link to="/organizer/organization?tab=finance">Organization → Payout details</Link> to verify it.</p>}
        {finance.status === 'REJECTED' && <p className="tl-pr-alert" role="alert">{finance.reviewNote || 'Your payout details were rejected.'}</p>}
        {data.changeHoldUntil && <p className="tl-pr-alert" role="status"><PauseCircle className="w-4 h-4 inline" aria-hidden="true" /> Your payout details changed recently, so payouts wait until {new Date(data.changeHoldUntil).toLocaleString()}.</p>}
      </section>

      <section className="tl-ov-panel" aria-labelledby="earn-list">
        <div className="tl-ov-panel-head">
          <h3 id="earn-list"><ArrowDownLeft className="w-5 h-5" aria-hidden="true" /> Transactions</h3>
        </div>
        {!data.entries.length ? (
          <div className="tl-ov-empty">
            <span className="tl-ov-empty-art" aria-hidden="true"><Wallet className="w-10 h-10" /></span>
            <strong>No payouts yet</strong>
            <p>Each event&apos;s payout appears here after the event ends.</p>
          </div>
        ) : (
          <ul className="tl-pr-list">
            {paged.rows.map((e) => {
              const k = KIND[e.kind];
              return (
                <li key={e.id} className={`tl-pr-row tl-earn-row is-${k.tone}`}>
                  <span className="tl-pr-icon" aria-hidden="true"><k.Icon className="w-5 h-5" /></span>
                  <span className="tl-pr-main">
                    <strong>{e.event?.name || 'Event'}</strong>
                    <small>{k.label}</small>
                    <small>{subline(e, data.payoutSchedule)}</small>
                  </span>
                  <span className="tl-pr-side">
                    <b className="tl-pr-amount">{e.amount < 0 ? `− ${pkr(-e.amount)}` : `${k.sign}${pkr(e.amount)}`}</b>
                    <span className={`tl-pr-status is-${['ON_HOLD', 'FAILED'].includes(e.status) ? 'bad' : ['PAID'].includes(e.status) ? 'ok' : 'wait'}`}>{STATUS[e.status] || e.status}</span>
                    <button type="button" className="tl-pr-details" onClick={() => setOpen(e.payoutId)} aria-label={`Details: ${k.label}, ${e.event?.name || 'event'}`}>
                      Details <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {data.entries.length > 10 && <Pager page={paged.page} total={data.entries.length} size={10} label="Transactions" onPage={setPage} />}
      </section>

      {open && <PayoutDetailsModal payoutId={open} onClose={() => setOpen(null)} />}
    </>
  );
}
