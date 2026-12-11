/**
 * How behaviour rows are counted, in one place (Purchase intent, Abandoned checkouts, Customer behaviour,
 * one person's behaviour profile, organizer dashboard, event performance).
 *
 * One action of a person writes more than one behaviour row, so rows are not counted as they are:
 *   - a page view is recorded by the browser and the server: views less than 10 seconds apart are one view
 *     (the same rule as services/ml/visits.js);
 *   - holding a seat writes seat_selected and seat_locked: the confirmed holds count, or the selections if none;
 *   - a checkout is recorded when its page opens and twice more when the order is created (with its orderId).
 * The log itself stays as it is (the ML features read it).
 */
import { Prisma } from '@prisma/client';
import prisma from '../config/prisma.js';

/** Per row: true for the first of a run of views by one person on one event. BehaviorEvent has the alias b. */
export const NEW_VIEW = Prisma.sql`(b."action" = 'event_view' AND COALESCE(b."createdAt" - LAG(b."createdAt") OVER (
  PARTITION BY b."eventId", COALESCE(b."userId", NULLIF(b."sessionId", ''), b."id"), b."action" ORDER BY b."createdAt", b."id"
) > interval '10 seconds', true))`;

// Aggregates over the rows of ONE person on ONE event
export const SEAT_CHOICES = Prisma.sql`COALESCE(
  NULLIF(COUNT(*) FILTER (WHERE "action" = 'seat_locked'), 0), COUNT(*) FILTER (WHERE "action" = 'seat_selected'))`;
export const CHECKOUT_STARTS = Prisma.sql`GREATEST(
  COUNT(*) FILTER (WHERE "action" = 'checkout_started' AND "metadata"->>'orderId' IS NULL),
  COUNT(DISTINCT "metadata"->>'orderId') FILTER (WHERE "action" = 'checkout_started'))`;

/**
 * One person's activity per event. `abandoned` is checkouts they left, never more than they started (letting go of
 * a seat is not a checkout). `actions` is everything they did there, repeats counted once.
 */
export function activityByEvent(userId, eventIds = null) {
  return prisma.$queryRaw`
    WITH r AS (
      SELECT b."eventId", b."action", b."metadata", b."createdAt", ${NEW_VIEW} AS "newView" FROM "BehaviorEvent" b
      WHERE b."userId" = ${userId} AND b."eventId" IS NOT NULL ${eventIds ? Prisma.sql`AND b."eventId" = ANY(${eventIds})` : Prisma.empty}
    ), per AS (
      SELECT "eventId", COUNT(*) FILTER (WHERE "newView")::int AS views, ${SEAT_CHOICES}::int AS "seatActions", ${CHECKOUT_STARTS}::int AS "checkoutsStarted",
        COUNT(*) FILTER (WHERE "action" IN ('checkout_abandoned', 'checkout_cancelled', 'checkout_expired'))::int AS "leftRows",
        COUNT(*) FILTER (WHERE "action" = 'payment_failed')::int AS "paymentsFailed",
        COUNT(*) FILTER (WHERE "action" NOT IN ('event_view', 'seat_selected', 'seat_locked', 'checkout_started'))::int AS other,
        MAX("createdAt") AS "lastActivityAt"
      FROM r GROUP BY "eventId"
    )
    SELECT "eventId", views, "seatActions", "checkoutsStarted", LEAST("leftRows", "checkoutsStarted") AS abandoned, "paymentsFailed",
      views + "seatActions" + "checkoutsStarted" + other AS actions, "lastActivityAt"
    FROM per`;
}

/**
 * Totals over these events: page views, and checkouts left (started and not ended in a paid order), as on the
 * Purchase intent page.
 */
export async function countInterest(eventIds) {
  if (!eventIds.length) return { views: 0, leftCheckouts: 0 };
  const [row] = await prisma.$queryRaw`
    WITH r AS (
      SELECT b."eventId", b."userId", COALESCE(b."userId", b."sessionId") AS person, b."action", b."metadata", ${NEW_VIEW} AS "newView"
      FROM "BehaviorEvent" b
      WHERE b."eventId" = ANY(${eventIds}) AND COALESCE(b."userId", NULLIF(b."sessionId", '')) IS NOT NULL
    ), per AS (
      SELECT "eventId", person, MAX("userId") AS "userId", COUNT(*) FILTER (WHERE "newView") AS views, ${CHECKOUT_STARTS} AS checkouts
      FROM r GROUP BY "eventId", person
    ), paid AS (
      SELECT "userId", "eventId", COUNT(*) AS n FROM "Order"
      WHERE "eventId" = ANY(${eventIds}) AND "status"::text IN ('SUCCESSFUL', 'PARTIALLY_REFUNDED') GROUP BY "userId", "eventId"
    )
    SELECT COALESCE(SUM(per.views), 0)::int AS views,
      COALESCE(SUM(GREATEST(per.checkouts - COALESCE(paid.n, 0), 0)), 0)::int AS "leftCheckouts"
    FROM per LEFT JOIN paid ON paid."userId" = per."userId" AND paid."eventId" = per."eventId"`;
  return row;
}
