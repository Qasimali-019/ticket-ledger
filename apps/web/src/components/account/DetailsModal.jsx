import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Copy, X } from 'lucide-react';
import './details-modal.css';

/**
 * Details pop-up for a ticket, payment or refund: what, when, where and the references to quote.
 * `sections`: [{ title, icon, rows: [{ label, value, copy?: string, mono?: boolean }] }]; empty values are skipped.
 * `image`: optional event photo for the header (the same image as the wallet card and the ticket PDF).
 * Closes on Escape, on the backdrop and with the close button; focus moves into the dialog and back on close.
 */
function CopyValue({ value, mono }) {
  const [done, setDone] = useState(false);
  const copy = () => navigator.clipboard?.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1400); }).catch(() => {});
  return (
    <button type="button" className={`tl-dm-copy${mono ? ' is-mono' : ''}`} onClick={copy} title="Copy">
      <span>{value}</span>
      {done ? <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
      <span className="sr-only" aria-live="polite">{done ? 'Copied' : ''}</span>
    </button>
  );
}

export default function DetailsModal({ open, onClose, kicker, title, subtitle, image, badge, sections = [], footer = null }) {
  const closeRef = useRef(null);
  const backTo = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    backTo.current = document.activeElement;
    closeRef.current?.focus();
    const key = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', key);
      document.body.style.overflow = overflow;
      backTo.current?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;

  const shown = sections
    .map((s) => ({ ...s, rows: (s.rows || []).filter((r) => r && r.value !== undefined && r.value !== null && r.value !== '') }))
    .filter((s) => s.rows.length);

  // Landscape: the last section (references) gets its own column, the others stack in the first
  const main = shown.length > 2 ? shown.slice(0, -1) : shown;
  const side = shown.length > 2 ? shown.slice(-1) : [];
  const renderSection = (s) => (
    <section key={s.title} className="tl-dm-section" aria-label={s.title}>
      <h3>{s.icon}{s.title}</h3>
      <dl>
        {s.rows.map((r) => (
          <div key={r.label} className="tl-dm-row">
            <dt>{r.label}</dt>
            <dd>{r.copy ? <CopyValue value={r.copy} mono={r.mono} /> : <span className={r.mono ? 'is-mono' : undefined}>{r.value}</span>}</dd>
          </div>
        ))}
      </dl>
    </section>
  );

  return createPortal(
    <div className="tl-dm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="tl-dm" role="dialog" aria-modal="true" aria-labelledby="tl-dm-title">
        <button ref={closeRef} type="button" className="tl-dm-close" onClick={onClose} aria-label="Close"><X className="w-5 h-5" aria-hidden="true" /></button>
        <header className="tl-dm-head" style={image ? { '--dm-img': `url("${image}")` } : undefined}>
          <div>
            {kicker && <p className="tl-dm-kicker">{kicker}</p>}
            <h2 id="tl-dm-title" className="tl-dm-title">{title}</h2>
            {(subtitle || badge) && (
              <p className="tl-dm-sub">
                {badge && <span className={`tl-dm-badge is-${badge.tone || 'muted'}`}>{badge.label}</span>}
                {subtitle}
              </p>
            )}
          </div>
          {footer && <div className="tl-dm-foot">{footer}</div>}
        </header>
        <div className={`tl-dm-body${side.length ? ' has-side' : ''}`}>
          <div className="tl-dm-col">{main.map(renderSection)}</div>
          {side.length > 0 && <div className="tl-dm-col is-side">{side.map(renderSection)}</div>}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** "Fri, 25 Dec 2026, 8:00 PM" style date and time, or '' */
export const when = (d) => (d ? new Date(d).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
/** Ticket reference as printed on the PDF tickets */
export const ticketRef = (id) => (id ? `TL-${id.replace(/-/g, '').slice(0, 6).toUpperCase()}` : '');
