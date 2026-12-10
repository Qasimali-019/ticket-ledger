import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, Link, Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Mail, Lock, User, Phone, BriefcaseBusiness, RefreshCw } from 'lucide-react';
import AuthShell, { Alert, Field, SubmitButton } from '../components/auth/AuthShell';
import { getHomeRoute } from '../lib/session';
import { validateName, validateSignupEmail, validatePhone, validatePassword } from '../lib/validation';

const ACCOUNT_TYPES = [
  { id: 'customer', label: 'Customer', icon: User },
  { id: 'organizer', label: 'Event Organizer', icon: BriefcaseBusiness },
];

// The form shows a fixed +92, so people type 300 1234567; a full 0300… or +92 300… (autofill, paste) works too
const fullPhone = (v) => {
  const s = v.trim();
  return /^3/.test(s) ? `+92 ${s}` : s;
};
const shortPhone = (v) => (v || '').replace(/^\+92\s*/, '');

export default function Signup() {
  const navigate = useNavigate();
  const { signup, checkSignupEmail, getPendingSignup, updatePendingSignup, user, loading: authLoading } = useAuth();

  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: '',
    password: '',
    confirmPassword: '',
    accountType: 'customer',
  });
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // Editing the unverified signup from this browser (e.g. after "Change email" on the code screen)
  const [editingPending, setEditingPending] = useState(false);
  const [restoring, setRestoring] = useState(true);
  // The address in the field now, for answers that arrive after it was changed
  const emailNow = useRef('');
  emailNow.current = form.email.trim().toLowerCase();
  const emailAnswers = useRef(new Map()); // address -> the server's answer, so each one is asked once
  const [takenEmail, setTakenEmail] = useState(''); // an address that already has an account

  const askAboutEmail = async () => {
    const email = emailNow.current;
    if (validateSignupEmail(email)) return null;
    // A failed check is ignored: the same rules run again when the form is sent
    if (!emailAnswers.current.has(email)) {
      const answer = await checkSignupEmail(email).catch(() => null);
      if (!answer) return null;
      emailAnswers.current.set(email, answer);
    }
    const answer = emailAnswers.current.get(email);
    if (emailNow.current !== email) return null; // changed meanwhile
    if (answer.taken) setTakenEmail(email);
    return { email, ...answer };
  };

  // A complete address and a short pause in typing: say straight away when it already has an account
  useEffect(() => {
    if (restoring || !form.email) return undefined;
    const timer = setTimeout(askAboutEmail, 600);
    return () => clearTimeout(timer);
  }, [form.email, restoring]);

  // Restore name, email, phone and account type from the server-side pending signup. The password is never
  // stored anywhere; in edit mode it can be left blank to keep the one already chosen.
  useEffect(() => {
    let active = true;
    getPendingSignup()
      .then(({ data }) => {
        if (!active) return;
        setForm((prev) => ({ ...prev, name: data.name, email: data.email, phone: shortPhone(data.phone), accountType: data.accountType }));
        setEditingPending(true);
        setAcceptedTerms(true);
      })
      .catch(() => { })
      .finally(() => active && setRestoring(false));
    return () => {
      active = false;
    };
  }, []);

  if (!authLoading && user) return <Navigate to={getHomeRoute(user)} replace />;

  // Rules per field; run on every keystroke so mistakes show while typing
  const checkField = (name, values) => {
    const value = values[name];
    switch (name) {
      case 'name':
        return validateName(value);
      case 'email':
        return validateSignupEmail(value);
      case 'phone':
        return value.trim() ? validatePhone(fullPhone(value)) : 'Enter your mobile number';
      case 'password':
        return editingPending && !value ? null : validatePassword(value);
      case 'confirmPassword':
        return value === values.password ? null : 'Passwords do not match';
      default:
        return null;
    }
  };

  const update = (e) => {
    const { name, value } = e.target;
    const next = { ...form, [name]: name === 'phone' ? shortPhone(value) : value };
    setForm(next);
    setFieldErrors((prev) => ({
      ...prev,
      // An emptied field shows no error while typing; "Create Account" still asks for it
      [name]: next[name] ? checkField(name, next) : null,
      // A changed password re-checks the confirmation once both have been typed
      ...(name === 'password' ? { confirmPassword: value && next.confirmPassword ? checkField('confirmPassword', next) : null } : {}),
    }));
  };

  // Leaving the field: also say when the domain can't receive email. Not while typing, where a half-typed domain
  // would be called wrong
  const leaveEmail = async () => {
    const answer = await askAboutEmail();
    if (answer && !answer.usable && !answer.taken) setFieldErrors((prev) => ({ ...prev, email: answer.message }));
  };

  const emailTaken = Boolean(takenEmail) && takenEmail === emailNow.current;

  const validate = () => {
    const errors = Object.fromEntries(
      ['name', 'email', 'phone', 'password', 'confirmPassword'].map((field) => [field, checkField(field, form)]),
    );
    setFieldErrors(errors);
    return !emailTaken && !Object.values(errors).some(Boolean);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!validate()) return;
    if (!acceptedTerms) {
      setError('Please accept the Terms of Service to continue.');
      return;
    }

    setLoading(true);
    try {
      const payload = {
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        phone: fullPhone(form.phone),
        password: form.password,
        accountType: form.accountType,
      };
      const data = editingPending ? await updatePendingSignup(payload) : await signup(payload);
      const email = data.data?.email || form.email.trim().toLowerCase();
      sessionStorage.setItem('tl_pending_email', email);
      navigate('/verify', { state: { email, notice: data.message } });
    } catch (err) {
      if (err.code === 'NO_PENDING_SIGNUP') {
        // The pending signup expired or was verified elsewhere; continue as a fresh signup
        setEditingPending(false);
      }
      if (err.code === 'EMAIL_TAKEN') setTakenEmail(emailNow.current);
      else if (err.code === 'EMAIL_NOT_USABLE') setFieldErrors((prev) => ({ ...prev, email: err.message }));
      else setError(err.message || 'Registration failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell
      formClass="is-signup"
      eyebrow="Join TicketLedger"
      title={editingPending ? 'Check your details' : 'Create Your Account'}
      subtitle={
        editingPending
          ? "Fix anything that's wrong. If you change your email we'll send a new code to the new address."
          : 'Get started in seconds — verify your address and unlock verified ticketing.'
      }
      footer={
        <>
          Already have an account?{' '}
          <Link to="/login">Sign In</Link>
        </>
      }
    >
      <Alert>{error}</Alert>

      {restoring ? (
        <div className="flex justify-center py-8">
          <RefreshCw className="w-6 h-6 animate-spin text-[#16a34a]" />
        </div>
      ) : (
        <form onSubmit={handleSubmit} noValidate>
          <fieldset className="tl-auth-types">
            <legend className="sr-only">Account type</legend>
            <div className="tl-auth-types-grid">
              {ACCOUNT_TYPES.map(({ id, label, icon: Icon }) => {
                const selected = form.accountType === id;
                return (
                  <label key={id} className={`tl-auth-type${selected ? ' is-selected' : ''}`}>
                    <input type="radio" name="accountType" value={id} checked={selected} onChange={update} className="sr-only" />
                    <Icon className="w-6 h-6" aria-hidden="true" />
                    <strong>{label}</strong>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <Field label="Full name" labelHidden icon={User} name="name" autoComplete="name" maxLength={50} value={form.name} onChange={update} placeholder="Full Name" error={fieldErrors.name} />
          <Field label="Email address" labelHidden icon={Mail} type="email" name="email" autoComplete="email" value={form.email} onChange={update} onBlur={leaveEmail} placeholder="Email Address" error={emailTaken ? (
            <>This email already has an account. <Link to="/login" state={{ email: takenEmail }}>Sign in</Link> or <Link to="/forgot-password" state={{ email: takenEmail }}>reset your password</Link>.</>
          ) : fieldErrors.email} />
          <Field label="Mobile number" labelHidden icon={Phone} prefix="+92" type="tel" name="phone" autoComplete="tel" inputMode="tel" required value={form.phone} onChange={update} placeholder="Mobile Number" error={fieldErrors.phone} />
          <Field label="Password" labelHidden icon={Lock} type="password" name="password" autoComplete="new-password" value={form.password} onChange={update} placeholder={editingPending ? 'New password (blank keeps the old one)' : 'Password'} error={fieldErrors.password} />
          <Field label="Confirm password" labelHidden icon={Lock} type="password" name="confirmPassword" autoComplete="new-password" value={form.confirmPassword} onChange={update} placeholder="Confirm Password" error={fieldErrors.confirmPassword} />

          <label className="tl-auth-check">
            <input type="checkbox" checked={acceptedTerms} onChange={(e) => setAcceptedTerms(e.target.checked)} />
            <span>
              I agree to the{' '}
              <Link to="/terms" target="_blank" rel="noopener">Terms of Service</Link>
              {' '}and{' '}
              <Link to="/privacy" target="_blank" rel="noopener">Privacy Policy</Link>.
            </span>
          </label>

          <SubmitButton arrow={false} loading={loading} loadingText={editingPending ? 'Saving...' : 'Creating account...'}>
            <span>{editingPending ? 'Save and continue' : 'Create Account'}</span>
          </SubmitButton>
        </form>
      )}
    </AuthShell>
  );
}
