import React, { useCallback, useEffect, useState } from 'react';
import { Banknote, CheckCircle2, FileText, Landmark, XCircle } from 'lucide-react';
import api from '../utils/api';
import { DashCard, Notice } from './dash/DashShell';
import { useDialog } from './ui/DialogProvider';
import './finance/finance.css';

/*
 * Super Admin: organizations' payout details waiting for a check (new or changed). There is no "Verify" button:
 * check the account title (matched against the company and its owner) and the bank letter, then send a test
 * deposit. The amount and code are shown once; the organization types them back to verify the account
 * (services/payoutVerification.js). Reject with a note the owners see.
 */

const METHOD = { BANK_TRANSFER: 'Bank transfer', JAZZCASH: 'JazzCash', EASYPAISA: 'EasyPaisa' };
const NAME = { COMPANY: ['is-ok', 'Matches the company'], OWNER: ['is-ok', 'Matches the owner'], MISMATCH: ['is-bad', 'Does not match the company or owner'] };

export default function PayoutReviews() {
  const dialog = useDialog();
  const [reviews, setReviews] = useState([]);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(null);
  const [notes, setNotes] = useState({}); // rejection reason per organization
  const [sent, setSent] = useState({}); // the deposit to make, per organization (shown once)
  const [testDeposit, setTestDeposit] = useState(false); // Admin → Settings: verify with a test deposit, or by the admin

  const load = useCallback(() => api.get('/companies/admin/finance/pending').then((r) => { setReviews(r.data.data.reviews); setTestDeposit(Boolean(r.data.data.testDeposit)); }).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);

  const reject = async (r) => {
    const note = (notes[r.company.id] || '').trim();
    if (!note) return setNotice({ tone: 'bad', text: 'Write what the owners should fix, then press Reject.' });
    setBusy(r.company.id);
    try {
      const res = await api.post(`/companies/admin/${r.company.id}/finance/review`, { status: 'REJECTED', note });
      setNotice({ tone: 'good', text: res.data.message });
      await load();
    } catch (err) {
      setNotice({ tone: 'bad', text: err.response?.data?.message || 'Could not save the review.' });
    } finally {
      setBusy(null);
    }
  };

  const verify = async (r) => {
    const warn = r.nameCheck === 'MISMATCH' ? ' The account title does not match the company or its owner.' : '';
    if (!(await dialog.confirm({ title: `Verify ${r.company.companyName}'s payout details?`, message: `Check the bank letter shows the account title "${r.accountTitle}" and the number ${r.iban || r.walletNumber}.${warn}`, confirmLabel: 'Verify', tone: r.nameCheck === 'MISMATCH' ? 'warning' : 'success' }))) return;
    setBusy(r.company.id);
    try {
      const res = await api.post(`/companies/admin/${r.company.id}/finance/review`, { status: 'VERIFIED' });
      setNotice({ tone: 'good', text: res.data.message });
      await load();
    } catch (err) {
      setNotice({ tone: 'bad', text: err.response?.data?.message || 'Could not verify.' });
    } finally {
      setBusy(null);
    }
  };

  const deposit = async (r) => {
    const warn = r.nameCheck === 'MISMATCH' ? ' The account title does not match the company or its owner.' : '';
    if (!(await dialog.confirm({
      title: r.depositSentAt ? `Send a new test deposit to ${r.company.companyName}?` : `Send a test deposit to ${r.company.companyName}?`,
      message: `You'll get a random amount (PKR 2–49) and a 6-character code. Send exactly that amount to the account with the code as the transfer description.${r.depositSentAt ? ' The earlier deposit stops working.' : ''}${warn}`,
      confirmLabel: 'Get amount and code',
      tone: r.nameCheck === 'MISMATCH' ? 'warning' : 'success',
    }))) return;
    setBusy(r.company.id);
    try {
      const res = await api.post(`/companies/admin/${r.company.id}/finance/test-deposit`);
      setSent({ ...sent, [r.company.id]: res.data.data.deposit });
      setNotice({ tone: 'good', text: res.data.message });
      await load();
    } catch (err) {
      setNotice({ tone: 'bad', text: err.response?.data?.message || 'Could not start the test deposit.' });
    } finally {
      setBusy(null);
    }
  };

  if (!reviews.length && !notice) return null;
  return (
    <div className="my-6">
      <DashCard title="Payout details to check" sub={testDeposit ? 'New or changed payout accounts. Check the name and bank letter, then send a test deposit: the organization verifies the account by typing it back. Payouts are held until then.' : 'New or changed payout accounts. Open the bank letter, check it shows the same account title and number, then Verify. Payouts are held until then.'} icon={Landmark}>
        {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}
        {!reviews.length ? <p className="text-sm">Nothing waiting.</p> : (
          <div className="tl-dash-table-wrap">
            <table className="tl-dash-table">
              <thead><tr><th>Organization</th><th>Account</th><th>Proof</th>{testDeposit && <th>Test deposit</th>}<th /></tr></thead>
              <tbody>
                {reviews.map((r) => {
                  const nc = NAME[r.nameCheck] || NAME.MISMATCH;
                  const d = sent[r.company.id];
                  return (
                    <tr key={r.company.id}>
                      <td><strong>{r.company.companyName}</strong><div className="text-xs text-slate-500">{r.company.city}{r.company.ownerName ? ` · owner ${r.company.ownerName}` : ''}</div><div className="text-xs">Changed {new Date(r.updatedAt).toLocaleString()}</div></td>
                      <td className="text-xs">
                        <div>{METHOD[r.payoutMethod]}</div>
                        <div><b>{r.accountTitle}</b></div>
                        <span className={`tl-name-check ${nc[0]}`}>{nc[1]}</span>
                        {r.bankName && <div>{r.bankName}</div>}
                        <div className="font-mono">{r.iban || r.walletNumber}</div>
                        <div>{r.taxNtn ? `NTN ${r.taxNtn}` : 'No NTN'}{r.taxFiler ? ' · filer' : ''}</div>
                      </td>
                      <td className="text-xs">
                        {r.bankLetters?.length ? r.bankLetters.map((l) => <div key={l.id}><a href={l.url} target="_blank" rel="noreferrer"><FileText className="w-3.5 h-3.5 inline" /> {l.title}</a></div>) : <span className="text-rose-700">No bank letter uploaded</span>}
                      </td>
                      {testDeposit && <td className="text-xs">
                        {d ? (
                          <div className="tl-deposit-box">
                            <span>Send exactly</span>
                            <b>PKR {d.amount}</b>
                            <span>with the description</span>
                            <b className="font-mono">{d.code}</b>
                            <span>to {d.accountTitle} · {d.bankName || METHOD[d.payoutMethod]}</span>
                            <span className="font-mono">{d.iban || d.walletNumber}</span>
                            <span>Shown once: write it down before leaving this page.</span>
                          </div>
                        ) : r.depositSentAt ? `Sent ${new Date(r.depositSentAt).toLocaleString()} · ${Math.max(0, 3 - (r.depositAttempts || 0))} tries left for them` : 'Not sent yet'}
                      </td>}
                      <td>
                        <div className="grid gap-2" style={{ minWidth: 200 }}>
                          {testDeposit
                            ? <button type="button" className="tl-st-btn tl-st-btn--green tl-st-btn--sm" disabled={busy === r.company.id || !r.hasBankLetter} title={r.hasBankLetter ? undefined : 'Waiting for the organization to upload a bank letter'} onClick={() => deposit(r)}><Banknote className="w-3.5 h-3.5 inline" /> {r.depositSentAt ? 'Send a new test deposit' : 'Send test deposit'}</button>
                            : <button type="button" className="tl-st-btn tl-st-btn--green tl-st-btn--sm" disabled={busy === r.company.id || !r.hasBankLetter} title={r.hasBankLetter ? undefined : 'Waiting for the organization to upload a bank letter'} onClick={() => verify(r)}><CheckCircle2 className="w-3.5 h-3.5 inline" /> Verify</button>}
                          {!r.hasBankLetter && <span className="text-xs text-rose-700">Needs a bank letter for this account first</span>}
                          <input className="tl-dash-input" placeholder="Reason (to reject)" maxLength={500} value={notes[r.company.id] || ''} onChange={(e) => setNotes({ ...notes, [r.company.id]: e.target.value })} aria-label={`Rejection reason for ${r.company.companyName}`} />
                          <button type="button" className="tl-st-btn tl-st-btn--sm" disabled={busy === r.company.id} onClick={() => reject(r)}><XCircle className="w-3.5 h-3.5 inline" /> Reject</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </DashCard>
    </div>
  );
}
