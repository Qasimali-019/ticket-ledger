import React, { useEffect, useState } from 'react';
import { Calculator, Clock, Download, FileText, Landmark, ShieldCheck, Ticket } from 'lucide-react';
import api from '../../utils/api';
import DetailsModal, { when } from '../account/DetailsModal';
import '../account/payments.css';
import './finance.css';

/**
 * Everything about one organizer payout, in the profile's details window: the event, the calculation line by
 * line (sales, fees, tax, refunds, platform fee, the reserve held back, earlier refunds taken), the transfer
 * (account, bank reference, amount, date, screenshot), the reserve and a timeline, with a PDF receipt.
 * Data: GET {base}/:id (organizer: /org/earnings/payouts, admin: /companies/admin/payouts/:id/details).
 */

const pkr = (n) => `PKR ${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const signed = (n) => (n < 0 ? `− ${pkr(-n)}` : pkr(n));
const day = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const METHOD = { BANK_TRANSFER: 'Bank transfer', JAZZCASH: 'JazzCash', EASYPAISA: 'EasyPaisa' };
export const PAYOUT_BADGE = {
  PAID: { label: 'Paid', tone: 'ok' },
  PROCESSING: { label: 'Being paid', tone: 'wait' },
  SCHEDULED: { label: 'Scheduled', tone: 'wait' },
  ON_HOLD: { label: 'On hold', tone: 'bad' },
  FAILED: { label: 'Failed', tone: 'bad' },
  CANCELLED: { label: 'Cancelled', tone: 'muted' },
};
const RESERVE_STATE = { HELD: 'Held', DUE: 'Being released', PAID: 'Paid', USED_UP: 'Used for refunds', ON_HOLD: 'On hold' };

export default function PayoutDetailsModal({ payoutId, admin = false, params = undefined, onClose }) {
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const base = admin ? `/companies/admin/payouts/${payoutId}` : `/org/earnings/payouts/${payoutId}`;

  useEffect(() => {
    let live = true;
    setD(null);
    setError('');
    api.get(admin ? `${base}/details` : base, { params }).then((r) => live && setD(r.data.data)).catch((e) => live && setError(e.response?.data?.message || 'Could not load the payout.'));
    return () => { live = false; };
  }, [base, admin]); // eslint-disable-line react-hooks/exhaustive-deps

  const receipt = async () => {
    setBusy(true);
    try {
      const r = await api.get(`${base}/receipt`, { responseType: 'blob', params });
      const url = URL.createObjectURL(r.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `payout-${payoutId.slice(0, 8)}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch {
      setError('Could not download the receipt.');
    } finally {
      setBusy(false);
    }
  };

  if (!d) {
    return (
      <DetailsModal open onClose={onClose} kicker="Payout details" title={error || 'Loading…'} sections={[]} />
    );
  }
  const p = d.payout;
  const t = d.transfer;
  const r = d.reserve;
  const badge = PAYOUT_BADGE[t.status] || { label: t.status, tone: 'muted' };
  const sent = t.status === 'PAID' ? (t.paidAmount ?? p.toSend) : p.toSend;
  return (
    <DetailsModal
      open
      onClose={onClose}
      kicker={admin ? `Payout · ${d.company?.companyName || ''}` : 'Payout details'}
      title={d.event?.name || 'Event payout'}
      badge={badge}
      subtitle={`${t.status === 'PAID' ? 'Sent' : 'To send'} ${pkr(sent)}${t.destination ? ` · ${t.destination}` : ''}`}
      footer={(
        <span className="tl-pd-actions">
          <button type="button" className="tl-pr-details" onClick={receipt} disabled={busy}><Download className="w-3.5 h-3.5" aria-hidden="true" /> {busy ? 'Preparing…' : t.status === 'PAID' ? 'Download receipt (PDF)' : 'Download statement (PDF)'}</button>
          {t.proofUrl && <a className="tl-pr-details" href={t.proofUrl} target="_blank" rel="noreferrer"><FileText className="w-3.5 h-3.5" aria-hidden="true" /> Transfer screenshot</a>}
          {error && <span role="alert">{error}</span>}
        </span>
      )}
      sections={[
        {
          title: 'Event',
          icon: <Ticket aria-hidden="true" />,
          rows: [
            { label: 'Event', value: d.event?.name },
            { label: 'Date', value: day(d.event?.date) },
            { label: 'Venue', value: [d.event?.venue, d.event?.city].filter(Boolean).join(', ') },
            { label: 'Tickets sold', value: String(d.sales.ticketsSold) },
          ],
        },
        {
          title: 'How it was worked out',
          icon: <Calculator aria-hidden="true" />,
          rows: d.lines.map((l) => ({ label: l.label, value: l.total ? <b>{signed(l.amount)}</b> : signed(l.amount) })),
        },
        ...(r && r.amount > 0 ? [{
          title: 'Reserve',
          icon: <ShieldCheck aria-hidden="true" />,
          rows: [
            { label: 'Held back', value: pkr(r.amount) },
            { label: 'Used for refunds after the payout', value: r.deducted ? `− ${pkr(r.deducted)}` : '' },
            { label: 'Refunds beyond it (taken from a later payout)', value: r.carriedOver ? `− ${pkr(r.carriedOver)}` : '' },
            { label: 'Status', value: RESERVE_STATE[r.status] || r.status },
            { label: r.status === 'PAID' ? 'Paid' : 'Paid back on', value: r.status === 'PAID' ? `${pkr(r.paidAmount ?? r.left)} on ${day(r.paidAt)}` : r.status === 'USED_UP' ? '' : `${pkr(r.left)} on ${day(r.payableOn)}` },
            { label: 'Reserve reference', value: r.reference, copy: r.reference, mono: true },
            { label: 'Reserve screenshot', value: r.proofUrl ? <a href={r.proofUrl} target="_blank" rel="noreferrer">Open</a> : '' },
          ],
        }] : []),
        {
          title: 'Timeline',
          icon: <Clock aria-hidden="true" />,
          // Row labels are keys: a step that happened twice (held, released, held again) gets a number
          rows: d.timeline.map((e, i, all) => {
            const nth = all.slice(0, i).filter((x) => x.label === e.label).length;
            return { label: nth ? `${e.label} (${nth + 1})` : e.label, value: `${when(e.at)}${e.note ? ` · ${e.note}` : ''}` };
          }),
        },
        {
          title: 'Transfer',
          icon: <Landmark aria-hidden="true" />,
          rows: [
            { label: 'Status', value: badge.label },
            { label: 'Sent by', value: t.by },
            { label: 'Method', value: METHOD[t.method] || t.method },
            { label: 'To account', value: t.destination },
            { label: 'Amount sent', value: t.status === 'PAID' ? pkr(sent) : '' },
            { label: 'Paid on', value: t.paidAt ? when(t.paidAt) : '' },
            { label: 'Due on', value: t.status !== 'PAID' ? day(t.dueOn) : '' },
            { label: 'Bank / wallet reference', value: t.reference, copy: t.reference, mono: true },
            { label: 'Why it waits', value: t.holdReason || t.failureReason || '' },
            { label: 'Payout ID', value: p.id, copy: p.id, mono: true },
          ],
        },
      ]}
    />
  );
}
