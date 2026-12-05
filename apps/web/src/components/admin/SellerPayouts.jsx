import React, { useCallback, useEffect, useState } from 'react';
import { Check, Eye, PauseCircle, PlayCircle, RefreshCw, RotateCcw, Users, X } from 'lucide-react';
import api from '../../utils/api';
import { DashCard, DashState, Notice, Segmented, Status } from '../dash/DashShell';

/*
 * Admin → Payouts → Resale sellers. What TicketLedger owes fans who resold a ticket: the resale price the buyer
 * paid minus the resale fee (TicketLedger's income). Show the seller's account (audited), make the transfer
 * outside the app, then mark it paid with the reference. Data: /companies/admin/seller-payouts.
 */

const errText = (e) => e?.response?.data?.message || e?.message || 'Something went wrong';
// Whole rupees as is, otherwise two decimals (Rs. 1,567.50)
const rs = (n) => { const v = Number(n || 0); return `Rs. ${v.toLocaleString(undefined, { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 })}`; };
const when = (v) => (v ? new Date(v).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—');
const TONE = { SCHEDULED: 'PENDING', ON_HOLD: 'SUSPENDED', PROCESSING: 'PENDING', PAID: 'APPROVED', FAILED: 'FAILED', CANCELLED: 'INACTIVE' };
const METHOD = { BANK_TRANSFER: 'Bank transfer', JAZZCASH: 'JazzCash', EASYPAISA: 'EasyPaisa' };

export default function SellerPayouts() {
  const [status, setStatus] = useState('PROCESSING');
  const [rows, setRows] = useState(null);
  const [inputs, setInputs] = useState({});
  const [accounts, setAccounts] = useState({});
  const [notice, setNotice] = useState(null);
  const load = useCallback(() => {
    setRows(null);
    return api.get('/companies/admin/seller-payouts', { params: { status: status || undefined } })
      .then((r) => setRows(r.data.data.payouts))
      .catch((e) => { setRows([]); setNotice({ tone: 'bad', text: errText(e) }); });
  }, [status]);
  useEffect(() => { load(); }, [load]);

  const act = async (p, action) => {
    const v = (inputs[p.id] || '').trim();
    try {
      const r = await api.post(`/companies/admin/seller-payouts/${p.id}/decide`, { action, reference: action === 'PAID' ? v : undefined, reason: ['FAILED', 'HOLD'].includes(action) ? v : undefined });
      setNotice({ tone: 'good', text: r.data.message });
      setInputs({ ...inputs, [p.id]: '' });
      load();
    } catch (e) {
      setNotice({ tone: 'bad', text: errText(e) });
    }
  };
  const reveal = async (p) => {
    try {
      const r = await api.post(`/companies/admin/seller-payouts/${p.id}/account`);
      setAccounts({ ...accounts, [p.id]: r.data.data.account });
    } catch (e) {
      setNotice({ tone: 'bad', text: errText(e) });
    }
  };

  return (
    <>
      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}
      <DashCard
        title="Resale seller payouts"
        sub="One per resold ticket: the price the buyer paid minus TicketLedger's resale fee. Due 3 days after the sale; held until the seller adds payout details."
        icon={Users}
        aside={(
          <div className="flex items-center gap-2">
            <Segmented label="Status" options={[{ value: 'PROCESSING', label: 'Ready to pay' }, { value: 'SCHEDULED', label: 'Scheduled' }, { value: 'ON_HOLD', label: 'On hold' }, { value: 'FAILED', label: 'Failed' }, { value: 'PAID', label: 'Paid' }, { value: '', label: 'All' }]} value={status} onChange={setStatus} />
            <button type="button" className="tl-st-icon-btn" onClick={load} aria-label="Refresh"><RefreshCw className="w-4 h-4" /></button>
          </div>
        )}
      >
        {!rows ? <DashState icon={RefreshCw} title="Loading…" /> : !rows.length ? <DashState icon={Users} title="Nothing here" /> : (
          <div className="tl-dash-table-wrap">
            <table className="tl-dash-table">
              <thead><tr><th>Seller · event</th><th>Sale</th><th>Pay</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                {rows.map((p) => {
                  const acct = accounts[p.id];
                  return (
                    <tr key={p.id}>
                      <td><strong>{p.seller?.name || 'Seller'}</strong><div className="text-xs text-slate-500">{p.seller?.email} · {p.event?.name} · due {when(p.scheduledFor)}</div></td>
                      <td className="text-xs">Sold for {rs(p.salePrice)}<br />{p.fee > 0 ? `− ${p.feePercent}% fee ${rs(p.fee)}` : 'no fee'}</td>
                      <td>
                        <strong>{rs(p.netAmount)}</strong>
                        <div className="text-xs text-slate-500">{p.destination || 'No payout details yet'}</div>
                        {acct ? (
                          <div className="text-xs" style={{ marginTop: 4 }}>
                            {METHOD[acct.payoutMethod]} · {acct.accountTitle}{acct.bankName ? ` · ${acct.bankName}` : ''}<br />
                            <code>{acct.iban || acct.walletNumber}</code>
                          </div>
                        ) : p.destination && p.status !== 'PAID' && (
                          <button type="button" className="tl-st-btn tl-st-btn--sm" style={{ marginTop: 4 }} onClick={() => reveal(p)}><Eye className="w-3.5 h-3.5 inline" /> Show account</button>
                        )}
                      </td>
                      <td><Status value={TONE[p.status]} label={p.status.replace('_', ' ').toLowerCase()} />{p.reference && <div className="text-xs">Ref {p.reference}</div>}{(p.holdReason || p.failureReason) && <div className="text-xs text-rose-700">{p.holdReason || p.failureReason}</div>}</td>
                      <td>
                        {p.status !== 'PAID' && p.status !== 'CANCELLED' && (
                          <div className="grid gap-2" style={{ minWidth: 220 }}>
                            {p.status !== 'ON_HOLD' && <input className="tl-dash-input" placeholder={['PROCESSING', 'SCHEDULED', 'FAILED'].includes(p.status) ? 'Transfer reference, or reason' : 'Reason'} value={inputs[p.id] || ''} onChange={(e) => setInputs({ ...inputs, [p.id]: e.target.value })} aria-label="Reference or reason" />}
                            <div className="flex flex-wrap gap-2">
                              {['PROCESSING', 'SCHEDULED', 'FAILED'].includes(p.status) && <button type="button" className="tl-st-btn tl-st-btn--green tl-st-btn--sm" onClick={() => act(p, 'PAID')}><Check className="w-3.5 h-3.5 inline" /> Mark paid</button>}
                              {p.status === 'PROCESSING' && <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => act(p, 'FAILED')}><X className="w-3.5 h-3.5 inline" /> Failed</button>}
                              {p.status === 'FAILED' && <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => act(p, 'RETRY')}><RotateCcw className="w-3.5 h-3.5 inline" /> Try again</button>}
                              {['SCHEDULED', 'PROCESSING', 'FAILED'].includes(p.status) && <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => act(p, 'HOLD')}><PauseCircle className="w-3.5 h-3.5 inline" /> Hold</button>}
                              {p.status === 'ON_HOLD' && p.holdReason !== 'Add your payout details to receive this money.' && <button type="button" className="tl-st-btn tl-st-btn--sm" onClick={() => act(p, 'RELEASE')}><PlayCircle className="w-3.5 h-3.5 inline" /> Release</button>}
                              {p.status === 'ON_HOLD' && p.holdReason === 'Add your payout details to receive this money.' && <span className="text-xs text-slate-500">Waiting for the seller’s payout details</span>}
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
    </>
  );
}
