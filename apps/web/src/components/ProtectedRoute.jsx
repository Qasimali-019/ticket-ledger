import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { activeOrg, can } from '../lib/permissions';
import ErrorPage from './error/ErrorPage';

const ACCOUNT_LABELS = { CUSTOMER: 'a customer', ORGANIZER: 'an organizer', SUPER_ADMIN: 'an admin', GATE_STAFF: 'gate staff' };
const ROLE_WORDS = { CUSTOMER: 'customers', ORGANIZER: 'organizers', SUPER_ADMIN: 'TicketLedger admins', GATE_STAFF: 'gate staff' };
// "event.pricing" → "Event pricing"
const permissionWords = (p) => p.replace(/[._]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const list = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}` : items[0] || '');

/**
 * Route guard. The API enforces the same rules; this only keeps users out of screens they can't use.
 * - allowedRoles: roles that may open the route
 * - permission: organization permission(s); members of any account type who hold one may open the route
 * - requireApprovedCompany: organizers whose company is not APPROVED are sent to the company status screen
 */
export default function ProtectedRoute({ children, allowedRoles, permission, requireApprovedCompany = false }) {
  const { user, loading, isAuthenticated } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-[50vh] flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-emerald-500"></div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  // Organizer screens are opened by organization permission (members of any account type). An organizer account
  // with no organization yet passes, so requireApprovedCompany can send it to company registration.
  const roleListed = Boolean(allowedRoles?.includes(user.role));
  const byRole = permission
    ? user.role === 'SUPER_ADMIN' ? roleListed : roleListed && user.role === 'ORGANIZER' && !activeOrg(user)
    : roleListed;
  const byPermission = Boolean(permission) && user.role !== 'SUPER_ADMIN' && can(user, permission);
  if ((allowedRoles || permission) && !byRole && !byPermission) {
    const org = activeOrg(user);
    // Organization members miss a permission their owner can grant; everyone else is the wrong kind of account
    const byOrg = Boolean(permission) && Boolean(org);
    return (
      <ErrorPage
        kind="403"
        text={byOrg
          ? `Your role at ${org.name || 'your organization'} doesn’t include this page. Ask your organization’s owner or an admin to give you access.`
          : `This page is for ${list((allowedRoles || []).map((r) => ROLE_WORDS[r] || r.toLowerCase()))}.`}
        details={[
          byOrg ? `Your role: ${org.roleLabel || org.role}` : `Signed in as ${ACCOUNT_LABELS[user.role] || user.role.toLowerCase()}`,
          byOrg && `Needs: ${list([permission].flat().map(permissionWords))}`,
        ]}
      />
    );
  }

  if (requireApprovedCompany && user.role !== 'SUPER_ADMIN' && user.companyStatus !== 'APPROVED') {
    // Organizers register or follow their company; members of a company that isn't approved wait for it
    if (user.role === 'ORGANIZER' && !activeOrg(user)) return <Navigate to="/company" replace />;
    if (user.role === 'ORGANIZER' && activeOrg(user)?.role === 'OWNER') return <Navigate to="/company" replace />;
    return (
      <ErrorPage
        kind="review"
        text={`${user.companyName || activeOrg(user)?.name || 'Your organization'} isn’t approved by TicketLedger yet, so this screen isn’t available. It opens as soon as it’s approved.`}
      />
    );
  }

  return children;
}
