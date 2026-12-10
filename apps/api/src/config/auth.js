// Authentication settings shared by the auth controller, middleware and token service.
// Env is read lazily because ES module imports run before dotenv.config().

// Signs sessions and hashes one-time codes. No fallback: a secret written in the source is public, so a missing
// JWT_SECRET stops the server at start (config/security.js) instead of signing tokens anyone could forge.
export const getJwtSecret = () => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set.');
  return process.env.JWT_SECRET;
};

export const ACCESS_TOKEN_TTL = '15m';
export const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// A session not refreshed for this long is over (inactivity sign-out). Active tabs refresh about every
// 14 minutes, well inside it; the web app also signs out after the same idle time on its side.
export const SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const REFRESH_COOKIE_NAME = 'tl_refresh';

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;

export const INVITE_TTL_MS = 72 * 60 * 60 * 1000;

// Accounts in these states cannot log in, and their existing sessions are rejected.
export const BLOCKED_STATUSES = ['SUSPENDED', 'BANNED', 'DEACTIVATED', 'FROZEN', 'BLACKLISTED'];

// User-facing wording from the Login & Signup brief, section 7
export const MESSAGES = {
  INVALID_CREDENTIALS: 'Invalid email or password.',
  EMAIL_EXISTS: 'An account with this email already exists. Try logging in.',
  OTP_INCORRECT: (left) => `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} left.`,
  OTP_EXPIRED: 'This code has expired. Please request a new one.',
  OTP_COOLDOWN: (seconds) => `Please wait ${seconds} seconds before requesting a new code.`,
  FORGOT_PASSWORD_SENT: "If an account exists for this email, we've sent a code.",
  ACCOUNT_SUSPENDED: 'Your account has been suspended. Contact support.',
  INVITE_INVALID: 'This invite link is no longer valid. Ask the organizer to send a new one.',
  INVITE_EMAIL_TAKEN: 'This email is already registered with another account type.',
  INVITE_NOT_OWN_EVENT: 'You can only invite staff for your own events.',
  COMPANY_NOT_APPROVED: 'Your company must be approved before you can create events.',
};

// Password rule for every place a password is set (sign-up, reset, staff invite, change password).
// Keep in sync with apps/web/src/lib/validation.js.
export const PASSWORD_RULES = [
  { test: (v) => v.length >= 8, message: 'Password must be at least 8 characters' },
  { test: (v) => /[A-Z]/.test(v), message: 'Password must contain at least 1 uppercase letter' },
  { test: (v) => /\d/.test(v), message: 'Password must contain at least 1 number' },
  { test: (v) => /[^A-Za-z0-9\s]/.test(v), message: 'Password must contain at least 1 special character (e.g. @ # $ % !)' },
];
// Well-known providers: accepted at once. Every other domain is accepted when it can receive email
// (services/emailDomainService.js). This list and the rules below are repeated in apps/web/src/lib/validation.js
export const SIGNUP_EMAIL_DOMAINS = [
  'gmail.com', 'googlemail.com',
  'yahoo.com', 'ymail.com', 'rocketmail.com',
  'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'icloud.com', 'me.com',
  'aol.com', 'protonmail.com', 'proton.me', 'zoho.com',
];
// Domain names: letters, digits and hyphens, at least one dot, a letters-only ending
export const EMAIL_DOMAIN_PATTERN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
// Big providers people mistype, and real domains that only look like a slip
const TYPO_TARGETS = ['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'protonmail.com'];
const NOT_TYPOS = ['mail.com', 'email.com', 'ymail.com', 'cloud.com', 'gmail.de'];
/** One letter missing, added, changed, or two swapped. */
const oneSlip = (a, b) => {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  const restA = a.slice(i);
  const restB = b.slice(i);
  return restA.slice(1) === restB || restA === restB.slice(1) || restA.slice(1) === restB.slice(1)
    || (restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2));
};
/** "gmail.com" for "gmial.com"; null when the domain is no obvious slip. */
export const emailDomainTypo = (domain) => (NOT_TYPOS.includes(domain) ? null : TYPO_TARGETS.find((d) => oneSlip(domain, d)) || null);
export const EMAIL_LOCAL_PATTERN = /^[a-z0-9]+(?:[._+-][a-z0-9]+)*$/;
// Letters with single spaces between words
export const NAME_PATTERN = /^[A-Za-z]+(?: [A-Za-z]+)*$/;
// Pakistani mobile after normalizing: operator codes 030-034 and 0355
export const PK_MOBILE_PATTERN = /^\+923(?:[0-4]\d|55)\d{7}$/;

/** Adds the password rules to a zod string schema. */
export const withPasswordRules = (schema) => PASSWORD_RULES.reduce((s, r) => s.refine(r.test, r.message), schema);
