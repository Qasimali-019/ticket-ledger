import prisma from '../config/prisma.js';
import { AccessError } from './orgAccess.js';
import { orgAudit } from './orgService.js';
import { createRecoveryCode, MAX_PERCENT } from './discountService.js';
import { dispatchNotification, NOTIFICATION_TYPES } from './notificationService.js';
import { offerText, intentRuleScore, reminderRefusal } from './intentAnalyticsService.js';
import { Prisma } from '@prisma/client';
import { CHECKOUT_STARTS, NEW_VIEW, SEAT_CHOICES } from './behaviourCounts.js';
import { unresolvedPaidOrders } from './paymentRecoveryService.js';

/*
 * Automatic abandoned-checkout reminders. An organization turns them on and chooses the delay and an optional
 * personal discount. Every 15 minutes (server.js) checkouts that lapsed unpaid (order FAILED: hold expired or
 * the customer cancelled) between RECOVERY_WINDOW_HOURS ago and `delay` ago get one reminder, unless:
 *   - the event is no longer on sale (not published, hidden, or already started),
 *   - the customer has bought tickets for that event since, or has another checkout open for it,
 *   - the customer was already reminded about that event in the last COOLDOWN_DAYS (automatic or by hand).
 * Each reminder is recorded (RecoveryReminder) so recovery can be measured.
 */

export const RECOVERY_WINDOW_HOURS = 72;
export const COOLDOWN_DAYS = 7;
const SETTINGS = ['recoveryEnabled', 'recoveryDelayHours', 'recoveryDiscountPercent', 'recoveryValidHours'];

/** Settings and the last 30 days' results: sent, and how many of those customers then bought tickets. */
export async function getSettings(ctx) {
  const c = await prisma.company.findUnique({ where: { id: ctx.companyId }, select: Object.fromEntries(SETTINGS.map((k) => [k, true])) });
  const since = new Date(Date.now() - 30 * 86400000);
  const sent = await prisma.recoveryReminder.findMany({ where: { companyId: ctx.companyId, sentAt: { gte: since } }, select: { userId: true, eventId: true, sentAt: true, source: true, discountCodeId: true } });
  let recovered = 0;
  let codesUsed = 0;
  for (const r of sent) {
    const bought = await prisma.order.findFirst({ where: { userId: r.userId, eventId: r.eventId, status: { in: ['SUCCESSFUL', 'PARTIALLY_REFUNDED'] }, createdAt: { gt: r.sentAt } }, select: { id: true } });
    if (bought) recovered++;
    if (r.discountCodeId && (await prisma.discountRedemption.count({ where: { discountCodeId: r.discountCodeId, status: 'REDEEMED' } }))) codesUsed++;
  }
  return {
    settings: c,
    limits: { maxPercent: MAX_PERCENT, windowHours: RECOVERY_WINDOW_HOURS, cooldownDays: COOLDOWN_DAYS },
    last30Days: { sent: sent.length, automatic: sent.filter((r) => r.source === 'AUTO').length, manual: sent.filter((r) => r.source === 'MANUAL').length, recovered, codesUsed, rate: sent.length ? Math.round((recovered / sent.length) * 100) : 0 },
  };
}

export async function updateSettings(req, ctx, input) {
  const data = Object.fromEntries(SETTINGS.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]));
  if (data.recoveryDiscountPercent !== undefined && (data.recoveryDiscountPercent < 0 || data.recoveryDiscountPercent > MAX_PERCENT)) throw new AccessError(400, `The discount must be 0–${MAX_PERCENT}%.`);
  if (data.recoveryDelayHours !== undefined && (data.recoveryDelayHours < 1 || data.recoveryDelayHours > RECOVERY_WINDOW_HOURS - 1)) throw new AccessError(400, `Send between 1 and ${RECOVERY_WINDOW_HOURS - 1} hours after the checkout lapsed.`);
  const before = await prisma.company.findUnique({ where: { id: ctx.companyId }, select: Object.fromEntries(SETTINGS.map((k) => [k, true])) });
  await prisma.$transaction(async (tx) => {
    await tx.company.update({ where: { id: ctx.companyId }, data });
    await orgAudit(tx, { req, ctx, action: 'ORG_RECOVERY_SETTINGS_CHANGED', targetType: 'Company', targetId: ctx.companyId, before, after: data });
  });
  return getSettings(ctx);
}

/** Was this customer reminded about this event recently (automatically or by hand)? */
export const recentlyReminded = async (userId, eventId, now = new Date()) =>
  Boolean(await prisma.recoveryReminder.findFirst({ where: { userId, eventId, sentAt: { gt: new Date(now.getTime() - COOLDOWN_DAYS * 86400000) } }, select: { id: true } }));

/** One pass of the job. Returns how many reminders were sent. */
export async function runAutoRecovery(now = new Date()) {
  const companies = await prisma.company.findMany({ where: { recoveryEnabled: true, status: 'APPROVED' }, select: { id: true, recoveryDelayHours: true, recoveryDiscountPercent: true, recoveryValidHours: true } });
  let sent = 0;
  for (const c of companies) {
    const newest = new Date(now.getTime() - c.recoveryDelayHours * 3600000);
    const oldest = new Date(now.getTime() - RECOVERY_WINDOW_HOURS * 3600000);
    const lapsed = await prisma.order.findMany({
      where: {
        status: 'FAILED',
        updatedAt: { gte: oldest, lte: newest },
        user: { status: 'ACTIVE' },
        event: { companyId: c.id, status: 'PUBLISHED', isHidden: false, OR: [{ startsAt: { gt: now } }, { startsAt: null, date: { gt: now } }] },
      },
      select: { id: true, userId: true, eventId: true, createdAt: true, updatedAt: true, paymentMethod: true, paymentRef: true, checkoutGroupId: true, event: { select: { id: true, name: true, city: true } }, user: { select: { name: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });
    // Never remind a customer whose money was (or may have been) captured for this checkout
    const paid = await unresolvedPaidOrders(lapsed);
    const seen = new Set();
    for (const o of lapsed) {
      const key = `${o.userId}:${o.eventId}`;
      if (paid.has(o.id)) { seen.add(key); continue; }
      if (seen.has(key)) continue; // the latest lapsed checkout per customer and event
      seen.add(key);
      const [boughtOrOpen, reminded] = await Promise.all([
        prisma.order.findFirst({ where: { userId: o.userId, eventId: o.eventId, OR: [{ status: 'PENDING' }, { status: { in: ['SUCCESSFUL', 'PARTIALLY_REFUNDED'] }, createdAt: { gte: o.createdAt } }] }, select: { id: true } }),
        recentlyReminded(o.userId, o.eventId, now),
      ]);
      if (boughtOrOpen || reminded) continue;
      try {
        const dc = c.recoveryDiscountPercent > 0
          ? await createRecoveryCode({ companyId: c.id, eventId: o.eventId, userId: o.userId, percent: c.recoveryDiscountPercent, validHours: c.recoveryValidHours })
          : null;
        await dispatchNotification({
          userId: o.userId,
          type: NOTIFICATION_TYPES.ABANDONED_CHECKOUT_REMINDER,
          title: `Your seats for ${o.event.name} are waiting!`,
          message: `Hi ${(o.user.name || '').split(/\s+/)[0] || 'there'}, you didn't finish booking ${o.event.name} in ${o.event.city}. Seats are selling, so pick yours again soon.${offerText(dc)}`,
          data: { eventId: o.eventId, discountCode: dc?.code || null },
          link: `/events/${o.eventId}${dc ? `?code=${encodeURIComponent(dc.code)}` : ''}`,
          sendPush: false,
        });
        await prisma.recoveryReminder.create({ data: { companyId: c.id, eventId: o.eventId, userId: o.userId, orderId: o.id, discountCodeId: dc?.id || null, source: 'AUTO' } });
        await prisma.auditLog.create({ data: { companyId: c.id, action: 'AUTO_ABANDONED_CART_REMINDER', targetType: 'User', targetId: o.userId, details: { eventId: o.eventId, orderId: o.id, discountCode: dc?.code || null } } });
        sent++;
      } catch (e) {
        console.warn(`[Recovery] reminder for order ${o.id} failed:`, e.message);
      }
    }
  }
  return { sent };
}

/*
 * Automatic purchase-intent emails: always on, nobody has to send them. Every couple of minutes (server.js) a
 * signed-in customer gets one email about an event when
 *   - their intent score (the same rule as the Purchase intent page) is INTENT_THRESHOLD or more, or they left a
 *     checkout without paying,
 *   - they have done nothing on that event for INTENT_IDLE_MINUTES (they walked away),
 *   - they have not bought it, have no checkout still open for it, and no payment of theirs is unresolved,
 *   - the event is on sale (published, not hidden, sales open, not started),
 *   - they were not reminded about that event in the last COOLDOWN_DAYS (this job, the organizer's own automatic
 *     reminders or a manual one: the same RecoveryReminder record), and are not the organizer.
 * Only activity of the last INTENT_LOOKBACK_HOURS is looked at, so old visits never trigger an email.
 * The organizer's personal discount (Abandoned checkouts settings) is added when they set one.
 */
export const INTENT_THRESHOLD = 75;
export const INTENT_IDLE_MINUTES = 10;
export const INTENT_LOOKBACK_HOURS = 24;

/** People who qualify right now. Read-only; runIntentReminders sends to them. */
export async function findIntentReminderCandidates(now = new Date()) {
  const since = new Date(now.getTime() - INTENT_LOOKBACK_HOURS * 3600000);
  const idleSince = new Date(now.getTime() - INTENT_IDLE_MINUTES * 60000);
  // BehaviorEvent times are UTC in a column without a zone: compare in UTC, whatever the session's TimeZone is
  const rows = await prisma.$queryRaw`
    WITH pairs AS (
      SELECT DISTINCT "userId", "eventId" FROM "BehaviorEvent"
      WHERE "userId" IS NOT NULL AND "eventId" IS NOT NULL AND "createdAt" > (${since}::timestamptz AT TIME ZONE 'UTC')
    ), b AS (
      SELECT b.*, ${NEW_VIEW} AS "newView" FROM "BehaviorEvent" b
      JOIN pairs p ON p."userId" = b."userId" AND p."eventId" = b."eventId"
    )
    SELECT b."userId", b."eventId",
      COUNT(*) FILTER (WHERE b."newView")::int AS views,
      ${SEAT_CHOICES}::int AS "seatSelections",
      ${CHECKOUT_STARTS}::int AS "checkoutStarts",
      COALESCE((array_agg(b."action" ORDER BY b."createdAt" DESC, b."id" DESC) FILTER (WHERE b."action" IN ('seat_selected', 'seat_locked', 'seat_hold_released')))[1] = 'seat_hold_released', false) AS "letGoSeats",
      MAX(b."createdAt") AS "lastActive"
    FROM b
    GROUP BY b."userId", b."eventId"
    HAVING MAX(b."createdAt") <= (${idleSince}::timestamptz AT TIME ZONE 'UTC')`;

  const events = new Map();
  const out = [];
  for (const r of rows) {
    const { score } = intentRuleScore({ views: r.views, seatChosen: r.seatSelections > 0, checkoutStarted: r.checkoutStarts > 0, letGoSeats: r.letGoSeats });
    const leftCheckout = r.checkoutStarts > 0;
    if (score < INTENT_THRESHOLD && !leftCheckout) continue;

    if (!events.has(r.eventId)) events.set(r.eventId, await prisma.event.findUnique({ where: { id: r.eventId }, include: { company: { select: { id: true, userId: true, status: true, recoveryEnabled: true, recoveryDiscountPercent: true, recoveryValidHours: true } } } }));
    const event = events.get(r.eventId);
    if (!event?.company || event.company.status !== 'APPROVED' || reminderRefusal(event, now)) continue;
    if (event.company.userId === r.userId) continue;

    const [user, orders, reminded] = await Promise.all([
      prisma.user.findUnique({ where: { id: r.userId }, select: { id: true, name: true, status: true } }),
      prisma.order.findMany({ where: { userId: r.userId, eventId: r.eventId }, select: { id: true, status: true, userId: true, eventId: true, createdAt: true, updatedAt: true, paymentMethod: true, paymentRef: true, checkoutGroupId: true }, orderBy: { updatedAt: 'desc' } }),
      recentlyReminded(r.userId, r.eventId, now),
    ]);
    if (!user || user.status !== 'ACTIVE' || reminded) continue;
    if (orders.some((o) => ['PENDING', 'SUCCESSFUL', 'PARTIALLY_REFUNDED'].includes(o.status))) continue;
    const failed = orders.filter((o) => o.status === 'FAILED');
    if (failed.length && (await unresolvedPaidOrders(failed)).size) continue; // never chase money that may be captured
    out.push({ userId: r.userId, eventId: r.eventId, score, leftCheckout, lastActive: r.lastActive, user, event, orderId: failed[0]?.id || null });
  }
  return out;
}

/** One pass of the automatic intent emails. Returns how many were sent. */
export async function runIntentReminders(now = new Date()) {
  const candidates = await findIntentReminderCandidates(now);
  let sent = 0;
  for (const c of candidates) {
    const { event, user } = c;
    try {
      const co = event.company;
      const dc = co.recoveryEnabled && co.recoveryDiscountPercent > 0
        ? await createRecoveryCode({ companyId: co.id, eventId: event.id, userId: user.id, percent: co.recoveryDiscountPercent, validHours: co.recoveryValidHours })
        : null;
      const first = (user.name || '').split(/\s+/)[0] || 'there';
      await dispatchNotification({
        userId: user.id,
        type: c.leftCheckout ? NOTIFICATION_TYPES.ABANDONED_CHECKOUT_REMINDER : NOTIFICATION_TYPES.EVENT_REMINDER,
        title: c.leftCheckout ? `Your seats for ${event.name} are waiting!` : `Still thinking about ${event.name}?`,
        message: c.leftCheckout
          ? `Hi ${first}, you didn't finish booking ${event.name} in ${event.city}. Seats are selling, so pick yours again soon.${offerText(dc)}`
          : `Hi ${first}, you were looking at seats for ${event.name} in ${event.city}. They're still available, but they're selling, so book yours before they go.${offerText(dc)}`,
        data: { eventId: event.id, discountCode: dc?.code || null, intentScore: c.score },
        link: `/events/${event.id}${dc ? `?code=${encodeURIComponent(dc.code)}` : ''}`,
        sendPush: false,
      });
      await prisma.recoveryReminder.create({ data: { companyId: co.id, eventId: event.id, userId: user.id, orderId: c.orderId, discountCodeId: dc?.id || null, source: 'AUTO' } });
      await prisma.auditLog.create({ data: { companyId: co.id, action: 'AUTO_INTENT_REMINDER', targetType: 'User', targetId: user.id, details: { eventId: event.id, intentScore: c.score, leftCheckout: c.leftCheckout, orderId: c.orderId, discountCode: dc?.code || null } } });
      sent++;
    } catch (e) {
      console.warn(`[Intent reminders] email to ${user.id} about ${event.id} failed:`, e.message);
    }
  }
  return { sent, eligible: candidates.length };
}
