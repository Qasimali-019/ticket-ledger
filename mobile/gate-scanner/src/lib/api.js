/**
 * HTTP client for the hosted API, with the session (access token in memory, refresh token in secure storage).
 *
 * Errors have the axios shape the scan rules expect (scanModel.classifySyncError): err.response = { status, data }
 * when the server answered, no err.response when there was no connection or the request timed out.
 * An expired access token (401 TOKEN_EXPIRED) is refreshed once and the request sent again; device credential
 * refusals (401 DEVICE_*) are left to the caller (deviceAuth.js).
 */
import { API_URL, CLIENT_HEADER, SCANNER_ROLES } from './config';
import { getSecret, setSecret, deleteSecret } from './secure';
import { kvGet, kvSet } from './db';

let accessToken = null;
let currentUser = null;
// "Remember me" off: the refresh token lives only in memory and the next app start asks to sign in again
let memoryRefresh = null;
let remember = true;
const listeners = new Set();

/** Called with (user | null) whenever the session starts or ends (login, logout, expired, suspended). */
export function onSessionChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const emit = () => listeners.forEach((fn) => fn(currentUser));

export const getUser = () => currentUser;

function httpError(status, data) {
  const err = new Error(data?.message || `Request failed (${status})`);
  err.response = { status, data: data || {} };
  return err;
}

async function send({ method = 'get', url, params, data, headers = {}, timeout = 15000, auth = true }) {
  if (!API_URL) throw Object.assign(new Error('The app has no server address (EXPO_PUBLIC_API_URL).'), { config: true });
  const qs = params ? `?${new URLSearchParams(Object.entries(params).filter(([, v]) => v != null)).toString()}` : '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  let res;
  try {
    res = await fetch(`${API_URL}/api${url}${qs}`, {
      method: method.toUpperCase(),
      headers: {
        'Content-Type': 'application/json',
        ...CLIENT_HEADER,
        ...(auth && accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...headers,
      },
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: controller.signal,
      credentials: 'omit', // the session lives in secure storage, never in cookies
    });
  } catch (cause) {
    const err = new Error(cause?.name === 'AbortError' ? 'The server took too long to answer' : 'No connection to the server');
    err.cause = cause;
    throw err; // no err.response: offline
  } finally {
    clearTimeout(timer);
  }
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw httpError(res.status, body);
  return { status: res.status, data: body };
}

// ---------- Session ----------
async function startSession(data) {
  accessToken = data.token;
  currentUser = data.user;
  if (data.refreshToken) {
    memoryRefresh = data.refreshToken;
    if (remember) await setSecret('tl.refresh', data.refreshToken);
  }
  // Who is signed in, for starting without a connection (the offline list belongs to this user)
  const u = data.user || {};
  await kvSet('lastUser', { id: u.id, name: u.name, email: u.email, role: u.role }).catch(() => {});
  emit();
  return currentUser;
}

async function endSession() {
  accessToken = null;
  currentUser = null;
  memoryRefresh = null;
  await deleteSecret('tl.refresh');
  await kvSet('lastUser', null).catch(() => {});
  emit();
}

let refreshing = null;
/** Exchanges the stored refresh token for a new access token (one at a time). Returns true when it worked. */
function refreshSession() {
  if (!refreshing) {
    refreshing = (async () => {
      const refreshToken = memoryRefresh || (await getSecret('tl.refresh'));
      if (!refreshToken) return false;
      try {
        const res = await send({ method: 'post', url: '/auth/refresh', data: { refreshToken }, auth: false });
        await startSession(res.data.data);
        return true;
      } catch (err) {
        if (err.response) await endSession(); // refused: the session is over (no connection: keep it for later)
        return false;
      }
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

/** Any API call. Refreshes an expired access token once; a suspended account ends the session. */
export async function request(config) {
  // Started offline (restoreSession): get an access token as soon as there is a connection
  if (config.auth !== false && !accessToken && currentUser) await refreshSession();
  try {
    return await send(config);
  } catch (err) {
    const code = err.response?.data?.code;
    if (err.response?.status === 403 && code === 'ACCOUNT_SUSPENDED') await endSession();
    if (err.response?.status === 401 && code === 'TOKEN_EXPIRED' && config.auth !== false && (await refreshSession())) {
      return send(config);
    }
    throw err;
  }
}

/**
 * Signs in. Only gate staff accounts are kept: any other role is signed out again at once.
 * Throws with err.response.data.message from the server (wrong password, unverified email, suspended).
 */
export async function login(email, password, { rememberMe = true } = {}) {
  remember = rememberMe;
  if (!rememberMe) await deleteSecret('tl.refresh');
  const res = await send({ method: 'post', url: '/auth/login', data: { email: String(email).trim(), password }, auth: false });
  const { user, refreshToken } = res.data.data;
  if (!SCANNER_ROLES.includes(user?.role)) {
    await send({ method: 'post', url: '/auth/logout', data: { refreshToken }, auth: false }).catch(() => {});
    throw httpError(403, { message: 'This app is for gate staff only. Use the TicketLedger website for other accounts.' });
  }
  return startSession(res.data.data);
}

/**
 * On app start: resumes the saved session. Returns the user, or null (sign in needed). Without a connection the
 * session can't be checked: the last signed-in user is returned with offline: true, so the scanner can still
 * decide scans from that user's offline list; the session is refreshed once the connection is back.
 */
export async function restoreSession() {
  const refreshToken = await getSecret('tl.refresh');
  if (!refreshToken) return null;
  remember = true;
  try {
    const res = await send({ method: 'post', url: '/auth/refresh', data: { refreshToken }, auth: false });
    if (!SCANNER_ROLES.includes(res.data.data.user?.role)) {
      await endSession();
      return null;
    }
    return startSession(res.data.data);
  } catch (err) {
    if (err.response) {
      await endSession();
      return null;
    }
    // No connection: scanning continues from the offline list as the last signed-in user
    const last = await kvGet('lastUser').catch(() => null);
    if (!last?.id) return null;
    currentUser = last;
    emit();
    return { ...last, offline: true };
  }
}

export async function logout() {
  const refreshToken = memoryRefresh || (await getSecret('tl.refresh'));
  if (refreshToken) await send({ method: 'post', url: '/auth/logout', data: { refreshToken }, auth: false }).catch(() => {});
  await endSession();
}

export const api = {
  get: (url, config = {}) => request({ ...config, method: 'get', url }),
  post: (url, data, config = {}) => request({ ...config, method: 'post', url, data }),
  patch: (url, data, config = {}) => request({ ...config, method: 'patch', url, data }),
  delete: (url, config = {}) => request({ ...config, method: 'delete', url }),
};
