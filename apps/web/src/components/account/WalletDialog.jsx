import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import './wallet-dialog.css';

/*
 * Pop-up for the ticket wallet's actions (transfer, list for resale, ownership history), in the same look as the
 * ticket details pop-up (DetailsModal): navy panel, small green uppercase section titles, label / value rows.
 * Escape, the backdrop and the close button close it (not while `busy`). Cancel buttons turn red on hover.
 */
export default function WalletDialog({ kicker, title, subtitle, wide = false, className = '', busy = false, onClose, onSubmit, footer, children }) {
  const closeRef = useRef(null);
  useEffect(() => {
    const back = document.activeElement;
    closeRef.current?.focus();
    return () => back?.focus?.();
  }, []);
  useEffect(() => {
    const key = (e) => e.key === 'Escape' && !busy && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [busy, onClose]);
  const Body = onSubmit ? 'form' : 'div';
  return (
    <div className="tl-wd-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <Body className={`tl-wd${wide ? ' is-wide' : ''} ${className}`.trim()} role="dialog" aria-modal="true" aria-labelledby="tl-wd-title" {...(onSubmit ? { onSubmit: (e) => { e.preventDefault(); onSubmit(); } } : {})}>
        <button ref={closeRef} type="button" className="tl-wd-close" onClick={onClose} disabled={busy} aria-label="Close"><X className="w-5 h-5" aria-hidden="true" /></button>
        <header className="tl-wd-head">
          {kicker && <p className="tl-wd-kicker">{kicker}</p>}
          <h2 id="tl-wd-title">{title}</h2>
          {subtitle && <p className="tl-wd-sub">{subtitle}</p>}
        </header>
        <div className="tl-wd-body">{children}</div>
        {footer && <footer className="tl-wd-foot">{footer}</footer>}
      </Body>
    </div>
  );
}

/** A titled block: green uppercase heading, then its content. */
export function WdSection({ title, children }) {
  return (
    <section className="tl-wd-section" aria-label={title}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

/** Label / value rows (empty values are skipped). rows: [{ label, value, tone?: 'green' | 'mono' }] */
export function WdRows({ rows }) {
  return (
    <dl className="tl-wd-rows">
      {rows.filter((r) => r && r.value !== undefined && r.value !== null && r.value !== '').map((r) => (
        <div key={r.label} className="tl-wd-row">
          <dt>{r.label}</dt>
          <dd className={r.tone ? `is-${r.tone}` : undefined}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
