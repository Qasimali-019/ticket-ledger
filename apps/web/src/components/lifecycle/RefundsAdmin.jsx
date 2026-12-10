import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, RefreshCw, RotateCcw } from 'lucide-react';
import api from '../../utils/api';
import { Notice } from '../dash/DashShell';
import { Badge } from '../dash/Studio';
import WalletDialog, { WdRows, WdSection } from '../account/WalletDialog';

const STATES = [
  { value: 'FAILED', label: 'Failed' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'PROCESSING', label: 'Processing' },
  { value: 'SUCCEEDED', label: 'Refunded' },
];
const REASON = { EVENT_CANCELLED: 'Event cancelled', RESCHEDULE_OPT_OUT: 'Can’t make new date', POSTPONED_OPT_OUT: 'Didn’t wait (postponed)', ADMIN: 'Admin' };
const pkr = (n) => `PKR ${Number(n || 0).toLocaleString('en-PK')}`;

// A cash refund is confirmed at the organizer's box office, not here
const canMark = (r) => ['FAILED', 'PENDING'].includes(r.status) && r.method !== 'CASH';

/** Records a refund the admin made in the payment provider's dashboard: its reference, for one ticket or the whole payment. */
function MarkSentDialog({ refund: r, siblings, onClose, onDone }) {
  const [reference, setReference] = useState('');
  const [all, setAll] = useState(siblings.length > 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rows = all ? [r, ...siblings] : [r];
  const total = rows.reduce((n, x) => n + Number(x.amount), 0);
  const ready = reference.trim().length >= 4;
  const save = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/admin/refunds/mark-sent', { ids: rows.map((x) => x.id), reference: reference.trim() });
      onDone(res.data.message);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save. Please try again.');
      setBusy(false);
    }
  };
  return createPortal(
    <WalletDialog
      kicker="Mark as refunded"
      title={pkr(total)}
      subtitle="Send the money in the payment provider’s dashboard first. This only records it and tells the customer; it can’t be undone."
      busy={busy}
      onClose={onClose}
      onSubmit={save}
      footer={(
        <>
          <button type="button" className="tl-wd-btn is-cancel" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="tl-wd-btn is-primary" disabled={busy || !ready}>{busy ? 'Saving…' : 'Mark as refunded'}</button>
        </>
      )}
    >
      <WdSection title="Refund">
        <WdRows rows={[
          { label: 'Customer', value: [r.user?.name, r.user?.email && `(${r.user.email})`].filter(Boolean).join(' ') },
          { label: 'Event', value: r.event?.name },
          { label: 'Tickets', value: String(rows.length) },
          { label: 'Amount', value: pkr(total), tone: 'green' },
          { label: 'Original payment', value: r.paymentTxId, tone: 'mono' },
        ]} />
        {siblings.length > 0 && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 14, cursor: 'pointer' }}>
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            <span>Include the {siblings.length} other ticket{siblings.length === 1 ? '' : 's'} of this payment</span>
          </label>
        )}
      </WdSection>
      <WdSection title="Reference">
        <label className="tl-wd-field">
          <span>Refund reference from the payment provider</span>
          <input type="text" autoComplete="off" maxLength={120} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="For example the Safepay tracker or refund ID" />
        </label>
        {error && <p role="alert" style={{ marginTop: 10, color: '#fda4af' }}>{error}</p>}
      </WdSection>
    </WalletDialog>,
    document.body,
  );
}

/** Super Admin: refunds by state; failed ones can be retried (also done hourly) or marked as sent by hand. */
export default function RefundsAdmin({ onCounts }) {
  const [state, setState] = useState('FAILED');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const [marking, setMarking] = useState(null);

  // The parent's callback changes every render; keep the latest without reloading on each one
  const countsRef = useRef(onCounts);
  countsRef.current = onCounts;
  const load = useCallback(async () => {
    try {
      const res = await api.get(`/admin/refunds?status=${state}`);
      setData(res.data.data);
      countsRef.current?.(res.data.data.counts || {});
    } catch (err) {
      setNotice({ tone: 'bad', text: err.response?.data?.message || 'Could not load refunds.' });
    }
  }, [state]);
  useEffect(() => {
    load();
  }, [load]);

  const retry = async (ids) => {
    setBusy(true);
    try {
      const res = await api.post('/admin/refunds/retry', ids ? { ids } : {});
      setNotice({ tone: res.data.data.failed ? 'warn' : 'good', text: res.data.message });
      await load();
    } catch (err) {
      setNotice({ tone: 'bad', text: err.response?.data?.message || 'Retry failed.' });
    } finally {
      setBusy(false);
    }
  };

  const counts = data?.counts || {};
  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginBottom: 14 }}>
        <select className="tl-st-filter" value={state} onChange={(e) => setState(e.target.value)} aria-label="Refund state">
          {STATES.map((s) => <option key={s.value} value={s.value}>{s.label}{counts[s.value] ? ` (${counts[s.value]})` : ''}</option>)}
        </select>
        {['FAILED', 'PENDING'].includes(state) && data?.refunds.length > 0 && (
          <button type="button" className="tl-wz-btn tl-wz-btn--green" onClick={() => retry(null)} disabled={busy}>
            <RotateCcw className="w-4 h-4" /> {busy ? 'Retrying…' : 'Retry all'}
          </button>
        )}
        <button type="button" className="tl-wz-btn" onClick={load} disabled={busy}><RefreshCw className="w-4 h-4" /> Refresh</button>
        <p style={{ color: 'var(--st-muted)', fontSize: 13.5, maxWidth: 560 }}>
          Refunds go back to whoever paid. Failed ones are retried every hour, up to {data?.maxAttempts || 5} times; after that, retry them here. Safepay refunds are made in the Safepay dashboard: send the money there, then press “Mark as refunded”.
        </p>
      </div>
      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}
      {!data ? (
        <p style={{ color: 'var(--st-muted)' }}>Loading…</p>
      ) : data.refunds.length === 0 ? (
        <div className="tl-wz-card" style={{ textAlign: 'center' }}><h2 style={{ fontSize: 20 }}>No {STATES.find((s) => s.value === state).label.toLowerCase()} refunds</h2></div>
      ) : (
        <div className="tl-wz-card" style={{ overflowX: 'auto', padding: 0 }}>
          <table className="tl-lc-table">
            <thead>
              <tr><th scope="col">Event</th><th scope="col">Paid by</th><th scope="col">Amount</th><th scope="col">Why</th><th scope="col">Method</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody>
              {data.refunds.map((r) => (
                <tr key={r.id}>
                  <td>{r.event?.name}</td>
                  <td>{r.user?.name || r.user?.email}<br /><small>{r.user?.email}</small></td>
                  <td>{pkr(r.amount)}{Number(r.organizerShare) < Number(r.amount) && <><br /><small>Organizer {pkr(r.organizerShare)}</small></>}</td>
                  <td>{REASON[r.reason] || r.reason}</td>
                  <td>{r.method || 'Resale'}{r.providerRef && <><br /><small>{r.providerRef}</small></>}</td>
                  <td>
                    <Badge tone={r.status === 'SUCCEEDED' ? 'green' : r.status === 'FAILED' ? 'rose' : 'amber'}>{r.status.toLowerCase()}</Badge>
                    {r.failureReason && <><br /><small>{r.failureReason} (try {r.attempts})</small></>}
                  </td>
                  <td>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {canMark(r) && <button type="button" className="tl-wz-btn tl-wz-btn--green" onClick={() => setMarking(r)} disabled={busy}><CheckCircle2 className="w-4 h-4" aria-hidden="true" /> Mark as refunded</button>}
                      {['FAILED', 'PENDING'].includes(r.status) && r.method !== 'CASH' && <button type="button" className="tl-wz-btn" onClick={() => retry([r.id])} disabled={busy}>Retry</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {marking && (
        <MarkSentDialog
          refund={marking}
          siblings={data.refunds.filter((x) => x.id !== marking.id && canMark(x) && marking.paymentTxId && x.paymentTxId === marking.paymentTxId && x.userId === marking.userId)}
          onClose={() => setMarking(null)}
          onDone={(text) => { setMarking(null); setNotice({ tone: 'good', text }); load(); }}
        />
      )}
    </div>
  );
}
