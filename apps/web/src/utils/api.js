import axios from 'axios';
import { getAccessToken, installAxiosInterceptor } from '../lib/session';
import { installTypedConfirm } from '../lib/typedConfirm';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

const api = axios.create({
  baseURL: `${API_BASE_URL}/api`,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Helper to get or create persistent client session ID
export const getClientSessionId = () => {
  let sessionId = localStorage.getItem('tl_session_id');
  if (!sessionId) {
    sessionId = 'sess_' + Math.random().toString(36).substring(2, 10) + '_' + Date.now().toString(36);
    localStorage.setItem('tl_session_id', sessionId);
  }
  return sessionId;
};

api.interceptors.request.use(
  (config) => {
    const token = getAccessToken();
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    // Attach persistent session ID for guest and authenticated telemetry
    config.headers['x-session-id'] = getClientSessionId();
    // File uploads: with the JSON default above, axios turns FormData into JSON and the files are lost. Marked as
    // multipart, the browser sends it as is (with its own boundary).
    if (typeof FormData !== 'undefined' && config.data instanceof FormData) config.headers['Content-Type'] = 'multipart/form-data';
    return config;
  },
  (error) => Promise.reject(error)
);

// Retries once with a refreshed token when the access token has expired
installAxiosInterceptor(api);
// Destructive admin actions: ask the admin to type the confirmation phrase, then retry
installTypedConfirm(api);

// Organizers and gate staff with an incomplete profile can't request approvals: ProfileGate shows what is missing
api.interceptors.response.use(
  (res) => res,
  (error) => {
    if (error.response?.data?.code === 'PROFILE_INCOMPLETE') {
      window.dispatchEvent(new CustomEvent('tl:profile-incomplete', { detail: error.response.data }));
    }
    return Promise.reject(error);
  },
);

// Client-side telemetry helper
export const trackClientBehavior = async (action, eventId = null, metadata = {}) => {
  try {
    await api.post('/behavior/track', {
      action,
      eventId,
      metadata,
      sessionId: getClientSessionId(),
    });
  } catch (err) {
    // Non-blocking telemetry
    console.debug('Telemetry ping failed:', err.message);
  }
};

export default api;
