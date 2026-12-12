/*
 * Strict entry: the rules that stop a ticket being sold outside TicketLedger (a printout or screenshot sold at the
 * gate, a login handed over, a free transfer paid in cash on the side).
 *
 *   1. Rotating QR    the wallet shows a TL3 pass signed for one 30-second step; the gate refuses it a minute later,
 *                     so a screenshot or photo of the phone stops working.
 *   2. Paper          a printed ticket (PDF from the wallet, or the box office) carries the holder's name and CNIC
 *                     last 4 digits, and its fixed QR (or a typed code) never opens the gate by itself: staff check
 *                     the CNIC and tap "ID matches" (logged under their name).
 *   3. ID check       phone tickets show the name and CNIC digits; a random share of them (and every ticket, when
 *                     the event asks for it) also needs the "ID matches" tap. Buyers need a full name, phone and
 *                     CNIC digits on their profile before they can buy or receive a ticket.
 *   4. Free moves     a ticket can be given away (transfer or gift) a limited number of times, never in the last
 *                     hours before the event and never after it was bought on resale. Resale (max 110%) stays open.
 *   5. New device     a customer signing in on a new browser types a code sent to their email.
 *
 * Every value can be changed in the environment; STRICT_ENTRY=off turns 1-3 back to the earlier behaviour.
 */

const flag = (value, fallback) => {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return !['off', 'false', '0', 'no'].includes(String(value).trim().toLowerCase());
};
const num = (value, fallback, min = 0) => {
  const n = Number(value);
  return Number.isFinite(n) && String(value ?? '').trim() !== '' && n >= min ? n : fallback;
};

/** Rotating QR, the paper rule, the ID check and complete buyer profiles. Default on. */
export const strictEntry = () => flag(process.env.STRICT_ENTRY, true);

/** Seconds one rotating QR is shown for. */
export const ROTATION_SECONDS = 30;
/** Steps a scanned QR may be away from the scanner's clock (2 = about a minute either way, for clock drift). */
export const rotationTolerance = () => num(process.env.QR_ROTATION_TOLERANCE_STEPS, 2, 0);
/** Steps the wallet receives at once, so the QR keeps rotating with a weak signal at the gate (60 = 30 minutes). */
export const passBatchSteps = () => Math.min(240, num(process.env.QR_PASS_BATCH_STEPS, 60, 2));

/** The time step of a moment (milliseconds). */
export const stepAt = (ms = Date.now()) => Math.floor(Number(ms) / (ROTATION_SECONDS * 1000));

/** Share of phone-ticket entries picked for a random ID check (percent, 0-100). */
export const idSpotCheckPercent = () => Math.min(100, num(process.env.ID_SPOT_CHECK_PERCENT, 10, 0));

/** Free moves (transfer invitations and gifts) per ticket. 0 = never. */
export const freeMovesPerTicket = () => num(process.env.TRANSFER_GIFTS_PER_TICKET, 1, 0);
/** Free moves close this many hours before the event starts. */
export const freeMoveCutoffHours = () => num(process.env.TRANSFER_GIFT_CUTOFF_HOURS, 24, 0);

/** A code by email when a customer signs in on a new browser. Default: on in production, off in development. */
export const newDeviceCode = () => flag(process.env.NEW_DEVICE_LOGIN_CODE, process.env.NODE_ENV === 'production');

/** What the scanners and the wallet need to know (sent with the offline pack and the wallet). */
export const strictEntryInfo = () => ({
  on: strictEntry(),
  rotationSeconds: ROTATION_SECONDS,
  toleranceSteps: rotationTolerance(),
});
