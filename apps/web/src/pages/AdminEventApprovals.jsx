import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Armchair, BadgeCheck, Building2, CalendarCheck, CalendarClock, CalendarDays, Check, CheckCircle2, ChevronRight, Clock, Eye, HelpCircle, Info, Mail, MapPin, MessageSquare, RefreshCw, Send, Tag, Ticket, XCircle } from 'lucide-react';
import { getEventVisual } from '../utils/eventMedia';
import { PageHero, AovFooter } from './AdminOverview';
import api from '../utils/api';
import { formatEventTime } from '../utils/eventTime';
import { categoryName } from '../components/home/homeData';
import { Notice, notifyPendingChanged } from '../components/dash/DashShell';
import { useDialog } from '../components/ui/DialogProvider';
import PromotionReviewCard from '../components/promotion/PromotionReviewCard';
import ScheduleChangeCard from '../components/lifecycle/ScheduleChangeCard';
import RefundsAdmin from '../components/lifecycle/RefundsAdmin';
import TicketIssuanceAdmin from '../components/lifecycle/TicketIssuanceAdmin';
import ReviewThread from '../components/review/ReviewThread';

const pkr = (n) => `PKR ${Number(n || 0).toLocaleString('en-PK')}`;
const day = (value) => (value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Karachi' }) : '');

// Where a request stands. Promotions and date changes have no "waiting for organizer" state.
const STATUSES = [
  { value: 'REVIEW', label: 'Needs review' },
  { value: 'WAITING', label: 'Waiting for organizer' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'REJECTED', label: 'Rejected' },
];
// What the request is about. The first four are events from the same review list, filtered by kind.
const TYPES = [
  { value: 'ALL', label: 'All' },
  { value: 'NEW', label: 'New events' },
  { value: 'RESERVATION', label: 'Reservation requests' },
  { value: 'FINAL', label: 'Final approvals' },
  { value: 'PROMOTIONS', label: 'Promotions' },
  { value: 'CHANGES', label: 'Date changes' },
  { value: 'REFUNDS', label: 'Refunds' },
  { value: 'ISSUANCE', label: 'Ticket issuance' },
];
const EVENT_TYPES = ['ALL', 'NEW', 'RESERVATION', 'FINAL'];
// API status per type and status tab
const EVENT_STATUS = { REVIEW: 'PENDING_APPROVAL', WAITING: 'WAITING_ORGANIZER', APPROVED: 'PUBLISHED', REJECTED: 'REJECTED' };
const PROMO_STATUS = { REVIEW: 'REQUESTED', APPROVED: 'APPROVED', REJECTED: 'REJECTED' };
const CHANGE_STATUS = { REVIEW: 'PENDING', APPROVED: 'APPROVED', REJECTED: 'REJECTED' };
// ?tab=promotions | changes | refunds | issuance (links in admin emails)
const TAB_PARAM = { promotions: 'PROMOTIONS', changes: 'CHANGES', refunds: 'REFUNDS', issuance: 'ISSUANCE' };
// ?status=waiting | approved | rejected (with ?event=, the state the linked request is in)
const STATUS_PARAM = { review: 'REVIEW', waiting: 'WAITING', approved: 'APPROVED', rejected: 'REJECTED' };
// Request types with their own list (no review-state tabs)
const QUEUES = ['REFUNDS', 'ISSUANCE'];

/** Which kind of event request this is: a new ticketed event, a prebooked date's reservation, or its final approval. */
const kindOf = (event) => {
  if (!event.prebookDraftId) return 'NEW';
  return event.stage === 'LAUNCH' || ['PENDING', 'APPROVED', 'CHANGES_REQUESTED'].includes(event.launchStatus) ? 'FINAL' : 'RESERVATION';
};
const KIND_TAG = { NEW: 'New event', RESERVATION: 'Reservation request', FINAL: 'Final approval' };
const STAGE_INFO = {
  NEW: { title: 'Ticketed event', text: 'Approving publishes the event and opens ticket sales.' },
  RESERVATION: { title: 'Reservation stage', text: 'Ticket and seating details will be reviewed after the organizer submits them.' },
  FINAL: { title: 'Final approval', text: 'The date is already reserved. Approving shows it publicly and opens ticket sales.' },
};

/** Where one request stands, for its tag. */
function requestStatus(event) {
  const prebook = Boolean(event.prebookDraftId);
  if (event.reviewRequest === 'CHANGES_REQUESTED' || event.launchStatus === 'CHANGES_REQUESTED') return { tone: 'amber', label: 'Waiting for organizer' };
  if (event.stage) return { tone: 'amber', label: 'Waiting for approval' };
  if (event.status === 'REJECTED') return { tone: 'rose', label: 'Rejected' };
  return { tone: 'green', label: prebook && kindOf(event) === 'RESERVATION' ? 'Reserved' : 'Approved' };
}
/** The admin approval logged for a review stage (RESERVATION = first approval, LAUNCH = final approval). */
const approvalOf = (event, stage) => [...(event.reviewMessages || [])].reverse().find((m) => m.stage === stage && m.kind === 'APPROVED');
const byWhom = (m) => (m?.authorEmail ? ` by ${m.authorEmail}` : '');
// Only an event the public can open has a page worth previewing
const isPublicNow = (event) => ['PUBLISHED', 'PAUSED', 'COMPLETED'].includes(event.status) && !event.isHidden;

/** One submitted event: its details on the left, the admin's decision on the right. */
function ReviewCard({ event, onReviewed }) {
  const dialog = useDialog();
  const [choice, setChoice] = useState('APPROVE');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Optional other slot to suggest with a question (PKT date + time, like the event form)
  const [suggest, setSuggest] = useState(false);
  const [slot, setSlot] = useState({ date: '', time: '19:00', endDate: '', endTime: '22:00' });
  // Under review: the first approval, or a reserved prebooked date's final approval (stage LAUNCH)
  const pending = Boolean(event.stage);
  const launch = event.stage === 'LAUNCH';
  const waitingOnOrganizer = event.reviewRequest === 'CHANGES_REQUESTED' || event.launchStatus === 'CHANGES_REQUESTED';
  const kind = kindOf(event);
  const prebook = kind !== 'NEW';
  const time = formatEventTime(event.time);
  const needsMessage = choice !== 'APPROVE';

  const status = requestStatus(event);
  const firstApproval = approvalOf(event, 'RESERVATION');
  const finalApproval = approvalOf(event, 'LAUNCH');

  const options = [
    { value: 'APPROVE', label: 'Approve', text: launch ? 'Show this date publicly and open ticket sales.' : prebook ? 'Confirm the requested reservation.' : 'Publish the event and open ticket sales.' },
    { value: 'REQUEST_CHANGES', label: 'Request changes', text: 'Ask a question or suggest a different date.' },
    ...(launch ? [] : [{ value: 'REJECT', label: 'Reject', text: 'Decline the request with a reason.', danger: true }]),
  ];
  const submitLabel = {
    APPROVE: launch ? 'Give final approval' : prebook ? 'Approve reservation' : 'Approve & publish',
    REQUEST_CHANGES: suggest ? 'Suggest this date & ask' : 'Send question',
    REJECT: 'Reject request',
  }[choice];
  const submitNote = {
    APPROVE: launch ? 'Makes the date public and opens ticket sales.' : prebook ? 'Confirms the venue and time for this request.' : 'Puts the event on sale.',
    REQUEST_CHANGES: 'The request stays pending and its slot stays held until the organizer replies.',
    REJECT: 'Releases the venue slot. The organizer can change the request and send it again.',
  }[choice];

  const decide = async () => {
    if (needsMessage && comment.trim().length < 5) {
      setError(choice === 'REJECT' ? 'Add a reason so the organizer knows what to change.' : 'Write your question or what should change.');
      return;
    }
    const withSlot = choice === 'REQUEST_CHANGES' && suggest;
    if (withSlot && (!slot.date || !slot.time || !slot.endDate || !slot.endTime)) {
      setError('Fill in the suggested start and end, or untick “Suggest another date”.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api.post(`/admin/event-reviews/${event.id}`, { decision: choice, comment: comment.trim(), suggested: withSlot ? slot : null });
      const title = choice === 'APPROVE' ? (launch ? 'Final approval given' : prebook ? 'Reservation confirmed' : 'Event approved') : choice === 'REJECT' ? 'Returned to the organizer' : 'Question sent';
      await dialog.alert({ tone: choice === 'APPROVE' ? 'success' : 'info', title, message: `${res.data.message} The organizer has been emailed.` });
      onReviewed(res.data.message);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save the review.');
    } finally {
      setBusy(false);
    }
  };

  // What this request means now: the stage text while it waits, what was decided once it is decided
  const info = (() => {
    if (pending) return STAGE_INFO[kind];
    if (event.status === 'REJECTED') return { title: 'Rejected', text: 'The venue slot was released. The organizer can change the request and send it again.' };
    if (prebook && event.launchStatus === 'APPROVED') {
      return isPublicNow(event)
        ? { title: 'Fully approved', text: 'Both approvals are done: the date is shown on the event page and tickets are on sale.' }
        : { title: 'Fully approved', text: 'Both approvals are done. The date appears on the event page at its scheduled publish time, or when the organizer shows it.' };
    }
    if (prebook) return { title: 'Reservation confirmed', text: 'The date is held for the organizer and hidden from the public. They complete it with tickets, prices and a seating plan, then send it back here for final approval.' };
    return isPublicNow(event)
      ? { title: 'Approved', text: 'The event is published and tickets are on sale.' }
      : { title: 'Approved', text: 'The event is approved. It appears publicly at its scheduled publish time, or when the organizer shows it.' };
  })();

  return (
    <div className="tl-eva-row">
      <article className="tl-eva-card">
        <div className="tl-eva-top">
          <div className="tl-eva-top-copy">
            <div className="tl-eva-tags">
              <span className={`tl-eva-tag is-${status.tone}`}>{status.label}</span>
              <span className="tl-eva-tag is-outline">{KIND_TAG[kind]}</span>
              {event.isHidden && !pending && <span className="tl-eva-tag is-amber">Hidden by organizer</span>}
            </div>
            <h2>{event.name}</h2>
            <p className="tl-eva-cat"><Tag className="w-4 h-4" aria-hidden="true" /> {categoryName(event.type, event.categoryLabel)}</p>
            <p className="tl-eva-company"><Building2 className="w-4 h-4" aria-hidden="true" /> {event.company?.companyName}</p>
          </div>
          <div className="tl-eva-photo" aria-hidden="true">
            <img src={getEventVisual(event).image} alt="" loading="lazy" onError={(e) => e.currentTarget.remove()} />
          </div>
        </div>

        <hr />
        <h3>Event details</h3>
        <dl className="tl-eva-facts">
          <div><dt><CalendarDays aria-hidden="true" />Requested date</dt><dd>{day(event.startsAt || event.date)}</dd></div>
          <div><dt><Clock aria-hidden="true" />Start time</dt><dd>{time || '—'}</dd></div>
          <div><dt><MapPin aria-hidden="true" />Location</dt><dd>{event.city}<small>{event.venue}</small></dd></div>
          <div><dt><Armchair aria-hidden="true" />Seats</dt><dd>{(event._count?.seats || 0).toLocaleString()}</dd></div>
          {event.tiers?.length > 0 && (
            <div className="is-wide">
              <dt><Ticket aria-hidden="true" />Tickets</dt>
              <dd className="tl-ap-tiers">{event.tiers.map((t) => <span key={t.id}>{t.name} · {pkr(t.price)} · {t.totalQuantity}</span>)}</dd>
            </div>
          )}
        </dl>

        <hr />
        <dl className="tl-eva-facts">
          {event.submittedAt && (
            <div className="is-wide"><dt><Send aria-hidden="true" />Submitted</dt><dd className="is-soft">{day(event.submittedAt)}</dd></div>
          )}
          {/* A prebooked date is approved twice: its reservation, then (with tickets and seating) its final approval */}
          {prebook ? (
            <>
              <div className="is-wide">
                <dt><CalendarCheck aria-hidden="true" />Reservation approved (1st approval)</dt>
                <dd className="is-soft">{event.reservedAt ? `${day(event.reservedAt)}${byWhom(firstApproval)}` : 'Not yet'}</dd>
              </div>
              <div className="is-wide">
                <dt><BadgeCheck aria-hidden="true" />Final approval (2nd approval)</dt>
                <dd className="is-soft">
                  {event.launchStatus === 'APPROVED' && finalApproval
                    ? `${day(finalApproval.createdAt)}${byWhom(finalApproval)}`
                    : ['PENDING', 'CHANGES_REQUESTED'].includes(event.launchStatus) && event.launchSubmittedAt
                      ? `Not yet · completed event sent ${day(event.launchSubmittedAt)}`
                      : event.reservedAt ? 'Not yet · organizer is completing the event' : 'Not yet'}
                </dd>
              </div>
            </>
          ) : event.approvedAt && (
            <div className="is-wide"><dt><BadgeCheck aria-hidden="true" />Approved</dt><dd className="is-soft">{day(event.approvedAt)}{byWhom(firstApproval)}</dd></div>
          )}
          {event.status === 'REJECTED' && (
            <div className="is-wide"><dt><XCircle aria-hidden="true" />Rejected</dt><dd className="is-soft">{day(event.reviewedAt)}{event.reviewedBy ? ` by ${event.reviewedBy}` : ''}</dd></div>
          )}
        </dl>
        {/* No preview while the event isn't public: its page doesn't exist for visitors yet */}
        {isPublicNow(event) && (
          <a href={`/events/${event.id}`} target="_blank" rel="noreferrer" className="tl-eva-preview">
            <Eye className="w-5 h-5" aria-hidden="true" /> <span>Open event page</span>
            <ChevronRight className="w-5 h-5" aria-hidden="true" />
          </a>
        )}

        <div className="tl-eva-info">
          <Info className="w-5 h-5" aria-hidden="true" />
          <div>
            <strong>{info.title}</strong>
            <p>{info.text}</p>
          </div>
        </div>

        {event.reviewMessages?.length > 0 && (
          <details className="tl-eva-history" open={waitingOnOrganizer}>
            <summary>Review history ({event.reviewMessages.length})</summary>
            <ReviewThread messages={event.reviewMessages} viewer="ADMIN" />
          </details>
        )}
      </article>

      <aside className="tl-eva-card tl-eva-decide" aria-label={`Decision for ${event.name}`}>
        {pending ? (
          <>
            <h2>Your decision</h2>
            <p className="tl-eva-sub">Choose how to respond to this request.</p>
            {waitingOnOrganizer && <p className="tl-eva-wait">You asked the organizer something and they haven’t replied yet. You can still decide now.</p>}

            <div className="tl-eva-options" role="radiogroup" aria-label="Decision">
              {options.map((o) => (
                <label key={o.value} className={`tl-eva-option${choice === o.value ? ' is-on' : ''}${o.danger ? ' is-danger' : ''}`}>
                  <input type="radio" name={`decision-${event.id}`} value={o.value} checked={choice === o.value} onChange={() => { setChoice(o.value); setError(''); }} />
                  <span className="tl-eva-radio" aria-hidden="true" />
                  <span>
                    <strong>{o.label}</strong>
                    <small>{o.text}</small>
                  </span>
                </label>
              ))}
            </div>

            {choice === 'REQUEST_CHANGES' && (
              <>
                <label className="tl-eva-check">
                  <input type="checkbox" checked={suggest} onChange={(e) => setSuggest(e.target.checked)} />
                  <CalendarClock className="w-4 h-4" aria-hidden="true" /> Suggest another date and time (same venue)
                </label>
                {suggest && (
                  <div className="tl-rt-suggest">
                    <label>Start date<input type="date" value={slot.date} onChange={(e) => setSlot((s) => ({ ...s, date: e.target.value, endDate: !s.endDate || s.endDate === s.date ? e.target.value : s.endDate }))} /></label>
                    <label>Start time (PKT)<input type="time" value={slot.time} onChange={(e) => setSlot((s) => ({ ...s, time: e.target.value }))} /></label>
                    <label>End date<input type="date" value={slot.endDate} min={slot.date || undefined} onChange={(e) => setSlot((s) => ({ ...s, endDate: e.target.value }))} /></label>
                    <label>End time (PKT)<input type="time" value={slot.endTime} onChange={(e) => setSlot((s) => ({ ...s, endTime: e.target.value }))} /></label>
                  </div>
                )}
              </>
            )}

            <label htmlFor={`ap-comment-${event.id}`} className="tl-eva-label">
              <MessageSquare className="w-4 h-4" aria-hidden="true" /> Message to organizer <span>({needsMessage ? 'required' : 'optional'})</span>
            </label>
            <textarea
              id={`ap-comment-${event.id}`}
              className="tl-eva-textarea"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={1000}
              placeholder={choice === 'REJECT' ? 'Why is this request declined?' : choice === 'REQUEST_CHANGES' ? 'What should the organizer answer or change?' : 'Add a note for the organizer…'}
              aria-invalid={Boolean(error)}
            />
            <p className="tl-eva-mail"><Mail className="w-4 h-4" aria-hidden="true" /> The organizer will receive an email.</p>
            {error && <p role="alert" className="tl-eva-error">{error}</p>}

            <button type="button" className={`tl-eva-submit${choice === 'REJECT' ? ' is-danger' : ''}`} onClick={decide} disabled={busy}>
              {choice === 'REJECT' ? <XCircle className="w-5 h-5" /> : choice === 'REQUEST_CHANGES' ? <HelpCircle className="w-5 h-5" /> : <Check className="w-5 h-5" />}
              {busy ? 'Saving…' : submitLabel}
            </button>
            <p className="tl-eva-note"><Clock className="w-4 h-4" aria-hidden="true" /> {submitNote}</p>
          </>
        ) : (
          <>
            <h2>Decision</h2>
            <p className="tl-eva-sub">
              {event.status === 'REJECTED'
                ? 'This request was rejected.'
                : prebook && event.launchStatus === 'APPROVED'
                  ? 'Final approval given: the date is shown on the event page.'
                  : prebook ? 'This reservation was confirmed. The organizer now completes the event and sends it for final approval.' : 'This request was approved.'}
            </p>
            <dl className="tl-eva-facts">
              <div className="is-wide"><dt>Reviewed</dt><dd className="is-soft">{day(event.reviewedAt) || '—'}</dd></div>
              {event.reviewedBy && <div className="is-wide"><dt>By</dt><dd className="is-soft">{event.reviewedBy}</dd></div>}
            </dl>
            {event.reviewComment && <p className="tl-rv-comment">“{event.reviewComment}”</p>}
          </>
        )}
      </aside>
    </div>
  );
}

/**
 * One prebooking sent with one or more dates: a single request. Opening it lists its dates; each date opens the
 * usual review card on its own (approve, reject or ask for changes per date), with previous / next.
 */
function PrebookRequest({ events, onReviewed }) {
  const [open, setOpen] = useState(false);
  const [currentId, setCurrentId] = useState(null);
  const first = events[0];
  const title = first.prebookDraft?.title || first.name;
  const sent = first.prebookDraft?._count?.events ?? events.length;
  const index = events.findIndex((e) => e.id === currentId);
  const current = index >= 0 ? events[index] : null;
  const dates = `${events.length} date${events.length === 1 ? '' : 's'}`;

  // After a decision the date usually leaves this list: move on to the next date of the same request
  const reviewed = (message) => {
    const next = events[index + 1] || events[index - 1];
    setCurrentId(next ? next.id : null);
    onReviewed(message);
  };

  return (
    <div className="tl-eva-group">
      <article className="tl-eva-card">
        <div className="tl-eva-top">
          <div className="tl-eva-top-copy">
            <div className="tl-eva-tags">
              <span className="tl-eva-tag is-outline">Prebooking request</span>
              <span className="tl-eva-tag is-amber">{dates}</span>
            </div>
            <h2>{title}</h2>
            <p className="tl-eva-cat"><Tag className="w-4 h-4" aria-hidden="true" /> {categoryName(first.type, first.categoryLabel)}</p>
            <p className="tl-eva-company"><Building2 className="w-4 h-4" aria-hidden="true" /> {first.company?.companyName}</p>
          </div>
          <div className="tl-eva-photo" aria-hidden="true">
            <img src={getEventVisual(first).image} alt="" loading="lazy" onError={(e) => e.currentTarget.remove()} />
          </div>
        </div>
        <p className="tl-eva-group-count">
          <CalendarDays className="w-5 h-5" aria-hidden="true" />
          <span><b>{dates}</b> prebooked for this event in this list{sent > events.length ? ` (${sent} sent from this prebooking in all)` : ''}.</span>
        </p>
        {!open ? (
          <button type="button" className="tl-eva-preview" onClick={() => setOpen(true)} aria-expanded="false">
            <CalendarClock className="w-5 h-5" aria-hidden="true" /> <span>Open request</span>
            <ChevronRight className="w-5 h-5" aria-hidden="true" />
          </button>
        ) : (
          <>
            <ol className="tl-eva-dates" aria-label={`Dates in ${title}`}>
              {events.map((e, i) => {
                const st = requestStatus(e);
                return (
                  <li key={e.id}>
                    <button type="button" className="tl-eva-date" aria-pressed={e.id === currentId} onClick={() => setCurrentId(e.id === currentId ? null : e.id)}>
                      <span className="tl-eva-date-n">Date {i + 1}</span>
                      <span className="tl-eva-date-main">
                        <b>{day(e.startsAt || e.date)}{formatEventTime(e.time) ? ` · ${formatEventTime(e.time)}` : ''}</b>
                        <small>{e.name !== title ? `${e.name} · ` : ''}{e.venue}</small>
                      </span>
                      <span className="tl-eva-date-tags">
                        <span className={`tl-eva-tag is-${st.tone}`}>{st.label}</span>
                        <span className="tl-eva-tag is-outline">{KIND_TAG[kindOf(e)]}</span>
                      </span>
                      <ChevronRight className="w-5 h-5" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ol>
            <p className="tl-eva-hint" style={{ margin: '12px 0 0' }}>Open a date to review it. Each date is approved, rejected or asked about on its own.</p>
            <button type="button" className="tl-aov-pill" style={{ marginTop: 12 }} onClick={() => { setOpen(false); setCurrentId(null); }}>Close request</button>
          </>
        )}
      </article>

      {open && current && (
        <div className="tl-eva-group-current">
          <div className="tl-eva-group-nav">
            <button type="button" className="tl-aov-pill" disabled={index === 0} onClick={() => setCurrentId(events[index - 1].id)}>Previous date</button>
            <span>Date {index + 1} of {events.length}</span>
            <button type="button" className="tl-aov-pill" disabled={index === events.length - 1} onClick={() => setCurrentId(events[index + 1].id)}>Next date</button>
          </div>
          <ReviewCard key={current.id} event={current} onReviewed={reviewed} />
        </div>
      )}
    </div>
  );
}

/**
 * Super Admin: requests waiting for a decision. Events (new ticketed events, prebooked dates' reservations and
 * their final approval with tickets and seating), promotions, date changes and refunds, filtered by state and
 * request type. The organizer is emailed at every step.
 */
export default function AdminEventApprovals() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [type, setType] = useState(() => TAB_PARAM[searchParams.get('tab')] || 'ALL');
  const [status, setStatus] = useState(() => STATUS_PARAM[searchParams.get('status')] || 'REVIEW');
  // ?event=<id> (Review buttons, notifications): only that event's request, until "Show all requests"
  const focusId = searchParams.get('event') || '';
  useEffect(() => {
    const t = TAB_PARAM[searchParams.get('tab')];
    if (t) setType(t);
    const s = STATUS_PARAM[searchParams.get('status')];
    if (s) setStatus(s);
  }, [searchParams]);
  const showAll = () => {
    const next = new URLSearchParams(searchParams);
    ['event', 'status'].forEach((k) => next.delete(k));
    setSearchParams(next, { replace: true });
  };
  const [changes, setChanges] = useState([]);
  const [events, setEvents] = useState([]);
  const [counts, setCounts] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const isEvents = EVENT_TYPES.includes(type);
  // Promotions and date changes have no "waiting for organizer"
  const statuses = isEvents ? STATUSES : STATUSES.filter((s) => s.value !== 'WAITING');
  const activeStatus = statuses.some((s) => s.value === status) ? status : 'REVIEW';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, promo, change] = await Promise.all([
        isEvents ? api.get(`/admin/event-reviews?status=${EVENT_STATUS[activeStatus]}`) : null,
        api.get(`/admin/promotions?status=${type === 'PROMOTIONS' ? PROMO_STATUS[activeStatus] : 'REQUESTED'}`),
        api.get(`/admin/schedule-changes?status=${type === 'CHANGES' ? CHANGE_STATUS[activeStatus] : 'PENDING'}`),
      ]);
      if (isEvents) setEvents(res.data.data.events);
      if (type === 'PROMOTIONS') setEvents(promo.data.data.events);
      setChanges(change.data.data.changes);
      setCounts((prev) => ({ ...prev, ...(res ? res.data.data.counts || {} : {}), PROMOTIONS: promo.data.data.waiting, CHANGES: change.data.data.waiting }));
      notifyPendingChanged(); // the nav badge follows this page's numbers
      setError('');
    } catch (err) {
      setError(err.response?.data?.message || 'Could not load requests for review.');
    } finally {
      setLoading(false);
    }
  }, [type, activeStatus, isEvents]);

  useEffect(() => {
    load();
  }, [load]);

  const shown = useMemo(() => {
    if (focusId) return events.filter((ev) => ev.id === focusId);
    return isEvents && type !== 'ALL' ? events.filter((ev) => kindOf(ev) === type) : events;
  }, [events, type, isEvents, focusId]);
  // Prebooked dates from the same prebooking form one request (dates in order); other events stay one card each.
  // Opened on one event (?event=), its card shows directly.
  const items = useMemo(() => {
    const out = [];
    const groups = new Map();
    shown.forEach((ev) => {
      if (!ev.prebookDraftId || focusId || type === 'PROMOTIONS') { out.push({ key: ev.id, event: ev }); return; }
      let group = groups.get(ev.prebookDraftId);
      if (!group) {
        group = { key: `prebook-${ev.prebookDraftId}`, events: [] };
        groups.set(ev.prebookDraftId, group);
        out.push(group);
      }
      group.events.push(ev);
    });
    groups.forEach((g) => g.events.sort((a, b) => new Date(a.startsAt || a.date) - new Date(b.startsAt || b.date)));
    return out;
  }, [shown, focusId, type]);
  const shownChanges = useMemo(() => (focusId ? changes.filter((c) => (c.event?.id || c.eventId) === focusId) : changes), [changes, focusId]);
  const focused = Boolean(focusId) && !QUEUES.includes(type);
  const focusName = shown[0]?.name || shownChanges[0]?.event?.name;

  // Counts on the status tabs, for the chosen request type
  const tabCount = (value) => {
    if (isEvents) return { REVIEW: counts.PENDING_APPROVAL, WAITING: counts.WAITING_ORGANIZER, REJECTED: counts.REJECTED }[value] || 0;
    if (value !== 'REVIEW') return 0;
    return { PROMOTIONS: counts.PROMOTIONS, CHANGES: counts.CHANGES }[type] || 0;
  };
  const waiting = isEvents ? counts.PENDING_APPROVAL || 0 : QUEUES.includes(type) ? counts[type] || 0 : tabCount('REVIEW');
  const waitingText = type === 'REFUNDS'
    ? `${waiting} failed refund${waiting === 1 ? '' : 's'}`
    : type === 'ISSUANCE'
      ? `${waiting} ticket${waiting === 1 ? '' : 's'} not minted`
      : `${waiting} request${waiting === 1 ? ' needs' : 's need'} review`;
  const typeLabel = (t) => {
    const n = { PROMOTIONS: counts.PROMOTIONS, CHANGES: counts.CHANGES, REFUNDS: counts.REFUNDS, ISSUANCE: counts.ISSUANCE }[t.value];
    return n ? `${t.label} (${n})` : t.label;
  };
  const reviewed = (msg) => {
    setNotice(msg);
    load();
  };

  return (
    <div className="tl-aov tl-aov-sec tl-eva">
      <PageHero
        icon={CalendarCheck}
        title="Event Approvals"
        intro="Review the event details, then choose a decision."
        aside={(
          <button type="button" className="tl-aov-refresh" onClick={load} disabled={loading}>
            <RefreshCw className={`w-4 h-4${loading ? ' tl-dash-spin' : ''}`} /> Refresh
          </button>
        )}
      />

      <div className="tl-eva-bar">
        {!QUEUES.includes(type) ? (
          <div className="tl-eva-tabs" role="group" aria-label="Review state">
            {statuses.map((s) => (
              <button key={s.value} type="button" className="tl-eva-tab" aria-pressed={activeStatus === s.value} onClick={() => setStatus(s.value)}>
                {s.label}
                {tabCount(s.value) > 0 && <b>{tabCount(s.value)}</b>}
              </button>
            ))}
          </div>
        ) : <span />}
        <div className="tl-eva-bar-end">
          <span className="tl-eva-waiting" aria-live="polite">{waitingText}</span>
          <label className="tl-eva-type">
            <span>Request type:</span>
            <select value={type} onChange={(e) => { setType(e.target.value); setNotice(''); }}>
              {TYPES.map((t) => <option key={t.value} value={t.value}>{typeLabel(t)}</option>)}
            </select>
          </label>
        </div>
      </div>

      {type === 'PROMOTIONS' && <p className="tl-eva-hint">Organizers ask for their event to be listed first, or to fill the home page hero with their promo video. Approved promotions show only while the event is on sale.</p>}
      {type === 'CHANGES' && <p className="tl-eva-hint">Organizers moving an approved event to a new date, time or venue. Approving moves it; if tickets are sold it emails every holder and opens a refund window for anyone who can’t make the new date.</p>}

      {/* Opened on one request: say so, and offer the whole queue */}
      {focused && (
        <div className="tl-eva-focus">
          <span>{focusName ? <>Showing the request for <b>{focusName}</b> only.</> : 'Showing one request only.'}</span>
          <button type="button" className="tl-aov-pill" onClick={showAll}>Show all requests</button>
        </div>
      )}

      {notice && <Notice tone="good" icon={CheckCircle2}>{notice}</Notice>}
      {error && <Notice tone="bad" icon={XCircle}>{error}</Notice>}

      {type === 'REFUNDS' ? (
        <RefundsAdmin onCounts={(c) => setCounts((prev) => (prev.REFUNDS === (c.FAILED || 0) ? prev : { ...prev, REFUNDS: c.FAILED || 0 }))} />
      ) : type === 'ISSUANCE' ? (
        <TicketIssuanceAdmin onCounts={(c) => {
          const n = (c.FAILED || 0) + (c.PENDING || 0);
          setCounts((prev) => (prev.ISSUANCE === n ? prev : { ...prev, ISSUANCE: n }));
        }} />
      ) : loading ? (
        <p className="tl-eva-hint">Loading…</p>
      ) : (type === 'CHANGES' ? shownChanges : shown).length === 0 ? (
        <div className="tl-eva-empty">
          <CheckCircle2 className="w-7 h-7" aria-hidden="true" />
          <h2>{focused ? 'This request isn’t in this list' : activeStatus === 'REVIEW' ? 'Nothing waiting for review' : 'Nothing here yet'}</h2>
          {focused && <p>It may already be decided, or waiting for the organizer. Try the other tabs, or show all requests.</p>}
          {!focused && isEvents && type !== 'ALL' && events.length > 0 && <p>Other request types have {events.length} here. Set Request type to All to see them.</p>}
        </div>
      ) : type === 'CHANGES' ? (
        <div className="tl-ap-list">
          {shownChanges.map((c) => <ScheduleChangeCard key={c.id} change={c} onReviewed={reviewed} />)}
        </div>
      ) : (
        <div className="tl-eva-list">
          {items.map((it) => (type === 'PROMOTIONS'
            ? <PromotionReviewCard key={it.key} event={it.event} onReviewed={reviewed} />
            : it.events
              ? <PrebookRequest key={it.key} events={it.events} onReviewed={reviewed} />
              : <ReviewCard key={it.key} event={it.event} onReviewed={reviewed} />))}
        </div>
      )}

    </div>
  );
}
