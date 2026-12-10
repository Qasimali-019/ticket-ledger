import React, { useEffect, useState } from 'react';
import BookingCard from './BookingCard';
import './bookings.css';

const PER_LOAD = 4;
const FILTERS = [['all', 'All Events'], ['upcoming', 'Upcoming'], ['past', 'Past'], ['listed', 'Listed for resale']];

/**
 * The booking cards of the Tickets and NFT Tickets pages: a filter, four cards at a time and "Load More".
 * `bookings` comes from groupBookings(). `onView` gets a key that changes with what is shown (for AccountShell's
 * contentKey).
 */
export default function BookingList({ bookings, onOpen, onView, openLabel }) {
  const [filter, setFilter] = useState('all');
  const [visible, setVisible] = useState(PER_LOAD);
  const shown = bookings.filter((b) => filter === 'all' || (filter === 'upcoming' ? b.upcoming : filter === 'past' ? !b.upcoming : b.listed > 0));
  const rows = shown.slice(0, visible);
  const view = `${filter}-${rows.length}`;
  useEffect(() => { onView?.(view); }, [view, onView]);
  return (
    <div className="tl-nb-list">
      <label className="tl-nb-filter">
        <span className="sr-only">Show</span>
        <select value={filter} onChange={(e) => { setFilter(e.target.value); setVisible(PER_LOAD); }}>
          {FILTERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {shown.length === 0 && <p className="tl-nb-none">No tickets here. <button type="button" onClick={() => setFilter('all')}>Show all events</button></p>}
      <div className="tl-nb-grid">
        {rows.map((b) => <BookingCard key={b.key} booking={b} openLabel={openLabel} onOpen={() => onOpen(b.key)} />)}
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
