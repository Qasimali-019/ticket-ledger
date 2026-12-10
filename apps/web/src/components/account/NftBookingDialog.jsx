import React, { useState } from 'react';
import { Check, Copy, ReceiptText, Tag, X } from 'lucide-react';
import WalletDialog, { WdRows, WdSection } from './WalletDialog';
import { seatParts } from './WalletPass';
import { eventWhen, eventWhere } from './BookingCard';
import { inHistory, refundNote, stageOf } from './bookings';

const pkr = (n) => `PKR ${Number(n || 0).toLocaleString('en-PK')}`;

function TicketRow({ ticket: t, busy, onList, onCancelListing, onRelist, onReceipt }) {
  const [copied, setCopied] = useState(false);
  const seat = seatParts(t.seat);
  const chain = t.blockchain || {};
  const past = inHistory(t);
  const listing = past ? null : t.activeResaleListing;
  // The server decides (states.actions): only a valid ticket of an event that has not started can be listed
  const blocked = t.states?.actions && !t.states.actions.canResell ? t.states.actions.reason : null;
  const copy = () => {
    navigator.clipboard?.writeText(chain.txHash);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  return (
    <li className="tl-nbd-ticket">
      <div className="tl-nbd-head">
        <strong>{t.seat?.tierName || 'Ticket'} · {seat.general ? `General admission No. ${seat.seat}` : `Row ${seat.row}, Seat ${seat.seat}`}</strong>
        {/* Entry and NFT are separate facts: a valid ticket's NFT may still be pending */}
        <span className={['VERIFIED', 'SIMULATED'].includes(chain.mintStatus) ? 'is-ok' : undefined}>
          {chain.mintStatus === 'VERIFIED' && chain.tokenId != null ? `TLT #${chain.tokenId} · verified` : chain.mintStatus === 'SIMULATED' ? `Demo NFT #${chain.tokenId}` : chain.mintLabel}
        </span>
      </div>
      <p>{past || stageOf(t).status === 'POSTPONED' ? stageOf(t).label : t.states?.entry?.label} · Paid {pkr(t.price)}{!past && ` · Resale limit ${pkr(t.resalePriceCap)} (110%)`}</p>
      {past && refundNote(t) && <p>{refundNote(t)}</p>}
      {listing && <p className="is-listed">{listing.status === 'PAUSED' ? 'Listing paused: the event moved' : `Listed at ${pkr(listing.resalePrice)}`}</p>}
      {!past && !listing && blocked && blocked !== t.states?.entry?.label && <p>{blocked}</p>}
      <div className="tl-nbd-actions">
        {!past && !listing && !blocked && t.status === 'ACTIVE' && (
          <button type="button" className="is-primary" onClick={() => onList(t)}><Tag aria-hidden="true" /> List for resale</button>
        )}
        {listing?.status === 'PAUSED' && (
          <button type="button" className="is-primary" disabled={busy} onClick={() => onRelist(listing.id)}><Tag aria-hidden="true" /> Relist</button>
        )}
        {listing && (
          <button type="button" disabled={busy} onClick={() => onCancelListing(listing.id)}><X aria-hidden="true" /> {busy ? 'Working…' : 'Cancel listing'}</button>
        )}
        <button type="button" onClick={() => onReceipt(t)}><ReceiptText aria-hidden="true" /> On-chain receipt</button>
        {chain.txHash && (
          <button type="button" onClick={copy}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />} {copied ? 'Copied' : 'Copy transaction'}</button>
        )}
      </div>
    </li>
  );
}

/** A booking's tickets, each with its seat, NFT status and actions (resale listing, on-chain receipt). */
export default function NftBookingDialog({ booking: b, busyListing, onClose, ...actions }) {
  return (
    <WalletDialog
      wide
      kicker={b.status.label}
      title={b.event.name}
      onClose={onClose}
      footer={<button type="button" className="tl-wd-btn is-cancel" onClick={onClose}>Close</button>}
    >
      <WdSection title="Booking">
        <WdRows rows={[
          { label: 'When', value: eventWhen(b.event) },
          { label: 'Where', value: eventWhere(b.event) },
          { label: 'Order ID', value: b.order ? b.reference : 'Sent to you by another customer' },
        ]} />
      </WdSection>
      <WdSection title={`Tickets (${b.tickets.length})`}>
        <ul className="tl-nbd-list">
          {b.tickets.map((t) => (
            <TicketRow key={t.id} ticket={t} busy={Boolean(busyListing) && busyListing === t.activeResaleListing?.id} {...actions} />
          ))}
        </ul>
      </WdSection>
    </WalletDialog>
  );
}
