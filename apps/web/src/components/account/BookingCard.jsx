import React from 'react';
import { Calendar, MapPin, RotateCcw, Ticket } from 'lucide-react';
import { getEventVisual } from '../../utils/eventMedia';
import { formatEventDate, formatEventTime } from '../../utils/eventTime';

/** "10 Dec 2026 • 19:00" */
export const eventWhen = (event) => [event.date && formatEventDate(event.date, { day: 'numeric', month: 'short', year: 'numeric' }), formatEventTime(event.time || '')].filter(Boolean).join(' • ');
export const eventWhere = (event) => [event.venue, event.city].filter(Boolean).join(', ');

const pkr = (n) => `PKR ${Number(n).toLocaleString('en-PK')}`;

/** One booking on the Tickets and NFT Tickets pages: event photo, status, when and where, ticket count and order number. */
export default function BookingCard({ booking: b, onOpen, openLabel = 'View Details' }) {
  const { event } = b;
  return (
    <article className={`tl-nb${b.upcoming ? '' : ' is-past'}`} data-reveal>
      <div className="tl-nb-photo">
        <img src={getEventVisual(event).imageUrl} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
      </div>
      <div className="tl-nb-body">
        <p className="tl-nb-tags">
          <span className={`tl-nb-status is-${b.status.tone}`}>{b.status.label}</span>
          {b.status.others.map((o) => <span key={o.label} className={`tl-nb-status is-${o.tone}`}>{o.label}</span>)}
          {b.listed > 0 && <span className="tl-nb-status is-listed">{b.listed} on resale</span>}
        </p>
        <h3>{event.name}</h3>
        <p className="tl-nb-line"><Calendar aria-hidden="true" /> {eventWhen(event) || 'Date to be announced'}</p>
        <p className="tl-nb-line"><MapPin aria-hidden="true" /> {eventWhere(event)}</p>
        {b.refunds.sent > 0 && <p className="tl-nb-line is-refund"><RotateCcw aria-hidden="true" /> {pkr(b.refunds.sent)} refunded</p>}
        {b.refunds.waiting > 0 && <p className="tl-nb-line is-waiting"><RotateCcw aria-hidden="true" /> {pkr(b.refunds.waiting)} refund pending</p>}
        <dl className="tl-nb-facts">
          <div><dt>Tickets</dt><dd><Ticket aria-hidden="true" /> {b.tickets.length}</dd></div>
          <div><dt>Order ID</dt><dd>{b.reference}</dd></div>
        </dl>
        <button type="button" className="tl-nb-open" onClick={onOpen} aria-haspopup="dialog" aria-label={`${openLabel}: ${event.name}`}>{openLabel}</button>
      </div>
    </article>
  );
}
