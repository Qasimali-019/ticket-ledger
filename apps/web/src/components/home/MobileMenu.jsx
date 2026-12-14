import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Building2, CalendarPlus, ChevronRight, ClipboardCheck, Flame, LayoutDashboard, LayoutGrid, LogIn, LogOut, Package,
  ScanLine, Search, ShieldAlert, Store, Ticket, TicketCheck, TrendingUp, UserPlus,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import './mobileMenu.css';

const DISCOVER = [
  { label: 'Explore Events', to: '/events', icon: Search },
  { label: 'Categories', to: '/categories', icon: LayoutGrid },
  { label: 'Fan Resale', to: '/resale', icon: Flame },
];
const TICKETS = [
  { label: 'My Tickets', to: '/wallet', icon: Ticket },
  { label: 'NFT Tickets', to: '/my-nfts', icon: TicketCheck },
  { label: 'Orders', to: '/my-bookings', icon: Package },
];
// Icons of the pages only organizers, gate staff and admins have (their links come from the desktop menu's groups)
const WORK_ICONS = {
  '/organizer/events/new': CalendarPlus,
  '/organizer/dashboard': LayoutDashboard,
  '/admin/dashboard': LayoutDashboard,
  '/scanner': ScanLine,
  '/box-office/sell': Store,
  '/company': Building2,
  '/admin/fraud-watchlist': ShieldAlert,
  '/admin/demand-forecast': TrendingUp,
};

/**
 * The site menu on phones (HomeHeader): profile card, where to go, the customer's tickets, and Sign In / Log Out.
 * `work` holds the extra links of organizers, gate staff and admins. Rows carry data-menu-line for the opening motion.
 */
export default function MobileMenu({ work = [], onNavigate, onLogout }) {
  const { user, isAuthenticated } = useAuth();
  const { pathname } = useLocation();
  const customerPages = !isAuthenticated || ['CUSTOMER', 'ORGANIZER', 'SUPER_ADMIN'].includes(user?.role);
  const groups = [customerPages ? DISCOVER : DISCOVER.slice(0, 2), customerPages ? TICKETS : [], work].filter((g) => g.length);

  return (
    <div className="tl-mm">
      <Link to={isAuthenticated ? '/profile' : '/login'} className="tl-mm-user" onClick={onNavigate} data-menu-line>
        <span className="tl-mm-avatar" aria-hidden="true"><Ticket /></span>
        <span className="tl-mm-who">
          <strong>{isAuthenticated ? user?.name : 'Welcome'}</strong>
          <small>{isAuthenticated ? user?.email : 'Sign in to see your tickets'}</small>
        </span>
        <ChevronRight aria-hidden="true" />
      </Link>

      {groups.map((items) => (
        <ul key={items[0].to} className="tl-mm-group">
          {items.map(({ label, to, icon }) => {
            const Icon = icon || WORK_ICONS[to] || ClipboardCheck;
            const here = pathname === to;
            return (
              <li key={to} data-menu-line>
                <Link to={to} className={`tl-mm-link${here ? ' is-active' : ''}`} aria-current={here ? 'page' : undefined} onClick={onNavigate}>
                  <Icon aria-hidden="true" />
                  <span>{label}</span>
                  <ChevronRight className="tl-mm-go" aria-hidden="true" />
                </Link>
              </li>
            );
          })}
        </ul>
      ))}

      <div className="tl-mm-actions" data-menu-line>
        {isAuthenticated ? (
          <button type="button" className="tl-mm-btn is-green" onClick={onLogout}><LogOut aria-hidden="true" /> Log Out</button>
        ) : (
          <>
            <Link to="/login" className="tl-mm-btn" onClick={onNavigate}><LogIn aria-hidden="true" /> Sign In</Link>
            <Link to="/signup" className="tl-mm-btn is-green" onClick={onNavigate}><UserPlus aria-hidden="true" /> Sign Up</Link>
          </>
        )}
      </div>
    </div>
  );
}
