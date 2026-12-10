import React from 'react';
import { NavLink } from 'react-router-dom';
import './accountNav.css';

// Account areas a customer can open (same routes and roles as App.jsx)
export const ACCOUNT_LINKS = [
  { to: '/wallet', label: 'Tickets' },
  { to: '/my-nfts', label: 'NFT Tickets' },
  { to: '/my-bookings', label: 'Orders' },
  { to: '/resale', label: 'Fan Resale' },
];

/**
 * The account pages' top bar: centred links, the open page in a glowing green pill. It sits in the header's row on
 * wide screens and just below the header on smaller ones. Place it inside a positioned hero section.
 * `links` replaces the customer pages.
 */
export default function AccountNav({ links = ACCOUNT_LINKS, label = 'Your account' }) {
  if (!links.length) return null;
  return (
    <nav className="tl-acct-nav" aria-label={label}>
      {links.map((l) => (
        <NavLink key={l.to} to={l.to} className={({ isActive }) => `tl-acct-nav-link${isActive ? ' is-active' : ''}`}>
          {l.label}
        </NavLink>
      ))}
    </nav>
  );
}
