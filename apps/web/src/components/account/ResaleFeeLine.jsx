import React, { useEffect, useState } from 'react';
import api from '../../utils/api';

/**
 * Under a resale price field: what the seller receives if the ticket sells at `price`, after TicketLedger's resale
 * fee (GET /resale/fee; the server fixes the same fee on the listing). Renders nothing until the fee is known.
 */
let cached = null;
export default function ResaleFeeLine({ price, rows = false }) {
  const [feePercent, setFeePercent] = useState(cached);
  useEffect(() => {
    if (cached != null) return undefined;
    let live = true;
    api.get('/resale/fee').then((r) => { cached = Number(r.data.data.feePercent); if (live) setFeePercent(cached); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const p = Number(price);
  if (feePercent == null || !(p > 0)) return null;
  const fee = Math.round(p * feePercent) / 100;
  const net = Math.round((p - fee) * 100) / 100;
  // `rows`: label / value rows for the wallet pop-ups (WalletDialog's look)
  if (rows) {
    return (
      <dl className="tl-wd-rows" aria-live="polite">
        <div className="tl-wd-row"><dt>Buyer pays</dt><dd>Rs. {p.toLocaleString()}</dd></div>
        {feePercent > 0 && <div className="tl-wd-row"><dt>TicketLedger fee ({feePercent}%)</dt><dd>− Rs. {fee.toLocaleString()}</dd></div>}
        <div className="tl-wd-row"><dt>You receive</dt><dd className="is-green">Rs. {net.toLocaleString()}</dd></div>
        <div className="tl-wd-row"><dt>Paid out</dt><dd>About 3 days after the sale, to your bank or wallet (Profile → Payments &amp; refunds)</dd></div>
      </dl>
    );
  }
  return (
    <div className="mt-2 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs space-y-1" aria-live="polite">
      <div className="flex justify-between"><span>Buyer pays</span><span className="font-mono">Rs. {p.toLocaleString()}</span></div>
      {feePercent > 0 && <div className="flex justify-between"><span>TicketLedger resale fee ({feePercent}%)</span><span className="font-mono">− Rs. {fee.toLocaleString()}</span></div>}
      <div className="flex justify-between font-bold border-t border-emerald-200 pt-1"><span>You receive</span><span className="font-mono">Rs. {net.toLocaleString()}</span></div>
      <p className="text-[10px] text-emerald-800">Sent to your bank or wallet about 3 days after the sale (Profile → Payments &amp; refunds).</p>
    </div>
  );
}
