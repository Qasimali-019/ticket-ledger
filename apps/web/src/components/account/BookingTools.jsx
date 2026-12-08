import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowLeftRight, ArrowRight, Download, Gift, Send, Settings2, Users, X } from 'lucide-react';
import api from '../../utils/api';

/*
 * Order actions (My bookings): the row's actions button opens a small pop-up with the choices as radio buttons
 *   Send as a gift      → pop-up: tickets, their email and name, a message
 *   Give to my group    → pop-up: one person (name, email) per ticket
 *   Change seat         → pop-up: ticket, then another free seat of the same type (when the organizer allows it)
 *   Download invoice    → downloads at once
 * plus the gifts still waiting to be claimed (cancel). `gifts` = gifts this customer sent (GET /bookings/gifts).
 */

const errText = (e) => e?.response?.data?.message || e?.message || 'Something went wrong';
const seatText = (s) => [s?.section && `Section ${s.section}`, s?.row && `Row ${s.row}`, s?.seatNumber && `Seat ${s.seatNumber}`].filter(Boolean).join(' · ') || 'General admission';
const tierOf = (t) => t?.seat?.tier?.name || 'Ticket';
const emailOk = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || '').trim());

export const canManage = (order) => ['SUCCESSFUL', 'PARTIALLY_REFUNDED'].includes(order.status);

export async function downloadInvoice(order) {
  const res = await api.get(`/bookings/${order.id}/invoice`, { responseType: 'blob' });
  const url = URL.createObjectURL(res.data);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${order.invoiceNumber || 'invoice'}.pdf`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Pop-up shell in the orders theme: icon, title, short text, body, a left button (Cancel / Back) and the main button. */
function Modal({ icon: Icon, title, intro, size = 'md', onClose, onBack, onSubmit, submitLabel, submitIcon: SubmitIcon = Send, canSubmit, busy, error, children }) {
  const bodyRef = useRef(null);
  const backTo = useRef(null);
  useEffect(() => {
    backTo.current = document.activeElement;
    const t = setTimeout(() => bodyRef.current?.querySelector('input:not([type="checkbox"]):not(:disabled), select, textarea, button:not(:disabled)')?.focus(), 30);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { clearTimeout(t); document.body.style.overflow = overflow; backTo.current?.focus?.(); };
  }, []);
  useEffect(() => {
    const key = (e) => e.key === 'Escape' && !busy && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [busy, onClose]);
  return createPortal(
    <div className="tl-bt-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className={`tl-bt-modal is-${size}`} role="dialog" aria-modal="true" aria-labelledby="tl-bt-title" onSubmit={(e) => { e.preventDefault(); if (canSubmit && !busy) onSubmit(); }}>
        <button type="button" className="tl-bt-close" onClick={onClose} disabled={busy} aria-label="Close"><X className="w-5 h-5" aria-hidden="true" /></button>
        <header className="tl-bt-mhead">
          <span className="tl-bt-micon" aria-hidden="true"><Icon className="w-5 h-5" /></span>
          <div>
            <h2 id="tl-bt-title">{title}</h2>
            {intro && <p>{intro}</p>}
          </div>
        </header>
        <div className="tl-bt-mbody" ref={bodyRef}>{children}</div>
        {error && <p className="tl-bt-merr" role="alert">{error}</p>}
        <footer className="tl-bt-mfoot">
          {onBack
            ? <button type="button" className="tl-bt-btn" onClick={onBack} disabled={busy}><ArrowLeft className="w-4 h-4" aria-hidden="true" /> Back</button>
            : <button type="button" className="tl-bt-btn" onClick={onClose} disabled={busy}>Cancel</button>}
          <button type="submit" className="tl-bt-btn is-primary" disabled={!canSubmit || busy}>{busy ? 'Please wait…' : submitLabel} {!busy && <SubmitIcon className="w-4 h-4" aria-hidden="true" />}</button>
        </footer>
      </form>
    </div>,
    document.body,
  );
}

/** The whole flow for one order: choose an action, then fill it in. `onDone(text)` after a change. */
export default function OrderActions({ order, userId, gifts = [], onClose, onDone }) {
  const [step, setStep] = useState('CHOOSE'); // CHOOSE | GIFT | GROUP | SEAT
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [gift, setGift] = useState({ ticketIds: [], email: '', name: '', message: '' });
  const [group, setGroup] = useState({});
  const [seatFor, setSeatFor] = useState('');
  const [seatOpts, setSeatOpts] = useState(null);
  const [seatId, setSeatId] = useState('');

  const pendingGift = (ticketId) => gifts.find((g) => g.ticketId === ticketId && g.status === 'PENDING');
  const mine = (order.tickets || []).filter((t) => t.userId === userId && t.status === 'ACTIVE' && !pendingGift(t.id));
  const waiting = (order.tickets || []).map((t) => ({ t, g: pendingGift(t.id) })).filter((x) => x.g);

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try {
      const r = await fn();
      onDone?.(r.data.message);
      onClose();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  async function loadSeats(ticketId) {
    setSeatFor(ticketId);
    setSeatOpts(null);
    setSeatId('');
    setError('');
    try {
      const r = await api.get(`/bookings/tickets/${ticketId}/seat-options`);
      setSeatOpts(r.data.data);
    } catch (e) {
      setError(errText(e));
    }
  }
  const back = () => { setError(''); setStep('CHOOSE'); };

  const OPTIONS = [
    { key: 'GIFT', icon: Gift, title: 'Send as a gift', text: 'Send tickets to a friend by email', off: !mine.length && 'No tickets left to send' },
    { key: 'GROUP', icon: Users, title: 'Give to my group', text: 'Each person gets their own ticket', off: mine.length < 2 && 'Needs 2 or more tickets' },
    { key: 'SEAT', icon: ArrowLeftRight, title: 'Change seat', text: 'Move to another free seat', off: !mine.length && 'No tickets to move' },
    { key: 'INVOICE', icon: Download, title: 'Download invoice', text: order.invoiceNumber || 'PDF receipt', off: !order.invoiceNumber && 'Not available yet' },
  ];

  const next = async () => {
    setError('');
    if (choice === 'INVOICE') {
      setBusy(true);
      try { await downloadInvoice(order); onClose(); } catch { setError('The invoice could not be downloaded.'); } finally { setBusy(false); }
      return;
    }
    if (choice === 'GIFT') setGift({ ticketIds: mine.length === 1 ? [mine[0].id] : [], email: '', name: '', message: '' });
    if (choice === 'GROUP') setGroup({});
    if (choice === 'SEAT') { setSeatOpts(null); setSeatId(''); setSeatFor(''); if (mine.length === 1) loadSeats(mine[0].id); }
    setStep(choice);
  };

  if (step === 'CHOOSE') {
    return (
      <Modal icon={Settings2} size="sm" title="Manage order" intro={`${order.event?.name || 'Your booking'} · ${order.tickets?.length || 0} ticket${order.tickets?.length === 1 ? '' : 's'}`}
        onClose={onClose} onSubmit={next} canSubmit={Boolean(choice)} busy={busy} error={error}
        submitLabel={choice === 'INVOICE' ? 'Download' : 'Continue'} submitIcon={choice === 'INVOICE' ? Download : ArrowRight}>
        {waiting.length > 0 && (
          <ul className="tl-bt-holders">
            {waiting.map(({ t, g }) => (
              <li key={t.id}><span>{seatText(t.seat)}: waiting for <b>{g.recipientEmail}</b></span><button type="button" className="tl-bt-link is-bad" disabled={busy} onClick={() => run(() => api.post(`/bookings/gifts/${g.id}/cancel`))}>Cancel gift</button></li>
            ))}
          </ul>
        )}
        <div className="tl-bt-radios" role="radiogroup" aria-label="What would you like to do?">
          {OPTIONS.map((o) => (
            <label key={o.key} className={`tl-bt-radio${choice === o.key ? ' is-on' : ''}${o.off ? ' is-off' : ''}`}>
              <input type="radio" name="order-action" value={o.key} checked={choice === o.key} disabled={Boolean(o.off)} onChange={() => setChoice(o.key)} />
              <span className="tl-bt-radio-dot" aria-hidden="true" />
              <o.icon className="w-4 h-4 tl-bt-radio-icon" aria-hidden="true" />
              <span className="tl-bt-radio-text"><b>{o.title}</b><small>{o.off || o.text}</small></span>
            </label>
          ))}
        </div>
      </Modal>
    );
  }

  if (step === 'GIFT') {
    return (
      <Modal icon={Gift} title="Send as a gift" intro="The tickets move to their TicketLedger account; without one, they get a claim link by email."
        onClose={onClose} onBack={back} busy={busy} error={error}
        canSubmit={gift.ticketIds.length > 0 && emailOk(gift.email)}
        submitLabel={gift.ticketIds.length > 1 ? `Send ${gift.ticketIds.length} tickets` : 'Send ticket'}
        onSubmit={() => run(() => api.post('/bookings/gifts', { kind: 'GIFT', ticketIds: gift.ticketIds, email: gift.email.trim(), name: gift.name || undefined, message: gift.message || undefined }))}>
        <fieldset className="tl-bt-field">
          <legend>Which tickets?</legend>
          <div className="tl-bt-picks">
            {mine.map((t) => {
              const on = gift.ticketIds.includes(t.id);
              return (
                <label key={t.id} className={`tl-bt-pick${on ? ' is-on' : ''}`}>
                  <input type="checkbox" checked={on} onChange={() => setGift({ ...gift, ticketIds: on ? gift.ticketIds.filter((x) => x !== t.id) : [...gift.ticketIds, t.id] })} />
                  <span><b>{tierOf(t)}</b><small>{seatText(t.seat)}</small></span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <div className="tl-bt-pair">
          <label><span>Their email</span><input type="email" required value={gift.email} onChange={(e) => setGift({ ...gift, email: e.target.value })} placeholder="friend@example.com" autoComplete="off" /></label>
          <label><span>Their name (optional)</span><input maxLength={80} value={gift.name} onChange={(e) => setGift({ ...gift, name: e.target.value })} placeholder="e.g. Ali" autoComplete="off" /></label>
        </div>
        <label className="tl-bt-field">
          <span className="tl-bt-legend">Message (optional)</span>
          <textarea rows={2} maxLength={300} value={gift.message} onChange={(e) => setGift({ ...gift, message: e.target.value })} placeholder="Enjoy the show!" />
        </label>
        <p className="tl-bt-note">Your QR codes for these tickets stop working once they have them. You can cancel until they claim it.</p>
      </Modal>
    );
  }

  if (step === 'GROUP') {
    const rows = Object.entries(group).filter(([, v]) => v?.email);
    return (
      <Modal icon={Users} title="Give tickets to my group" intro="One person per ticket. Leave a row empty to keep that ticket. Everyone gets their own QR pass."
        onClose={onClose} onBack={back} busy={busy} error={error}
        canSubmit={rows.length > 0 && rows.every(([, v]) => emailOk(v.email))}
        submitLabel={rows.length > 1 ? `Send to ${rows.length} people` : 'Send'}
        onSubmit={() => run(() => api.post('/bookings/gifts', { kind: 'GROUP', recipients: rows.map(([ticketId, v]) => ({ ticketId, email: v.email.trim(), name: v.name || undefined })) }))}>
        <div className="tl-bt-group">
          {mine.map((t, i) => (
            <div key={t.id} className="tl-bt-grow">
              <span className="tl-bt-gseat"><b>{i + 1}. {tierOf(t)}</b><small>{seatText(t.seat)}</small></span>
              <input placeholder="Name" maxLength={80} value={group[t.id]?.name || ''} onChange={(e) => setGroup({ ...group, [t.id]: { ...group[t.id], name: e.target.value } })} aria-label={`Name for ticket ${i + 1}`} autoComplete="off" />
              <input type="email" placeholder="Email" value={group[t.id]?.email || ''} onChange={(e) => setGroup({ ...group, [t.id]: { ...group[t.id], email: e.target.value } })} aria-label={`Email for ticket ${i + 1}`} autoComplete="off" className={group[t.id]?.email && !emailOk(group[t.id].email) ? 'is-bad' : ''} />
            </div>
          ))}
        </div>
        <p className="tl-bt-note">People with a TicketLedger account get their ticket at once; others get a claim link by email.</p>
      </Modal>
    );
  }

  // SEAT
  return (
    <Modal icon={ArrowLeftRight} title="Change seat" intro="Move a ticket to another free seat of the same type, free of charge."
      onClose={onClose} onBack={back} busy={busy} error={error} submitIcon={ArrowLeftRight}
      canSubmit={Boolean(seatFor && seatId)} submitLabel="Move my seat"
      onSubmit={() => run(() => api.post(`/bookings/tickets/${seatFor}/change-seat`, { seatId }))}>
      {mine.length > 1 && (
        <fieldset className="tl-bt-field">
          <legend>Which ticket?</legend>
          <div className="tl-bt-picks">
            {mine.map((t) => (
              <label key={t.id} className={`tl-bt-pick${seatFor === t.id ? ' is-on' : ''}`}>
                <input type="radio" name="seat-ticket" checked={seatFor === t.id} onChange={() => loadSeats(t.id)} />
                <span><b>{tierOf(t)}</b><small>{seatText(t.seat)}</small></span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {seatFor && !seatOpts && !error && <p className="tl-bt-note">Finding free seats…</p>}
      {seatOpts && (
        <label className="tl-bt-field">
          <span className="tl-bt-legend">New {seatOpts.ticket.tier} seat</span>
          {!seatOpts.seats.length ? <p className="tl-bt-note">No other free seats of this type right now.</p> : (
            <select required value={seatId} onChange={(e) => setSeatId(e.target.value)}>
              <option value="">Choose a seat…</option>
              {seatOpts.seats.map((s) => <option key={s.id} value={s.id}>{seatText(s)}</option>)}
            </select>
          )}
          <small className="tl-bt-note">{seatOpts.ticket.changesLeft} change{seatOpts.ticket.changesLeft === 1 ? '' : 's'} left · until {new Date(seatOpts.cutoffAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}. Your current QR stops working; the new one is in your wallet.</small>
        </label>
      )}
    </Modal>
  );
}
