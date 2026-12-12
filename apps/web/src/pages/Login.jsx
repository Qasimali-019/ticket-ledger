import React, { useState } from 'react';
import {
  useNavigate,
  Link,
  Navigate,
  useLocation,
} from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Lock, Mail } from 'lucide-react';
import AuthShell, {
  Alert,
  Field,
  OtpInput,
  SubmitButton,
} from '../components/auth/AuthShell';

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, verifyDevice, resendDeviceCode, user, loading: authLoading } = useAuth();

  const [email, setEmail] = useState(location.state?.email || '');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // New phone or browser: the server emailed a sign-in code (strict entry)
  const [deviceStep, setDeviceStep] = useState(null);
  const [code, setCode] = useState('');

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

      if (err.needsDeviceCode) {
        setDeviceStep({ email: err.data?.email || email.trim(), notice: err.message });
        setCode('');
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

  const handleDeviceCode = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await verifyDevice(email.trim(), password, code);
      navigate(redirectTo, { replace: true });
    } catch (err) {
      setError(err.message || 'That code didn’t work.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendDeviceCode = async () => {
    setError('');
    try {
      const res = await resendDeviceCode(email.trim(), password);
      setDeviceStep((d) => ({ ...d, notice: res.message }));
    } catch (err) {
      setError(err.message);
    }
  };

  if (deviceStep) {
    return (
      <AuthShell
        eyebrow="New device"
        title="Confirm it’s you"
        subtitle={`Enter the 6-digit code we sent to ${deviceStep.email}. This phone or browser is remembered after that.`}
        footer={(
          <>
            Didn’t get it?{' '}
            <button type="button" className="ml-1 tl-auth-linkbtn" onClick={handleResendDeviceCode}>Send a new code</button>
            {' · '}
            <button type="button" className="tl-auth-linkbtn" onClick={() => { setDeviceStep(null); setError(''); }}>Back</button>
          </>
        )}
      >
        <Alert tone="notice">{deviceStep.notice}</Alert>
        <Alert>{error}</Alert>
        <form onSubmit={handleDeviceCode} noValidate>
          <OtpInput value={code} onChange={setCode} disabled={loading} />
          <SubmitButton arrow={false} loading={loading} loadingText="Checking..." disabled={code.length !== 6}>
            <span>Confirm and sign in</span>
          </SubmitButton>
        </form>
      </AuthShell>
    );
  }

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
          arrow={false}
          loading={loading}
          loadingText="Signing in..."
          disabled={authLoading || !email.trim() || !password}
        >
          <span>Sign in</span>
        </SubmitButton>
      </form>
    </AuthShell>
  );
}