import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import BookingCard from './BookingCard';
import { bookingsIn } from './bookings';
import './bookings.css';

const PER_LOAD = 4;
const TABS = [['upcoming', 'Upcoming'], ['history', 'History'], ['listed', 'On resale']];
const EMPTY = { upcoming: 'You have no upcoming tickets.', history: 'Used, expired and refunded tickets show up here after the event.', listed: 'None of your tickets are on resale.' };

/**
 * The booking cards of the Tickets and NFT Tickets pages: tabs (Upcoming, History, and On resale while something is
 * listed), four cards at a time and "Load More". `bookings` comes from groupBookings(). `onView` gets a key that
 * changes with what is shown (for AccountShell's contentKey).
 */
export default function BookingList({ bookings, onOpen, onView, openLabel }) {
  const [picked, setPicked] = useState('upcoming');
  const [visible, setVisible] = useState(PER_LOAD);
  const groups = Object.fromEntries(TABS.map(([k]) => [k, bookingsIn(bookings, k)]));
  // The last listing was sold or cancelled: its tab is gone
  const tab = picked === 'listed' && !groups.listed.length ? 'upcoming' : picked;
  const shown = groups[tab];
  const rows = shown.slice(0, visible);
  const view = `${tab}-${rows.length}`;
  useEffect(() => { onView?.(view); }, [view, onView]);
  const open = (k) => { setPicked(k); setVisible(PER_LOAD); };
  return (
    <div className="tl-nb-list">
      <div className="tl-nb-tabs" role="group" aria-label="Show tickets">
        {TABS.filter(([k]) => k !== 'listed' || groups.listed.length).map(([k, label]) => (
          <button key={k} type="button" aria-pressed={tab === k} onClick={() => open(k)}>{label} <span>{groups[k].length}</span></button>
        ))}
      </div>
      {shown.length === 0 && (
        <p className="tl-nb-none">
          {EMPTY[tab]}{' '}
          {tab === 'upcoming' && <Link to="/events">Find an event</Link>}
        </p>
      )}
      <div className="tl-nb-grid">
        {rows.map((b) => <BookingCard key={b.key} booking={b} openLabel={b.upcoming ? openLabel : 'View Details'} onOpen={() => onOpen(b.key)} />)}
      </div>
      {shown.length > rows.length && (
        <div className="tl-nb-more">
          <button type="button" className="tl-stage-btn is-outline" onClick={() => setVisible((n) => n + PER_LOAD)}>Load More</button>
          <p role="status">Showing {rows.length} of {shown.length}</p>
        </div>
      )}
    </div>
  );
}
