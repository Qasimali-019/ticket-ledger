import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Wallet, RefreshCw, Check, X, PauseCircle, PlayCircle, RotateCcw, Building2, Users, ShieldCheck, FileSearch } from 'lucide-react';
import api from '../utils/api';
import { DashCard, DashHead, DashState, Notice, Segmented, Status } from '../components/dash/DashShell';
import PayoutReviews from '../components/PayoutReviews';
import SellerPayouts from '../components/admin/SellerPayouts';
import PayoutDetailsModal from '../components/finance/PayoutDetailsModal';
import '../components/finance/finance.css';

/*
 * Super Admin payouts: what TicketLedger owes organizations per ended event. Make the bank / wallet transfer,
 * then mark it paid with the reference and the exact amount sent (and, optionally, a screenshot of the transfer);
 * mark failed with a reason, or hold / release. Payout details waiting for a check (test deposit) are listed first.
 * "Reserves" (?view=reserves): the part of each payout held back, released after the reserve days.
 * "Resale sellers" (?view=sellers): what fans who resold a ticket are owed (components/admin/SellerPayouts.jsx).
 */

const errText = (e) => e?.response?.data?.message || e?.message || 'Something went wrong';
const pkr = (n) => `PKR ${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const when = (v) => (v ? new Date(v).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—');
const TONE = { SCHEDULED: 'PENDING', ON_HOLD: 'SUSPENDED', PROCESSING: 'PENDING', PAID: 'APPROVED', FAILED: 'FAILED', CANCELLED: 'INACTIVE', HELD: 'PENDING', DUE: 'PENDING', USED_UP: 'INACTIVE' };

export default function AdminPayouts() {
  const [params, setParams] = useSearchParams();
  const view = ['sellers', 'reserves'].includes(params.get('view')) ? params.get('view') : 'organizers';
  const viewSwitch = <Segmented label="Who is paid" options={[{ value: 'organizers', label: 'Organizers', icon: Building2 }, { value: 'reserves', label: 'Reserves', icon: ShieldCheck }, { value: 'sellers', label: 'Resale sellers', icon: Users }]} value={view} onChange={(v) => setParams(v === 'organizers' ? {} : { view: v })} />;
  if (view === 'sellers') {
    return (
      <div className="space-y-6">
        <DashHead eyebrow="Admin console" title="Payouts" intro="Money owed to fans who resold a ticket: the resale price minus TicketLedger's resale fee. Transfer it, then record the reference here; the seller is told at each step." segment={viewSwitch} />
        <SellerPayouts />
      </div>
    );
  }
  if (view === 'reserves') return <Reserves viewSwitch={viewSwitch} />;
  return <OrganizerPayouts viewSwitch={viewSwitch} />;
}

/** Reference, exact amount and an optional screenshot, sent as one multipart request. */
function usePayForm() {
  const [forms, setForms] = useState({});
  const get = (id) => forms[id] || { text: '', amount: '', file: null };
  const set = (id, patch) => setForms((f) => ({ ...f, [id]: { ...get(id), ...patch } }));
  const clear = (id) => setForms((f) => ({ ...f, [id]: undefined }));
  const body = (id, action) => {
    const v = get(id);
    const fd = new FormData();
    fd.append('action', action);
    if (action === 'PAID') {
      fd.append('reference', v.text.trim());
      fd.append('amount', v.amount);
      if (v.file) fd.append('proof', v.file);
    } else if (['FAILED', 'HOLD'].includes(action)) fd.append('reason', v.text.trim());
    return fd;
  };
  return { get, set, clear, body };
}

function PayFields({ id, form, expected, payable }) {
  const v = form.get(id);
  return (
    <>
      <input className="tl-dash-input" placeholder={payable ? 'Transfer reference, or reason' : 'Reason'} value={v.text} onChange={(e) => form.set(id, { text: e.target.value })} aria-label="Reference or reason" />
      {payable && (
        <>
          <input className="tl-dash-input" inputMode="decimal" placeholder={`Amount sent (PKR ${Number(expected).toLocaleString()})`} value={v.amount} onChange={(e) => form.set(id, { amount: e.target.value })} aria-label="Amount sent" />
          <label className="tl-pay-file">Transfer screenshot (optional) <input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={(e) => form.set(id, { file: e.target.files?.[0] || null })} /></label>
        </>
      )}
    </>
  );
}

function OrganizerPayouts({ viewSwitch }) {
  const [status, setStatus] = useState('PROCESSING');
  const [rows, setRows] = useState(null);
  const [notice, setNotice] = useState(null);
  const [open, setOpen] = useState(null);
  const [running, setRunning] = useState(false);
  const form = usePayForm();
  // The hourly payout job, now: new payouts for ended events, due ones to "Ready to pay", reserves released
  const runNow = async () => {
    setRunning(true);
    try {
      const r = await api.post('/companies/admin/payouts/run');
      setNotice({ tone: 'good', text: r.data.message });
      load();
    } catch (e) {
      setNotice({ tone: 'bad', text: errText(e) });
    } finally {
      setRunning(false);
    }
  };
  const load = useCallback(() => api.get('/companies/admin/payouts', { params: { status: status || undefined } }).then((r) => setRows(r.data.data.payouts)).catch((e) => setNotice({ tone: 'bad', text: errText(e) })), [status]);
  useEffect(() => { load(); }, [load]);
  const act = async (p, action) => {
    try {
      const r = await api.post(`/companies/admin/payouts/${p.id}/decide`, form.body(p.id, action), { headers: { 'Content-Type': 'multipart/form-data' } });
      setNotice({ tone: 'good', text: r.data.message });
      form.clear(p.id);
      load();
    } catch (e) {
      setNotice({ tone: 'bad', text: errText(e) });
    }
  };
  return (
    <div className="space-y-6">
      <DashHead
        eyebrow="Admin console"
        title="Payouts"
        intro="Money owed to organizers for ended events. Transfer the amount to send (the reserve is held back), then record the reference, the exact amount and optionally a screenshot; the organizer sees it all in their Earnings."
        segment={viewSwitch}
      />
      <Segmented label="Status" options={[{ value: 'PROCESSING', label: 'Ready to pay', icon: Wallet }, { value: 'SCHEDULED', label: 'Scheduled' }, { value: 'ON_HOLD', label: 'On hold' }, { value: 'FAILED', label: 'Failed' }, { value: 'PAID', label: 'Paid' }, { value: '', label: 'All' }]} value={status} onChange={setStatus} />
      <PayoutReviews />
      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}
      <DashCard title="Payouts" icon={Wallet} aside={<span className="flex gap-2 items-center"><button type="button" className="tl-st-btn tl-st-btn--sm" onClick={runNow} disabled={running} title="Runs the hourly payout job now"><PlayCircle className="w-3.5 h-3.5 inline" /> {running ? 'Running…' : 'Run payouts now'}</button><button type="button" className="tl-st-icon-btn" onClick={load} aria-label="Refresh"><RefreshCw className="w-4 h-4" /></button></span>}>
        {!rows ? <DashState icon={RefreshCw} title="Loading…" /> : !rows.length ? <DashState icon={Wallet} title="Nothing here" /> : (
          <div className="tl-dash-table-wrap">
            <table className="tl-dash-table">
              <thead><tr><th>Organizer · event</th><th>Breakdown</th><th>Earned</th><th>Send now</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                {rows.map((p) => {
                  const payable = ['PROCESSING', 'SCHEDULED', 'FAILED'].includes(p.status);
                  return (
                    <tr key={p.id}>
                      <td><strong>{p.company?.companyName}</strong><div className="text-xs text-slate-500">{p.event?.name} · due {when(p.scheduledFor)}</div><button type="button" className="tl-st-btn tl-st-btn--sm mt-1" onClick={() => setOpen(p.id)}><FileSearch className="w-3.5 h-3.5 inline" /> Details</button></td>
                      <td className="text-xs">Sales {pkr(p.grossSales)} · fees {pkr(p.serviceFees)} · tax {pkr(p.taxCollected)}<br />− refunds {pkr(p.refunds)} − platform {pkr(p.platformFee)}</td>
                      <td className="text-xs">{pkr(p.netAmount)}<br />− reserve {pkr(p.reserveAmount)}{p.adjustment ? <><br />{pkr(p.adjustment)} earlier refunds</> : null}</td>
                      <td><strong>{pkr(p.status === 'PAID' ? (p.paidAmount ?? p.toSend) : p.toSend)}</strong><div className="text-xs text-slate-500">{p.destination || 'No payout details'}</div>{p.hasBankLetter === false && p.status !== 'PAID' && <div className="text-xs text-rose-700">No bank letter: can't be paid</div>}</td>
                      <td><Status value={TONE[p.status]} label={p.status.replace('_', ' ').toLowerCase()} />{p.reference && <div className="text-xs">Ref {p.reference}</div>}{p.hasProof && <div className="text-xs">Screenshot attached</div>}{(p.holdReason || p.failureReason) && <div className="text-xs text-rose-700">{p.holdReason || p.failureReason}</div>}</td>
                      <td>
                        {p.status !== 'PAID' && p.status !== 'CANCELLED' && (
                          <div className="tl-pay-form">
                            {p.status !== 'ON_HOLD' && <PayFields id={p.id} form={form} expected={p.toSend} payable={payable} />}
                            <div className="flex flex-wrap gap-2">
                              {payable && <button type="button" className="tl-st-btn tl-st-btn--green tl-st-btn--sm" onClick={() => act(p, 'PAID')}><Check className="w-3.5 h-3.5 inline" /> Mark paid</button>}
                              {p.status === 'PROCESSING' && <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => act(p, 'FAILED')}><X className="w-3.5 h-3.5 inline" /> Failed</button>}
                              {p.status === 'FAILED' && <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => act(p, 'RETRY')}><RotateCcw className="w-3.5 h-3.5 inline" /> Try again</button>}
                              {payable && <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => act(p, 'HOLD')}><PauseCircle className="w-3.5 h-3.5 inline" /> Hold</button>}
                              {p.status === 'ON_HOLD' && <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => act(p, 'RELEASE')}><PlayCircle className="w-3.5 h-3.5 inline" /> Release</button>}
                            </div>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </DashCard>
      {open && <PayoutDetailsModal payoutId={open} admin onClose={() => setOpen(null)} />}
    </div>
  );
}

function Reserves({ viewSwitch }) {
  const [status, setStatus] = useState('DUE');
  const [data, setData] = useState(null);
  const [notice, setNotice] = useState(null);
  const [open, setOpen] = useState(null);
  const form = usePayForm();
  const load = useCallback(() => api.get('/companies/admin/reserves', { params: { status: status || undefined } }).then((r) => setData(r.data.data)).catch((e) => setNotice({ tone: 'bad', text: errText(e) })), [status]);
  useEffect(() => { load(); }, [load]);
  const act = async (r, action) => {
    try {
      const res = await api.post(`/companies/admin/reserves/${r.id}/decide`, form.body(r.id, action), { headers: { 'Content-Type': 'multipart/form-data' } });
      setNotice({ tone: 'good', text: res.data.message });
      form.clear(r.id);
      load();
    } catch (e) {
      setNotice({ tone: 'bad', text: errText(e) });
    }
  };
  const t = data?.totals;
  return (
    <div className="space-y-6">
      <DashHead
        eyebrow="Admin console"
        title="Payouts"
        intro="Reserves: the part of each event's payout held back for refunds that come later. Refunds after the payout are taken from it automatically; on the organizer's payout day after the release date, send what is left and mark it paid."
        segment={viewSwitch}
      />
      {t && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[['Held', t.held], ['To release now', t.due], ['Used for refunds', t.usedForRefunds], ['Refunds beyond reserves (not yet recovered)', t.carriedOpen]].map(([l, v]) => <DashCard key={l} title={l}><p className="text-2xl font-extrabold">{pkr(v)}</p></DashCard>)}
        </div>
      )}
      <Segmented label="Status" options={[{ value: 'DUE', label: 'To release', icon: Wallet }, { value: 'HELD', label: 'Held' }, { value: 'ON_HOLD', label: 'On hold' }, { value: 'PAID', label: 'Paid' }, { value: 'USED_UP', label: 'Used up' }, { value: '', label: 'All' }]} value={status} onChange={setStatus} />
      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}
      <DashCard title="Reserves" icon={ShieldCheck} aside={<button type="button" className="tl-st-icon-btn" onClick={load} aria-label="Refresh"><RefreshCw className="w-4 h-4" /></button>}>
        {!data ? <DashState icon={RefreshCw} title="Loading…" /> : !data.reserves.length ? <DashState icon={ShieldCheck} title="Nothing here" /> : (
          <div className="tl-dash-table-wrap">
            <table className="tl-dash-table">
              <thead><tr><th>Organizer · event</th><th>Held</th><th>Used for refunds</th><th>To send</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                {data.reserves.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.company?.companyName}</strong><div className="text-xs text-slate-500">{r.event?.name} · released {when(r.releaseOn)} · payout day {when(r.payableOn)}</div><button type="button" className="tl-st-btn tl-st-btn--sm mt-1" onClick={() => setOpen(r.payoutId)}><FileSearch className="w-3.5 h-3.5 inline" /> Details</button></td>
                    <td>{pkr(r.amount)}</td>
                    <td className="text-xs">{r.deducted ? `−${pkr(r.deducted)}` : '—'}{r.carriedOver ? <div className="text-rose-700">{pkr(r.carriedOver)} beyond it{r.carriedToPayoutId ? ' (taken from a later payout)' : ' (waiting for a later payout)'}</div> : null}</td>
                    <td><strong>{pkr(r.status === 'PAID' ? (r.paidAmount ?? r.left) : r.left)}</strong></td>
                    <td><Status value={TONE[r.status]} label={r.status.replace('_', ' ').toLowerCase()} />{r.reference && <div className="text-xs">Ref {r.reference}</div>}{r.holdReason && <div className="text-xs text-rose-700">{r.holdReason}</div>}</td>
                    <td>
                      {['DUE', 'HELD', 'ON_HOLD'].includes(r.status) && (
                        <div className="tl-pay-form">
                          {r.status !== 'ON_HOLD' && <PayFields id={r.id} form={form} expected={r.left} payable={r.status === 'DUE'} />}
                          <div className="flex flex-wrap gap-2">
                            {r.status === 'DUE' && <button type="button" className="tl-st-btn tl-st-btn--green tl-st-btn--sm" onClick={() => act(r, 'PAID')}><Check className="w-3.5 h-3.5 inline" /> Mark paid</button>}
                            {['DUE', 'HELD'].includes(r.status) && <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => act(r, 'HOLD')}><PauseCircle className="w-3.5 h-3.5 inline" /> Hold</button>}
                            {r.status === 'ON_HOLD' && <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => act(r, 'RELEASE')}><PlayCircle className="w-3.5 h-3.5 inline" /> Release</button>}
                          </div>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DashCard>
      {open && <PayoutDetailsModal payoutId={open} admin onClose={() => setOpen(null)} />}
    </div>
  );
}
