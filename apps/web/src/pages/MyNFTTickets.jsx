import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { useAuth } from '../context/AuthContext';
import AccountShell, { AccountSection, AccountPortal } from '../components/account/AccountShell';
import { COLLAGE_IMAGES } from '../components/home/homeData';
import NftTicketCard from '../components/account/NftTicketCard';
import Pager, { pageOf } from '../components/dash/Pager';
import AccountSearch, { haystack, matchesQuery } from '../components/account/AccountSearch';
import '../components/account/passes.css';
import { useDialog } from '../components/ui/DialogProvider';
import ResaleFeeLine from '../components/account/ResaleFeeLine';
import WalletDialog, { WdRows, WdSection } from '../components/account/WalletDialog';
import {
  Sparkles,
  ExternalLink,
  ShieldCheck,
  Ticket,
  MapPin,
  Calendar,
  Wallet,
  RefreshCw,
  AlertTriangle,
  QrCode,
  ArrowRight,
  Copy,
  Check,
  CheckCircle2,
  X,
  FileCode,
  Layers,
  Search,
  Lock,
  Tag,
  Percent,
  ShoppingBag
} from 'lucide-react';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

export default function MyNFTTickets() {
  const dialog = useDialog();
  const { token } = useAuth();
  const [tickets, setTickets] = useState([]);
  // The wallet TicketLedger manages for the customer, where the ticket NFTs are (not a linked MetaMask)
  const [nftWallet, setNftWallet] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [copiedTx, setCopiedTx] = useState(null);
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
        setNftWallet(res.data.data.walletAddress || null);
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

  const copyToClipboard = (text, id) => {
    navigator.clipboard.writeText(text);
    setCopiedTx(id);
    setTimeout(() => setCopiedTx(null), 2000);
  };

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

  const [query, setQuery] = useState('');
  const nftText = (t) => haystack(t.event?.name, t.event?.venue, t.event?.city, t.seat?.section, t.seat?.row && `row ${t.seat.row}`, t.seat?.seatNumber && `seat ${t.seat.seatNumber}`, t.seat?.tier?.name, t.blockchain?.tokenId != null && `#${t.blockchain.tokenId} tlt ${t.blockchain.tokenId}`, t.activeResaleListing?.status === 'ACTIVE' && 'listed resale', t.status);
  const shownNfts = query.trim() ? tickets.filter((t) => matchesQuery(nftText(t), query)) : tickets;
  const [page, setPage] = useState(0);
  useEffect(() => setPage(0), [query]);
  const paged = pageOf(shownNfts, page, 5);
  const listedCount = tickets.filter((t) => t.activeResaleListing?.status === 'ACTIVE').length;

  return (
    <AccountShell
      eyebrow="My account · Polygon Amoy (ChainId 80002)"
      title={['On-chain', 'tickets']}
      intro="Your seats as ERC721 tokens, each carrying its 110% resale ceiling. List a ticket for fan resale or cancel a listing from here."
      image={COLLAGE_IMAGES[1]}
      stats={loading ? [] : [
        { value: tickets.length, label: tickets.length === 1 ? 'NFT ticket' : 'NFT tickets' },
        { value: listedCount, label: 'Listed for resale' },
      ]}
      actions={
        <>
          <div className="tl-acct-wallet">
            <Wallet className="w-4 h-4" aria-hidden="true" />
            <span>
              <small>NFT wallet (managed for you)</small>
              {nftWallet ? `0x…${nftWallet.slice(-6)}` : 'Created with your first on-chain ticket'}
            </span>
            <Link to="/wallet" className="tl-acct-wallet-link">Details</Link>
          </div>
          <Link to="/resale" className="tl-btn tl-btn--ghost">
            Fan resale <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </Link>
        </>
      }
      contentKey={`${loading}-${query}-${paged.page}-${tickets.length}-${listedCount}-${Boolean(error)}`}
    >
    <AccountSection
      id="tl-nfts"
      kicker="Smart contract verified"
      title="Your tokens"
      aside="Each card shows the token, its transaction, the owner wallet and the resale ceiling recorded for it."
    >
    <div className="space-y-6 text-slate-800 pb-32">
      {error && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0" />
          <div>{error}</div>
        </div>
      )}

      {/* NFT Grid */}
      {loading ? (
        <div className="tl-acct-loading">
          <RefreshCw className="w-10 h-10 text-purple-400 animate-spin" />
          <p>Querying Polygon Amoy testnet for ERC721 NFT tickets...</p>
        </div>
      ) : tickets.length === 0 ? (
        <div className="text-center py-16 space-y-4 max-w-md mx-auto bg-white rounded-3xl p-8 border border-slate-200 shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto text-slate-400">
            <Sparkles className="w-7 h-7 text-[#16a34a]" />
          </div>
          <h2 className="text-lg font-bold text-slate-900">No NFT Tickets Minted Yet</h2>
          <p className="text-xs text-slate-500">
            When you complete ticket checkout for an event, your seat passes are automatically minted as ERC721 NFT tokens on the Polygon Amoy testnet.
          </p>
          <Link
            to="/events"
            className="btn-eventfrog text-xs px-5 py-2.5 shadow-sm"
          >
            <span>Book Tickets on Seat Map</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      ) : (
        <>
        <AccountSearch id="nft-search" value={query} onChange={setQuery} placeholder="Search by event, venue, seat or token #" shown={shownNfts.length} total={tickets.length} noun="NFT tickets" />
        {shownNfts.length === 0 && <p className="tl-asearch-empty">No NFT ticket matches “{query.trim()}”.<button type="button" onClick={() => setQuery('')}>Clear search</button></p>}
        <div className="tl-nfts">
          {paged.rows.map((t) => (
            <NftTicketCard
              key={t.id}
              ticket={t}
              onList={() => handleOpenResaleModal(t)}
              onCancelListing={handleCancelListing}
              onRelist={handleRelist}
              cancelling={cancellingListingId === t.activeResaleListing?.id}
              onExplorer={() => setSelectedTicketForExplorer(t)}
            />
          ))}
        </div>
        <Pager page={paged.page} total={shownNfts.length} onPage={(p) => { setPage(p); document.getElementById('nft-search')?.scrollIntoView({ block: 'center' }); }} label="NFT tickets" size={5} />
        </>
      )}

      </div>
    </AccountSection>

      <AccountPortal>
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
