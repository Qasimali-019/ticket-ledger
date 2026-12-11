/**
 * What gate staff are told about their duty. Each notice is an ordinary in-app notification, which the hook in
 * config/prisma.js also sends to their phone (pushService.js). Types ending in _INAPP are not emailed: they are
 * about what is happening at the gate right now.
 *
 *   GATE_TRAFFIC_INAPP        the gate they work at is at or over capacity, or a busy gate sends guests to theirs
 *   GATE_EXCEPTION_INAPP      a supervisor decided the request they made ("let the guest in" / "don't")
 *   GATE_DEVICE_ACTION_INAPP  a supervisor asks them to upload the scans waiting on their phone
 *   GATE_DEVICE_INAPP         their phone was removed from, restored to, or must register again for, the gate
 *   GATE_ASSIGNED_INAPP       the gates they may work at changed
 *   GATE_CHANGED_INAPP        a gate closed, opened, was renamed, or takes other tickets (from a day before the event)
 *   GATE_POLICY_INAPP         the re-entry rule changed (from a day before the event)
 *   STAFF_ASSIGNED            they were put on an event
 *   STAFF_DUTY_REMINDER[_INAPP]  the day before and 3 hours before an event they work at
 *   STAFF_EVENT_ENDED_INAPP   an event they worked at has ended (the app then drops it from its list)
 * Written elsewhere: STAFF_EVENT_CANCELLED / _POSTPONED / _RESCHEDULED (eventLifecycleService), STAFF_ACCESS_REVOKED,
 * STAFF_REACTIVATED, STAFF_DEACTIVATED, STAFF_REMOVED, PLATFORM_BROADCAST (an admin's message) and account notices.
 *
 * A notice never fails the action it is about: notice functions log their errors and return.
 */
import prisma from '../config/prisma.js';
import { eventTiming, TIMING_SELECT } from './eventTiming.js';
import { slotText } from './eventReviewNotices.js';
import { eventScanners } from './gateService.js';
import { BUSY, quieterGate } from './gateLoadPlan.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Opens the event in the app (and the staff page on the website); `action` is something the app should do. */
const staffLink = (eventId, action = null) => `/staff/events?event=${eventId}${action ? `&action=${action}` : ''}`;

const quiet = (what, fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (e) {
    console.error(`[Gate notices] ${what}:`, e.message);
    return 0;
  }
};

async function tell(userIds, { type, title, message, link }) {
  const ids = [...new Set(userIds)].filter(Boolean);
  if (ids.length) await prisma.notification.createMany({ data: ids.map((userId) => ({ userId, type, title, message, link })) });
  return ids.length;
}

/** Gate staff of an event with the gates each is limited to ([] = any gate). Managers are not included. */
const gateStaff = async (event) => (await eventScanners(event)).filter((s) => s.role === 'GATE_STAFF');

/** Changes to the gates matter to staff from the day before until the event ends; earlier it is still being planned. */
async function onDutySoon(eventId, now = new Date()) {
  const ev = await prisma.event.findUnique({ where: { id: eventId }, select: { ...TIMING_SELECT, companyId: true, postponedAt: true } });
  if (!ev || ev.postponedAt || !['PUBLISHED', 'PAUSED'].includes(ev.status)) return null;
  const t = eventTiming(ev, now);
  return !t.ended && t.start.getTime() - now.getTime() <= 24 * HOUR ? ev : null;
}

// ── Duty ───────────────────────────────────────────────────────────────────────────────────────────────

/** Gate staff put on events (one notice per event). */
export const staffAssigned = quiet('assigned', async (userId, eventIds) => {
  if (!eventIds.length) return 0;
  const events = await prisma.event.findMany({ where: { id: { in: eventIds }, status: { in: ['PUBLISHED', 'PAUSED'] } } });
  const upcoming = events.filter((e) => !eventTiming(e).ended);
  for (const e of upcoming) {
    await tell([userId], { type: 'STAFF_ASSIGNED', title: `New gate duty: ${e.name}`, message: `You are on the gate team for “${e.name}” (${slotText(e)}).`, link: staffLink(e.id) });
  }
  return upcoming.length;
});

/** Gate staff taken off events. */
export const staffUnassigned = quiet('unassigned', async (userId, eventIds) => {
  if (!eventIds.length) return 0;
  const events = await prisma.event.findMany({ where: { id: { in: eventIds }, status: { in: ['PUBLISHED', 'PAUSED'] } } });
  const upcoming = events.filter((e) => !eventTiming(e).ended);
  for (const e of upcoming) {
    await tell([userId], { type: 'STAFF_ACCESS_REVOKED', title: `Scanner access removed: ${e.name}`, message: `You can no longer scan tickets for ${e.name}. Contact your organizer if this is a mistake.`, link: '/staff/events' });
  }
  return upcoming.length;
});

export const gatesAssigned = quiet('gates assigned', async (event, staffId, names) => tell([staffId], {
  type: 'GATE_ASSIGNED_INAPP',
  title: names.length ? `Your gate: ${names.join(', ')}` : 'You can work at any gate',
  message: names.length ? `At ${event.name} you now scan at ${names.join(', ')}.` : `At ${event.name} you are no longer limited to certain gates.`,
  link: staffLink(event.id),
}));

// ── Gates ──────────────────────────────────────────────────────────────────────────────────────────────

const KIND = { ENTRY: 'entry only', EXIT: 'exit only', ENTRY_EXIT: 'entry and exit' };

/** before / after: the gate row (after = null: deleted; before = null: new). */
export const gateChanged = quiet('gate changed', async (event, before, after) => {
  const ev = await onDutySoon(event.id);
  if (!ev) return 0;
  const name = (after || before).name;
  let title;
  let message;
  if (!after || (before?.active && !after.active)) {
    title = `${name} is closed`;
    message = `${name} at ${ev.name} has been closed. Send guests to another gate.`;
  } else if (!before || (!before.active && after.active)) {
    if (!after.active) return 0;
    title = `${name} is open`;
    message = `${name} at ${ev.name} is now open (${KIND[after.type]}).`;
  } else {
    const what = [];
    if (before.name !== after.name) what.push(`${before.name} is now called ${after.name}`);
    if (before.type !== after.type) what.push(`${after.name} is now ${KIND[after.type]}`);
    if ([...before.allowedTierIds].sort().join() !== [...after.allowedTierIds].sort().join()) {
      const tiers = after.allowedTierIds.length ? await prisma.ticketTier.findMany({ where: { id: { in: after.allowedTierIds } }, select: { name: true } }) : [];
      what.push(`${after.name} now takes ${tiers.length ? `only ${tiers.map((t) => t.name).join(', ')}` : 'every ticket type'}`);
    }
    if (!what.length || !after.active) return 0; // capacity and order are for managers
    title = `${name} changed`;
    message = `${what.join('. ')}.`;
  }
  const staff = await gateStaff(ev);
  return tell(staff.map((s) => s.id), { type: 'GATE_CHANGED_INAPP', title, message, link: staffLink(ev.id) });
});

export const reentryChanged = quiet('re-entry changed', async (event, { reentryPolicy, maxReentries }) => {
  if (event.reentryPolicy === reentryPolicy && event.maxReentries === maxReentries) return 0;
  const ev = await onDutySoon(event.id);
  if (!ev) return 0;
  const rule = { NONE: 'Guests who leave can’t come back in.', UNLIMITED: 'Guests may leave and come back in.', LIMITED: `Guests may come back in up to ${maxReentries} time${maxReentries === 1 ? '' : 's'}.` }[reentryPolicy] || 'Check the new rule with your supervisor.';
  const staff = await gateStaff(ev);
  return tell(staff.map((s) => s.id), { type: 'GATE_POLICY_INAPP', title: `Re-entry rule changed: ${ev.name}`, message: rule, link: staffLink(ev.id) });
});

export const exceptionDecided = quiet('exception', async (req, event, ex, approved, note) => {
  if (ex.requestedById === req.user.id) return 0;
  return tell([ex.requestedById], {
    type: 'GATE_EXCEPTION_INAPP',
    title: approved ? 'Approved: let the guest in' : 'Not approved: don’t let the guest in',
    message: `${ex.gate ? `${ex.gate}. ` : ''}Your supervisor: ${note}`,
    link: staffLink(event.id),
  });
});

// ── Phones ─────────────────────────────────────────────────────────────────────────────────────────────

const DEVICE_TEXT = {
  GATE_DEVICE_REVOKED: ['This phone was removed from the gate', 'It can’t scan tickets any more. Ask your supervisor if this is a mistake.'],
  GATE_DEVICE_RESTORED: ['Your phone can scan again', 'Your supervisor restored it. Open the app to continue.'],
  GATE_DEVICE_ENROLLMENT_RESET: ['Your phone was reset', 'Open the app: it registers itself again and then you can scan.'],
};
const isApp = (device) => String(device.appVersion || '').startsWith('gate-mobile');

export const deviceChanged = quiet('device', async (event, device, action) => {
  const text = DEVICE_TEXT[action];
  if (!text || !device.lastUserId || !isApp(device)) return 0;
  return tell([device.lastUserId], { type: 'GATE_DEVICE_INAPP', title: text[0], message: text[1], link: staffLink(event.id, 'DEVICE') });
});

/** "Upload now" / "Retry failed uploads" from a supervisor; the app does it when the notice arrives or is opened. */
export const deviceAction = quiet('device action', async (event, device, action) => {
  if (!['SYNC', 'RETRY_FAILED'].includes(action) || !device.lastUserId || !isApp(device)) return 0;
  return tell([device.lastUserId], { type: 'GATE_DEVICE_ACTION_INAPP', title: 'Upload your scans', message: 'Your supervisor needs the scans saved on this phone. Open the app to upload them.', link: staffLink(event.id, action) });
});

// ── High traffic (every minute) ────────────────────────────────────────────────────────────────────────

const RECENT_MIN = 15;
const REPEAT_MIN = 20; // a gate that stays busy is mentioned again after this long
const BUSY_AT = 0.9; // the level at which the organizer's live view marks the gate as overloaded (eventStats)
const MIN_ENTRIES = 5; // fewer scans than this in 15 minutes say nothing about a queue
const SEEN_MIN = 10;

/** One warning per gate per REPEAT_MIN, whichever server gets there first. */
async function claimTraffic(row, now) {
  const recent = await prisma.gateTrafficAlert.findFirst({ where: { gateId: row.gateId, createdAt: { gt: new Date(now.getTime() - REPEAT_MIN * MIN) } }, select: { id: true } });
  if (recent) return false;
  const { count } = await prisma.gateTrafficAlert.createMany({ data: [{ ...row, slot: Math.floor(now.getTime() / (REPEAT_MIN * MIN)), createdAt: now }], skipDuplicates: true });
  return count === 1;
}

/** Warns the staff at gates that are at or above 90% of their capacity, and the gate that should take guests over. */
export async function runGateTraffic(now = new Date(), { eventId } = {}) {
  const rows = await prisma.checkIn.groupBy({
    by: ['eventId', 'gateId'], _count: { _all: true },
    where: { ...(eventId ? { eventId } : {}), gateId: { not: null }, result: 'GREEN', direction: 'ENTRY', reversedAt: null, scannedAt: { gte: new Date(now.getTime() - RECENT_MIN * MIN), lte: now } },
  });
  const hot = [...new Set(rows.filter((r) => r._count._all >= MIN_ENTRIES).map((r) => r.eventId))];
  const out = { alerts: 0, people: 0 };
  for (const id of hot) {
    const ev = await prisma.event.findUnique({ where: { id }, select: { ...TIMING_SELECT, companyId: true, gates: { where: { active: true, type: { not: 'EXIT' }, capacityPerHour: { gt: 0 } } } } });
    if (!ev || !['PUBLISHED', 'PAUSED'].includes(ev.status) || eventTiming(ev, now).ended) continue;
    const live = ev.gates.map((g) => {
      const n = rows.find((r) => r.gateId === g.id)?._count._all || 0;
      const perHour = Math.round((n * 60) / RECENT_MIN);
      return { ...g, n, perHour, utilisation: perHour / g.capacityPerHour };
    });
    const busy = live.filter((g) => g.n >= MIN_ENTRIES && g.utilisation >= BUSY_AT);
    if (!busy.length) continue;
    const staff = await gateStaff(ev);
    if (!staff.length) continue;
    const phones = await prisma.gateDevice.findMany({ where: { lastEventId: ev.id, lastSeenAt: { gte: new Date(now.getTime() - SEEN_MIN * MIN) }, status: 'ACTIVE', lastUserId: { in: staff.map((s) => s.id) } }, select: { lastUserId: true, lastGate: true } });
    // Who is at a gate: their scanner was there in the last minutes; else they are assigned to it
    const at = (gate) => staff.filter((s) => {
      const here = phones.filter((p) => p.lastUserId === s.id);
      return here.length ? here.some((p) => p.lastGate === gate.name) : s.gateIds.includes(gate.id);
    }).map((s) => s.id);
    for (const g of busy) {
      if (!(await claimTraffic({ eventId: ev.id, gateId: g.id, ratePerHour: g.perHour, capacityPerHour: g.capacityPerHour }, now))) continue;
      const to = quieterGate(g, live.filter((x) => x.utilisation < BUSY));
      const here = at(g);
      const people = here.length ? here : staff.map((s) => s.id);
      out.alerts += 1;
      out.people += await tell(people, {
        type: 'GATE_TRAFFIC_INAPP',
        title: `High traffic at ${g.name}`,
        message: `About ${g.perHour} guests an hour are coming in; the gate is planned for ${g.capacityPerHour}. ${to ? `Send guests to ${to.name}, it is quieter.` : 'Ask your supervisor to open another lane.'}`,
        link: staffLink(ev.id),
      });
      if (to) {
        out.people += await tell(at(to).filter((x) => !people.includes(x)), {
          type: 'GATE_TRAFFIC_INAPP',
          title: `More guests are coming to ${to.name}`,
          message: `${g.name} is full, so guests are being sent to you.`,
          link: staffLink(ev.id),
        });
      }
    }
  }
  return out;
}

// ── End of duty (every 5 minutes) ──────────────────────────────────────────────────────────────────────

/** Events that ended in the last 2 hours: their gate staff are told once, and the scanner app closes the event. */
export async function runDutyEnded(now = new Date(), { eventId } = {}) {
  const events = await prisma.event.findMany({
    where: { ...(eventId ? { id: eventId } : {}), status: { in: ['PUBLISHED', 'PAUSED', 'COMPLETED'] }, postponedAt: null, date: { gte: new Date(now.getTime() - 32 * 24 * HOUR), lte: new Date(now.getTime() + 24 * HOUR) } },
  });
  let sent = 0;
  for (const e of events) {
    const { end } = eventTiming(e, now);
    const since = now.getTime() - end.getTime();
    if (since < 0 || since > 2 * HOUR) continue;
    for (const s of await gateStaff(e)) {
      const { count } = await prisma.eventReminderDelivery.createMany({ data: [{ eventId: e.id, userId: s.id, kind: `STAFF_END_${end.toISOString().slice(0, 16)}` }], skipDuplicates: true });
      if (!count) continue;
      sent += await tell([s.id], { type: 'STAFF_EVENT_ENDED_INAPP', title: `Event ended: ${e.name}`, message: 'Scanning is closed for this event. Thank you for working at the gate.', link: '/staff/events' });
    }
  }
  return { sent };
}

// ── Duty reminders (every 10 minutes) ──────────────────────────────────────────────────────────────────

/** The day before, and 3 hours before the start. Each once per person (EventReminderDelivery); a new date counts anew. */
export async function runDutyReminders(now = new Date(), { eventId } = {}) {
  const events = await prisma.event.findMany({
    where: { ...(eventId ? { id: eventId } : {}), status: { in: ['PUBLISHED', 'PAUSED'] }, postponedAt: null, date: { gte: new Date(now.getTime() - 2 * 24 * HOUR), lte: new Date(now.getTime() + 3 * 24 * HOUR) } },
  });
  let sent = 0;
  for (const e of events) {
    const { start } = eventTiming(e, now);
    const left = start.getTime() - now.getTime();
    if (left <= 0 || left > 24 * HOUR) continue;
    const soon = left <= 3 * HOUR;
    const kind = `STAFF_${soon ? 'SOON' : 'DAY'}_${start.toISOString().slice(0, 16)}`;
    const staff = await gateStaff(e);
    if (!staff.length) continue;
    const gates = await prisma.eventGate.findMany({ where: { eventId: e.id, active: true }, select: { id: true, name: true } });
    for (const s of staff) {
      const { count } = await prisma.eventReminderDelivery.createMany({ data: [{ eventId: e.id, userId: s.id, kind }], skipDuplicates: true });
      if (!count) continue;
      const mine = gates.filter((g) => s.gateIds.includes(g.id)).map((g) => g.name);
      sent += await tell([s.id], {
        type: soon ? 'STAFF_DUTY_REMINDER_INAPP' : 'STAFF_DUTY_REMINDER',
        title: soon ? `Gate duty soon: ${e.name}` : `Gate duty in the next 24 hours: ${e.name}`,
        message: `${slotText(e)}.${mine.length ? ` Your gate: ${mine.join(', ')}.` : ''} Open the app once while you have internet, so it can also scan offline.`,
        link: staffLink(e.id),
      });
    }
  }
  return { sent };
}
