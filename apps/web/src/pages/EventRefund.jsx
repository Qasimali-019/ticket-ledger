import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, ArrowRight, Ban, CalendarCheck, CalendarClock, Check, CheckCircle2, Clock, PauseCircle, RefreshCw, Ticket } from 'lucide-react';
import api from '../utils/api';
import { getEventVisual } from '../utils/eventMedia';
import { refundStateLabel } from '../utils/refundState';
import BasicShell from '../components/basic/BasicShell';
import { useDialog } from '../components/ui/DialogProvider';
import './eventRefund.css';

const pkr = (n) => `PKR ${Number(n || 0).toLocaleString('en-PK')}`;
const when = (iso, withTime = true) =>
  new Date(iso).toLocaleString('en-PK', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}), timeZone: 'Asia/Karachi' });
const place = (venue, city) => [venue, city].filter(Boolean).join(', ');
const seatText = (seat) => (seat ? `Section ${seat.section}, Row ${seat.row}, Seat ${seat.seatNumber}` : 'Ticket');
const plural = (n) => `${n} ticket${n === 1 ? '' : 's'}`;

/** What happened to the event: its photo, a label and the old and new dates (or the reason). */
function EventNews({ event, change }) {
  const cancelled = event.status === 'CANCELLED';
  const [tone, Icon, label] = cancelled
    ? ['is-bad', Ban, 'Event cancelled']
    : event.postponedAt
      ? ['', PauseCircle, 'Postponed, new date to come']
      : change
        ? ['', CalendarClock, 'This event has moved']
        : ['is-ok', CalendarCheck, 'No changes to this event'];
  const reason = cancelled ? event.cancelReason : event.postponedAt ? event.postponeReason : change?.reason;
  return (
    <section className={`tl-er-news ${tone}`} aria-label="Event update">
      <div className="tl-er-photo">
        <img src={getEventVisual(event).imageUrl} alt="" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
      </div>
      <div className="tl-er-news-body">
        <p className="tl-er-tag"><Icon aria-hidden="true" /> {label}</p>
        {cancelled && <p>Every ticket is refunded in full automatically. You don’t need to do anything.</p>}
        {!cancelled && event.postponedAt && <p>Your tickets stay valid for the new date. If you’d rather not wait, you can get a full refund at any time until it’s announced.</p>}
        {!cancelled && !event.postponedAt && change && (
          <div className="tl-er-dates">
            <dl className="tl-er-date is-old"><dt>Was</dt><dd>{when(change.oldStartsAt)}</dd><dd>{place(change.oldVenue, change.oldCity)}</dd></dl>
            <ArrowRight aria-hidden="true" />
            <dl className="tl-er-date is-new"><dt>Now</dt><dd>{when(event.startsAt || event.date)}</dd><dd>{place(event.venue, event.city)}</dd></dl>
          </div>
        )}
        {reason && <p><b>Reason:</b> {reason}</p>}
      </div>
    </section>
  );
}

/**
 * Ticket holder, after a date change or postponement: keep the tickets (nothing to do) or give some back
 * for a full refund while the window is open. Also shows refunds already made for this event.
 */
export default function EventRefund() {
  const { id } = useParams();
  const dialog = useDialog();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState([]);
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get(`/events/${id}/refund-options`);
      setData(res.data.data);
      setPicked([]);
      setError('');
    } catch (err) {
      setError(err.response?.data?.message || 'Could not load your tickets for this event.');
    }
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);

  const back = <Link to="/wallet" className="tl-er-back"><ArrowLeft className="w-4 h-4" aria-hidden="true" /> My tickets</Link>;

  if (!data) {
    return (
      <BasicShell eyebrow="Your tickets" title="Event update" actions={back}>
        <div className="tl-er">
          {error
            ? <p className="tl-er-state is-bad" role="alert"><AlertCircle className="w-5 h-5" aria-hidden="true" /> {error}</p>
            : <p className="tl-er-state"><RefreshCw className="w-5 h-5 tl-nt-spin" aria-hidden="true" /> Loading your tickets…</p>}
        </div>
      </BasicShell>
    );
  }

  const { event, window: win, tickets, refunds, change } = data;
  const refundable = tickets.filter((t) => t.status === 'ACTIVE');
  const chosen = refundable.filter((t) => picked.includes(t.id));
  const total = chosen.reduce((n, t) => n + Number(t.amount), 0);
  const toggle = (ticketId) => setPicked((p) => (p.includes(ticketId) ? p.filter((x) => x !== ticketId) : [...p, ticketId]));
  const all = chosen.length === refundable.length;

  const send = async () => {
    const toOthers = chosen.filter((t) => !t.refundToYou).length;
    const ok = await dialog.confirm({
      tone: 'warning',
      title: `Give back ${plural(chosen.length)}?`,
      message: `${chosen.length === 1 ? 'This ticket stops' : 'These tickets stop'} working straight away and can’t be restored. ${toOthers ? `${toOthers === chosen.length ? 'The refund goes' : `${toOthers} of the refunds go`} to the person who paid for ${toOthers === 1 ? 'that ticket' : 'them'}. ` : ''}Refund: ${pkr(total)}.`,
      confirmLabel: 'Refund my tickets',
      cancelLabel: 'Keep them',
    });
    if (!ok) return;
    setSending(true);
    try {
      const res = await api.post(`/events/${id}/refund-request`, { ticketIds: picked });
      await dialog.alert({ tone: 'success', title: 'Refund requested', message: res.data.message });
      await load();
    } catch (err) {
      dialog.alert({ tone: 'error', title: 'Couldn’t refund the tickets', message: err.response?.data?.message || 'Please try again.' });
    } finally {
      setSending(false);
    }
  };

  const details = (t) => (
    <>
      <Ticket aria-hidden="true" />
      <span>
        <strong>{seatText(t.seat)}</strong>
        <small>{t.seat?.tier?.name || 'Ticket'}{t.refundToYou ? '' : '. The refund goes to the person who paid for it'}</small>
      </span>
      <b>{pkr(t.amount)}</b>
    </>
  );

  return (
    <BasicShell
      eyebrow="Your tickets"
      title={event.name}
      intro={[place(event.venue, event.city), !event.postponedAt && when(event.startsAt || event.date)].filter(Boolean).join(' · ')}
      actions={back}
    >
      <div className="tl-er">
        <EventNews event={event} change={change} />

        {refundable.length > 0 && (
          <div className={`tl-er-cols${win.open || win.closedAt ? '' : ' is-single'}`}>
            <section className="tl-er-card" aria-labelledby="er-tickets">
              <div className="tl-er-card-head">
                <h2 id="er-tickets">{win.open ? 'Which tickets do you want to give back?' : 'Your tickets'}</h2>
                {win.open && refundable.length > 1 && (
                  <button type="button" className="tl-er-all" onClick={() => setPicked(all ? [] : refundable.map((t) => t.id))}>{all ? 'Clear selection' : 'Select all'}</button>
                )}
              </div>
              <ul className="tl-er-list">
                {refundable.map((t) => (
                  <li key={t.id}>
                    {win.open ? (
                      <label className={`tl-er-ticket${picked.includes(t.id) ? ' is-on' : ''}`}>
                        <input type="checkbox" checked={picked.includes(t.id)} onChange={() => toggle(t.id)} />
                        <span className="tl-er-check" aria-hidden="true"><Check /></span>
                        {details(t)}
                      </label>
                    ) : <div className="tl-er-ticket">{details(t)}</div>}
                  </li>
                ))}
              </ul>
            </section>

            {win.open ? (
              <aside className="tl-er-card tl-er-side" aria-labelledby="er-choice">
                <h2 id="er-choice">Keep or refund</h2>
                <p className="tl-er-until">
                  <Clock aria-hidden="true" />
                  <span>{win.until ? <>Full refund until <b>{when(win.until)}</b></> : 'Full refund at any time until the new date is announced'}</span>
                </p>
                <p className="tl-er-keep">Still going? Do nothing. Your tickets keep the same seats and QR codes.</p>
                <p className="tl-er-sum" aria-live="polite"><span>{chosen.length ? `Refund for ${plural(chosen.length)}` : 'No tickets chosen'}</span><b>{pkr(total)}</b></p>
                <button type="button" className="tl-er-go" onClick={send} disabled={!chosen.length || sending}>
                  {sending ? 'Refunding…' : chosen.length ? `Refund ${plural(chosen.length)}` : 'Choose tickets to refund'}
                </button>
              </aside>
            ) : win.closedAt && (
              <aside className="tl-er-card tl-er-side">
                <h2>Refunds have closed</h2>
                <p className="tl-er-keep">You could get a refund until {when(win.closedAt)}. You can still send a ticket to a friend or resell it from My tickets.</p>
              </aside>
            )}
          </div>
        )}
        {refundable.length === 0 && !refunds.length && <p className="tl-er-state"><Ticket className="w-5 h-5" aria-hidden="true" /> You don’t hold any tickets for this event.</p>}

        {refunds.length > 0 && (
          <section className="tl-er-card" aria-labelledby="er-refunds">
            <div className="tl-er-card-head"><h2 id="er-refunds">Your refunds</h2></div>
            <ul className="tl-er-list">
              {refunds.map((r) => (
                <li key={r.id}>
                  <div className="tl-er-ticket">
                    {r.status === 'SUCCEEDED' ? <CheckCircle2 aria-hidden="true" /> : <Clock className="is-wait" aria-hidden="true" />}
                    <span>
                      <strong>{refundStateLabel(r)}</strong>
                      <small>{[seatText(r.ticket?.seat), r.processedAt && when(r.processedAt, false), r.providerRef && `Reference ${r.providerRef}`].filter(Boolean).join(' · ')}</small>
                    </span>
                    <b>{pkr(r.amount)}</b>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </BasicShell>
  );
}
