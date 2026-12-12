import { connectSocket } from '../lib/socket';
import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import AccountShell, { AccountSection, AccountPortal } from '../components/account/AccountShell';
import { HERO_IMAGE } from '../components/home/homeData';
import WalletPass, { seatParts } from '../components/account/WalletPass';
import DetailsModal, { ticketRef, when } from '../components/account/DetailsModal';
import { getEventVisual } from '../utils/eventMedia';
import { formatEventDate, formatEventTime } from '../utils/eventTime';
import BookingList from '../components/account/BookingList';
import { eventWhen, eventWhere } from '../components/account/BookingCard';
import { countUpcoming, groupBookings, refundTotals, stageOf } from '../components/account/bookings';
import { HeroWave, NeonBrandTicket } from '../components/account/StageArt';
import '../components/account/accountStage.css';
import '../components/account/passes.css';
import { useDialog } from '../components/ui/DialogProvider';
import ResaleFeeLine from '../components/account/ResaleFeeLine';
import WalletDialog, { WdRows, WdSection } from '../components/account/WalletDialog';
import { currentGateCode, stampLive } from '../lib/liveQr';
import {
  AlertTriangle, ArrowRightLeft, Calendar, CalendarDays, CheckCircle2, ExternalLink, FileText, History, MapPin, RefreshCw, RotateCcw, Send, ShieldCheck, Ticket as TicketIcon, X,
} from 'lucide-react';

const API_BASE = `${import.meta.env.VITE_API_URL || 'http://localhost:5000'}/api`;

const METHOD_NAME = { STRIPE: 'Card (Stripe)', SAFEPAY: 'Safepay', JAZZCASH: 'JazzCash', EASYPAISA: 'EasyPaisa', MOCK: 'Test payment' };

/** Ticket details pop-up: what it is, when and where it is valid, when it was bought, and every reference. */
/**
 * Transfer invitations (scope 6.8): incoming ones to accept or decline, outgoing ones to cancel while pending.
 * Accepting moves the NFT on-chain first, then the ticket; the sender's QR stops working.
 */
function TransferInbox({ token, onChange }) {
  const dialog = useDialog();
  const [data, setData] = useState({ incoming: [], outgoing: [] });
  const [busy, setBusy] = useState(null);
  const load = React.useCallback(() => {
    fetch(`${API_BASE}/tickets/transfers`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json()).then((j) => j.success && setData(j.data)).catch(() => {});
  }, [token]);
  useEffect(() => { load(); }, [load]);
  const open = (r) => ['PENDING', 'PROCESSING'].includes(r.status) && (r.status === 'PROCESSING' || new Date(r.expiresAt) > new Date());
  const incoming = data.incoming.filter(open);
  const outgoing = data.outgoing.filter(open);
  if (!incoming.length && !outgoing.length) return null;
  const act = async (id, action) => {
    setBusy(id);
    try {
      const r = await fetch(`${API_BASE}/tickets/transfers/${id}/${action}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      const j = await r.json();
      dialog.alert({ tone: r.ok ? 'success' : 'error', title: r.ok ? { accept: 'Ticket received', decline: 'Transfer declined', cancel: 'Transfer cancelled' }[action] : 'Not done', message: j.message || (r.ok ? 'Done.' : 'Please try again.') });
    } finally {
      setBusy(null);
      load();
      onChange();
    }
  };
  const seatOf = (r) => r.ticket?.seat ? `${r.ticket.seat.tier?.name || ''} · ${r.ticket.seat.section || ''} ${r.ticket.seat.row ? `Row ${r.ticket.seat.row}` : ''} ${r.ticket.seat.seatNumber ? `Seat ${r.ticket.seat.seatNumber}` : ''}` : '';
  const until = (r) => new Date(r.expiresAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="p-4 rounded-2xl bg-sky-50 border border-sky-200 text-slate-800 text-xs space-y-3" role="region" aria-label="Ticket transfers waiting">
      {incoming.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-3">
          <Send className="w-4 h-4 text-sky-600 shrink-0" aria-hidden="true" />
          <div className="flex-1 min-w-[220px]"><b>{r.fromUser?.name}</b> is sending you a ticket for <b>{r.ticket?.event?.name}</b> <span className="text-slate-500">{seatOf(r)}</span>{r.status === 'PROCESSING' ? ' · moving on-chain…' : ` · accept by ${until(r)}`}</div>
          {r.status === 'PENDING' && <>
            <button type="button" className="tl-btn tl-btn--green" disabled={busy === r.id} onClick={() => act(r.id, 'accept')}>{busy === r.id ? 'Moving the NFT…' : 'Accept'}</button>
            <button type="button" className="tl-btn tl-btn--ghost" disabled={busy === r.id} onClick={() => act(r.id, 'decline')}>Decline</button>
          </>}
        </div>
      ))}
      {outgoing.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-3">
          <ArrowRightLeft className="w-4 h-4 text-sky-600 shrink-0" aria-hidden="true" />
          <div className="flex-1 min-w-[220px]">Waiting for <b>{r.toUser?.name}</b> to accept your ticket for <b>{r.ticket?.event?.name}</b>{r.status === 'PROCESSING' ? ' · moving on-chain…' : ` · until ${until(r)}`}. It stays yours until then.</div>
          {r.status === 'PENDING' && <button type="button" className="tl-btn tl-btn--ghost" disabled={busy === r.id} onClick={() => act(r.id, 'cancel')}>Cancel</button>}
        </div>
      ))}
    </div>
  );
}

/** Live read of the token from the contract (public verify endpoint); null while loading or when not on-chain. */
function useChainOwner(t) {
  const tokenId = t?.nft?.onChain ? t.nft.tokenId : null;
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!tokenId) return undefined;
    let alive = true;
    setState({ loading: true });
    fetch(`${API_BASE}/verify/nft/${tokenId}?history=0`)
      .then((r) => r.json())
      .then((j) => alive && setState(j.success ? { data: j.data } : { error: j.message || 'Could not read the blockchain' }))
      .catch(() => alive && setState({ error: 'Could not read the blockchain' }));
    return () => { alive = false; };
  }, [tokenId]);
  return state;
}

const short = (a) => (a ? `${a.slice(0, 8)}…${a.slice(-6)}` : '');
const extLink = (href, text) => (href ? <a href={href} target="_blank" rel="noopener noreferrer" className="tl-dm-link">{text} <ExternalLink className="w-3 h-3 inline" aria-hidden="true" /></a> : '');

function TicketDetails({ ticket: t, onClose }) {
  const live = useChainOwner(t);
  if (!t) return null;
  const n = t.nft || {};
  const oc = n.onChain;
  const liveOwner = live?.data?.onChain?.currentOwner;
  const ownerLine = !oc ? '' : live?.loading ? 'Reading the blockchain…' : live?.error ? `Not verified just now (${live.error})` : liveOwner
    ? `${short(liveOwner)} ${n.ownerWallet && liveOwner.toLowerCase() === n.ownerWallet.toLowerCase() ? '· your wallet (read from the contract)' : '· does NOT match your wallet'}`
    : '';
  const ev = t.event || {};
  const seat = seatParts(t.seat);
  const o = t.order || {};
  const time = formatEventTime(ev.time);
  const pkr = (n) => (n || n === 0 ? `PKR ${Number(n).toLocaleString()}` : '');
  return (
    <DetailsModal
      open
      onClose={onClose}
      image={getEventVisual(ev).imageUrl}
      kicker="Ticket details"
      title={ev.name || 'Ticket'}
      badge={{ label: stageOf(t).label, tone: stageOf(t).status === 'VALID' ? 'ok' : 'muted' }}
      subtitle={ticketRef(t.id)}
      sections={[
        { title: 'Ticket information', icon: <TicketIcon aria-hidden="true" />, rows: [
          { label: 'Enclosure', value: t.seat?.tierName },
          { label: 'Section', value: t.seat?.section },
          { label: seat.general ? 'Entry / No.' : 'Row / Seat', value: seat.general ? `General / ${seat.seat}` : `${seat.row} / ${seat.seat}` },
          { label: 'Ticket price', value: pkr(t.price) },
          { label: 'Order total', value: o.totalAmount !== t.price ? pkr(o.totalAmount) : '' },
        ] },
        { title: 'Event schedule', icon: <Calendar aria-hidden="true" />, rows: [
          { label: 'Event date', value: ev.date ? `${formatEventDate(ev.date)}${time ? `, ${time}` : ''}` : 'Date to be announced' },
          { label: 'Order placed', value: when(o.orderedAt) },
          { label: 'Payment confirmed', value: o.status === 'SUCCESSFUL' ? when(o.paidAt) : '' },
          { label: 'Checked in', value: when(t.checkedInAt) },
        ] },
        { title: 'Venue', icon: <MapPin aria-hidden="true" />, rows: [
          { label: 'Venue', value: ev.venue },
          { label: 'City', value: ev.city },
          { label: 'Gate used', value: t.gate },
        ] },
        { title: 'Payment & references', icon: <FileText aria-hidden="true" />, rows: [
          { label: 'Ticket reference', value: ticketRef(t.id), copy: ticketRef(t.id), mono: true },
          { label: 'Manual entry code', value: t.qr?.manualCode, copy: t.qr?.manualCode, mono: true },
          { label: 'Ticket ID', value: t.id, copy: t.id, mono: true },
          { label: 'Order ID', value: o.id, copy: o.id, mono: true },
          { label: 'Invoice', value: o.invoiceNumber, copy: o.invoiceNumber, mono: true },
          { label: 'Paid with', value: METHOD_NAME[o.paymentMethod] || o.paymentMethod },
          { label: 'Transaction', value: o.transactionId, copy: o.transactionId, mono: true },
          { label: 'Refund', value: t.refund ? `${pkr(t.refund.amount)} · ${t.refund.toYou ? stageOf(t).label : 'to the person who paid'}` : '' },
          { label: 'Refunded on', value: when(t.refund?.processedAt) },
          { label: 'Refund reference', value: t.refund?.reference, copy: t.refund?.reference, mono: true },
        ] },
        { title: 'NFT ownership', icon: <ShieldCheck aria-hidden="true" />, rows: [
          { label: 'NFT status', value: n.mintLabel },
          { label: 'Network', value: n.network },
          { label: 'Token', value: oc ? `#${n.tokenId}` : n.simulated && n.tokenId ? `#${n.tokenId} (demo, not on-chain)` : '' },
          { label: 'Contract', value: oc?.contractAddress, copy: oc?.contractAddress, mono: true },
          { label: 'Mint transaction', value: oc?.mintTxHash, copy: oc?.mintTxHash, mono: true },
          { label: 'Your wallet', value: oc ? n.ownerWallet : '', copy: oc ? n.ownerWallet : '', mono: true },
          { label: 'On-chain owner now', value: ownerLine },
          { label: 'Used on-chain', value: oc?.usedTxHash ? when(oc.usedAt) : '' },
          { label: 'Invalidated on-chain', value: oc?.invalidateTxHash ? `${when(oc.invalidatedAt)}${oc.invalidateReason ? ` · ${oc.invalidateReason}` : ''}` : '' },
          { label: 'Independent check', value: oc ? <span>{oc.verifyPath && <Link to={oc.verifyPath} className="tl-dm-link">Verify publicly</Link>}{oc.tokenUrl && <> · {extLink(oc.tokenUrl, 'Block explorer')}</>}</span> : '' },
        ] },
      ]}
      footer={<span>Quote the ticket reference or the transaction to support. The QR on this ticket stops working after a transfer or resale.</span>}
    />
  );
}

/** One side of the transfer log: the event, the other person and the date of each move. */
function TransferList({ title, tone, who, rows, person }) {
  if (!rows.length) return null;
  return (
    <WdSection title={`${title} (${rows.length})`}>
      <ol className="tl-wd-history">
        {rows.map((r) => (
          <li key={r.id}>
            <div className="tl-wd-history-top">
              <strong>{r.ticket?.event?.name || 'Ticket'}</strong>
              <span className={`tl-wd-pill is-${tone}`}>{title}</span>
            </div>
            <WdRows rows={[
              { label: who, value: [person(r)?.name, person(r)?.email && `(${person(r).email})`].filter(Boolean).join(' ') },
              { label: 'Date', value: new Date(r.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) },
            ]} />
          </li>
        ))}
      </ol>
    </WdSection>
  );
}

export default function DigitalWallet() {
  const dialog = useDialog();
  const { user, token } = useAuth();
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [downloadingId, setDownloadingId] = useState(null);
  // Strict entry (rotating QR, no printing, ID check) and whether the CNIC's last 4 digits are on the profile
  const [strictInfo, setStrictInfo] = useState(null);
  const [idLast4Set, setIdLast4Set] = useState(true);
  const [detailsTicket, setDetailsTicket] = useState(null);
  const [expandedPayloadId, setExpandedPayloadId] = useState(null);
  const [qrVerifyResult, setQrVerifyResult] = useState(null);
  const [verifyingId, setVerifyingId] = useState(null);

  // Transfer Modal State
  const [transferModalTicket, setTransferModalTicket] = useState(null);
  const [recipientEmail, setRecipientEmail] = useState('');
  const [transferSubmitting, setTransferSubmitting] = useState(false);
  const [transferError, setTransferError] = useState('');

  // Resale Modal State
  const [resaleModalTicket, setResaleModalTicket] = useState(null);
  const [resalePriceInput, setResalePriceInput] = useState('');
  const [resaleSubmitting, setResaleSubmitting] = useState(false);
  const [resaleError, setResaleError] = useState('');

  // Provenance / Transfer History Modal State
  const [historyModalTicket, setHistoryModalTicket] = useState(null);
  const [transferHistoryList, setTransferHistoryList] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // My Transfers Global Modal State
  const [showMyTransfersModal, setShowMyTransfersModal] = useState(false);
  const [myTransfersData, setMyTransfersData] = useState({ sent: [], received: [] });
  const [myTransfersLoading, setMyTransfersLoading] = useState(false);

  // Live check-in: the pass greys out the moment it's scanned at the gate ("Used at 7:42 PM, Gate B")
  useEffect(() => {
    if (!user?.id) return undefined;
    const socket = connectSocket();
    socket.on('connect', () => socket.emit('join_user_room', user.id));
    socket.on('ticket:checked-in', ({ ticketId, checkedInAt, gate }) => {
      setTickets((list) => list.map((t) => (t.id === ticketId ? { ...t, status: 'SCANNED', checkedInAt, gate, states: { ...t.states, stage: { status: 'CHECKED_IN', tab: 'upcoming', label: 'Checked in' } } } : t)));
    });
    return () => socket.disconnect();
  }, [user?.id]);

  const fetchWallet = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`${API_BASE}/tickets/wallet`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Failed to fetch tickets');

      // The arrival time lets the rotating QR correct this phone's clock by the server's (lib/liveQr.js)
      const receivedAt = Date.now();
      const loadedTickets = (data.data?.tickets || []).map((t) => stampLive(t, receivedAt));
      setStrictInfo(data.data?.strictEntry || null);
      setIdLast4Set(data.data?.idLast4Set !== false);
      // Sort: ACTIVE tickets first, then SCANNED, then RESOLD
      loadedTickets.sort((a, b) => {
        if (a.status === 'ACTIVE' && b.status !== 'ACTIVE') return -1;
        if (a.status !== 'ACTIVE' && b.status === 'ACTIVE') return 1;
        return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
      });

      setTickets(loadedTickets);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (token) {
      fetchWallet();
    }
  }, [token]);


  // format: 'a4' (full pass) or 'standard' (3.5 × 2 in ticket)
  const handleDownloadPDF = async (ticket, format = 'a4') => {
    setDownloadingId(ticket.id);
    try {
      const res = await fetch(`${API_BASE}/tickets/${ticket.id}/pdf?format=${format === 'standard' ? 'standard' : 'a4'}`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message || 'Failed to generate PDF ticket');
      }

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `TicketLedger-${ticket.event?.name?.replace(/[^a-zA-Z0-9]/g, '_') || 'Pass'}-${format === 'standard' ? 'ticket-' : ''}${ticket.id.slice(0, 6)}.pdf`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err) {
      dialog.alert({ tone: 'error', title: 'Download failed', message: err.message });
    } finally {
      setDownloadingId(null);
    }
  };

  const handleSimulateGateScan = async (ticket) => {
    setVerifyingId(ticket.id);
    setQrVerifyResult(null);
    try {
      const res = await fetch(`${API_BASE}/tickets/verify-qr`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ payload: currentGateCode(ticket.qr) || ticket.qr.code }),
      });
      const data = await res.json();
      setQrVerifyResult({
        ticketId: ticket.id,
        valid: data.valid ?? data.success,
        reason: data.reason,
        message: data.message,
      });
    } catch (err) {
      setQrVerifyResult({
        ticketId: ticket.id,
        valid: false,
        reason: 'NETWORK_ERROR',
        message: err.message,
      });
    } finally {
      setVerifyingId(null);
    }
  };

  // 1. Submit Direct P2P Transfer
  const handleExecuteTransfer = async (e) => {
    e.preventDefault();
    if (!transferModalTicket || !recipientEmail) return;

    setTransferSubmitting(true);
    setTransferError('');

    try {
      const res = await fetch(`${API_BASE}/tickets/transfer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ticketId: transferModalTicket.id,
          recipientEmail: recipientEmail.trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || 'Transfer failed');
      }

      const who = data.data?.recipient?.name || recipientEmail;
      setSuccessMessage(`Transfer sent to ${who}. The ticket stays yours until they accept.`);
      dialog.alert({ tone: 'success', title: 'Transfer sent', message: `${who} has been asked to accept the ticket. It stays yours, with a working QR, until they accept; then its NFT moves to their wallet, they get a new QR and yours stops working. You can cancel the request from your wallet until then.` });
      setTransferModalTicket(null);
      setRecipientEmail('');
      fetchWallet();
      setTimeout(() => setSuccessMessage(''), 8000);
    } catch (err) {
      setTransferError(err.message);
    } finally {
      setTransferSubmitting(false);
    }
  };

  // 2. Submit Resale Listing with 110% Anti-Scalping cap check
  const handleExecuteResaleListing = async (e) => {
    e.preventDefault();
    if (!resaleModalTicket || !resalePriceInput) return;

    setResaleSubmitting(true);
    setResaleError('');

    try {
      const price = parseFloat(resalePriceInput);
      const original = Number(resaleModalTicket.price);
      const maxAllowed = Math.floor(original * 1.10);

      if (price > maxAllowed) {
        throw new Error(`Anti-scalping rule: Maximum allowed resale price is Rs. ${maxAllowed.toLocaleString()} (110% of face value).`);
      }

      const res = await fetch(`${API_BASE}/resale/list`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ticketId: resaleModalTicket.id,
          resalePrice: price,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || 'Listing failed');
      }

      setSuccessMessage(`✓ Ticket listed on secondary marketplace for Rs. ${price.toLocaleString()}! Fans on the waitlist have received instant notifications.`);
      dialog.alert({ tone: 'success', title: 'Listed for resale', message: data.message || `Your ticket is on fan resale for Rs. ${price.toLocaleString()}. We’ll email you when it sells.` });
      setResaleModalTicket(null);
      setResalePriceInput('');
      fetchWallet();
      setTimeout(() => setSuccessMessage(''), 8000);
    } catch (err) {
      setResaleError(err.message);
    } finally {
      setResaleSubmitting(false);
    }
  };

  // 3. Open Ticket Transfer History / Provenance Modal
  const handleOpenTicketHistory = async (ticket) => {
    setHistoryModalTicket(ticket);
    setHistoryLoading(true);
    setTransferHistoryList([]);

    try {
      const res = await fetch(`${API_BASE}/tickets/${ticket.id}/transfer-history`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.ok) {
        setTransferHistoryList(data.data?.history || []);
      }
    } catch (err) {
      console.error('Error fetching ticket history:', err);
    } finally {
      setHistoryLoading(false);
    }
  };

  // 4. Open My Overall Transfers Modal
  const handleOpenMyTransfers = async () => {
    setShowMyTransfersModal(true);
    setMyTransfersLoading(true);

    try {
      const res = await fetch(`${API_BASE}/tickets/my-transfers`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.ok) {
        setMyTransfersData({
          sent: data.data?.sent || [],
          received: data.data?.received || [],
        });
      }
    } catch (err) {
      console.error('Error fetching my transfers:', err);
    } finally {
      setMyTransfersLoading(false);
    }
  };

  // One card per booking; the pop-up holds its gate passes (QR, download, transfer, resale, history)
  const [openKey, setOpenKey] = useState(null);
  const [view, setView] = useState('');
  const bookings = useMemo(() => groupBookings(tickets), [tickets]);
  const opened = bookings.find((b) => b.key === openKey) || null;
  const firstLoad = loading && tickets.length === 0;
  const refunded = refundTotals(tickets).sent;
  // A pop-up opened from a pass takes the passes' place; closing it comes back to them
  const passesShown = opened && !detailsTicket && !transferModalTicket && !resaleModalTicket && !historyModalTicket;

  return (
    <AccountShell
      scrollScenes={false}
      className="tl-acct--stage is-one-line"
      title={['Your', 'tickets']}
      tagline="Scan. Verify. Enjoy."
      intro="Your gate passes in one place. Open a booking for its QR codes, to download it, or to send a ticket to a friend."
      image={HERO_IMAGE.src}
      heroArt={<><NeonBrandTicket /><HeroWave /></>}
      stats={firstLoad ? [] : [
        { value: tickets.length, label: 'Total Tickets', icon: TicketIcon },
        { value: countUpcoming(bookings), label: 'Upcoming Events', icon: CalendarDays },
        ...(refunded ? [{ value: `PKR ${refunded.toLocaleString('en-PK')}`, label: 'Refunded', icon: RotateCcw }] : []),
      ]}
      actions={
        <>
          <Link to="/events" className="tl-stage-btn is-outline">View All Events</Link>
          <button type="button" onClick={handleOpenMyTransfers} className="tl-stage-btn is-outline">Transfer Log</button>
        </>
      }
      contentKey={`${firstLoad}-${view}-${tickets.length}-${Boolean(error)}-${Boolean(successMessage)}`}
    >
    <AccountSection
      id="tl-passes"
      kicker="Your tickets"
      title="Your Tickets"
      aside="Manage and view all your booked tickets."
    >
      <div className="space-y-5 tl-wallet-notes">
        <TransferInbox token={token} onChange={fetchWallet} />

        {strictInfo?.on && !idLast4Set && tickets.some((t) => t.status === 'ACTIVE') && (
          <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-center gap-3">
            <ShieldCheck className="w-5 h-5 text-amber-600 shrink-0" />
            <div>
              <strong>Bring your CNIC to the gate.</strong> Staff check the name on your ticket against your ID. Add your CNIC’s last 4 digits in your{' '}
              <Link to="/profile" className="underline font-semibold">profile</Link> so they can match it quickly.
            </div>
          </div>
        )}

        {successMessage && (
          <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs flex items-center justify-between gap-3 shadow-sm">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-[#16a34a] shrink-0" />
              <div className="font-semibold">{successMessage}</div>
            </div>
            <button type="button" onClick={() => setSuccessMessage('')} aria-label="Dismiss" className="text-emerald-700 hover:text-emerald-950">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {error && (
          <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0" />
            <div>{error}</div>
          </div>
        )}
      </div>

      {firstLoad ? (
        <div className="tl-acct-loading">
          <RefreshCw className="w-10 h-10 text-[#22c55e] animate-spin" />
          <p>Loading your tickets...</p>
        </div>
      ) : tickets.length === 0 ? (!error && (
        <div className="tl-stage-empty">
          <span className="tl-stage-empty-icon" aria-hidden="true"><TicketIcon /></span>
          <h3>No Tickets Yet</h3>
          <p>When you book an event, your tickets and their entry QR codes show up here.</p>
          <Link to="/events" className="tl-stage-btn">Explore Events</Link>
        </div>
      )) : (
        <BookingList bookings={bookings} onOpen={setOpenKey} onView={setView} openLabel="View Ticket" />
      )}
    </AccountSection>

    <AccountPortal>
      <div>
        {passesShown && (
          <WalletDialog
            className="is-passes"
            kicker={opened.status.label}
            title={opened.event.name}
            subtitle={`${[eventWhen(opened.event), eventWhere(opened.event)].filter(Boolean).join(' · ')}.${opened.upcoming ? ' Only the current holder’s QR works: a transfer or resale replaces it.' : ''}`}
            onClose={() => setOpenKey(null)}
            footer={<button type="button" className="tl-wd-btn is-cancel" onClick={() => setOpenKey(null)}>Close</button>}
          >
            <div className="tl-passes">
              {opened.tickets.map((t) => (
                <WalletPass
                  key={t.id}
                  ticket={t}
                  downloading={downloadingId === t.id}
                  verifying={verifyingId === t.id}
                  verifyResult={qrVerifyResult?.ticketId === t.id ? qrVerifyResult : null}
                  payloadOpen={expandedPayloadId === t.id}
                  onDownload={(format) => handleDownloadPDF(t, format)}
                  onDetails={() => setDetailsTicket(t)}
                  onTransfer={() => {
                    setTransferModalTicket(t);
                    setRecipientEmail('');
                    setTransferError('');
                  }}
                  onResale={() => {
                    setResaleModalTicket(t);
                    setResalePriceInput(String(t.price));
                    setResaleError('');
                  }}
                  onHistory={() => handleOpenTicketHistory(t)}
                  onVerify={() => handleSimulateGateScan(t)}
                  onTogglePayload={() => setExpandedPayloadId(expandedPayloadId === t.id ? null : t.id)}
                  strict={Boolean(strictInfo?.on)}
                  onQrRunningLow={fetchWallet}
                />
              ))}
            </div>
          </WalletDialog>
        )}
        <TicketDetails ticket={detailsTicket} onClose={() => setDetailsTicket(null)} />
        {/* Transfer: send the ticket to another registered customer */}
        {transferModalTicket && (
          <WalletDialog
            kicker="Transfer ticket"
            title={transferModalTicket.event?.name}
            subtitle="Send this ticket to another TicketLedger customer."
            busy={transferSubmitting}
            onClose={() => setTransferModalTicket(null)}
            onSubmit={() => handleExecuteTransfer({ preventDefault() {} })}
            footer={(
              <>
                <button type="button" className="tl-wd-btn is-cancel" onClick={() => setTransferModalTicket(null)} disabled={transferSubmitting}>Cancel</button>
                <button type="submit" className="tl-wd-btn is-primary" disabled={transferSubmitting || !recipientEmail}>{transferSubmitting ? 'Sending…' : 'Send transfer request'}</button>
              </>
            )}
          >
            <WdSection title="Ticket">
              <WdRows rows={[
                { label: 'Ticket type', value: transferModalTicket.seat?.tierName },
                { label: 'Seat', value: [transferModalTicket.seat?.section && `Section ${transferModalTicket.seat.section}`, transferModalTicket.seat?.row && `Row ${transferModalTicket.seat.row}`, transferModalTicket.seat?.seatNumber && `Seat ${transferModalTicket.seat.seatNumber}`].filter(Boolean).join(' · ') },
                { label: 'NFT', value: transferModalTicket.nft?.onChain ? `#${transferModalTicket.nft.tokenId} · ${transferModalTicket.nft.mintLabel}` : transferModalTicket.nft?.mintLabel || 'Pending' },
              ]} />
            </WdSection>
            <WdSection title="How it works">
              <p>They're asked to accept. Until they do, the ticket stays yours and you can cancel. When they accept, the NFT moves to their wallet, <strong>your QR stops working</strong> and they get a new QR and entry code.</p>
            </WdSection>
            <WdSection title="Recipient">
              <label className="tl-wd-field">
                <span>Their registered email</span>
                <input type="email" required value={recipientEmail} onChange={(e) => setRecipientEmail(e.target.value)} placeholder="friend@example.com" autoComplete="off" />
                <small>They need a TicketLedger account with this email.</small>
              </label>
            </WdSection>
            {transferError && <p className="tl-wd-alert" role="alert">{transferError}</p>}
          </WalletDialog>
        )}

        {/* List for resale (at most 110% of the face value) */}
        {resaleModalTicket && (
          <WalletDialog
            kicker="List for resale"
            title={resaleModalTicket.event?.name}
            subtitle="Sell this ticket to another fan on TicketLedger's fan resale."
            busy={resaleSubmitting}
            onClose={() => setResaleModalTicket(null)}
            onSubmit={() => handleExecuteResaleListing({ preventDefault() {} })}
            footer={(
              <>
                <button type="button" className="tl-wd-btn is-cancel" onClick={() => setResaleModalTicket(null)} disabled={resaleSubmitting}>Cancel</button>
                <button type="submit" className="tl-wd-btn is-primary" disabled={resaleSubmitting || !resalePriceInput}>{resaleSubmitting ? 'Publishing…' : 'Publish listing'}</button>
              </>
            )}
          >
            <WdSection title="Price limits">
              <WdRows rows={[
                { label: 'Face value', value: `PKR ${Number(resaleModalTicket.price).toLocaleString()}` },
                { label: 'Highest price (110%)', value: `PKR ${Math.floor(Number(resaleModalTicket.price) * 1.1).toLocaleString()}`, tone: 'green' },
              ]} />
            </WdSection>
            <WdSection title="Your price">
              <label className="tl-wd-field">
                <span>Listing price (PKR)</span>
                <input type="number" min="1" max={Math.floor(Number(resaleModalTicket.price) * 1.1)} required value={resalePriceInput} onChange={(e) => setResalePriceInput(e.target.value)} />
                <span className="tl-wd-hint"><small>Lowest: PKR 1</small><small>Highest: PKR {Math.floor(Number(resaleModalTicket.price) * 1.1).toLocaleString()}</small></span>
              </label>
              <ResaleFeeLine price={resalePriceInput} rows />
            </WdSection>
            <WdSection title="Good to know">
              <p>The 110% limit is checked here and again by the NFT contract when the ticket moves. <strong>Fans on the waitlist get first access</strong>, one at a time; the buyer pays through Safepay.</p>
            </WdSection>
            {resaleError && <p className="tl-wd-alert" role="alert">{resaleError}</p>}
          </WalletDialog>
        )}

        {/* Ownership history: every move of this ticket */}
        {historyModalTicket && (
          <WalletDialog
            wide
            kicker="Ownership history"
            title={historyModalTicket.event?.name}
            subtitle="Every time this ticket changed hands. Each move gives the new holder a new QR."
            onClose={() => setHistoryModalTicket(null)}
            footer={<button type="button" className="tl-wd-btn is-cancel" onClick={() => setHistoryModalTicket(null)}>Close</button>}
          >
            <WdSection title="Moves">
              {historyLoading ? (
                <p>Loading the history…</p>
              ) : transferHistoryList.length === 0 ? (
                <div className="tl-wd-empty">
                  <b>Still with the first buyer</b>
                  <p>This ticket hasn't been transferred or resold.</p>
                </div>
              ) : (
                <ol className="tl-wd-history">
                  {transferHistoryList.map((h, idx) => (
                    <li key={h.id || idx}>
                      <div className="tl-wd-history-top">
                        <span className={`tl-wd-pill ${h.transferType === 'DIRECT_TRANSFER' ? 'is-blue' : 'is-green'}`}>{h.transferType === 'DIRECT_TRANSFER' ? 'Transfer' : 'Resale'}</span>
                        <time dateTime={h.createdAt}>{new Date(h.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
                      </div>
                      <WdRows rows={[
                        { label: 'From', value: h.fromUser?.name || 'Seller' },
                        { label: 'To', value: h.toUser?.name || 'Buyer' },
                        h.price > 0 && { label: 'Price', value: `PKR ${Number(h.price).toLocaleString()}`, tone: 'green' },
                        h.txHash && { label: 'Transaction', value: `${h.txHash.slice(0, 18)}…`, tone: 'mono' },
                        h.newNonce && { label: 'New QR issued', value: `${h.newNonce.slice(0, 12)}…`, tone: 'mono' },
                      ]} />
                    </li>
                  ))}
                </ol>
              )}
            </WdSection>
          </WalletDialog>
        )}

        {/* Transfer log: every ticket sent or received (transfers and resales) */}
        {showMyTransfersModal && (
          <WalletDialog
            wide
            kicker="Transfer log"
            title="Tickets sent and received"
            subtitle="Every ticket you sent to someone, or got from someone, by transfer or resale."
            onClose={() => setShowMyTransfersModal(false)}
            footer={<button type="button" className="tl-wd-btn is-cancel" onClick={() => setShowMyTransfersModal(false)}>Close</button>}
          >
            {myTransfersLoading ? (
              <div className="tl-wd-empty"><p>Loading your transfers…</p></div>
            ) : myTransfersData.sent.length + myTransfersData.received.length === 0 ? (
              <div className="tl-wd-empty">
                <History className="tl-wd-empty-icon" aria-hidden="true" />
                <b>No transfers yet</b>
                <p>Tickets you send to a friend, or receive from one, are listed here.</p>
              </div>
            ) : (
              <>
                <TransferList title="Received" tone="green" who="From" rows={myTransfersData.received} person={(r) => r.fromUser} />
                <TransferList title="Sent" tone="blue" who="To" rows={myTransfersData.sent} person={(r) => r.toUser} />
              </>
            )}
          </WalletDialog>
        )}

      </div>
    </AccountPortal>
    </AccountShell>
  );
}
