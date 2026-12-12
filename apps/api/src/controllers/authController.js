import { acceptInvitation, previewInvitation, rejectInvitation } from '../services/orgService.js';
import { adminPermissionsOf, hasAdmin } from '../services/adminAccess.js';
import { AccessError, EVENT_SCOPED_ROLES, ROLE_LABELS, effectivePermissions, findMembership } from '../services/orgAccess.js';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import prisma from '../config/prisma.js';
import behaviorService, { BEHAVIOR_ACTIONS } from '../services/behaviorService.js';
import { issueOtp, consumeOtp, otpCooldownRemaining, getOtpTiming } from '../services/otpService.js';
import {
  sha256,
  signAccessToken,
  issueRefreshToken,
  rotateRefreshToken,
  readRefreshToken,
  isMobileClient,
  revokeRefreshToken,
  revokeAllRefreshTokens,
  clearRefreshCookie,
  setPendingSignupCookie,
  clearPendingSignupCookie,
  readPendingSignupUserId,
  isKnownDevice,
  setKnownDeviceCookie,
} from '../services/tokenService.js';
import { newDeviceCode } from '../config/strictEntry.js';
import {
  BLOCKED_STATUSES,
  OTP_RESEND_COOLDOWN_MS,
  MESSAGES,
  withPasswordRules,
  EMAIL_DOMAIN_PATTERN,
  EMAIL_LOCAL_PATTERN,
  NAME_PATTERN,
  PK_MOBILE_PATTERN,
} from '../config/auth.js';
import { emailDomainProblem } from '../services/emailDomainService.js';

// The role is never taken from the client. Public signup can only create CUSTOMER or ORGANIZER accounts;
// GATE_STAFF come from invites and SUPER_ADMIN from the seed script.
const ACCOUNT_TYPE_TO_ROLE = { customer: 'CUSTOMER', organizer: 'ORGANIZER' };

// Validation Schemas (same rules as the frontend forms)
const emailSchema = z.string().trim().toLowerCase().email('Invalid email address');
// New accounts only: a clean local part, a real domain name and Gmail's own 6-30 character username rule. That the
// domain can receive email is checked after this (emailDomainProblem)
const signupEmailSchema = emailSchema.superRefine((email, ctx) => {
  const [local, domain] = email.split('@');
  if (!EMAIL_LOCAL_PATTERN.test(local)) {
    ctx.addIssue({ code: 'custom', message: 'Use letters, numbers and . _ + - before @' });
  } else if (!EMAIL_DOMAIN_PATTERN.test(domain)) {
    ctx.addIssue({ code: 'custom', message: 'Enter a valid email address, like name@gmail.com' });
  } else if (['gmail.com', 'googlemail.com'].includes(domain) && !/^[a-z0-9.]{6,30}$/.test(local.split('+')[0])) {
    ctx.addIssue({ code: 'custom', message: 'Gmail usernames are 6 to 30 letters, numbers or dots' });
  }
});
const nameSchema = z
  .string()
  .trim()
  .min(2, 'Name must be at least 2 characters')
  .max(50, 'Name must be at most 50 characters')
  .regex(NAME_PATTERN, 'Name can contain letters and single spaces only');
const passwordSchema = withPasswordRules(z.string());
const codeSchema = z.string().regex(/^\d{6}$/, 'The code must be exactly 6 digits');

// Accepts 03XXXXXXXXX, 923XXXXXXXXX or +92 3XX XXXXXXX (spaces/dashes allowed) and normalizes to +923XXXXXXXXX
const phoneSchema = z
  .string()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .transform((v) => (v.startsWith('03') ? `+92${v.slice(1)}` : v.startsWith('923') ? `+${v}` : v))
  .refine((v) => PK_MOBILE_PATTERN.test(v), 'Phone must be a Pakistani mobile number (e.g. 0300 1234567)');

const signupSchema = z.object({
  name: nameSchema,
  email: signupEmailSchema,
  password: passwordSchema,
  // A Pakistani mobile number is required to sign up
  phone: z.string({ required_error: 'Mobile number is required' }).trim().min(1, 'Mobile number is required').pipe(phoneSchema),
  accountType: z.enum(['customer', 'organizer']).optional().default('customer'),
  walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Invalid Ethereum/Polygon wallet address').optional().or(z.literal('')),
});

// Correcting a pending signup: same fields, but the password may be left blank to keep the current one
const pendingSignupUpdateSchema = signupSchema
  .omit({ password: true, walletAddress: true })
  .extend({ password: z.literal('').transform(() => undefined).or(passwordSchema).optional() });

const ROLE_TO_ACCOUNT_TYPE = { CUSTOMER: 'customer', ORGANIZER: 'organizer' };

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required'),
});

// `otpCode` is accepted as an alias of `code` for older clients
const withCodeAlias = (body) => ({ ...body, code: body?.code ?? body?.otpCode });

const verifyOtpSchema = z.object({
  email: emailSchema,
  code: codeSchema,
  purpose: z.literal('VERIFY_EMAIL').optional().default('VERIFY_EMAIL'),
});

const resendOtpSchema = z.object({
  email: emailSchema,
  purpose: z.enum(['VERIFY_EMAIL', 'RESET_PASSWORD']).optional().default('VERIFY_EMAIL'),
});

// New device: the password again plus the code from the email
const verifyDeviceSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required'),
  code: codeSchema,
});

/** Customers signing in on a browser that never confirmed a code for them (strict entry, config/strictEntry.js). */
const needsDeviceCode = (req, user) => newDeviceCode() && user.role === 'CUSTOMER' && !isMobileClient(req) && !isKnownDevice(req, user.id);

const forgotPasswordSchema = z.object({ email: emailSchema });

const resetPasswordSchema = z.object({
  email: emailSchema,
  code: codeSchema,
  newPassword: passwordSchema,
});

const acceptInviteSchema = z.object({
  token: z.string().min(1, 'Invite token is required'),
  name: nameSchema,
  password: passwordSchema,
});

const isBlocked = (user) => BLOCKED_STATUSES.includes(user.status);

const suspendedResponse = (res) =>
  res.status(403).json({ success: false, code: 'ACCOUNT_SUSPENDED', message: MESSAGES.ACCOUNT_SUSPENDED });

const handleError = (res, error, context) => {
  if (error instanceof z.ZodError) {
    return res.status(400).json({
      success: false,
      message: error.errors[0]?.message || 'Validation error',
      errors: error.errors,
    });
  }
  console.error(`${context} error:`, error);
  return res.status(500).json({ success: false, message: `Server error during ${context.toLowerCase()}` });
};

/**
 * The user object returned by login, verify-otp, refresh, accept-invite and /me.
 * Organizers get companyStatus (NONE / PENDING / APPROVED / REJECTED / SUSPENDED) so the frontend can
 * redirect without an extra call.
 */
export const buildAuthUser = async (userId) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      company: { select: { id: true, companyName: true, status: true, rejectionReason: true } },
      memberOfCompany: { select: { id: true, companyName: true } },
    },
  });
  if (!user) return null;

  const isOrganizer = user.role === 'ORGANIZER';
  // Organization membership (separate from the account's role): what the frontend may show this person
  const membership = await findMembership(user.id);
  const organization = membership
    ? {
        id: membership.companyId,
        name: membership.company.companyName,
        status: membership.company.status,
        memberId: membership.id,
        memberStatus: membership.status,
        role: membership.role,
        roleLabel: ROLE_LABELS[membership.role],
        permissions: membership.status === 'ACTIVE' ? effectivePermissions(membership.role, membership.grantedPermissions, membership.revokedPermissions) : [],
        eventScoped: EVENT_SCOPED_ROLES.includes(membership.role),
      }
    : null;
  const ownCompany = isOrganizer ? user.company : null;
  const orgCompany = membership?.status === 'ACTIVE' ? membership.company : null;
  return {
    organization,
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    status: user.status,
    walletAddress: user.walletAddress,
    isSupportAgent: user.isSupportAgent || hasAdmin(user, 'admin.support'),
    adminRole: user.role === 'SUPER_ADMIN' ? user.adminRole || 'OWNER' : null,
    adminPermissions: [...adminPermissionsOf(user)],
    city: user.city,
    emailVerifiedAt: user.emailVerifiedAt,
    createdAt: user.createdAt,
    companyId: user.companyId,
    companyName: (orgCompany || ownCompany || user.memberOfCompany)?.companyName || null,
    // Organizers without a company see NONE (registration screen); members see their organization's status
    companyStatus: orgCompany?.status || (isOrganizer ? ownCompany?.status || 'NONE' : null),
    companyRejectionReason: isOrganizer ? user.company?.rejectionReason || null : null,
  };
};

// Issues an access token + rotating refresh cookie and returns the standard session payload
// (the gate scanner mobile app gets the refresh token in the payload instead of a cookie: tokenService isMobileClient)
const startSession = async (res, userId, req = null) => {
  const user = await buildAuthUser(userId);
  const mobile = isMobileClient(req);
  const refreshToken = await issueRefreshToken(res, user.id, { cookie: !mobile });
  return { user, token: signAccessToken(user), ...(mobile ? { refreshToken } : {}) };
};

const trackLogin = (req, userId, method, email) => {
  const clientSessionId = req.headers['x-session-id'] || req.body?.sessionId;
  if (clientSessionId) {
    behaviorService.attachSessionToUser({ sessionId: clientSessionId, userId });
  }
  behaviorService.trackBehavior({
    req,
    userId,
    action: BEHAVIOR_ACTIONS.LOGIN,
    metadata: { method, email },
  });
};

const unusableEmail = (res, message) => res.status(400).json({ success: false, code: 'EMAIL_NOT_USABLE', message });

/**
 * POST /api/auth/email-check { email }: { usable, taken, message }, asked by the sign-up form while it is filled in.
 * Like signup itself it says when an address has an account, so it is rate limited. The address of this browser's
 * own unfinished signup is not "taken".
 */
export const checkSignupEmail = async (req, res) => {
  try {
    const { email } = z.object({ email: signupEmailSchema }).parse(req.body);
    const owner = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (owner && owner.id !== (await findPendingSignupUser(req))?.id) {
      return res.json({ success: true, data: { usable: false, taken: true, message: MESSAGES.EMAIL_EXISTS } });
    }
    const problem = await emailDomainProblem(email);
    return res.json({ success: true, data: { usable: !problem, taken: false, message: problem } });
  } catch (error) {
    return handleError(res, error, 'Email check');
  }
};

/**
 * POST /api/auth/signup
 */
export const signup = async (req, res) => {
  try {
    // This browser already has an unverified signup: correct it instead of creating a second account
    if (await findPendingSignupUser(req)) return updatePendingSignup(req, res);

    const { name, email, password, phone, accountType, walletAddress } = signupSchema.parse(req.body);
    const problem = await emailDomainProblem(email);
    if (problem) return unusableEmail(res, problem);

    if (walletAddress) {
      const existingWallet = await prisma.user.findFirst({
        where: { walletAddress: walletAddress.toLowerCase() },
      });
      if (existingWallet) {
        return res.status(400).json({
          success: false,
          message: 'This MetaMask wallet address is already linked to another account.',
        });
      }
    }

    // Only the email must be unique: one phone number may be shared by several accounts
    // (e.g. the same person's customer and organizer accounts).
    const existingUser = await prisma.user.findFirst({ where: { email } });
    if (existingUser) {
      return res.status(409).json({ success: false, code: 'EMAIL_TAKEN', message: MESSAGES.EMAIL_EXISTS });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: {
        name,
        email,
        phone: phone || null,
        passwordHash,
        role: ACCOUNT_TYPE_TO_ROLE[accountType],
        status: 'PENDING_VERIFICATION',
        walletAddress: walletAddress || null,
      },
      select: { id: true, name: true, email: true },
    });

    // No session is issued until the email is verified; the pending-signup cookie only allows correcting it
    await issueOtp(user, 'VERIFY_EMAIL');
    setPendingSignupCookie(res, user.id);
    trackLogin(req, user.id, 'REGISTRATION_PENDING_OTP', user.email);

    return res.status(201).json({
      success: true,
      requiresOtp: true,
      message: `We sent a 6-digit verification code to ${user.email}.`,
      data: { email: user.email, ...(await getOtpTiming(user.id, 'VERIFY_EMAIL')) },
    });
  } catch (error) {
    if (error?.code === 'P2002') return res.status(409).json({ success: false, code: 'EMAIL_TAKEN', message: MESSAGES.EMAIL_EXISTS });
    return handleError(res, error, 'Registration');
  }
};

// The unverified user identified by this browser's signed pending-signup cookie, or null
const findPendingSignupUser = async (req) => {
  const userId = readPendingSignupUserId(req);
  if (!userId) return null;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  return user?.status === 'PENDING_VERIFICATION' ? user : null;
};

const noPendingSignup = (res) =>
  res.status(401).json({
    success: false,
    code: 'NO_PENDING_SIGNUP',
    message: 'Your signup session has expired. Please sign in or create your account again.',
  });

/**
 * GET /api/auth/pending-signup — the unverified signup from this browser (no password) and OTP timing
 */
export const getPendingSignup = async (req, res) => {
  try {
    const user = await findPendingSignupUser(req);
    if (!user) return noPendingSignup(res);
    return res.status(200).json({
      success: true,
      data: {
        name: user.name,
        email: user.email,
        phone: user.phone || '',
        accountType: ROLE_TO_ACCOUNT_TYPE[user.role] || 'customer',
        ...(await getOtpTiming(user.id, 'VERIFY_EMAIL')),
      },
    });
  } catch (error) {
    return handleError(res, error, 'Pending signup lookup');
  }
};

/**
 * PATCH /api/auth/pending-signup — corrects the unverified signup from this browser.
 * Ownership comes only from the signed cookie. The record's own email and phone are excluded from the
 * uniqueness checks; other accounts' values are still rejected. A changed email cancels the old code,
 * stays unverified and gets a new code (subject to the normal resend cooldown).
 */
export const updatePendingSignup = async (req, res) => {
  try {
    const user = await findPendingSignupUser(req);
    if (!user) return noPendingSignup(res);

    const { name, email, phone, password, accountType } = pendingSignupUpdateSchema.parse(req.body);
    const others = { id: { not: user.id } };

    if (await prisma.user.findFirst({ where: { email, ...others } })) {
      return res.status(409).json({ success: false, code: 'EMAIL_TAKEN', message: MESSAGES.EMAIL_EXISTS });
    }

    const emailChanged = email !== user.email;
    if (emailChanged) {
      const problem = await emailDomainProblem(email);
      if (problem) return unusableEmail(res, problem);
      const waitSeconds = await otpCooldownRemaining(user.id, 'VERIFY_EMAIL');
      if (waitSeconds > 0) {
        return res.status(429).json({
          success: false,
          message: MESSAGES.OTP_COOLDOWN(waitSeconds),
          data: { retryAfter: waitSeconds },
        });
      }
    }

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        name,
        email,
        phone: phone || null,
        role: ACCOUNT_TYPE_TO_ROLE[accountType],
        ...(password ? { passwordHash: await bcrypt.hash(password, 10) } : {}),
        ...(emailChanged ? { emailVerifiedAt: null } : {}),
      },
    });

    // issueOtp cancels every earlier code, so the code sent to the old address stops working
    if (emailChanged) await issueOtp(updated, 'VERIFY_EMAIL');
    setPendingSignupCookie(res, updated.id);

    return res.status(200).json({
      success: true,
      requiresOtp: true,
      message: emailChanged
        ? `We sent a new 6-digit verification code to ${updated.email}.`
        : `Your details were updated. Enter the code sent to ${updated.email}.`,
      data: { email: updated.email, emailChanged, ...(await getOtpTiming(updated.id, 'VERIFY_EMAIL')) },
    });
  } catch (error) {
    // A concurrent signup took the email between the check and the update
    if (error?.code === 'P2002') {
      return res.status(409).json({ success: false, code: 'EMAIL_TAKEN', message: MESSAGES.EMAIL_EXISTS });
    }
    return handleError(res, error, 'Signup update');
  }
};

/**
 * POST /api/auth/verify-otp — verifies the email and activates the account. No session: the person signs in next
 */
export const verifyOtp = async (req, res) => {
  try {
    const { email, code } = verifyOtpSchema.parse(withCodeAlias(req.body));

    const user = await prisma.user.findUnique({ where: { email } });
    if (user && isBlocked(user)) return suspendedResponse(res);

    const result = await consumeOtp(user?.id, 'VERIFY_EMAIL', code);
    if (!result.ok) {
      return res.status(400).json({ success: false, message: result.message });
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerifiedAt: user.emailVerifiedAt || new Date(),
        ...(user.status === 'PENDING_VERIFICATION' ? { status: 'ACTIVE' } : {}),
      },
    });

    clearPendingSignupCookie(res);
    // The code reached this browser through the account's inbox: it is a known device for the sign-in that follows
    setKnownDeviceCookie(res, user.id);
    return res.status(200).json({ success: true, message: 'Email verified successfully.', data: { user: await buildAuthUser(user.id) } });
  } catch (error) {
    return handleError(res, error, 'Verification');
  }
};

/**
 * POST /api/auth/resend-otp
 */
export const resendOtp = async (req, res) => {
  try {
    const { email, purpose } = resendOtpSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email } });

    // Verification codes only go to unverified accounts, reset codes to any non-blocked account.
    // Everyone else gets the same generic answer so the endpoint does not reveal which emails exist.
    const eligible = user && !isBlocked(user) && (purpose === 'RESET_PASSWORD' || user.status === 'PENDING_VERIFICATION');
    if (eligible) {
      const waitSeconds = await otpCooldownRemaining(user.id, purpose);
      if (waitSeconds > 0) {
        return res.status(429).json({
          success: false,
          message: MESSAGES.OTP_COOLDOWN(waitSeconds),
          data: { retryAfter: waitSeconds },
        });
      }
      await issueOtp(user, purpose);
    }

    return res.status(200).json({
      success: true,
      message: MESSAGES.FORGOT_PASSWORD_SENT,
      data: { retryAfter: OTP_RESEND_COOLDOWN_MS / 1000 },
    });
  } catch (error) {
    return handleError(res, error, 'Resend code');
  }
};

/**
 * POST /api/auth/login
 */
export const login = async (req, res) => {
  try {
    const { email, password } = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email } });

    // Same response for unknown email and wrong password
    const isMatch = user ? await bcrypt.compare(password, user.passwordHash) : false;
    if (!isMatch) {
      return res.status(401).json({ success: false, message: MESSAGES.INVALID_CREDENTIALS });
    }

    if (isBlocked(user)) return suspendedResponse(res);

    // Unverified email: send a fresh code (unless one was just sent) and send the user to /verify
    if (user.status === 'PENDING_VERIFICATION') {
      if ((await otpCooldownRemaining(user.id, 'VERIFY_EMAIL')) === 0) {
        await issueOtp(user, 'VERIFY_EMAIL');
      }
      // The password was correct, so this browser may correct the pending signup
      setPendingSignupCookie(res, user.id);
      return res.status(403).json({
        success: false,
        needsVerification: true,
        message: `Please verify your email first. We've sent a 6-digit code to ${user.email}.`,
        data: { email: user.email },
      });
    }

    // New phone or browser: a code to the account's email first, so a login handed to someone else isn't enough
    if (needsDeviceCode(req, user)) {
      if ((await otpCooldownRemaining(user.id, 'NEW_DEVICE')) === 0) await issueOtp(user, 'NEW_DEVICE');
      return res.status(403).json({
        success: false,
        needsDeviceCode: true,
        message: `New device: we've sent a 6-digit sign-in code to ${user.email}.`,
        data: { email: user.email, ...(await getOtpTiming(user.id, 'NEW_DEVICE')) },
      });
    }

    trackLogin(req, user.id, 'PASSWORD', user.email);
    const session = await startSession(res, user.id, req);
    return res.status(200).json({ success: true, message: 'Logged in successfully.', data: session });
  } catch (error) {
    return handleError(res, error, 'Login');
  }
};

/**
 * POST /api/auth/verify-device — finishes a sign-in on a new device: password and the emailed code. The browser is
 * then remembered (tl_device cookie) and no code is asked there again.
 */
export const verifyDevice = async (req, res) => {
  try {
    const { email, password, code } = verifyDeviceSchema.parse(withCodeAlias(req.body));
    const user = await prisma.user.findUnique({ where: { email } });
    const isMatch = user ? await bcrypt.compare(password, user.passwordHash) : false;
    if (!isMatch) return res.status(401).json({ success: false, message: MESSAGES.INVALID_CREDENTIALS });
    if (isBlocked(user)) return suspendedResponse(res);
    if (user.status !== 'ACTIVE') return res.status(403).json({ success: false, message: 'Please verify your email first.' });
    const result = await consumeOtp(user.id, 'NEW_DEVICE', code);
    if (!result.ok) return res.status(400).json({ success: false, message: result.message });
    setKnownDeviceCookie(res, user.id);
    trackLogin(req, user.id, 'PASSWORD', user.email);
    const session = await startSession(res, user.id, req);
    return res.status(200).json({ success: true, message: 'Device confirmed. Logged in successfully.', data: session });
  } catch (error) {
    return handleError(res, error, 'Verify device');
  }
};

/** POST /api/auth/resend-device-code — a new sign-in code (password needed, so nobody can flood an inbox). */
export const resendDeviceCode = async (req, res) => {
  try {
    const { email, password } = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email } });
    const isMatch = user ? await bcrypt.compare(password, user.passwordHash) : false;
    if (!isMatch) return res.status(401).json({ success: false, message: MESSAGES.INVALID_CREDENTIALS });
    const waitSeconds = await otpCooldownRemaining(user.id, 'NEW_DEVICE');
    if (waitSeconds > 0) return res.status(429).json({ success: false, message: `Please wait ${waitSeconds} seconds before asking for another code.`, data: { retryAfter: waitSeconds } });
    await issueOtp(user, 'NEW_DEVICE');
    return res.status(200).json({ success: true, message: `A new code was sent to ${user.email}.`, data: await getOtpTiming(user.id, 'NEW_DEVICE') });
  } catch (error) {
    return handleError(res, error, 'Resend device code');
  }
};

/**
 * POST /api/auth/refresh — rotates the refresh cookie and returns a new access token
 */
export const refresh = async (req, res) => {
  try {
    const userId = await rotateRefreshToken(req, res);
    if (!userId) {
      clearRefreshCookie(res);
      return res.status(401).json({ success: false, message: 'Session expired. Please log in again.' });
    }

    const user = await buildAuthUser(userId);
    if (!user || isBlocked(user)) {
      await revokeAllRefreshTokens(userId);
      clearRefreshCookie(res);
      return user ? suspendedResponse(res) : res.status(401).json({ success: false, message: 'Session expired.' });
    }

    // A browser already signed in counts as a known device (no code asked here after strict entry is switched on)
    if (newDeviceCode() && user.role === 'CUSTOMER' && !isMobileClient(req) && !isKnownDevice(req, userId)) setKnownDeviceCookie(res, userId);
    return res.status(200).json({ success: true, data: { user, token: signAccessToken(user), ...(res.locals.refreshToken ? { refreshToken: res.locals.refreshToken } : {}) } });
  } catch (error) {
    return handleError(res, error, 'Refresh');
  }
};

/**
 * POST /api/auth/logout
 */
export const logout = async (req, res) => {
  try {
    await revokeRefreshToken(readRefreshToken(req));
    clearRefreshCookie(res);
    return res.status(204).end();
  } catch (error) {
    return handleError(res, error, 'Logout');
  }
};

/**
 * POST /api/auth/forgot-password — always answers with the same generic message
 */
export const forgotPassword = async (req, res) => {
  try {
    const { email } = forgotPasswordSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email } });

    if (user && !isBlocked(user) && (await otpCooldownRemaining(user.id, 'RESET_PASSWORD')) === 0) {
      await issueOtp(user, 'RESET_PASSWORD');
    }

    return res.status(200).json({ success: true, message: MESSAGES.FORGOT_PASSWORD_SENT });
  } catch (error) {
    return handleError(res, error, 'Forgot password');
  }
};

/**
 * POST /api/auth/reset-password
 */
export const resetPassword = async (req, res) => {
  try {
    const { email, code, newPassword } = resetPasswordSchema.parse(withCodeAlias(req.body));
    const user = await prisma.user.findUnique({ where: { email } });
    if (user && isBlocked(user)) return suspendedResponse(res);

    const result = await consumeOtp(user?.id, 'RESET_PASSWORD', code);
    if (!result.ok) {
      return res.status(400).json({ success: false, message: result.message });
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await bcrypt.hash(newPassword, 10),
        // The code was delivered to this inbox, which also proves the email
        emailVerifiedAt: user.emailVerifiedAt || new Date(),
        ...(user.status === 'PENDING_VERIFICATION' ? { status: 'ACTIVE' } : {}),
      },
    });
    await revokeAllRefreshTokens(user.id);
    setKnownDeviceCookie(res, user.id); // the reset code came through the account's inbox, as a device code would

    return res.status(200).json({ success: true, message: 'Your password has been reset. You can now log in.' });
  } catch (error) {
    return handleError(res, error, 'Reset password');
  }
};

/**
 * GET /api/auth/invite/:token: what the invitation offers (organization, role, events) and whether an account
 * already uses the invited email (then the invitee signs in to accept).
 */
export const getInvite = async (req, res) => {
  try {
    const preview = await previewInvitation(req.params.token);
    if (!preview) {
      return res.status(410).json({ success: false, code: 'INVITE_INVALID', message: MESSAGES.INVITE_INVALID });
    }
    const first = preview.events[0];
    return res.status(200).json({
      success: true,
      data: {
        ...preview,
        // Fields of the original gate staff invite page
        eventName: first?.name || null,
        eventDate: first?.date || null,
        venue: first ? `${first.venue}, ${first.city}` : null,
      },
    });
  } catch (error) {
    return handleError(res, error, 'Invite lookup');
  }
};

/**
 * POST /api/auth/accept-invite. Signed in (Bearer): joins with that account, whose verified email must be the
 * invited one. Not signed in: { token, name, password } creates the account. Single use either way.
 */
export const acceptInvite = async (req, res) => {
  try {
    let passwordHash = null;
    let name = null;
    if (!req.user) {
      const body = acceptInviteSchema.parse(req.body);
      name = body.name;
      passwordHash = await bcrypt.hash(body.password, 10);
    } else {
      z.object({ token: z.string().min(1, 'Invite token is required') }).parse(req.body);
    }
    const { user, member } = await acceptInvitation(req, { token: req.body.token, name, passwordHash });

    trackLogin(req, user.id, 'ORG_INVITE_ACCEPTED', user.email);
    const session = await startSession(res, user.id);
    return res.status(req.user ? 200 : 201).json({
      success: true,
      message: member.role === 'GATE_STAFF' && !req.user ? 'Your gate staff account is ready.' : 'You have joined the organization.',
      data: session,
    });
  } catch (error) {
    if (error instanceof AccessError) return res.status(error.status).json({ success: false, code: error.code, message: error.message });
    if (error?.code === 'P2002') return res.status(409).json({ success: false, message: 'This account already belongs to an organization.' });
    return handleError(res, error, 'Accept invite');
  }
};

/** POST /api/auth/invite/:token/reject: declines the invitation (its link stops working). */
export const rejectInvite = async (req, res) => {
  try {
    await rejectInvitation(req, req.params.token);
    return res.status(200).json({ success: true, message: 'Invitation declined.' });
  } catch (error) {
    if (error instanceof AccessError) return res.status(error.status).json({ success: false, code: error.code, message: error.message });
    return handleError(res, error, 'Decline invite');
  }
};

/**
 * GET /api/auth/me
 */
export const getMe = async (req, res) => {
  try {
    const user = await buildAuthUser(req.user.id);
    return res.status(200).json({ success: true, data: { user } });
  } catch (error) {
    return handleError(res, error, 'Profile');
  }
};
