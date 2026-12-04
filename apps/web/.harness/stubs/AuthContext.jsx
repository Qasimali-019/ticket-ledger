import React from 'react';
const noop = async () => ({});
const value = new Proxy({ user: { id: 'u1', name: 'Qasim Test', role: 'CUSTOMER' }, isAuthenticated: true, loading: false, token: 't' }, { get: (t, k) => (k in t ? t[k] : noop) });
export function AuthProvider({ children }) { return <>{children}</>; }
export function useAuth() { return value; }
