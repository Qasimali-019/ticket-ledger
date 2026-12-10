import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { useAuth } from '../context/AuthContext';
import AccountShell, { AccountSection, AccountPortal } from '../components/account/AccountShell';
import { HERO_CROWD_IMAGE } from '../components/home/homeData';
import { HeroWave, NeonBrandTicket } from '../components/account/StageArt';
import BookingList from '../components/account/BookingList';
import NftBookingDialog from '../components/account/NftBookingDialog';
import { countUpcoming, groupBookings } from '../components/account/bookings';
import '../components/account/accountStage.css';
import { useDialog } from '../components/ui/DialogProvider';
import ResaleFeeLine from '../components/account/ResaleFeeLine';
import WalletDialog, { WdRows, WdSection } from '../components/account/WalletDialog';
import { AlertTriangle, CalendarDays, RefreshCw, Ticket } from 'lucide-react';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

export default function MyNFTTickets() {
  const dialog = useDialog();
  const { token } = useAuth();
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selectedTicketForExplorer, setSelectedTicketForExplorer] = useState(null);

  // Resale states
  const [selectedTicketForResale, setSelectedTicketForResale] = useState(null);
  const [resalePriceInput, setResalePriceInput] = useState('');
  const [resaleLoading, setResaleLoading] = useState(false);
  const [resaleSuccessMsg, setResaleSuccessMsg] = useState('');
  const [resaleErrorMsg, setResaleErrorMsg] = useState('');
  const [cancellingListingId, setCancellingListingId] = useState(null);

  const fetchNFTs = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await axios.get(`${API_BASE_URL}/api/tickets/my-nfts`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (res.data.success) {
        setTickets(res.data.data.tickets);
      }
    } catch (err) {
      console.error('Error fetching NFT tickets:', err);
      setError(err.response?.data?.message || 'Failed to load Web3 NFT tickets.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchNFTs();
  }, [token]);

  const handleOpenResaleModal = (ticket) => {
    setSelectedTicketForResale(ticket);
    setResalePriceInput(ticket.price);
    setResaleSuccessMsg('');
    setResaleErrorMsg('');
  };

  const handleListTicket = async (e) => {
    e.preventDefault();
    if (!selectedTicketForResale) return;

    const price = Number(resalePriceInput);
    if (!price || price <= 0) {
      setResaleErrorMsg('Please enter a valid resale price');
      return;
    }

    if (price > selectedTicketForResale.resalePriceCap) {
      setResaleErrorMsg(`Anti-scalping violation: Price cannot exceed Rs. ${selectedTicketForResale.resalePriceCap.toLocaleString()} (110% cap)`);
      return;
    }

    setResaleLoading(true);
    setResaleErrorMsg('');
    try {
      const res = await axios.post(
        `${API_BASE_URL}/api/resale/list`,
        {
          ticketId: selectedTicketForResale.id,
          resalePrice: price,
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      if (res.data.success) {
        setResaleSuccessMsg('Ticket successfully listed on secondary marketplace!');
        dialog.alert({ tone: 'success', title: 'Listed for resale', message: res.data.message || 'Your ticket is on fan resale. We’ll email you when it sells.' });
        fetchNFTs();
        setTimeout(() => {
          setSelectedTicketForResale(null);
        }, 1500);
      }
    } catch (err) {
      setResaleErrorMsg(err.response?.data?.message || 'Failed to list ticket for resale.');
    } finally {
      setResaleLoading(false);
    }
  };

  const handleCancelListing = async (listingId) => {
    if (!(await dialog.confirm({ title: 'Cancel this resale listing?', message: 'The ticket comes back to your wallet as an active pass.', confirmLabel: 'Cancel listing', cancelLabel: 'Keep listing', tone: 'warning' }))) return;

    setCancellingListingId(listingId);
    try {
      await axios.post(
        `${API_BASE_URL}/api/resale/cancel/${listingId}`,
        {},
        { headers: { Authorization: `Bearer ${token}` } }
      );
      fetchNFTs();
    } catch (err) {
      dialog.alert({ tone: 'error', title: 'Couldn’t cancel the listing', message: err.response?.data?.message || 'Please try again.' });
    } finally {
      setCancellingListingId(null);
    }
  };

  // A listing paused because the event moved goes back on the market with the new date
  const handleRelist = async (listingId) => {
    if (!(await dialog.confirm({ title: 'Relist this ticket?', message: 'Buyers will see the event’s new date. The price stays the same.', confirmLabel: 'Relist', cancelLabel: 'Not now', tone: 'info' }))) return;
    setCancellingListingId(listingId);
    try {
      await axios.post(`${API_BASE_URL}/api/resale/relist/${listingId}`, {}, { headers: { Authorization: `Bearer ${token}` } });
      fetchNFTs();
    } catch (err) {
      dialog.alert({ tone: 'error', title: 'Couldn’t relist the ticket', message: err.response?.data?.message || 'Please try again.' });
    } finally {
      setCancellingListingId(null);
    }
  };

  // One card per booking; the pop-up holds its tickets (resale, on-chain receipts)
  const [view, setView] = useState('');
  const [openKey, setOpenKey] = useState(null);
  const bookings = useMemo(() => groupBookings(tickets), [tickets]);
  const opened = bookings.find((b) => b.key === openKey) || null;
  const firstLoad = loading && tickets.length === 0;

  return (
    <AccountShell
      scrollScenes={false}
      className="tl-acct--stage tl-acct--nfts"
      title={['On-chain', 'tickets']}
      tagline="Real. Verified. Yours."
      intro="All your ticket purchases, bookings and on-chain records in one place."
      image={HERO_CROWD_IMAGE}
      heroArt={<><NeonBrandTicket /><HeroWave /></>}
      stats={firstLoad ? [] : [
        { value: tickets.length, label: 'Total Tickets', icon: Ticket },
        { value: countUpcoming(bookings), label: 'Upcoming Events', icon: CalendarDays },
      ]}
      actions={<Link to="/events" className="tl-stage-btn is-outline">View All Events</Link>}
      contentKey={`${firstLoad}-${view}-${tickets.length}-${Boolean(error)}`}
    >
    <AccountSection
      id="tl-nfts"
      kicker="Your tickets"
      title="Your Tickets"
      aside="Manage and view all your booked tickets."
    >
      {error && (
        <div className="p-4 mb-5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0" />
          <div>{error}</div>
        </div>
      )}

      {firstLoad ? (
        <div className="tl-acct-loading">
          <RefreshCw className="w-10 h-10 text-[#22c55e] animate-spin" />
          <p>Loading your tickets...</p>
        </div>
      ) : tickets.length === 0 ? (!error && (
        <div className="tl-stage-empty">
          <span className="tl-stage-empty-icon" aria-hidden="true"><Ticket /></span>
          <h3>No Tickets Yet</h3>
          <p>When you book an event, your tickets and their on-chain records show up here.</p>
          <Link to="/events" className="tl-stage-btn">Explore Events</Link>
        </div>
      )) : (
        <BookingList bookings={bookings} onOpen={setOpenKey} onView={setView} />
      )}
    </AccountSection>

      <AccountPortal>
      {/* One booking's tickets. A pop-up opened from it takes its place; closing that comes back here */}
      {opened && !selectedTicketForExplorer && !selectedTicketForResale && (
        <NftBookingDialog
          booking={opened}
          busyListing={cancellingListingId}
          onClose={() => setOpenKey(null)}
          onList={handleOpenResaleModal}
          onCancelListing={handleCancelListing}
          onRelist={handleRelist}
          onReceipt={setSelectedTicketForExplorer}
        />
      )}
      {/* Built-in TicketLedger On-Chain Explorer Modal */}
      {selectedTicketForExplorer && (() => {
        const b = selectedTicketForExplorer.blockchain || {};
        const s = selectedTicketForExplorer.seat || {};
        return (
          <WalletDialog
            kicker="TicketLedger Explorer · Polygon Amoy"
            title={selectedTicketForExplorer.event?.name || 'On-chain record'}
            subtitle={b.mintStatus === 'VERIFIED' ? 'Verified on-chain record: ownership was read back from the contract.' : 'On-chain record of this ticket.'}
            onClose={() => setSelectedTicketForExplorer(null)}
            footer={<button type="button" className="tl-wd-btn is-cancel" onClick={() => setSelectedTicketForExplorer(null)}>Close receipt</button>}
          >
            <WdSection title="NFT">
              <WdRows rows={[
                { label: 'NFT status', value: b.mintLabel, tone: b.mintStatus === 'VERIFIED' ? 'green' : undefined },
                { label: 'Token ID', value: b.tokenId != null ? `#${b.tokenId}` : null },
                { label: 'Ticket', value: selectedTicketForExplorer.states?.entry?.label },
                { label: 'Seat', value: [s.section && `Section ${s.section}`, s.row && `Row ${s.row}`, s.seatNumber && `Seat ${s.seatNumber}`].filter(Boolean).join(' · ') },
                { label: 'Resale cap', value: selectedTicketForExplorer.resalePriceCap != null ? `Rs. ${Number(selectedTicketForExplorer.resalePriceCap).toLocaleString()} (max 110%)` : null, tone: 'green' },
              ]} />
            </WdSection>
            <WdSection title="On-chain references">
              <WdRows rows={[
                { label: 'Transaction', value: b.txHash, tone: 'mono' },
                { label: 'Contract', value: b.contractAddress, tone: 'mono' },
                { label: 'Owner wallet', value: b.ownerWallet, tone: 'mono' },
              ]} />
            </WdSection>
            <WdSection title="Smart contract">
              <p>Contract <strong>TicketLedgerNFT.sol</strong> compiled with Solidity 0.8.24 (Cancun EVM). Passed all 6/6 Hardhat automated test cases with cryptographic seat uniqueness and anti-scalping ceiling enforcement.</p>
            </WdSection>
          </WalletDialog>
        );
      })()}

      {/* List for resale (at most 110% of the face value) */}
      {selectedTicketForResale && (() => {
        const t = selectedTicketForResale;
        const price = Number(resalePriceInput);
        const over = price > Number(t.resalePriceCap);
        const close = () => setSelectedTicketForResale(null);
        if (resaleSuccessMsg) {
          return (
            <WalletDialog kicker="List for resale" title={resaleSuccessMsg} subtitle="Your ticket is now on Fan Resale. When it sells, the money comes to you and your QR stops working." onClose={close}
              footer={<><button type="button" className="tl-wd-btn is-cancel" onClick={close}>Close</button><Link to="/resale" className="tl-wd-btn is-primary">View on Fan Resale</Link></>}>
              <WdSection title="Listing"><WdRows rows={[{ label: 'Ticket', value: t.event?.name }, { label: 'Price', value: price ? `Rs. ${price.toLocaleString()}` : null, tone: 'green' }]} /></WdSection>
            </WalletDialog>
          );
        }
        return (
          <WalletDialog
            kicker="List for resale"
            title={t.event?.name}
            subtitle="Sell this ticket to another fan on TicketLedger's fan resale."
            busy={resaleLoading}
            onClose={close}
            onSubmit={() => handleListTicket({ preventDefault() {} })}
            footer={(
              <>
                <button type="button" className="tl-wd-btn is-cancel" onClick={close} disabled={resaleLoading}>Cancel</button>
                <button type="submit" className="tl-wd-btn is-primary" disabled={resaleLoading || !price || over}>{resaleLoading ? 'Publishing…' : 'Publish listing'}</button>
              </>
            )}
          >
            <WdSection title="Ticket">
              <WdRows rows={[
                { label: 'Venue', value: [t.event?.venue, t.event?.city].filter(Boolean).join(', ') },
                { label: 'Seat', value: [t.seat?.tierName, t.seat?.row && `Row ${t.seat.row}`, t.seat?.seatNumber && `Seat ${t.seat.seatNumber}`].filter(Boolean).join(' · ') },
                { label: 'Face value', value: `Rs. ${Number(t.price).toLocaleString()}` },
                { label: 'Highest price (110%)', value: `Rs. ${Number(t.resalePriceCap).toLocaleString()}`, tone: 'green' },
              ]} />
            </WdSection>
            <WdSection title="Your price">
              <label className="tl-wd-field">
                <span>Listing price (PKR)</span>
                <input type="number" min="1" max={t.resalePriceCap} required value={resalePriceInput} onChange={(e) => setResalePriceInput(e.target.value)} placeholder={`Up to Rs. ${t.resalePriceCap}`} />
                <span className="tl-wd-hint">
                  <small>{price > 0 ? (over ? 'Above the 110% limit' : `+${Math.round(((price - Number(t.price)) / Number(t.price)) * 100)}% on the face value`) : 'Lowest: Rs. 1'}</small>
                  <small>Highest: Rs. {Number(t.resalePriceCap).toLocaleString()}</small>
                </span>
              </label>
              <div className="tl-wd-quick">
                <button type="button" onClick={() => setResalePriceInput(t.price)}>Face value</button>
                <button type="button" onClick={() => setResalePriceInput(Math.floor(Number(t.price) * 1.05))}>+5%</button>
                <button type="button" onClick={() => setResalePriceInput(t.resalePriceCap)}>Highest (+10%)</button>
              </div>
              <ResaleFeeLine price={resalePriceInput} rows />
            </WdSection>
            <WdSection title="Good to know">
              <p>The NFT contract itself rejects any resale above 110% of the face value, to protect fans from scalpers.</p>
            </WdSection>
            {resaleErrorMsg && <p className="tl-wd-alert" role="alert">{resaleErrorMsg}</p>}
          </WalletDialog>
        );
      })()}
      </AccountPortal>
    </AccountShell>
  );
}
