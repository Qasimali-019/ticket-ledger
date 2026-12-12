import React from 'react';
import { createPortal } from 'react-dom';
import './boxoffice.css';

export const pkr = (n) => `PKR ${Number(n || 0).toLocaleString()}`;
export const whenText = (e) => {
  if (!e) return '';
  const d = new Date(e.startsAt || e.date);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};
export const seatText = (s) => (s ? [s.section && `Section ${s.section}`, s.row && `Row ${s.row}`, s.seatNumber && `Seat ${s.seatNumber}`].filter(Boolean).join(' · ') : '');

/**
 * One printed box-office ticket: the gate half (QR + manual code) and the claim half (claim QR + code). Used on screen
 * as a preview and, inside <PrintSheet>, as the page that is printed.
 */
export function PaperTicket({ t, buyerName, buyerIdLast4 }) {
  return (
    <article className="tl-bo-paper">
      <div className="tl-bo-paper-gate">
        <div className="tl-bo-paper-info">
          <p className="tl-bo-paper-brand">Ticket<b>Ledger</b> · <span>Paid in cash</span></p>
          <h3>{t.event?.name}</h3>
          <p>{whenText(t.event)}</p>
          <p>{[t.event?.venue, t.event?.city].filter(Boolean).join(', ')}</p>
          <p className="tl-bo-paper-seat"><b>{t.seat?.tierName}</b> · {seatText(t.seat)}</p>
          <p className="tl-bo-paper-small">{pkr(t.price)} · sold at {t.soldAt}</p>
          {/* Strict entry: the gate admits this paper only after staff check the CNIC against these details */}
          {buyerName && <p className="tl-bo-paper-holder"><b>{buyerName}</b>{buyerIdLast4 ? ` · CNIC ••••${buyerIdLast4}` : ''} · ID checked at the gate</p>}
        </div>
        <div className="tl-bo-paper-qr">
          <img src={t.gateQr} alt="Gate QR code" />
          <code>{t.manualCode}</code>
          <span>Show at the gate</span>
        </div>
      </div>
      {t.claimCode && (
        <div className="tl-bo-paper-claim">
          <img src={t.claimQr} alt="Claim QR code" />
          <div>
            <p><b>Keep it safe: claim it into your own account</b></p>
            <p>Scan this code, or open <b>{(t.claimUrl || '').replace(/^https?:\/\//, '').replace(/\/claim\/.*/, '/claim')}</b> and type:</p>
            <code className="tl-bo-paper-code">{t.claimCode}</code>
            <p className="tl-bo-paper-small">After you claim, use the QR in your TicketLedger wallet. This paper QR stops working then.</p>
          </div>
        </div>
      )}
    </article>
  );
}

/** Renders the tickets into a print-only sheet at the end of <body>; call window.print() while it is mounted. */
export function PrintSheet({ tickets, buyerName, buyerIdLast4 }) {
  if (!tickets?.length) return null;
  return createPortal(
    <div className="tl-bo-print" aria-hidden="true">
      {tickets.map((t) => <PaperTicket key={t.ticketId} t={t} buyerName={buyerName} buyerIdLast4={buyerIdLast4} />)}
    </div>,
    document.body,
  );
}
