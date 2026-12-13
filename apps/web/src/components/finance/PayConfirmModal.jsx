import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import '../account/details-modal.css';
import './finance.css';

/**
 * Admin: confirm a transfer to an organizer. Shows how the amount is made up (sales, fees, tax, refunds,
 * platform fee, the reserve held back, earlier refunds) and the amount to send, worked out by TicketLedger: the
 * admin does not type it. The admin enters the bank / wallet reference (and, optionally, a screenshot) and
 * confirms "Yes". The server checks the amount again.
 *   kind 'payout': row = an organizer payout · kind 'reserve': row = a released reserve
 */

const pkr = (n) => `PKR ${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const signed = (n) => (n < 0 ? `− ${pkr(-n)}` : pkr(n));
const pct = (part, whole) => (whole ? `${Math.round((part / whole) * 1000) / 10}%` : '');

export function linesOf(kind, r) {
  if (kind === 'reserve') {
    return {
      amount: r.left,
      lines: [
        { label: `Held back from the payout of ${r.event?.name || 'this event'}`, amount: r.amount },
        { label: 'Refunds to customers after that payout', amount: -r.deducted },
        { label: 'Reserve to send now', amount: r.left, total: true },
      ],
    };
  }
  return {
    amount: r.toSend,
    lines: [
      { label: 'Ticket sales (after discounts)', amount: r.grossSales },
      { label: 'Service fees collected', amount: r.serviceFees },
      { label: 'Tax collected', amount: r.taxCollected },
      { label: 'Refunds paid to customers', amount: -r.refunds },
      { label: `TicketLedger platform fee (${pct(r.platformFee, r.grossSales)} of sales)`, amount: -r.platformFee },
      { label: 'Earned from this event', amount: r.netAmount, total: true },
      { label: `Reserve held by TicketLedger (${pct(r.reserveAmount, r.netAmount)}, paid back later)`, amount: -r.reserveAmount },
      { label: 'Earlier refunds taken from this payout', amount: r.adjustment },
      { label: 'Send now', amount: r.toSend, total: true },
    ].filter((l) => l.total || l.amount !== 0 || l.label.startsWith('Ticket sales')),
  };
}

export default function PayConfirmModal({ kind, row, onCancel, onConfirm }) {
  const [reference, setReference] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const refInput = useRef(null);
  const { amount, lines } = linesOf(kind, row);

  useEffect(() => {
    refInput.current?.focus();
    const key = (e) => e.key === 'Escape' && !busy && onCancel();
    document.addEventListener('keydown', key);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', key); document.body.style.overflow = overflow; };
  }, [busy, onCancel]);

  const submit = async (e) => {
    e.preventDefault();
    if (!reference.trim()) return setError('Enter the bank or wallet reference of the transfer.');
    setBusy(true);
    setError('');
    try {
      await onConfirm({ reference: reference.trim(), amount, file });
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Could not mark it as sent.');
      setBusy(false);
    }
  };

  return createPortal(
    <div className="tl-dm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <form className="tl-paym" role="dialog" aria-modal="true" aria-labelledby="tl-paym-title" onSubmit={submit}>
        <button type="button" className="tl-paym-close" onClick={onCancel} disabled={busy} aria-label="Close"><X className="w-5 h-5" /></button>
        <p className="tl-paym-kicker">{kind === 'reserve' ? 'Release the reserve' : 'Send the payout'} · {row.company?.companyName}</p>
        <h2 id="tl-paym-title">{row.event?.name || 'Event'}</h2>

        <dl className="tl-paym-lines">
          {lines.map((l) => (
            <div key={l.label} className={l.total ? 'is-total' : undefined}>
              <dt>{l.label}</dt>
              <dd>{signed(l.amount)}</dd>
            </div>
          ))}
        </dl>

        <div className="tl-paym-send">
          <span>Send</span>
          <b>{pkr(amount)}</b>
          <span>to {row.destination || 'the organization\'s verified account'}</span>
        </div>

        <label className="tl-paym-field">
          <span>Bank / wallet reference of your transfer</span>
          <input ref={refInput} className="tl-dash-input" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. EP-58291734" maxLength={120} required />
        </label>
        <label className="tl-paym-field">
          <span>Screenshot of the transfer (optional)</span>
          <input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        </label>

        {error && <p className="tl-paym-error" role="alert">{error}</p>}
        <p className="tl-paym-note">Make the transfer first, then confirm. The organizer is told and sees these figures under Profile → Earnings.</p>
        <div className="tl-paym-actions">
          <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={onCancel} disabled={busy}>No, cancel</button>
          <button type="submit" className="tl-st-btn tl-st-btn--green tl-st-btn--sm" disabled={busy}><Check className="w-3.5 h-3.5 inline" /> {busy ? 'Saving…' : `Yes, mark ${pkr(amount)} as sent`}</button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
