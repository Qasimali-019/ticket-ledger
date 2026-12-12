import prisma from '../config/prisma.js';
import { strictEntry } from '../config/strictEntry.js';

/**
 * Profile completeness. Organizers and gate staff need every profile field, including a profile picture,
 * before they can ask TicketLedger for an approval (organization, event, launch, prebooked dates).
 * Customers' profiles are optional; the app only suggests completing them.
 */
export const PROFILE_FIELDS = [
  { key: 'avatarUrl', label: 'Profile picture', ok: (u) => Boolean(u.avatarUrl) },
  { key: 'salutation', label: 'Salutation', ok: (u) => Boolean(u.salutation?.trim()) },
  { key: 'name', label: 'First and last name', ok: (u) => (u.name || '').trim().split(/\s+/).filter(Boolean).length >= 2 },
  { key: 'phone', label: 'Phone number', ok: (u) => (u.phone || '').replace(/\D/g, '').length >= 10 },
  { key: 'city', label: 'City', ok: (u) => Boolean(u.city?.trim()) },
];

// Roles whose profile must be complete before an approval request
export const STRICT_ROLES = new Set(['ORGANIZER', 'GATE_STAFF']);

export const profileStatus = (user) => {
  const missing = PROFILE_FIELDS.filter((f) => !f.ok(user || {}));
  return {
    complete: missing.length === 0,
    required: STRICT_ROLES.has(user?.role),
    missing: missing.map((f) => ({ key: f.key, label: f.label })),
  };
};

const PROFILE_SELECT = { id: true, role: true, name: true, phone: true, city: true, salutation: true, avatarUrl: true, idLast4: true };
// `buyer`: what is still needed before buying or receiving a ticket (strict entry), for every role
export const loadProfileStatus = async (userId) => {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: PROFILE_SELECT });
  return { ...profileStatus(user), buyer: { ...buyerStatus(user), required: strictEntry() } };
};

/**
 * Route guard for approval requests: organizers and gate staff with an incomplete profile get 403
 * PROFILE_INCOMPLETE and the list of what is missing. Customers and platform admins pass.
 */
export const requireCompleteProfile = async (req, res, next) => {
  try {
    if (!req.user || !STRICT_ROLES.has(req.user.role)) return next();
    const status = await loadProfileStatus(req.user.id);
    if (status.complete) return next();
    return res.status(403).json({
      success: false,
      code: 'PROFILE_INCOMPLETE',
      message: `Complete your profile before requesting approval. Missing: ${status.missing.map((m) => m.label.toLowerCase()).join(', ')}.`,
      missing: status.missing,
    });
  } catch (err) {
    return next(err);
  }
};

/*
 * Buyers (strict entry, config/strictEntry.js): gate staff compare the name and CNIC digits on a ticket with the
 * guest's ID, so whoever buys or receives a ticket (any role) needs a full name, a phone and the CNIC's last 4 digits.
 */
export const BUYER_FIELDS = [
  { key: 'name', label: 'First and last name', ok: (u) => (u.name || '').trim().split(/\s+/).filter(Boolean).length >= 2 },
  { key: 'phone', label: 'Phone number', ok: (u) => (u.phone || '').replace(/\D/g, '').length >= 10 },
  { key: 'idLast4', label: 'CNIC (last 4 digits)', ok: (u) => /^\d{4}$/.test(u.idLast4 || '') },
];

export const buyerStatus = (user) => {
  const missing = BUYER_FIELDS.filter((f) => !f.ok(user || {}));
  return { complete: missing.length === 0, missing: missing.map((f) => ({ key: f.key, label: f.label })) };
};

/** The 403 body for a buyer whose profile is missing something, or null when it is complete (or strict entry is off). */
export const buyerProfileRefusal = async (userId) => {
  if (!strictEntry() || !userId) return null;
  const status = buyerStatus(await prisma.user.findUnique({ where: { id: userId }, select: { name: true, phone: true, idLast4: true } }));
  if (status.complete) return null;
  return {
    success: false,
    code: 'PROFILE_INCOMPLETE',
    purpose: 'BUY',
    message: `Complete your profile before getting tickets: gate staff check your name and CNIC. Missing: ${status.missing.map((m) => m.label.toLowerCase()).join(', ')}.`,
    missing: status.missing,
  };
};

/** Route guard: buying a ticket (booking, resale) or receiving one (transfer, gift, box-office claim). */
export const requireBuyerProfile = async (req, res, next) => {
  try {
    const refusal = await buyerProfileRefusal(req.user?.id);
    return refusal ? res.status(403).json(refusal) : next();
  } catch (err) {
    return next(err);
  }
};
