/**
 * The hosted TicketLedger API, without /api (same value as the web app's VITE_API_URL). Set EXPO_PUBLIC_API_URL in
 * mobile/gate-scanner/.env; phones need HTTPS (plain http works only for a dev server on the same Wi-Fi).
 */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || '').replace(/\/+$/, '');

/** The TicketLedger website (for "Forgot Password?"), without a trailing slash. Optional. */
export const WEB_URL = (process.env.EXPO_PUBLIC_WEB_URL || '').replace(/\/+$/, '');

export const APP_VERSION = 'gate-mobile-1.0.1';

/** Sent on every request: the API answers login / refresh with the refresh token in the body (tokenService.js). */
export const CLIENT_HEADER = { 'X-TL-Client': 'gate-mobile' };

/** Only gate staff use this app. */
export const SCANNER_ROLES = ['GATE_STAFF'];
