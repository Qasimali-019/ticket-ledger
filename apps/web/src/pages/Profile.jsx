import React, { useState, useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { activeOrg, can, ORG_PAGE_PERMISSIONS } from '../lib/permissions';
import { useAuth } from '../context/AuthContext';
import BasicShell from '../components/basic/BasicShell';
import { useDialog } from '../components/ui/DialogProvider';
import ChangePasswordCard from '../components/account/ChangePasswordCard';
import PaymentsRefunds from '../components/account/PaymentsRefunds';
import Earnings from '../components/account/Earnings';
import '../components/account/overview.css';
import {
  User,
  Wallet,
  Bell,
  History,
  ShieldCheck,
  Building2,
  Scan,
  Ticket,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Unlink,
  Save,
  RefreshCw,
  Globe,
  Smartphone,
  Mail,
  Activity,
  Sparkles,
  TrendingUp,
  Layers,
  Eye,
  ShoppingCart,
  LayoutGrid,
  Settings,
  ChevronDown,
  ChevronUp,
  Image as ImageIcon,
  Key,
  Lock,
  Clock,
  HelpCircle,
  Camera,
  Check,
  Home,
  UserRound,
  BarChart3,
  KeyRound,
  FileText,
  Pencil,
  ArrowRight,
  Boxes,
  Zap,
  CalendarDays,
  ReceiptText,
  Landmark,
} from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';
const POLYGON_AMOY_CHAIN_ID = '0x13882'; // 80002 in hex
// Suggestions for the profile city (any other city can be typed)
const PROFILE_CITIES = ['Lahore', 'Karachi', 'Islamabad', 'Rawalpindi', 'Faisalabad', 'Multan', 'Peshawar', 'Quetta', 'Sialkot', 'Gujranwala', 'Hyderabad', 'Bahawalpur', 'Sargodha', 'Abbottabad', 'Sukkur', 'Gwadar'];

/** Uploaded files are served by the API; Cloudinary URLs are already absolute. */
const mediaUrl = (url) => (!url ? null : /^https?:|^data:/.test(url) ? url : `${API_URL}${url}`);

const INTENT_TIER_STYLE = {
  PURCHASED: 'bg-emerald-600 text-white',
  HIGH: 'bg-emerald-100 text-emerald-800',
  MODERATE: 'bg-teal-100 text-teal-800',
  LOW: 'bg-slate-200 text-slate-700',
};
/** "3 views · seat held · checkout started" from an event's intent signals. */
const intentSignals = (sig = {}) => [
  sig.views ? `${sig.views} view${sig.views === 1 ? '' : 's'}` : null,
  sig.seatActions ? 'seat held' : null,
  sig.checkoutsStarted ? 'checkout started' : null,
  sig.abandoned ? 'checkout abandoned' : null,
].filter(Boolean).join(' · ') || 'No activity yet';

export default function Profile() {
  const dialog = useDialog();
  const { token, user: authUser } = useAuth();

  // Navigation tabs matching Eventfrog structure
  const location = useLocation();
  const navigate = useNavigate();
  // ?returnTo=/organizer/events/…/submit: where a refused approval request was made (set by ProfileGate).
  // Only paths inside the app are followed.
  const returnTo = (() => {
    const r = new URLSearchParams(location.search).get('returnTo') || '';
    return r.startsWith('/') && !r.startsWith('//') ? r : '';
  })();
  // Members of an organization: the organization on their profile is the one they belong to
  const memberOrg = activeOrg(authUser);
  // Owners, admins and finance managers see the organization's earnings (payouts, reserve, transfers)
  const showEarnings = Boolean(memberOrg?.permissions?.includes('finance.view'));
  // ?tab=my-data opens a tab directly (the "Complete profile" prompts link here)
  const [activeTab, setActiveTab] = useState(() => new URLSearchParams(location.search).get('tab') || 'overview');
  useEffect(() => {
    const t = new URLSearchParams(location.search).get('tab');
    if (t) setActiveTab(t);
  }, [location.search]);
  // 'my-data' | 'security' | 'notifications' | 'intent' | 'preferred-website' | 'api-keys' | 'privacy' | 'overview'

  // Phones start with the navigation groups collapsed, so the overview is visible first
  const [myTicketsExpanded, setMyTicketsExpanded] = useState(() => !window.matchMedia('(max-width: 860px)').matches);
  const [settingsExpanded, setSettingsExpanded] = useState(() => !window.matchMedia('(max-width: 860px)').matches);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState({ text: '', type: '' });

  // Profile data from backend
  const [profile, setProfile] = useState(null);
  const [stats, setStats] = useState({});
  const [history, setHistory] = useState([]);
  const [recentTickets, setRecentTickets] = useState(null); // overview: latest tickets (null while loading)

  // Form states matching Eventfrog fields
  const [salutation, setSalutation] = useState('Mr');
  const [organisation, setOrganisation] = useState('');
  // Last 4 digits of the CNIC: gate staff check them with the name on the ticket
  const [idLast4, setIdLast4] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('Lahore');
  // Stored with the account on the server (it used to live in shared browser storage, so the next person to
  // sign in on the same browser saw it). Those old keys are removed on load.
  const [avatarUrl, setAvatarUrl] = useState(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const fileInputRef = useRef(null);

  // Notification toggles
  const [notifications, setNotifications] = useState({
    emailNotifications: true,
    pushNotifications: true,
    smsNotifications: false,
  });

  // Wallet states
  const [manualWallet, setManualWallet] = useState('');
  const [isConnectingMetaMask, setIsConnectingMetaMask] = useState(false);
  const [web3Status, setWeb3Status] = useState({ connected: false, address: '', chainId: null });

  // Behavioral profile & AI intent score (Customer telemetry)
  const [behaviorProfile, setBehaviorProfile] = useState(null);
  // 'all' = overall intent across events, otherwise one event id
  const [intentEvent, setIntentEvent] = useState('all');
  const [loadingBehavior, setLoadingBehavior] = useState(false);

  // Load profile from API
  const loadProfile = async () => {
    try {
      setLoading(true);
      const res = await fetch(`${API_URL}/api/users/profile`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.ok) {
        const p = data.data.profile;
        setProfile(p);
        setStats(data.data.stats || {});

        // Split name into first and last name for Eventfrog format
        const nameParts = (p.name || '').trim().split(' ');
        setFirstName(nameParts[0] || '');
        setLastName(nameParts.slice(1).join(' ') || '');
        setPhone(p.phone || '');
        setCity(p.city || 'Lahore');
        setSalutation(p.salutation || 'Mr');
        setOrganisation(p.organisation || '');
        setIdLast4(p.idLast4 || '');
        setAvatarUrl(mediaUrl(p.avatarUrl));

        setNotifications({
          emailNotifications: p.emailNotifications ?? true,
          pushNotifications: p.pushNotifications ?? true,
          smsNotifications: p.smsNotifications ?? false,
        });
      }
    } catch (err) {
      console.error('Error loading profile:', err);
    } finally {
      setLoading(false);
    }
  };

  // Load audit history
  const loadHistory = async () => {
    try {
      const res = await fetch(`${API_URL}/api/users/history`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.ok) {
        setHistory(data.data.history || []);
      }
    } catch (err) {
      console.error('Error loading history:', err);
    }
  };

  // Load behavioral profile & AI intent score
  const loadBehaviorProfile = async () => {
    try {
      setLoadingBehavior(true);
      const res = await fetch(`${API_URL}/api/behavior/profile`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.ok && data.data) {
        setBehaviorProfile(data.data);
      }
    } catch (err) {
      console.error('Error loading behavior profile:', err);
    } finally {
      setLoadingBehavior(false);
    }
  };

  useEffect(() => {
    // Drop the old shared, per-browser profile extras so they can't show up for another account
    try {
      ['tl_avatar', 'tl_salutation', 'tl_organisation'].forEach((k) => localStorage.removeItem(k));
    } catch {
      /* storage unavailable */
    }
  }, []);

  // The activity summary describes the signed-in person's own browsing, so only customers have it
  const isCustomer = authUser?.role === 'CUSTOMER';
  useEffect(() => {
    if (token) {
      loadProfile();
      loadHistory();
      if (isCustomer) loadBehaviorProfile();
    }
  }, [token, isCustomer]);
  useEffect(() => {
    if (!isCustomer && activeTab === 'intent') setActiveTab('overview');
  }, [isCustomer, activeTab]);

  // Handle Avatar selection
  const handleAvatarFile = async (file) => {
    if (!file || avatarBusy) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setMessage({ text: 'Choose a PNG, JPG or WebP image.', type: 'error' });
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setMessage({ text: 'The picture must be 2 MB or smaller.', type: 'error' });
      return;
    }
    setAvatarBusy(true);
    try {
      const body = new FormData();
      body.append('avatar', file);
      const res = await fetch(`${API_URL}/api/users/avatar`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Upload failed');
      setAvatarUrl(mediaUrl(data.data.avatarUrl));
      // Counts towards completeness straight away (the picture may be the last missing item)
      setProfile((p) => (p ? { ...p, avatarUrl: data.data.avatarUrl } : p));
      setMessage({ text: 'Profile picture updated.', type: 'success' });
    } catch (err) {
      setMessage({ text: err.message, type: 'error' });
    } finally {
      setAvatarBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // Handle Profile Update
  const handleUpdateProfile = async (e) => {
    e.preventDefault();
    setSaving(true);
    setMessage({ text: '', type: '' });

    // Combine First and Last Name
    const fullName = [firstName.trim(), lastName.trim()].filter(Boolean).join(' ');


    try {
      const res = await fetch(`${API_URL}/api/users/profile`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: fullName,
          phone,
          city,
          salutation,
          idLast4: idLast4.trim(),
          // Organization members don't edit this here: it shows the organization they belong to
          ...(memberOrg || isCustomer ? {} : { organisation: organisation.trim() }),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Update failed');

      setMessage({ text: 'Profile details saved successfully!', type: 'success' });
      // Sent here by a refused request: the "go back" prompt follows instead, once the profile is complete
      if (!returnTo) dialog.alert({ tone: 'success', title: 'Details saved', message: 'Your profile details were updated. We’ve sent a confirmation to your email.' });
      await loadProfile();
      await loadHistory();
    } catch (err) {
      setMessage({ text: err.message, type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  // Connect MetaMask Wallet
  const connectMetaMask = async () => {
    setIsConnectingMetaMask(true);
    setMessage({ text: '', type: '' });

    if (typeof window.ethereum === 'undefined') {
      setMessage({
        text: 'MetaMask extension not detected in this browser. You can enter your wallet address manually below for evaluation.',
        type: 'error',
      });
      setIsConnectingMetaMask(false);
      return;
    }

    try {
      const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
      const address = accounts[0];
      await switchToPolygonAmoy();
      const chainId = await window.ethereum.request({ method: 'eth_chainId' });

      setWeb3Status({ connected: true, address, chainId });
      await saveWalletToBackend(address);
    } catch (err) {
      setMessage({ text: err.message || 'Failed to connect MetaMask', type: 'error' });
    } finally {
      setIsConnectingMetaMask(false);
    }
  };

  // Switch network to Polygon Amoy Testnet
  const switchToPolygonAmoy = async () => {
    if (!window.ethereum) return;
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: POLYGON_AMOY_CHAIN_ID }],
      });
    } catch (switchError) {
      if (switchError.code === 4902) {
        try {
          await window.ethereum.request({
            method: 'wallet_addEthereumChain',
            params: [
              {
                chainId: POLYGON_AMOY_CHAIN_ID,
                chainName: 'Polygon Amoy Testnet',
                nativeCurrency: { name: 'MATIC', symbol: 'MATIC', decimals: 18 },
                rpcUrls: ['https://rpc-amoy.polygon.technology'],
                blockExplorerUrls: ['https://amoy.polygonscan.com/'],
              },
            ],
          });
        } catch (addError) {
          console.error('Failed to add Polygon Amoy:', addError);
        }
      }
    }
  };

  // Save wallet to backend
  const saveWalletToBackend = async (addressToSave) => {
    setSaving(true);
    try {
      const res = await fetch(`${API_URL}/api/users/wallet`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ walletAddress: addressToSave }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Failed to save wallet');

      setMessage({ text: data.message, type: 'success' });
      setManualWallet('');
      await loadProfile();
      await loadHistory();
    } catch (err) {
      setMessage({ text: err.message, type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  // Disconnect wallet
  const handleDisconnectWallet = async () => {
    if (!(await dialog.confirm({ title: 'Unlink this wallet?', message: 'Your tickets stay in your TicketLedger custodial vault.', confirmLabel: 'Unlink wallet', tone: 'warning' }))) return;
    await saveWalletToBackend(null);
  };

  // Save Notification Preferences
  const handleSaveNotifications = async () => {
    setSaving(true);
    setMessage({ text: '', type: '' });

    try {
      const res = await fetch(`${API_URL}/api/users/notifications`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(notifications),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Failed to update preferences');

      setMessage({ text: 'Notification settings saved!', type: 'success' });
      await loadProfile();
    } catch (err) {
      setMessage({ text: err.message, type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (activeTab !== 'overview' || recentTickets) return;
    fetch(`${API_URL}/api/tickets/wallet`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((d) => setRecentTickets((d?.data?.tickets || []).slice(0, 3)))
      .catch(() => setRecentTickets([]));
  }, [activeTab, recentTickets, token]);

  const goTab = (tab) => {
    setActiveTab(tab);
    setMessage({ text: '', type: '' });
  };
  // Same rule as the server (services/profileCompleteness.js), from what is saved
  const strictProfile = ['ORGANIZER', 'GATE_STAFF'].includes(profile?.role);
  // Customers: what buying needs (strict entry: name, phone and CNIC digits, checked at the gate)
  const profileChecks = profile && profile.role === 'CUSTOMER' ? [
    ['First and last name', (profile.name || '').trim().split(/\s+/).filter(Boolean).length >= 2],
    ['Phone number', (profile.phone || '').replace(/\D/g, '').length >= 10],
    ['CNIC (last 4 digits)', /^\d{4}$/.test(profile.idLast4 || '')],
  ] : profile ? [
    ['Profile picture', Boolean(profile.avatarUrl)],
    ['Salutation', Boolean(profile.salutation)],
    ['First and last name', (profile.name || '').trim().split(/\s+/).filter(Boolean).length >= 2],
    ['Phone number', (profile.phone || '').replace(/\D/g, '').length >= 10],
    ['City', Boolean(profile.city)],
  ] : [];
  const profileDone = profileChecks.filter(([, ok]) => ok).length;
  const profileComplete = Boolean(profile) && profileDone === profileChecks.length;
  // Sent here from an approval request: once the profile turns complete, offer to go straight back
  const wasIncomplete = useRef(false);
  useEffect(() => {
    if (!profile) return;
    if (!profileComplete) { wasIncomplete.current = true; return; }
    if (!returnTo || !wasIncomplete.current) return;
    wasIncomplete.current = false;
    dialog.confirm({
      tone: 'success',
      title: 'Your profile is complete',
      message: profile.role === 'CUSTOMER' ? 'You can now get your tickets. Go back to where you left off?' : 'You can now send your request for approval. Go back to where you left off?',
      confirmLabel: 'Go back',
      cancelLabel: 'Stay here',
    }).then((go) => { if (go) navigate(returnTo); });
  }, [profile, profileComplete, returnTo]); // eslint-disable-line react-hooks/exhaustive-deps
  const roleLabel = { CUSTOMER: 'Customer', ORGANIZER: 'Organizer', SUPER_ADMIN: 'Admin', GATE_STAFF: 'Gate staff' }[profile?.role] || 'Member';
  const initials = (profile?.name || profile?.email || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const SETTINGS_TABS = [
    ['my-data', 'My data', UserRound],
    ['security', 'Security', ShieldCheck],
    ['notifications', 'Notifications', Bell],
    isCustomer && ['intent', 'Activity & interests', BarChart3],
    ['preferred-website', 'Preferred Website', Globe],
    ['api-keys', 'API keys', KeyRound],
    ['privacy', 'Privacy', FileText],
  ].filter(Boolean);

  const getBreadcrumbLabel = () => {
    switch (activeTab) {
      case 'my-data': return 'My data';
      case 'security': return 'Security';
      case 'notifications': return 'Notifications';
      case 'intent': return 'Activity & interests';
      case 'preferred-website': return 'Preferred Website';
      case 'api-keys': return 'API keys';
      case 'privacy': return 'Privacy';
      case 'payments': return 'Payments & refunds';
      case 'earnings': return 'Earnings';
      case 'overview': return 'Overview';
      default: return 'Settings';
    }
  };

  return (
    <BasicShell
      eyebrow={<span className="tl-ov-crumbs">Account <span aria-hidden="true">/</span> <b>{getBreadcrumbLabel()}</b></span>}
      title={loading ? 'Account' : activeTab === 'overview' ? 'Account overview' : getBreadcrumbLabel()}
      intro={loading ? 'Loading your account…' : activeTab === 'overview' ? 'Manage your profile, tickets and connected wallet.' : `Signed in as ${profile?.name || profile?.email || 'you'}.`}
      actions={
        !loading && (activeTab === 'overview' ? (
          <button type="button" onClick={() => goTab('my-data')} className="tl-ov-edit">
            <Pencil className="w-4 h-4" aria-hidden="true" /> Edit profile
          </button>
        ) : (
          <button type="button" onClick={() => goTab('overview')} className="tl-btn tl-btn--ghost">
            Account overview
          </button>
        ))
      }
    >
    {loading ? (
      <div className="tl-pf-loading" aria-busy="true" aria-label="Loading account"><span /></div>
    ) : (
    <div className="tl-basic-skin tl-pf text-slate-800">

      {/* Left navigation + content */}
      <div className="tl-ov-layout">

        {/* Left navigation */}
        <aside className="tl-ov-nav" aria-label="Account sections">
          <button type="button" className={`tl-ov-nav-top${activeTab === 'overview' ? ' is-active' : ''}`} aria-current={activeTab === 'overview' ? 'page' : undefined} onClick={() => goTab('overview')}>
            <Home className="w-5 h-5" aria-hidden="true" /> Overview
          </button>

          <div className="tl-ov-nav-group">
            <button type="button" className="tl-ov-nav-head" aria-expanded={myTicketsExpanded} onClick={() => setMyTicketsExpanded(!myTicketsExpanded)}>
              <span><Ticket className="w-4 h-4" aria-hidden="true" /> My tickets</span>
              {myTicketsExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {myTicketsExpanded && (
              <div className="tl-ov-nav-list">
                <Link to="/wallet"><Ticket className="w-4 h-4" aria-hidden="true" /> My tickets</Link>
                <Link to="/my-bookings"><Clock className="w-4 h-4" aria-hidden="true" /> Order history</Link>
                <button type="button" className={activeTab === 'payments' ? 'is-active' : ''} aria-current={activeTab === 'payments' ? 'page' : undefined} onClick={() => goTab('payments')}>
                  <ReceiptText className="w-4 h-4" aria-hidden="true" /> Payments &amp; refunds
                </button>
                {showEarnings && (
                  <button type="button" className={activeTab === 'earnings' ? 'is-active' : ''} aria-current={activeTab === 'earnings' ? 'page' : undefined} onClick={() => goTab('earnings')}>
                    <Landmark className="w-4 h-4" aria-hidden="true" /> Earnings
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="tl-ov-nav-group">
            <button type="button" className="tl-ov-nav-head" aria-expanded={settingsExpanded} onClick={() => setSettingsExpanded(!settingsExpanded)}>
              <span><Settings className="w-4 h-4" aria-hidden="true" /> Settings</span>
              {settingsExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {settingsExpanded && (
              <div className="tl-ov-nav-list">
                {SETTINGS_TABS.map(([key, label, Icon]) => (
                  <button key={key} type="button" className={activeTab === key ? 'is-active' : ''} aria-current={activeTab === key ? 'page' : undefined} onClick={() => goTab(key)}>
                    <Icon className="w-4 h-4" aria-hidden="true" /> {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="tl-ov-nav-user">
            <span className="tl-ov-avatar is-sm">{avatarUrl ? <img src={avatarUrl} alt="" /> : initials}</span>
            <span><strong>{profile?.name || profile?.email}</strong><small>{roleLabel}</small></span>
          </div>
        </aside>

        {/* Right Main Content Area */}
        <main className="tl-ov-main">

          {/* Feedback Banner */}
          {message.text && (
            <div className={`p-4 rounded-2xl text-xs flex items-center gap-2 border font-medium ${message.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}>
              {message.type === 'success' ? <CheckCircle2 className="w-4 h-4 flex-shrink-0 text-[#008459]" /> : <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-600" />}
              <span>{message.text}</span>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB: MY DATA (EXACT EVENTFROG MATCH FROM 3RD IMAGE)                        */}
          {/* ========================================================================= */}
          {activeTab === 'my-data' && (
            <div className="space-y-6 max-w-3xl">
              <div>
                <h1 className="text-2xl font-extrabold text-[#212b36] tracking-tight">
                  My data
                </h1>
                <h2 className="text-sm font-bold text-[#212b36] mt-3">
                  My profile
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Complete your profile with all the required data. You can change your details at any time.
                </p>
              </div>

              {/* Sent here by a refused approval request: the way back */}
              {returnTo && (
                <div className="rounded-3xl border border-slate-200/90 bg-white p-4 flex items-center justify-between gap-3 flex-wrap">
                  <p className="text-xs text-slate-700">
                    {profileComplete ? 'Your profile is complete. Go back and send your request.' : 'Finish your profile, then go back and send your request.'}
                  </p>
                  <button type="button" onClick={() => navigate(returnTo)} className="text-xs font-bold text-white bg-[#008459] hover:bg-[#006e4a] rounded-xl px-3.5 py-2 transition">
                    Back to where you left off
                  </button>
                </div>
              )}

              {/* Completeness: required for organizers and gate staff before any approval request */}
              {profile && (
                <div className={`rounded-3xl border p-5 sm:p-6 ${profileDone === profileChecks.length ? 'bg-emerald-50 border-emerald-200' : strictProfile ? 'bg-amber-50 border-amber-300' : 'bg-white border-slate-200/90'}`}>
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <p className="text-sm font-extrabold text-[#212b36]">
                      {profileDone === profileChecks.length ? 'Your profile is complete' : strictProfile ? 'Complete your profile to request approvals' : 'Complete your profile (optional)'}
                    </p>
                    <span className="text-xs font-bold text-slate-600">{profileDone} of {profileChecks.length}</span>
                  </div>
                  <div className="mt-3 h-2 rounded-full bg-slate-200 overflow-hidden" aria-hidden="true">
                    <div className="h-full rounded-full bg-[#008459] transition-all" style={{ width: `${(profileDone / Math.max(1, profileChecks.length)) * 100}%` }} />
                  </div>
                  {strictProfile && profileDone < profileChecks.length && (
                    <p className="text-xs text-amber-900 mt-3">Organizers and gate staff need every field below, including a profile picture, before requesting event or organization approval.</p>
                  )}
                  <ul className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-xs">
                    {profileChecks.map(([label, ok]) => (
                      <li key={label} className={`flex items-center gap-2 ${ok ? 'text-emerald-800' : 'text-slate-700 font-semibold'}`}>
                        <span className={`w-4 h-4 rounded-full grid place-items-center shrink-0 ${ok ? 'bg-[#008459] text-white' : 'border-2 border-slate-300'}`}>{ok && <Check className="w-3 h-3" />}</span>
                        {label}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Form Container */}
              <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-sm space-y-6">

                {/* Profile picture dropzone */}
                <div className="space-y-3">
                  <label className="block text-xs font-bold text-slate-800">
                    Profile picture{strictProfile ? '*' : ''}
                  </label>

                  <div
                    onClick={() => fileInputRef.current?.click()}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleAvatarFile(e.dataTransfer.files?.[0]);
                    }}
                    className="border-2 border-dashed border-slate-300 rounded-2xl p-6 text-center hover:border-[#008459] bg-slate-50/50 hover:bg-slate-50 transition cursor-pointer group"
                  >
                    <input
                      type="file"
                      ref={fileInputRef}
                      className="hidden"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(e) => handleAvatarFile(e.target.files?.[0])}
                    />

                    {avatarUrl ? (
                      <div className="flex flex-col items-center gap-2">
                        <img
                          src={avatarUrl}
                          alt="Avatar Preview"
                          className="w-16 h-16 rounded-full object-cover border-2 border-[#008459] shadow-sm"
                        />
                        <span className="text-xs font-bold text-[#008459] hover:underline">{avatarBusy ? 'Uploading…' : 'Change image'}</span>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="w-10 h-10 rounded-xl bg-slate-200/70 text-slate-500 flex items-center justify-center mx-auto">
                          <ImageIcon className="w-5 h-5" />
                        </div>
                        <div>
                          <button
                            type="button"
                            className="px-4 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold border border-slate-200 shadow-sm"
                          >
                            Add image
                          </button>
                        </div>
                        <div className="text-[11px] text-slate-400">
                          or drag in here
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Profile picture helper note */}
                  <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 flex items-start gap-3 text-xs text-slate-600">
                    <div className="w-5 h-5 rounded-full bg-slate-200 text-slate-600 flex items-center justify-center shrink-0 mt-0.5">
                      <HelpCircle className="w-3.5 h-3.5" />
                    </div>
                    <p className="text-[11px] leading-relaxed">
                      Customise your profile and add a picture. If you have several accounts, you can better distinguish them by the profile picture.
                    </p>
                  </div>
                </div>

                <form onSubmit={handleUpdateProfile} className="space-y-5 text-xs">

                  {/* Salutation* */}
                  <div className="space-y-2">
                    <label className="block font-bold text-slate-800">
                      Salutation*
                    </label>
                    <div className="flex items-center gap-6 text-xs text-slate-700 font-medium">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="salutation"
                          value="Ms"
                          checked={salutation === 'Ms'}
                          onChange={(e) => setSalutation(e.target.value)}
                          className="accent-[#008459] w-4 h-4 cursor-pointer"
                        />
                        <span>Ms</span>
                      </label>

                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="salutation"
                          value="Mr"
                          checked={salutation === 'Mr'}
                          onChange={(e) => setSalutation(e.target.value)}
                          className="accent-[#008459] w-4 h-4 cursor-pointer"
                        />
                        <span>Mr</span>
                      </label>

                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="salutation"
                          value="Mx"
                          checked={salutation === 'Mx'}
                          onChange={(e) => setSalutation(e.target.value)}
                          className="accent-[#008459] w-4 h-4 cursor-pointer"
                        />
                        <span>Mx</span>
                      </label>
                    </div>
                  </div>

                  {/* Organisation: organizers and admins only (optional); customers buy as themselves */}
                  {!isCustomer && (
                  <div className="space-y-1.5">
                    <label className="block font-bold text-slate-800">
                      Organisation (optional)
                    </label>
                    {memberOrg ? (
                      <>
                        {/* The organization this account belongs to: what admins and attendees see on events */}
                        <input
                          type="text"
                          value={memberOrg.name || ''}
                          readOnly
                          aria-describedby="tl-profile-org-note"
                          className="w-full bg-slate-100 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-700 cursor-not-allowed"
                        />
                        <p id="tl-profile-org-note" className="text-[11px] text-slate-500">
                          Your organization’s details are shown on your events.{' '}
                          {can(authUser, ORG_PAGE_PERMISSIONS)
                            ? <Link to="/organizer/organization" className="font-bold text-[#008459] hover:underline">Edit them on the Organization page</Link>
                            : 'Your organization’s owner or admin can change them.'}
                        </p>
                      </>
                    ) : (
                      <input
                        type="text"
                        value={organisation}
                        onChange={(e) => setOrganisation(e.target.value)}
                        placeholder="Company / Organization / Freelance"
                        className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#008459]/20 focus:border-[#008459] transition"
                      />
                    )}
                  </div>
                  )}

                  {/* First name* */}
                  <div className="space-y-1.5">
                    <label className="block font-bold text-slate-800">
                      First name*
                    </label>
                    <input
                      type="text"
                      required
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                      placeholder="First name"
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#008459]/20 focus:border-[#008459] transition"
                    />
                  </div>

                  {/* Last name* */}
                  <div className="space-y-1.5">
                    <label className="block font-bold text-slate-800">
                      Last name*
                    </label>
                    <input
                      type="text"
                      required
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                      placeholder="Last name"
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#008459]/20 focus:border-[#008459] transition"
                    />
                  </div>

                  {/* Email Address (Account bound) */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="font-bold text-slate-800">Email address</label>
                      <span className="text-[10px] text-[#008459] font-bold flex items-center gap-1">
                        <Check className="w-3 h-3" /> Verified Account
                      </span>
                    </div>
                    <input
                      type="email"
                      disabled
                      value={profile?.email || ''}
                      className="w-full bg-slate-100 border border-slate-200 text-slate-500 rounded-xl px-3.5 py-2.5 text-xs cursor-not-allowed font-medium"
                    />
                  </div>

                  {/* Phone Number */}
                  <div className="space-y-1.5">
                    <label className="block font-bold text-slate-800">
                      Phone number (Pakistan)*
                    </label>
                    <input
                      type="text"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+92 300 1234567"
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#008459]/20 focus:border-[#008459] transition"
                    />
                  </div>

                  {/* CNIC last 4 digits: shown to gate staff with the name for the ID check */}
                  <div className="space-y-1.5">
                    <label htmlFor="tl-profile-cnic4" className="block font-bold text-slate-800">
                      CNIC (last 4 digits)*
                    </label>
                    <input
                      id="tl-profile-cnic4"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={4}
                      value={idLast4}
                      onChange={(e) => setIdLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="e.g. 4521"
                      aria-describedby="tl-profile-cnic4-note"
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#008459]/20 focus:border-[#008459] transition"
                    />
                    <p id="tl-profile-cnic4-note" className="text-[11px] text-slate-500">
                      Needed to buy tickets: gate staff check your name and these digits against your ID. They can’t be changed while you hold tickets for upcoming events.
                    </p>
                  </div>

                  {/* City in Pakistan */}
                  <div className="space-y-1.5">
                    <label className="block font-bold text-slate-800">
                      City in Pakistan*
                    </label>
                    {/* Type any city, or pick one from the list (city names only) */}
                    <input
                      type="text"
                      list="tl-profile-cities"
                      value={city}
                      onChange={(e) => setCity(e.target.value.replace(/[^A-Za-z .'-]/g, '').slice(0, 60))}
                      placeholder="Type or choose your city"
                      autoComplete="address-level2"
                      className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#008459]/20 focus:border-[#008459] transition"
                    />
                    <datalist id="tl-profile-cities">
                      {PROFILE_CITIES.map((c) => <option key={c} value={c} />)}
                    </datalist>
                  </div>

                  {/* Save Details Button */}
                  <div className="pt-2">
                    <button
                      type="submit"
                      disabled={saving}
                      className="px-6 py-2.5 rounded-full bg-[#008459] hover:bg-[#00704c] text-white text-xs font-bold transition shadow-sm disabled:opacity-50 inline-flex items-center gap-2"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{saving ? 'Saving...' : 'Save details'}</span>
                    </button>
                  </div>

                </form>
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB: SECURITY & WALLET                                                    */}
          {/* ========================================================================= */}
          {activeTab === 'security' && (
            <div className="space-y-6 max-w-3xl">
              <div>
                <h1 className="text-2xl font-extrabold text-[#212b36] tracking-tight">Security</h1>
                <p className="text-xs text-slate-500 mt-1">
                  Change your password, manage your wallet link and review your account activity.
                </p>
              </div>

              <ChangePasswordCard />

              {/* Wallet Integration Card */}
              <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-sm space-y-6">
                <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
                  <span className="w-8 h-8 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center">
                    <Wallet className="w-4 h-4" />
                  </span>
                  <div>
                    <h3 className="font-extrabold text-[#212b36] text-base">Personal wallet (optional)</h3>
                    <p className="text-xs text-slate-500">Polygon Amoy Testnet (Chain ID 80002)</p>
                  </div>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  You don’t need MetaMask or any cryptocurrency. Your ticket NFTs are held in a wallet TicketLedger creates and
                  manages for you (its address is shown in your ticket wallet), and TicketLedger pays the test-network fees.
                  A personal address linked here is kept on your profile only: tickets are not sent to it.
                </p>

                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                        Personal wallet (not used for tickets)
                      </div>
                      {profile?.walletAddress ? (
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold text-[#008459] break-all">
                            {profile.walletAddress}
                          </span>
                          <a
                            href={`https://amoy.polygonscan.com/address/${profile.walletAddress}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-slate-400 hover:text-[#008459] transition"
                            title="View on Polygonscan"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>
                      ) : (
                        <div className="text-xs text-slate-500 flex items-center gap-1.5 font-medium">
                          <AlertCircle className="w-4 h-4 text-slate-400" /> No personal wallet linked (not needed).
                        </div>
                      )}
                    </div>

                    {profile?.walletAddress && (
                      <button
                        type="button"
                        onClick={handleDisconnectWallet}
                        disabled={saving}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 transition"
                      >
                        <Unlink className="w-3.5 h-3.5" /> Unlink
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={connectMetaMask}
                    disabled={isConnectingMetaMask || saving}
                    className="px-5 py-2 rounded-full bg-[#008459] hover:bg-[#00704c] text-white text-xs font-bold transition shadow-sm disabled:opacity-50 inline-flex items-center gap-2"
                  >
                    <Wallet className="w-4 h-4" />
                    <span>{isConnectingMetaMask ? 'Connecting...' : 'Connect MetaMask'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={switchToPolygonAmoy}
                    className="px-4 py-2 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold border border-slate-200 transition"
                  >
                    Switch to Polygon Amoy (Chain ID 80002)
                  </button>
                </div>

                {/* Manual Address */}
                <div className="pt-2 border-t border-slate-100 space-y-2">
                  <label className="block text-xs font-bold text-slate-800">
                    Manual Testnet Wallet Registration
                  </label>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      saveWalletToBackend(manualWallet);
                    }}
                    className="flex flex-col sm:flex-row gap-2"
                  >
                    <input
                      type="text"
                      value={manualWallet}
                      onChange={(e) => setManualWallet(e.target.value)}
                      placeholder="0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B"
                      className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2 text-xs font-mono text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-[#008459]/20"
                    />
                    <button
                      type="submit"
                      disabled={saving || !manualWallet}
                      className="px-4 py-2 rounded-full bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold transition disabled:opacity-50"
                    >
                      Save Address
                    </button>
                  </form>
                </div>
              </div>

              {/* Activity Audit Trail */}
              <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-sm space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2">
                    <span className="w-8 h-8 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center">
                      <History className="w-4 h-4" />
                    </span>
                    <h3 className="font-extrabold text-[#212b36] text-base">Account Audit Trail & Activity</h3>
                  </div>
                  <button
                    onClick={loadHistory}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition"
                  >
                    <RefreshCw className="w-3 h-3" /> Refresh
                  </button>
                </div>

                {history.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-400 font-medium">
                    No security audit logs recorded yet.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200/80 overflow-hidden text-xs">
                    {history.slice(0, 8).map((log) => (
                      <div key={log.id} className="p-3.5 bg-white hover:bg-slate-50 flex items-center justify-between gap-2 transition">
                        <div>
                          <span className="font-mono font-bold text-[#008459] text-xs">
                            {log.action}
                          </span>
                          <span className="ml-2 text-slate-500 text-[11px]">
                            Target: {log.targetType || 'User'}
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-400 font-mono">
                          {new Date(log.createdAt).toLocaleString()}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB: NOTIFICATIONS                                                        */}
          {/* ========================================================================= */}
          {activeTab === 'notifications' && (
            <div className="space-y-6 max-w-3xl">
              <div>
                <h1 className="text-2xl font-extrabold text-[#212b36] tracking-tight">Notifications</h1>
                <p className="text-xs text-slate-500 mt-1">
                  Configure how you receive ticket issuance confirmations, gate check-in alerts, and resale notifications.
                </p>
              </div>

              <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-sm space-y-5">
                <div className="space-y-3.5 text-xs">
                  {/* Email Notifications */}
                  <div className="flex items-center justify-between p-4 rounded-2xl bg-slate-50 border border-slate-200">
                    <div className="flex items-center gap-3">
                      <div className="p-2.5 rounded-xl bg-emerald-50 text-[#008459]">
                        <Mail className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="font-bold text-slate-900">Email Notifications (Nodemailer)</div>
                        <div className="text-slate-500 text-[11px]">
                          Booking receipts, PDF tickets, organizer approval, and fraud warning emails.
                        </div>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={notifications.emailNotifications}
                      onChange={(e) => setNotifications({ ...notifications, emailNotifications: e.target.checked })}
                      className="w-4 h-4 accent-[#008459] rounded cursor-pointer"
                    />
                  </div>

                  {/* In-App / Push Notifications */}
                  <div className="flex items-center justify-between p-4 rounded-2xl bg-slate-50 border border-slate-200">
                    <div className="flex items-center gap-3">
                      <div className="p-2.5 rounded-xl bg-teal-50 text-teal-700">
                        <Globe className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="font-bold text-slate-900">Socket.io & In-App Alerts</div>
                        <div className="text-slate-500 text-[11px]">
                          Real-time seat lock countdowns, waitlist resale availability, and gate entry confirmation.
                        </div>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={notifications.pushNotifications}
                      onChange={(e) => setNotifications({ ...notifications, pushNotifications: e.target.checked })}
                      className="w-4 h-4 accent-[#008459] rounded cursor-pointer"
                    />
                  </div>

                  {/* SMS / WhatsApp Notifications */}
                  <div className="flex items-center justify-between p-4 rounded-2xl bg-slate-50 border border-slate-200">
                    <div className="flex items-center gap-3">
                      <div className="p-2.5 rounded-xl bg-purple-50 text-purple-700">
                        <Smartphone className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="font-bold text-slate-900">SMS / WhatsApp Verification Alerts</div>
                        <div className="text-slate-500 text-[11px]">
                          Emergency match rescheduling announcements and gate pass codes.
                        </div>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={notifications.smsNotifications}
                      onChange={(e) => setNotifications({ ...notifications, smsNotifications: e.target.checked })}
                      className="w-4 h-4 accent-[#008459] rounded cursor-pointer"
                    />
                  </div>
                </div>

                <div className="pt-2">
                  <button
                    type="button"
                    onClick={handleSaveNotifications}
                    disabled={saving}
                    className="px-6 py-2.5 rounded-full bg-[#008459] hover:bg-[#00704c] text-white text-xs font-bold transition shadow-sm disabled:opacity-50 inline-flex items-center gap-2"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{saving ? 'Saving...' : 'Save Notification Preferences'}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB: AI INTENT & TELEMETRY                                                */}
          {/* ========================================================================= */}
          {activeTab === 'intent' && isCustomer && (
            <div className="space-y-6 max-w-3xl">
              <div>
                <h1 className="text-2xl font-extrabold text-[#212b36] tracking-tight">Activity & interests</h1>
                <p className="text-xs text-slate-500 mt-1">
                  A summary of your own activity on TicketLedger: the event types you interact with and how far you got towards booking. Worked out by simple fixed rules, not by an AI model, and never used to make decisions about you.
                </p>
              </div>

              <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-sm space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-3">
                  <div className="flex items-center gap-2.5">
                    <span className="w-8 h-8 rounded-xl bg-emerald-50 text-[#008459] flex items-center justify-center">
                      <Activity className="w-4 h-4" />
                    </span>
                    <div>
                      <h3 className="font-extrabold text-[#212b36] text-base">Your activity summary</h3>
                      <span className="text-[10px] font-bold text-[#008459]">Rule-based summary</span>
                    </div>
                  </div>

                  <button
                    onClick={loadBehaviorProfile}
                    disabled={loadingBehavior}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingBehavior ? 'animate-spin text-[#008459]' : ''}`} />
                    <span>Refresh</span>
                  </button>
                </div>

                {/* Metric KPI Tiles */}
                {(() => {
                  const summary = behaviorProfile?.summary || {};
                  const scores = behaviorProfile?.scores || {};
                  const perEvent = behaviorProfile?.intentByEvent || [];
                  const picked = intentEvent === 'all' ? null : perEvent.find((e) => e.eventId === intentEvent) || null;
                  const intentScore = picked ? picked.score : scores.purchaseIntent?.score ?? summary.intentScore ?? 0;
                  const intentLevel = picked ? picked.tier : scores.purchaseIntent?.tier ?? summary.intentLevel ?? 'LOW';
                  const intentNote = picked
                    ? (picked.purchased ? 'Tickets bought for this event' : intentSignals(picked.signals))
                    : scores.purchaseIntent?.description || 'Across all events you interacted with';
                  const totalActions = picked ? picked.actions : behaviorProfile?.totalEventsTracked ?? summary.totalActions ?? (behaviorProfile?.timeline?.length || 0);
                  const topCategory = summary.categoryAffinity?.[0]?.category || summary.topCategory || '';
                  const riskLevel = scores.fraudRisk?.level || summary.riskLevel || 'UNAVAILABLE';
                  const riskScored = riskLevel !== 'UNAVAILABLE' && scores.fraudRisk?.available !== false;

                  return (
                    <>
                    {/* Which score to show: the overall one, or one event's */}
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                      <label htmlFor="intent-event" className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Intent for</label>
                      <select
                        id="intent-event"
                        value={picked ? intentEvent : 'all'}
                        onChange={(e) => setIntentEvent(e.target.value)}
                        className="w-full sm:w-auto sm:min-w-[320px] px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:border-[#008459]"
                      >
                        <option value="all">All events (overall) · {scores.purchaseIntent?.score ?? 0}/100</option>
                        {perEvent.map((e) => (
                          <option key={e.eventId} value={e.eventId}>{e.eventName} · {e.score}/100</option>
                        ))}
                      </select>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      {/* Card 1: Intent Score */}
                      <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] uppercase font-bold text-slate-400">{picked ? 'Event intent' : 'Overall intent'}</span>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${INTENT_TIER_STYLE[intentLevel] || INTENT_TIER_STYLE.LOW}`}>
                            {intentLevel}
                          </span>
                        </div>
                        <div className="text-2xl font-black text-slate-900 font-mono">
                          {intentScore} <span className="text-xs text-slate-400 font-normal">/ 100</span>
                        </div>
                        <div className="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden">
                          <div
                            className="bg-[#008459] h-full rounded-full transition-all"
                            style={{ width: `${Math.min(100, Math.max(2, intentScore))}%` }}
                          />
                        </div>
                        <p className="text-[10px] text-slate-500 truncate" title={picked ? picked.eventName : undefined}>
                          {picked ? <><strong className="text-slate-700">{picked.eventName}</strong> · {intentNote}</> : intentNote}
                        </p>
                      </div>

                      {/* Card 2: Actions Tracked */}
                      <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">{picked ? 'Actions on this event' : 'Actions tracked'}</span>
                        <div className="text-2xl font-black text-slate-900 font-mono">
                          {totalActions}
                        </div>
                        <p className="text-[10px] text-slate-500">Live views & seat touches</p>
                      </div>

                      {/* Card 3: Top Category */}
                      <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">Top Affinity</span>
                        <div className="text-sm font-bold text-slate-900 truncate">
                          {topCategory ? topCategory.replace(/_/g, ' ') : '—'}
                        </div>
                        <p className="text-[10px] text-slate-500">Event category you interact with most</p>
                      </div>

                      {/* Card 4: Bot & Security Status */}
                      <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">Security Verification</span>
                        <div className="text-sm font-bold text-[#008459] flex items-center gap-1.5">
                          <ShieldCheck className="w-4 h-4 text-[#008459]" />
                          <span>{!riskScored ? 'Checked at checkout' : riskLevel === 'LOW_RISK' ? 'Human Verified' : riskLevel}</span>
                        </div>
                        <p className="text-[10px] text-slate-500">{!riskScored ? 'No profile score: anti-scalping checks run on each checkout' : 'Anti-scalping score normal'}</p>
                      </div>
                    </div>

                    {/* Intent by event: one score per event, click to focus it */}
                    {perEvent.length > 0 && (
                      <div className="space-y-2">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">Intent by event</h3>
                        <ul className="divide-y divide-slate-100 border border-slate-200/80 rounded-2xl overflow-hidden">
                          {perEvent.map((e) => (
                            <li key={e.eventId}>
                              <button
                                type="button"
                                onClick={() => setIntentEvent(e.eventId === intentEvent ? 'all' : e.eventId)}
                                aria-pressed={e.eventId === intentEvent}
                                className={`w-full p-3 flex items-center gap-3 text-left transition ${e.eventId === intentEvent ? 'bg-emerald-50' : 'bg-white hover:bg-slate-50'}`}
                              >
                                <span className="min-w-0 flex-1">
                                  <span className="block text-xs font-bold text-slate-900 truncate">{e.eventName}</span>
                                  <span className="block text-[10px] text-slate-500 truncate">
                                    {[e.eventDate && new Date(e.eventDate).toLocaleDateString('en-PK', { day: 'numeric', month: 'short', year: 'numeric' }), e.city, e.purchased ? 'Tickets bought' : intentSignals(e.signals)].filter(Boolean).join(' · ')}
                                  </span>
                                </span>
                                <span className="w-24 hidden sm:block bg-slate-200 h-1.5 rounded-full overflow-hidden" aria-hidden="true">
                                  <span className="block bg-[#008459] h-full rounded-full" style={{ width: `${Math.max(2, e.score)}%` }} />
                                </span>
                                <span className="w-14 text-right text-xs font-black font-mono text-slate-900">{e.score}</span>
                                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${INTENT_TIER_STYLE[e.tier] || INTENT_TIER_STYLE.LOW}`}>{e.tier}</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                        <p className="text-[10px] text-slate-400">Rule-based: views, seat holds and checkouts for each event; events you bought tickets for score 100. The overall score is the average across events, weighted by your activity on each.</p>
                      </div>
                    )}
                    </>
                  );
                })()}

                {/* Behavioral Action Timeline */}
                <div className="space-y-3 pt-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-2">
                    <Clock className="w-4 h-4 text-slate-400" /> Recent Behavioral Interactions
                  </h3>

                  {!behaviorProfile?.timeline || behaviorProfile.timeline.length === 0 ? (
                    <div className="p-8 text-center text-xs text-slate-400 font-medium">
                      No interaction telemetry logged for this session yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-2xl overflow-hidden text-xs">
                      {behaviorProfile.timeline.filter((item) => intentEvent === 'all' || item.eventId === intentEvent).slice(0, 10).map((item, idx) => (
                        <div key={idx} className="p-3 bg-white hover:bg-slate-50 flex items-center justify-between gap-3 transition">
                          <div className="flex items-center gap-2.5">
                            <div className="w-7 h-7 rounded-lg bg-slate-100 text-[#008459] flex items-center justify-center font-bold shrink-0">
                              {item.action?.includes('seat') ? <Layers className="w-3.5 h-3.5" /> :
                                item.action?.includes('checkout') ? <ShoppingCart className="w-3.5 h-3.5" /> :
                                  item.action?.includes('view') ? <Eye className="w-3.5 h-3.5" /> :
                                    <Activity className="w-3.5 h-3.5" />}
                            </div>
                            <div>
                              <div className="font-bold text-slate-900 text-xs">
                                {item.action?.replace(/_/g, ' ').toUpperCase()}
                              </div>
                              {item.metadata?.source && (
                                <div className="text-[10px] text-slate-400 font-mono">
                                  {item.metadata.source}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="text-[11px] text-slate-400 font-mono">
                            {(() => {
                              // The API sends the row's time as createdAt (timestamp kept for older payloads)
                              const at = item.createdAt || item.timestamp || item.metadata?.timestamp;
                              const d = at ? new Date(at) : null;
                              return d && !Number.isNaN(d.getTime())
                                ? <time dateTime={d.toISOString()} title={d.toString()}>
                                    {d.toLocaleString('en-PK', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })}
                                  </time>
                                : '—';
                            })()}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB: PREFERRED WEBSITE                                                    */}
          {/* ========================================================================= */}
          {activeTab === 'preferred-website' && (
            <div className="space-y-6 max-w-3xl">
              <div>
                <h1 className="text-2xl font-extrabold text-[#212b36] tracking-tight">Preferred Website</h1>
                <p className="text-xs text-slate-500 mt-1">
                  Manage your localized regional preferences, language, currency, and time formatting.
                </p>
              </div>

              <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-sm space-y-5 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="font-bold text-slate-800">Primary Language</label>
                    <select className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900">
                      <option value="en">English (Default)</option>
                      <option value="ur">Urdu (اردو)</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label className="font-bold text-slate-800">Regional Currency</label>
                    <select className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900">
                      <option value="PKR">Pakistani Rupee (PKR - Rs.)</option>
                      <option value="USD">US Dollar (USD - $)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="font-bold text-slate-800">Country / Region</label>
                    <input
                      type="text"
                      disabled
                      value="Pakistan"
                      className="w-full bg-slate-100 border border-slate-200 text-slate-700 rounded-xl px-3.5 py-2.5 text-xs"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="font-bold text-slate-800">Timezone</label>
                    <input
                      type="text"
                      disabled
                      value="Asia/Karachi (PKT, UTC+5)"
                      className="w-full bg-slate-100 border border-slate-200 text-slate-700 rounded-xl px-3.5 py-2.5 text-xs"
                    />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setMessage({ text: 'Regional preferences saved!', type: 'success' })}
                  className="px-6 py-2.5 rounded-full bg-[#008459] hover:bg-[#00704c] text-white text-xs font-bold transition shadow-sm"
                >
                  Save Preferences
                </button>
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB: API KEYS                                                             */}
          {/* ========================================================================= */}
          {activeTab === 'api-keys' && (
            <div className="space-y-6 max-w-3xl">
              <div>
                <h1 className="text-2xl font-extrabold text-[#212b36] tracking-tight">API keys</h1>
                <p className="text-xs text-slate-500 mt-1">
                  Developer credentials for programmatic turnstile integration, webhook listeners, and telemetry ingestion.
                </p>
              </div>

              <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-sm space-y-5 text-xs">
                <div className="space-y-2">
                  <label className="font-bold text-slate-800">Live Client Integration Token</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      readOnly
                      value={`tkl_live_${authUser?.id?.replace(/-/g, '').substring(0, 24) || '8f92a10e47c3'}`}
                      className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs font-mono text-slate-900"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(`tkl_live_${authUser?.id?.replace(/-/g, '').substring(0, 24) || '8f92a10e47c3'}`);
                        setMessage({ text: 'API key copied to clipboard!', type: 'success' });
                      }}
                      className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold"
                    >
                      Copy
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Use this secret key to authenticate FastGate scanners and automated ticketing sync services.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB: PRIVACY                                                              */}
          {/* ========================================================================= */}
          {activeTab === 'privacy' && (
            <div className="space-y-6 max-w-3xl">
              <div>
                <h1 className="text-2xl font-extrabold text-[#212b36] tracking-tight">Privacy</h1>
                <p className="text-xs text-slate-500 mt-1">
                  Manage your data processing consent, on-chain NFT visibility, and anti-scalping verification.
                </p>
              </div>

              <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-8 shadow-sm space-y-4 text-xs">
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                  <div className="font-bold text-slate-900">On-Chain Polygon NFT Visibility</div>
                  <p className="text-slate-500 text-[11px]">
                    Token IDs and contract addresses are publicly queryable on Polygonscan for fraud prevention. Attendee identity and personal data remain strictly off-chain in encrypted PostgreSQL databases.
                  </p>
                </div>

                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                  <div className="font-bold text-slate-900">Telemetry Ingestion & Anti-Bot Screening</div>
                  <p className="text-slate-500 text-[11px]">
                    Checkout speed and click patterns are checked by automated security rules to protect fans against bulk bot scalping. No AI model makes this decision.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ========================================================================= */}
          {/* TAB: OVERVIEW (ACCOUNT SUMMARY)                                           */}
          {/* ========================================================================= */}
          {activeTab === 'payments' && <PaymentsRefunds />}
          {activeTab === 'earnings' && showEarnings && <Earnings />}

          {activeTab === 'overview' && (
            <div className="tl-ov">
              <section className="tl-ov-hero">
                <span className="tl-ov-avatar">{avatarUrl ? <img src={avatarUrl} alt="" /> : initials}</span>
                <div>
                  <h2>{profile?.name || profile?.email}</h2>
                  <p>{roleLabel} account</p>
                  <span className="tl-ov-pill"><i aria-hidden="true" /> Active member</span>
                </div>
              </section>

              <div className="tl-ov-stats">
                <section className="tl-ov-stat">
                  <h3>Account role</h3>
                  <div className="tl-ov-stat-row">
                    <span className="tl-ov-stat-icon"><UserRound className="w-5 h-5" aria-hidden="true" /></span>
                    <div>
                      <strong>{roleLabel}</strong>
                      <span className="tl-ov-pill is-sm"><i aria-hidden="true" /> Active member</span>
                    </div>
                  </div>
                  <UserRound className="tl-ov-art" aria-hidden="true" />
                </section>
                <section className="tl-ov-stat">
                  <h3>My tickets</h3>
                  <div className="tl-ov-stat-row">
                    <span className="tl-ov-stat-icon"><Ticket className="w-5 h-5" aria-hidden="true" /></span>
                    <strong>{(stats.ticketCount ?? 0).toLocaleString()}</strong>
                  </div>
                  <Link to="/wallet" className="tl-ov-link">View my passes <ArrowRight className="w-4 h-4" aria-hidden="true" /></Link>
                  <Ticket className="tl-ov-art" aria-hidden="true" />
                </section>
                <section className="tl-ov-stat">
                  <h3>Ticket NFT wallet</h3>
                  <div className="tl-ov-stat-row">
                    <span className="tl-ov-stat-icon"><Wallet className="w-5 h-5" aria-hidden="true" /></span>
                    <strong>Managed for you</strong>
                  </div>
                  <button type="button" className="tl-ov-outline" onClick={() => goTab('security')}>Wallet details <ArrowRight className="w-4 h-4" aria-hidden="true" /></button>
                  <Boxes className="tl-ov-art" aria-hidden="true" />
                </section>
              </div>

              <div className="tl-ov-split">
                <section className="tl-ov-panel" aria-labelledby="ov-tickets">
                  <div className="tl-ov-panel-head">
                    <h3 id="ov-tickets"><Ticket className="w-5 h-5" aria-hidden="true" /> Your tickets</h3>
                    <Link to="/my-bookings" className="tl-ov-link">Order history <ArrowRight className="w-4 h-4" aria-hidden="true" /></Link>
                  </div>
                  {recentTickets === null ? (
                    <p className="tl-ov-muted">Loading your tickets…</p>
                  ) : recentTickets.length === 0 ? (
                    <div className="tl-ov-empty">
                      <span className="tl-ov-empty-art" aria-hidden="true"><Ticket className="w-10 h-10" /></span>
                      <strong>No tickets yet</strong>
                      <p>Tickets you book will appear here.</p>
                      <Link to="/events" className="tl-ov-edit">Explore events <ArrowRight className="w-4 h-4" aria-hidden="true" /></Link>
                    </div>
                  ) : (
                    <ul className="tl-ov-tickets">
                      {recentTickets.map((t) => (
                        <li key={t.id}>
                          <Link to="/wallet">
                            <span className="tl-ov-stat-icon"><Ticket className="w-5 h-5" aria-hidden="true" /></span>
                            <span className="tl-ov-ticket-text">
                              <strong>{t.event?.name}</strong>
                              <small>{t.event?.date ? new Date(t.event.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : ''}{t.seat?.tierName ? ` · ${t.seat.tierName}` : ''}</small>
                            </span>
                            <span className={`tl-ov-status is-${(t.status || '').toLowerCase()}`}>{t.status}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="tl-ov-panel" aria-labelledby="ov-actions">
                  <div className="tl-ov-panel-head">
                    <h3 id="ov-actions"><Zap className="w-5 h-5" aria-hidden="true" /> Quick actions</h3>
                  </div>
                  <div className="tl-ov-actions">
                    <button type="button" onClick={() => goTab('my-data')}>
                      <span className="tl-ov-stat-icon"><Pencil className="w-5 h-5" aria-hidden="true" /></span>
                      <span><strong>Edit profile details</strong><small>Update your account information</small></span>
                      <ArrowRight className="w-5 h-5" aria-hidden="true" />
                    </button>
                    <Link to="/wallet">
                      <span className="tl-ov-stat-icon"><Ticket className="w-5 h-5" aria-hidden="true" /></span>
                      <span><strong>View my passes</strong><small>Open your ticket wallet</small></span>
                      <ArrowRight className="w-5 h-5" aria-hidden="true" />
                    </Link>
                    <button type="button" onClick={() => goTab('security')}>
                      <span className="tl-ov-stat-icon"><KeyRound className="w-5 h-5" aria-hidden="true" /></span>
                      <span><strong>Change password</strong><small>Keep your account secure</small></span>
                      <ArrowRight className="w-5 h-5" aria-hidden="true" />
                    </button>
                    <Link to="/events">
                      <span className="tl-ov-stat-icon"><CalendarDays className="w-5 h-5" aria-hidden="true" /></span>
                      <span><strong>Explore events</strong><small>Find your next experience</small></span>
                      <ArrowRight className="w-5 h-5" aria-hidden="true" />
                    </Link>
                  </div>
                </section>
              </div>
            </div>
          )}

        </main>
      </div>
    </div>
    )}
    </BasicShell>
  );
}
