import React, { useEffect, useState } from 'react';
import { Banknote, CheckCircle2, Landmark, Pencil, Repeat, Smartphone } from 'lucide-react';
import { Link } from 'react-router-dom';
import api from '../../utils/api';

/**
 * Resale earnings (inside Payments & refunds). When a fan resells a ticket, the buyer pays TicketLedger; TicketLedger
 * sends the seller the price minus its resale fee, to the bank account or wallet they add here (password needed).
 * Data: GET /resale/earnings, PUT /resale/payout-account.
 */

// Whole rupees as is, otherwise two decimals (Rs. 1,567.50)
const rs = (n) => { const v = Number(n || 0); return `Rs. ${v.toLocaleString(undefined, { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 })}`; };
const day = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const STATUS = {
  SCHEDULED: { label: 'Scheduled', tone: 'wait' },
  PROCESSING: { label: 'Being sent', tone: 'wait' },
  PAID: { label: 'Sent', tone: 'ok' },
  ON_HOLD: { label: 'On hold', tone: 'bad' },
  FAILED: { label: 'Delayed', tone: 'bad' },
  CANCELLED: { label: 'Cancelled', tone: 'muted' },
};
const METHODS = [
  { value: 'BANK_TRANSFER', label: 'Bank account', Icon: Landmark },
  { value: 'JAZZCASH', label: 'JazzCash', Icon: Smartphone },
  { value: 'EASYPAISA', label: 'EasyPaisa', Icon: Smartphone },
];

function AccountForm({ account, onSaved, onCancel }) {
  const [f, setF] = useState({ payoutMethod: account?.payoutMethod || 'BANK_TRANSFER', accountTitle: account?.accountTitle || '', bankName: account?.bankName || '', iban: '', walletNumber: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const bank = f.payoutMethod === 'BANK_TRANSFER';
  const sameMethod = account?.payoutMethod === f.payoutMethod;
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = { payoutMethod: f.payoutMethod, accountTitle: f.accountTitle, password: f.password };
      if (bank) Object.assign(body, { bankName: f.bankName, ...(f.iban ? { iban: f.iban } : {}) });
      else if (f.walletNumber) body.walletNumber = f.walletNumber;
      const r = await api.put('/resale/payout-account', body);
      onSaved(r.data.data.account, r.data.message);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save your payout details. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="tl-re-form" onSubmit={save}>
      <fieldset className="tl-re-methods">
        <legend>Send my resale money to</legend>
        {METHODS.map(({ value, label, Icon }) => (
          <label key={value} className={f.payoutMethod === value ? 'is-on' : ''}>
            <input type="radio" name="payoutMethod" value={value} checked={f.payoutMethod === value} onChange={set('payoutMethod')} />
            <Icon className="w-4 h-4" aria-hidden="true" /> {label}
          </label>
        ))}
      </fieldset>
      <label className="tl-re-field">
        <span>Account title</span>
        <input value={f.accountTitle} onChange={set('accountTitle')} autoComplete="name" required minLength={2} maxLength={100} placeholder="The name the account is registered to" />
      </label>
      {bank ? (
        <>
          <label className="tl-re-field">
            <span>Bank name</span>
            <input value={f.bankName} onChange={set('bankName')} required maxLength={80} placeholder="e.g. Meezan Bank" />
          </label>
          <label className="tl-re-field">
            <span>IBAN</span>
            <input value={f.iban} onChange={set('iban')} required={!(sameMethod && account?.iban)} placeholder={sameMethod && account?.iban ? `Saved: ${account.iban} (leave empty to keep)` : 'PK36SCBL0000001123456702'} spellCheck={false} autoComplete="off" />
          </label>
        </>
      ) : (
        <label className="tl-re-field">
          <span>{f.payoutMethod === 'JAZZCASH' ? 'JazzCash' : 'EasyPaisa'} number</span>
          <input value={f.walletNumber} onChange={set('walletNumber')} required={!(sameMethod && account?.walletNumber)} inputMode="tel" placeholder={sameMethod && account?.walletNumber ? `Saved: ${account.walletNumber} (leave empty to keep)` : '03XXXXXXXXX'} autoComplete="off" />
        </label>
      )}
      <label className="tl-re-field">
        <span>Your TicketLedger password</span>
        <input type="password" value={f.password} onChange={set('password')} required autoComplete="current-password" />
        <small>Needed so nobody else can redirect your money.</small>
      </label>
      {error && <p className="tl-pr-error" role="alert">{error}</p>}
      <div className="tl-re-actions">
        <button type="submit" className="tl-ov-edit" disabled={busy} aria-busy={busy}>{busy ? 'Saving…' : 'Save payout details'}</button>
        {onCancel && <button type="button" className="tl-re-link" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

export default function ResaleEarnings() {
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState('');

  useEffect(() => {
    let live = true;
    api.get('/resale/earnings').then((r) => { if (live) setData(r.data.data); }).catch(() => { if (live) setData(false); });
    return () => { live = false; };
  }, []);

  if (!data) return null; // loading, or not available: the rest of the page stands on its own
  const { payouts, totals, account, feePercent, delayDays } = data;
  // Shown once the customer has sold something or set up payouts; otherwise one line about how resale pay works
  const active = payouts.length > 0 || account;
  // An organizer who owns an organization has one payout account: the organization's (changed there, not here)
  const viaOrg = account?.source === 'ORGANIZATION';
  const onSaved = (a, message) => {
    setData({ ...data, account: a, payouts: payouts.map((p) => (p.status === 'ON_HOLD' && p.holdReason?.startsWith('Add your payout details') ? { ...p, status: 'SCHEDULED', holdReason: null, destination: a.destination } : ['SCHEDULED', 'PROCESSING', 'FAILED'].includes(p.status) ? { ...p, destination: a.destination } : p)) });
    setEditing(false);
    setSaved(message);
  };

  return (
    <section className="tl-ov-panel" aria-labelledby="pr-resale">
      <div className="tl-ov-panel-head">
        <h3 id="pr-resale"><Repeat className="w-5 h-5" aria-hidden="true" /> Resale earnings</h3>
      </div>
      <p className="tl-re-intro">
        When you resell a ticket, the buyer pays TicketLedger and we send you the price minus our {feePercent}% resale fee, about {delayDays} days after the sale.
      </p>

      {active && (
        <div className="tl-re-totals">
          <span><small>Sent to you</small><b>{rs(totals.paid)}</b></span>
          <span><small>On the way</small><b>{rs(totals.onTheWay)}</b></span>
          {totals.onHold > 0 && <span className="is-hold"><small>On hold</small><b>{rs(totals.onHold)}</b></span>}
        </div>
      )}

      {saved && <p className="tl-re-saved" role="status"><CheckCircle2 className="w-4 h-4" aria-hidden="true" /> {saved}</p>}

      {!account && totals.onHold > 0 && <p className="tl-pr-alert" role="alert">Add your payout details so we can send you {rs(totals.onHold)}.</p>}
      {viaOrg ? (
        <div className="tl-re-account">
          <Landmark className="w-5 h-5" aria-hidden="true" />
          <span>
            <small>Payouts go to your organization&apos;s account</small>
            <b>{account.destination || 'No payout details yet'}</b>
            <small>{account.accountTitle ? `${account.accountTitle} · ` : ''}{account.companyName}{account.usable ? '' : account.status === 'PENDING' ? ' · waiting for TicketLedger to check' : ' · add them to receive money'}</small>
          </span>
          <Link className="tl-re-link" to="/organizer/organization?tab=finance"><Pencil className="w-3.5 h-3.5" aria-hidden="true" /> {account.destination ? 'Change' : 'Add'}</Link>
        </div>
      ) : editing || (!account && active) ? (
        <AccountForm account={account} onSaved={onSaved} onCancel={account || !active ? () => setEditing(false) : null} />
      ) : account ? (
        <div className="tl-re-account">
          <Banknote className="w-5 h-5" aria-hidden="true" />
          <span><small>Payouts go to</small><b>{account.destination}</b><small>{account.accountTitle}</small></span>
          <button type="button" className="tl-re-link" onClick={() => { setEditing(true); setSaved(''); }}><Pencil className="w-3.5 h-3.5" aria-hidden="true" /> Change</button>
        </div>
      ) : (
        <button type="button" className="tl-re-link" onClick={() => setEditing(true)}><Banknote className="w-4 h-4" aria-hidden="true" /> Add payout details</button>
      )}

      {payouts.length > 0 && (
        <ul className="tl-pr-list tl-re-list">
          {payouts.map((p) => {
            const st = STATUS[p.status] || { label: p.status, tone: 'muted' };
            return (
              <li key={p.id} className="tl-pr-row is-refund">
                <span className="tl-pr-icon" aria-hidden="true"><Repeat className="w-5 h-5" /></span>
                <span className="tl-pr-main">
                  <strong>{p.event?.name || 'Resold ticket'}</strong>
                  <small>Sold {day(p.createdAt)} for {rs(p.salePrice)}{p.fee > 0 ? ` · ${p.feePercent}% fee ${rs(p.fee)}` : ' · no fee'}</small>
                  <small>
                    {p.status === 'PAID' ? `Sent ${day(p.paidAt)} to ${p.destination}${p.reference ? ` · Ref ${p.reference}` : ''}`
                      : p.status === 'ON_HOLD' ? (p.holdReason || 'On hold')
                      : p.status === 'FAILED' ? `Couldn’t be sent: ${p.failureReason || 'we’ll try again'}`
                      : `Expected ${day(p.scheduledFor)}${p.destination ? ` to ${p.destination}` : ''}`}
                  </small>
                </span>
                <span className="tl-pr-side">
                  <b className="tl-pr-amount">+ {rs(p.netAmount)}</b>
                  <span className={`tl-pr-status is-${st.tone}`}>{st.label}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
