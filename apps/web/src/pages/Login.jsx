import React, { useState } from 'react';
import {
  useNavigate,
  Link,
  Navigate,
  useLocation,
} from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  Lock,
  Mail,
  ChevronDown,
  ChevronUp,
  UserRound,
} from 'lucide-react';
import AuthShell, {
  Alert,
  Field,
  SubmitButton,
} from '../components/auth/AuthShell';

const DEMO_ACCOUNTS = [
  { label: 'Customer', email: 'customer@ticketledger.pk' },
  { label: 'Organizer', email: 'organizer@ticketledger.pk' },
  { label: 'Gate Staff (Turnstile)', email: 'staff@ticketledger.pk' },
  { label: 'Super Admin', email: 'admin@ticketledger.pk' },
];

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, user, loading: authLoading } = useAuth();

  const [email, setEmail] = useState(location.state?.email || '');
  const [password, setPassword] = useState('');
  const [showExaminerPreset, setShowExaminerPreset] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Support both a string path and a React Router location object.
  const from = location.state?.from;
  const requestedPath =
    typeof from === 'string'
      ? from
      : from && typeof from.pathname === 'string'
        ? `${from.pathname}${from.search || ''}${from.hash || ''}`
        : null;

  // Allow internal paths only and avoid redirecting back to login.
  const safeFrom =
    requestedPath &&
      requestedPath.startsWith('/') &&
      !requestedPath.startsWith('//') &&
      !requestedPath.includes('\\') &&
      !/[\u0000-\u0020]/.test(requestedPath) &&
      !/^\/login\/?(?:[?#]|$)/i.test(requestedPath)
      ? requestedPath
      : null;

  const redirectTo = safeFrom || '/';

  if (!authLoading && user) {
    return <Navigate to={redirectTo} replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      await login(email.trim(), password);
      navigate(redirectTo, { replace: true });
    } catch (err) {
      if (err.needsVerification) {
        const pendingEmail = err.data?.email || email.trim();

        sessionStorage.setItem('tl_pending_email', pendingEmail);

        navigate('/verify', {
          state: {
            email: pendingEmail,
            notice: err.message,
            from: redirectTo,
          },
        });
        return;
      }

      if (err.code === 'ACCOUNT_SUSPENDED') {
        navigate('/suspended');
        return;
      }

      setError(err.message || 'Invalid email or password.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell
      eyebrow="Welcome to TicketLedger"
      title="Welcome back"
      subtitle="Sign in to manage your tickets and account."
      footer={
        <>
          New to TicketLedger?{' '}
          <Link
            to="/signup"
            className="ml-1"
          >
            Create account
          </Link>
        </>
      }
    >
      <Alert tone="notice">{location.state?.notice}</Alert>
      <Alert>{error}</Alert>

      <form onSubmit={handleSubmit} noValidate>
        <Field
          label="Email address"
          icon={Mail}
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
        />

        <div>
          <Field
            label="Password"
            icon={Lock}
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter your password"
          />

          <div className="tl-auth-forgot">
            <Link
              to="/forgot-password"
              state={{ email }}
            >
              Forgot password?
            </Link>
          </div>
        </div>

        <SubmitButton
          loading={loading}
          loadingText="Signing in..."
          disabled={authLoading || !email.trim() || !password}
        >
          <span>Sign in</span>
        </SubmitButton>
      </form>

      <div className="tl-auth-or" aria-hidden="true"><span>OR</span></div>

      {/* Demo accounts for the project examiners */}
      <div className="tl-auth-demo is-boxed">
        <button
          type="button"
          onClick={() => setShowExaminerPreset((previous) => !previous)}
          aria-expanded={showExaminerPreset}
          className="tl-auth-demo-toggle"
        >
          <span>
            <UserRound className="w-5 h-5" aria-hidden="true" />
            <span>FYP Examiner Demo Logins</span>
          </span>

          {showExaminerPreset ? (
            <ChevronUp className="w-4 h-4" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-4 h-4" aria-hidden="true" />
          )}
        </button>

        {showExaminerPreset && (
          <div className="tl-auth-demo-grid">
            {DEMO_ACCOUNTS.map((acc) => (
              <button
                key={acc.email}
                type="button"
                onClick={() => {
                  setEmail(acc.email);
                  setPassword('Password@123');
                  setError('');
                }}
                className="tl-auth-demo-acc"
              >
                <strong>{acc.label}</strong>
                <small>{acc.email}</small>
              </button>
            ))}
          </div>
        )}
      </div>
    </AuthShell>
  );
}