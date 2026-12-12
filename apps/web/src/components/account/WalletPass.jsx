import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle, Calendar, CheckCircle2, ChevronDown, Clock, Download, FileText, History, Info, Lock, MapPin, MoreHorizontal,
  ReceiptText, RefreshCw, Send, ShieldCheck, Tag, Ticket, Code2, Sun,
} from 'lucide-react';
import { categoryName } from '../home/homeData';
import { formatEventDate, formatEventTime } from '../../utils/eventTime';
import { getEventVisual } from '../../utils/eventMedia';
import { inHistory, refundNote, stageOf } from './bookings';
import LiveQr from './LiveQr';

// Why a ticket can't be given away for free (freeMove.code from the server's freeMoveRules.js)
const FREE_MOVE_LABEL = { FREE_MOVE_USED: 'Gift used', RESALE_TICKET: 'Resale ticket: no gifts', FREE_MOVES_CLOSED: 'Transfers closed' };

// The pass's status colours (passes.css) by states.stage.status
const STATUS_CLASS = { VALID: 'active', POSTPONED: 'pending', CHECKED_IN: 'scanned', ATTENDED: 'scanned', EXPIRED: 'expired', REFUND_PENDING: 'pending', REFUND_DELAYED: 'expired', REFUNDED: 'scanned', CANCELLED: 'cancelled', MOVED: 'transferred' };

const PAST_NOTE = {
  ATTENDED: 'This event is over. We hope you enjoyed it.',
  EXPIRED: 'The event is over and this ticket was not used.',
  CANCELLED: 'This ticket is no longer valid.',
  MOVED: 'This ticket belongs to someone else now.',
};

/** Seat line for the pass: general admission has no row or seat number. */
export const seatParts = (seat) => {
  if (!seat) return { row: '—', seat: '—' };
  if (seat.kind === 'GA_SLOT') return { row: 'GA', seat: seat.seatNumber ?? '—', general: true };
  return { row: seat.row ?? '—', seat: seat.seatNumber ?? '—' };
};

/** Small "More" menu (resale, history, gate check, signed data). Closes on outside click and Escape. */
function MoreMenu({ items, className = '', compact = false, trigger = null, triggerClass = 'tl-pass-btn tl-pass-btn--ghost', disabled = false }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const down = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const key = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <div ref={ref} className={`tl-pass-more ${className}`}>
      <button
        type="button"
        className={triggerClass}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={compact ? 'More options' : undefined}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        {trigger || <><MoreHorizontal className="w-5 h-5" aria-hidden="true" />{!compact && ' More'}</>}
      </button>
      {open && (
        <div className="tl-pass-menu" role="menu">
          {items.filter(Boolean).map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              {it.icon} {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Wallet gate pass: event details on the left, the signed QR stub on the right (stacked on phones),
 * separated by a perforated tear line. Actions: download, transfer and a "More" menu.
 */
export default function WalletPass({
  ticket: t, downloading, verifying, verifyResult, payloadOpen,
  onDownload, onTransfer, onResale, onHistory, onVerify, onTogglePayload, onDetails,
  strict = false, onQrRunningLow,
}) {
  const ev = t.event || {};
  // Valid for entry = unused AND the event has not ended (server: states.entry); moving it needs the event not started
  const expired = t.states?.entry?.status === 'EXPIRED' || (t.status === 'ACTIVE' && t.states?.entry?.status === 'CANCELLED');
  // A ticket is only a pass once its order is paid: until then no QR, no download, no transfer
  const unpaid = Boolean(t.order) && !['SUCCESSFUL', 'PARTIALLY_REFUNDED'].includes(t.order.status);
  const isActive = t.status === 'ACTIVE' && !expired && !unpaid;
  const canMove = isActive && (t.states?.actions ? t.states.actions.canTransfer : true);
  const moveBlocked = t.states?.actions?.reason;
  // Free transfer / gift: once per ticket, closed 24 h before the event, never after a resale (resale stays open)
  const freeBlocked = canMove && t.freeMove && !t.freeMove.allowed ? t.freeMove : null;
  const isScanned = t.status === 'SCANNED';
  const stage = stageOf(t);
  const past = inHistory(t);
  // Checked in, and the organizer lets people leave and come back: the same QR is scanned again
  const canReenter = stage.status === 'CHECKED_IN' && ev.reentryPolicy && ev.reentryPolicy !== 'NONE';
  const isInvalid = t.status === 'RESOLD' || t.status === 'TRANSFERRED';
  const time = formatEventTime(ev.time);
  const seat = seatParts(t.seat);
  const photo = getEventVisual(ev).imageUrl;
  const moreItems = [
    onDetails && { label: 'Ticket details', icon: <ReceiptText className="w-4 h-4" aria-hidden="true" />, onClick: onDetails },
    canMove && { label: 'List for resale (≤110%)', icon: <Tag className="w-4 h-4" aria-hidden="true" />, onClick: onResale },
    { label: 'Ownership history', icon: <History className="w-4 h-4" aria-hidden="true" />, onClick: onHistory },
    !past && { label: verifying ? 'Checking…' : 'Check at gate', icon: <ShieldCheck className="w-4 h-4" aria-hidden="true" />, onClick: onVerify, disabled: verifying },
    !past && { label: payloadOpen ? 'Hide signed pass' : 'Show signed pass', icon: <Code2 className="w-4 h-4" aria-hidden="true" />, onClick: onTogglePayload },
  ];

  return (
    <article className={`tl-pass${isActive || canReenter ? '' : ' is-muted'}`} data-reveal aria-label={`Ticket for ${ev.name}`}>
      {/* The event's own photo behind the pass, as on the event page and the PDF tickets */}
      {photo && <div className="tl-pass-photo" style={{ backgroundImage: `url("${photo}")` }} aria-hidden="true" />}
      <div className="tl-pass-main">
        <div className="tl-pass-top">
          <p className="tl-pass-kicker">{[categoryName(ev.type, ev.categoryLabel), ev.city].filter(Boolean).join(' • ')}</p>
          <span className={`tl-pass-status is-${unpaid && !past ? 'pending' : STATUS_CLASS[stage.status]}`}>{unpaid && !past ? 'Payment pending' : stage.label}</span>
        </div>
        <h3 className="tl-pass-title">{ev.name}</h3>

        <div className="tl-pass-place">
          <MapPin className="w-5 h-5" aria-hidden="true" />
          <div>
            <p className="tl-pass-venue">{ev.venue}</p>
            <p className="tl-pass-city">{ev.city}</p>
          </div>
        </div>
        <p className="tl-pass-when">
          <span><Calendar className="w-5 h-5" aria-hidden="true" /> {ev.date ? formatEventDate(ev.date) : 'Date to be announced'}</span>
          {time && <><span className="tl-pass-sep" aria-hidden="true" /><span><Clock className="w-5 h-5" aria-hidden="true" /> {time}</span></>}
        </p>

        <dl className="tl-pass-facts">
          <div><dt>Enclosure</dt><dd>{t.seat?.tierName || '—'}</dd></div>
          <div><dt>Section</dt><dd>{t.seat?.section || '—'}</dd></div>
          <div>
            <dt>{seat.general ? 'Entry / No.' : 'Row / Seat'}</dt>
            <dd className="tl-pass-seat">{seat.general ? `General / ${seat.seat}` : `${seat.row} / ${seat.seat}`}</dd>
          </div>
        </dl>

        {verifyResult && (
          <p className={`tl-pass-verify${verifyResult.valid ? ' is-ok' : ' is-bad'}`} role="status">
            {verifyResult.valid ? <CheckCircle2 className="w-4 h-4" aria-hidden="true" /> : <AlertTriangle className="w-4 h-4" aria-hidden="true" />}
            {verifyResult.message}{!verifyResult.valid && verifyResult.reason ? ` (${verifyResult.reason})` : ''}
          </p>
        )}

        {payloadOpen && !past && (
          <pre className="tl-pass-payload">{t.qr?.code || ''}</pre>
        )}

      </div>

      <div className="tl-pass-stub">
        {past ? (
          <div className="tl-pass-over">
            {['ATTENDED', 'REFUNDED'].includes(stage.status) ? <CheckCircle2 aria-hidden="true" /> : <History aria-hidden="true" />}
            <strong>{stage.label}</strong>
            <span>{refundNote(t) || PAST_NOTE[stage.status]}</span>
            {stage.status === 'ATTENDED' && t.checkedInAt && <span>Checked in {new Date(t.checkedInAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })}{t.gate ? `, ${t.gate}` : ''}</span>}
          </div>
        ) : (<>
        <div className={`tl-pass-qr${t.qr?.live && !unpaid ? ' is-live' : ''}`}>
          {t.qr && !unpaid && <LiveQr qr={t.qr} alt={`Entry QR code for ${ev.name}`} onRunningLow={onQrRunningLow} />}
          {unpaid && (
            <div className="tl-pass-qr-cover is-locked">
              <Lock className="w-8 h-8" aria-hidden="true" />
              <strong>QR after payment</strong>
              <span>Your entry QR appears here once the payment is confirmed.</span>
            </div>
          )}
          {((isScanned && !canReenter) || isInvalid) && (
            <div className="tl-pass-qr-cover">
              {isScanned ? <CheckCircle2 className="w-8 h-8" aria-hidden="true" /> : <AlertTriangle className="w-8 h-8" aria-hidden="true" />}
              <strong>{isScanned ? 'Used' : 'QR no longer valid'}</strong>
              <span>
                {isScanned
                  ? t.checkedInAt
                    ? `Used at ${new Date(t.checkedInAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${t.gate ? `, ${t.gate}` : ''}`
                    : 'This pass was used at the gate.'
                  : 'This ticket was resold or transferred.'}
              </span>
            </div>
          )}
        </div>
        {t.qr?.manualCode && !unpaid && (
          <p className="tl-pass-code" aria-label={`Manual entry code ${t.qr.manualCode}`}>{t.qr.manualCode}</p>
        )}
        <p className="tl-pass-scan">{unpaid ? 'Not valid until paid' : stage.status === 'POSTPONED' ? 'Postponed: new date to come' : isActive ? (strict ? 'Scan at entry · bring your CNIC (printouts are ID-checked)' : 'Scan at entry') : canReenter ? 'Checked in: keep this QR to come back in' : isScanned ? 'Checked in' : expired ? t.states.entry.label : 'Not valid for entry'}</p>
        <div className="tl-pass-badges">
          <p className="tl-pass-refresh">
            <Sun className="w-4 h-4" aria-hidden="true" /> Turn screen brightness up
          </p>
          <span className="tl-pass-dot" aria-hidden="true" />
          <p className="tl-pass-verified"><ShieldCheck className="w-6 h-6" aria-hidden="true" /> Verified ticket</p>
        </div>
        </>)}
      </div>

      {past ? (
        <div className="tl-pass-actions is-past">
          {onDetails && <button type="button" className="tl-pass-btn tl-pass-btn--outline" onClick={onDetails}><ReceiptText className="w-5 h-5" aria-hidden="true" /> Ticket details</button>}
          <button type="button" className="tl-pass-btn tl-pass-btn--outline" onClick={onHistory}><History className="w-5 h-5" aria-hidden="true" /> Ownership history</button>
        </div>
      ) : (
      <div className="tl-pass-actions">
        {/* Two PDF formats: the full A4 pass, or the standard 3.5 × 2 in ticket. With strict entry a printout carries
            the name and CNIC digits and is only let in after staff check the ID */}
        <MoreMenu
          className="tl-pass-download"
          triggerClass="tl-pass-btn tl-pass-btn--primary"
          disabled={downloading || unpaid}
          trigger={(
            <>
              {downloading ? <RefreshCw className="w-5 h-5 animate-spin" aria-hidden="true" /> : <Download className="w-5 h-5" aria-hidden="true" />}
              {downloading ? 'Preparing…' : unpaid ? 'After payment' : 'Download ticket'}
              {!downloading && !unpaid && <ChevronDown className="w-4 h-4" aria-hidden="true" />}
            </>
          )}
          items={[
            { label: 'Full pass (A4 page)', icon: <FileText className="w-4 h-4" aria-hidden="true" />, onClick: () => onDownload('a4') },
            { label: 'Standard ticket (3.5 × 2 in)', icon: <Ticket className="w-4 h-4" aria-hidden="true" />, onClick: () => onDownload('standard') },
          ]}
        />
        {freeBlocked ? (
          <span className="tl-pass-locked" title={freeBlocked.message}><Lock className="w-4 h-4" aria-hidden="true" /> {FREE_MOVE_LABEL[freeBlocked.code] || 'Can’t transfer'}</span>
        ) : canMove ? (
          <button type="button" className="tl-pass-btn tl-pass-btn--outline" onClick={onTransfer}>
            <Send className="w-5 h-5" aria-hidden="true" /> Transfer<span className="tl-pass-phone-only">&nbsp;ticket</span>
          </button>
        ) : (
          <span className="tl-pass-locked" title={moveBlocked || undefined}><Lock className="w-4 h-4" aria-hidden="true" /> {stage.status === 'POSTPONED' ? 'Event postponed' : expired ? 'Event ended' : isActive && moveBlocked ? 'Event started' : `Can’t transfer (${t.status?.toLowerCase()})`}</span>
        )}
        <MoreMenu items={moreItems} className="tl-pass-more--bar" />
        <p className="tl-pass-note tl-pass-phone-only"><Info className="w-4 h-4" aria-hidden="true" /> Keep this screen open at the gate</p>
      </div>
      )}

      {/* Phones: the extra actions sit in a ··· button in the card's top-right corner */}
      {!past && <MoreMenu items={moreItems} className="tl-pass-more--corner" compact />}
    </article>
  );
}
