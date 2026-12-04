import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { useAuth } from '../context/AuthContext';
import AccountShell, { AccountSection } from '../components/account/AccountShell';
import { STAGE_IMAGE } from '../components/home/homeData';
import '../components/lifecycle/lifecycle.css';
import '../components/account/bookingTools.css';
import api from '../utils/api';
import OrderList from '../components/account/OrderList';
import { AlertTriangle, ArrowRight, RefreshCw, Ticket } from 'lucide-react';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';
const ORDER_STATUS = { SUCCESSFUL: 'Paid', PENDING: 'Pending', FAILED: 'Failed', REFUNDED: 'Refunded', PARTIALLY_REFUNDED: 'Partly refunded' };

export default function MyBookings() {
  const { token, user } = useAuth();
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    const again = () => setReloadKey((k) => k + 1);
    window.addEventListener('tl:bookings-changed', again);
    return () => window.removeEventListener('tl:bookings-changed', again);
  }, []);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // Events of mine that were cancelled, postponed or moved (with refunds open), and refunds paid to me
  const [notices, setNotices] = useState([]);
  const [refunds, setRefunds] = useState([]);
  // Gifts I sent (status per ticket) and gifts waiting for my email
  const [gifts, setGifts] = useState({ sent: [], waitingForMe: [] });
  const [giftMsg, setGiftMsg] = useState('');
  const loadGifts = () => api.get('/bookings/gifts').then((r) => setGifts(r.data.data)).catch(() => {});
  useEffect(() => { loadGifts(); }, []);

  useEffect(() => {
    const fetchBookings = async () => {
      try {
        setLoading(true);
        const headers = { Authorization: `Bearer ${token}` };
        const [res, noticeRes, refundRes] = await Promise.all([
          axios.get(`${API_BASE_URL}/api/bookings/my-bookings`, { headers }),
          axios.get(`${API_BASE_URL}/api/bookings/event-notices`, { headers }).catch(() => null),
          axios.get(`${API_BASE_URL}/api/bookings/refunds`, { headers }).catch(() => null),
        ]);
        setNotices(noticeRes?.data?.data?.events || []);
        setRefunds(refundRes?.data?.data?.refunds || []);

        if (res.data.success) {
          setOrders(res.data.data.orders);
        }
      } catch (err) {
        console.error('Error fetching bookings:', err);
        setError('Failed to load your booking history.');
      } finally {
        setLoading(false);
      }
    };

    fetchBookings();
  }, [token, reloadKey]);

  const ticketCount = orders.reduce((n, o) => n + (o.tickets?.length || 0), 0);

  // Search, tabs, the status filter and pages live in OrderList

  return (
    <AccountShell
      scrollScenes={false}
      eyebrow="My account · Orders"
      title={['Your', 'orders']}
      intro="Every confirmed purchase and the seats issued with it. Open a receipt to see its QR passes."
      image={STAGE_IMAGE}
      stats={loading ? [] : [
        { value: orders.length, label: orders.length === 1 ? 'Order' : 'Orders' },
        { value: ticketCount, label: ticketCount === 1 ? 'Seat booked' : 'Seats booked' },
      ]}
      actions={
        <Link to="/events" className="tl-btn tl-btn--green">
          <Ticket className="w-4 h-4" aria-hidden="true" /> Browse more events
        </Link>
      }
      contentKey={`${loading}-${orders.length}-${Boolean(error)}`}
    >
      <AccountSection id="tl-orders" kicker="Booking history" title="Purchases" aside="Orders are listed newest first, with their payment status and the seats in each booking.">
      {loading ? (
        <div className="tl-acct-loading">
          <RefreshCw className="w-10 h-10 text-[#22c55e] animate-spin" />
          <p>Loading your ticket ledger bookings...</p>
        </div>
      ) : (
      <div className="w-full space-y-8 text-slate-800 pb-32">
      {error && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0" />
          <div>{error}</div>
        </div>
      )}

      {notices.length > 0 && (
        <section className="tl-lcu-notices" aria-label="Event updates">
          {notices.map((ev) => (
            <div key={ev.id} className={`tl-lcu-notice ${ev.status === 'CANCELLED' ? 'is-bad' : 'is-wait'}`}>
              <div>
                <strong>
                  {ev.status === 'CANCELLED' ? `Cancelled: ${ev.name}` : ev.postponedAt ? `Postponed: ${ev.name}` : `New date: ${ev.name}`}
                </strong>
                {ev.status === 'CANCELLED'
                  ? `${ev.cancelReason ? `${ev.cancelReason} ` : ''}Your tickets are refunded automatically.`
                  : ev.postponedAt
                    ? 'Your tickets stay valid for the new date. You can get a refund until it’s announced.'
                    : `Now ${new Date(ev.date).toLocaleDateString()} at ${ev.venue}. Can’t make it? Get a refund until ${new Date(ev.refundWindowEndsAt).toLocaleString()}.`}
              </div>
              <Link to={`/events/${ev.id}/refund`}>{ev.status === 'CANCELLED' ? 'See refund' : 'Keep or refund'}</Link>
            </div>
          ))}
        </section>
      )}

      {refunds.length > 0 && (
        <section aria-label="Refunds">
          <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-2">Refunds ({refunds.length})</div>
          <div className="tl-lcu-refund-list">
            {refunds.map((r) => (
              <div key={r.id} className="tl-lcu-refund-row">
                <span>
                  {r.event?.name}
                  {r.ticket?.seat ? ` · Row ${r.ticket.seat.row}, Seat ${r.ticket.seat.seatNumber}` : ''}
                  {r.providerRef ? ` · Ref ${r.providerRef}` : ''}
                </span>
                <span className={r.status === 'SUCCEEDED' ? 'is-done' : 'is-wait'}>
                  Rs. {Number(r.amount).toLocaleString()} · {r.status === 'SUCCEEDED' ? 'Refunded' : r.status === 'FAILED' ? 'Delayed, retrying' : 'Processing'}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {gifts.waitingForMe.length > 0 && (
        <section className="tl-bt-panel mb-4" aria-label="Tickets sent to you">
          <p className="font-bold">🎁 Tickets waiting for you</p>
          {gifts.waitingForMe.map((g) => (
            <div key={g.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>{g.kind === 'GROUP' ? 'A group ticket' : 'A gift'}{g.message ? ` · "${g.message}"` : ''}</span>
              <button type="button" className="tl-bt-btn is-primary" onClick={async () => { try { const r = await api.post(`/bookings/gifts/${g.id}/claim`); setGiftMsg(r.data.message); loadGifts(); } catch (e) { setGiftMsg(e.response?.data?.message || 'Could not claim it.'); } }}>Claim ticket</button>
            </div>
          ))}
          {giftMsg && <p className="tl-bt-msg" role="status">{giftMsg}</p>}
        </section>
      )}

      {orders.length === 0 ? (
        <div className="text-center py-16 space-y-4 max-w-md mx-auto bg-white border border-slate-200 rounded-3xl p-8 shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto text-slate-400">
            <Ticket className="w-7 h-7" />
          </div>
          <h2 className="text-lg font-bold text-slate-900">No Bookings Found</h2>
          <p className="text-xs text-slate-500">
            You haven't reserved any match or concert tickets yet. Explore upcoming Pakistani events to book your seats.
          </p>
          <Link
            to="/events"
            className="btn-eventfrog text-xs px-5 py-2.5 shadow-sm"
          >
            <span>Explore Events</span>
            <ArrowRight className="w-4 h-4 font-bold" />
          </Link>
        </div>
      ) : (
        <OrderList orders={orders} user={user} gifts={gifts.sent} onChanged={() => { loadGifts(); window.dispatchEvent(new Event('tl:bookings-changed')); }} />
      )}
      </div>
      )}
      </AccountSection>
    </AccountShell>
  );
}
