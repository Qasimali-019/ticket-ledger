/**
 * Outcome definitions shared by the training exporter and the live outcome job (one definition each).
 *
 * Abandoned checkout (agreed definition): a started checkout that ended unpaid because its seat HOLD
 * EXPIRED, with no failed payment attempt, and no purchase of that event by the customer within the outcome
 * window after the checkout started.
 *   1     hold expired, no payment attempt failed, nothing bought in the window
 *   0     this checkout was paid, or the customer bought the event in another checkout within the window
 *   null  not an abandonment question: cancelled by the customer, superseded by a new checkout, event
 *         cancelled, a payment attempt failed, still open / window not over, or no recorded end reason
 */
export const ABANDON_OUTCOME_WINDOW_MS = 24 * 3600_000;

/**
 * order: { status, createdAt, paid: boolean (this checkout paid) }, endReason: CHECKOUT_ENDED reason or null,
 * paymentFailed: boolean, boughtInWindow: boolean (another paid order of the event within the window),
 * now: Date. Returns { label, reason }.
 */
export function checkoutAbandonmentLabel({ order, endReason, paymentFailed, boughtInWindow, now }) {
  if (order.paid) return { label: 0, reason: 'paid' };
  if (order.createdAt.getTime() + ABANDON_OUTCOME_WINDOW_MS > now.getTime()) return { label: null, reason: 'outcome window not over' };
  if (paymentFailed) return { label: null, reason: 'payment attempt failed (not abandonment)' };
  if (!endReason) return { label: null, reason: order.status === 'PENDING' ? 'checkout still open' : 'no recorded end reason' };
  if (endReason !== 'HOLD_EXPIRED') return { label: null, reason: `ended: ${endReason.toLowerCase().replace('_', ' ')} (not abandonment)` };
  return boughtInWindow ? { label: 0, reason: 'bought in another checkout within the window' } : { label: 1, reason: 'hold expired, nothing bought' };
}

/**
 * Labels that a cancellation or an event that never went on sale would falsify (data-collection audit
 * 2026-12-05). One rule each, used by the live outcome job (jobs.js) and the training exporter (export.js):
 * such rows get no label (null, with the reason) instead of a false 0.
 */
// Statuses of an event that is not (yet) public: nothing can be sold, so there is no "sales open" moment
const NOT_ON_SALE = ['DRAFT', 'PRELAUNCH_ANALYSIS', 'PENDING_APPROVAL', 'REJECTED'];

/**
 * When the event's sales really opened, or null if it has not gone on sale. The planned opening
 * (salesOpenAt, else publishAt, else approval, else creation for older events), but never before the admin
 * approval, and only for an event that is or was public. A cancelled event counts only if it had been approved
 * (a cancelled draft never sold anything). `e` needs status, cancelledAt, salesOpenAt, publishAt, approvedAt,
 * createdAt.
 */
export function salesOpenedAt(e) {
  if (!e || NOT_ON_SALE.includes(e.status)) return null;
  if (e.status === 'CANCELLED' && !e.approvedAt) return null;
  const planned = new Date(e.salesOpenAt || e.publishAt || e.approvedAt || e.createdAt);
  return e.approvedAt && new Date(e.approvedAt) > planned ? new Date(e.approvedAt) : planned;
}

/** True if the event was cancelled at or before `at` (a CANCELLED event without a recorded time counts too). */
export function cancelledBy(e, at) {
  if (!e) return false;
  if (e.cancelledAt) return new Date(e.cancelledAt).getTime() <= new Date(at).getTime();
  return e.status === 'CANCELLED';
}

/** A demand forecast of an event that never went on sale is closed (no label) after this long. */
export const NEVER_ON_SALE_GIVE_UP_MS = 90 * 24 * 3600_000;

/** Post-publication demand: tickets sold in the 24 hours after the snapshot. */
export const DEMAND_HOURLY_HORIZON_MS = 24 * 3600_000;
/** Recommendation attribution: a purchase of a recommended event within this window after the impression. */
export const REC_ATTRIBUTION_MS = 7 * 24 * 3600_000;
/** Clicks count within this window after the impression. */
export const REC_CLICK_WINDOW_MS = 24 * 3600_000;
/** A check-in this long after the start counts as late (reported separately). */
export const LATE_CHECKIN_MS = 60 * 60_000;
