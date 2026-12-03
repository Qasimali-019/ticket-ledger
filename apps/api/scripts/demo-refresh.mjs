#!/usr/bin/env node
/**
 * Demo refresh (development and demos only): moves demo events that have already ended back into the future so
 * they can be browsed, booked and scanned again.
 *
 *   npm run demo:refresh                      dry run: lists what would move, changes nothing
 *   npm run demo:refresh -- --apply           moves them and saves a snapshot to reports/demo-refresh/
 *   npm run demo:refresh -- --undo <file>     puts back the values saved in that snapshot
 *
 * Options
 *   --lead <days>     the earliest moved event starts at least this many days from now (default 7)
 *   --days <n>        move by exactly n days instead of working the offset out
 *   --event <id>      only this event (full id or the first characters of it); repeat for more
 *   --company <id>    only this organizer's events
 *   --force           also move events whose new slot clashes with another booking at the same venue
 *
 * What moves: events that have ended (status COMPLETED, or PUBLISHED / PAUSED past their end) and were not
 * cancelled. Draft, pending, rejected and cancelled events are never touched, and neither are the simulator's
 * "Demo history event …" rows (the crowd model needs them in the past) or test-run leftovers (names ending in a
 * run timestamp, such as "Gate Event 1794895540983").
 * All selected events move by the same whole number of days, so their time of day and the gaps between them stay
 * the same. date, startsAt, endsAt, salesCloseAt and refundWindowEndsAt move; COMPLETED becomes PUBLISHED (PAUSED
 * stays PAUSED). publishAt and salesOpenAt are left as they are: they are already in the past, so the event stays
 * visible and on sale. Resale listings the completion job cancelled are not reopened; tickets keep their status.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prisma from '../src/config/prisma.js';
import { eventTiming, TIMING_SELECT } from '../src/services/eventTiming.js';
import { findScheduleConflicts, formatPktDate, formatPktTime } from '../src/services/eventScheduleService.js';

const DAY = 24 * 60 * 60 * 1000;
const SHIFTED = ['date', 'startsAt', 'endsAt', 'salesCloseAt', 'refundWindowEndsAt'];
// Never moved: ml-demo-simulate's past gate history, and events the test suites create with a run timestamp
const KEEP_PAST = [/^Demo history event /, /\s\d{10,}$/];
const SNAPSHOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../reports/demo-refresh');

const argv = process.argv.slice(2);
const has = (name) => argv.includes(`--${name}`);
const values = (name) => argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] && !argv[i + 1].startsWith('--') ? [argv[i + 1]] : []));
const value = (name) => values(name)[0];

const when = (d) => (d ? `${formatPktDate(d)} ${formatPktTime(d)}` : '-');
const plus = (d, days) => (d ? new Date(d.getTime() + days * DAY) : d);
const iso = (d) => (d ? new Date(d).toISOString() : null);

function fail(message) {
  console.error(`demo-refresh: ${message}`);
  process.exitCode = 1;
}

async function refresh() {
  const now = new Date();
  const apply = has('apply');
  const force = has('force');
  const lead = value('lead') === undefined ? 7 : Number(value('lead'));
  const fixedDays = value('days') === undefined ? null : Number(value('days'));
  const eventIds = values('event');
  const companyId = value('company');
  if (!Number.isFinite(lead) || lead < 0) return fail('--lead needs a number of days (0 or more).');
  if (fixedDays !== null && !(Number.isInteger(fixedDays) && fixedDays > 0)) return fail('--days needs a whole number above 0.');

  const candidates = await prisma.event.findMany({
    where: {
      status: { in: ['COMPLETED', 'PUBLISHED', 'PAUSED'] },
      cancelledAt: null,
      ...(companyId ? { companyId } : {}),
      ...(eventIds.length ? { OR: eventIds.map((id) => ({ id: { startsWith: id } })) } : {}),
    },
    select: {
      ...TIMING_SELECT, companyId: true, city: true, venue: true, venuePlaceId: true, venueSpace: true,
      salesCloseAt: true, refundWindowEndsAt: true,
    },
    orderBy: { date: 'asc' },
  });
  // Only events that have ended by the clock (COMPLETED events count too, but their end must have passed: one
  // that is COMPLETED with a future end was finished by hand and is left alone)
  const ended = candidates.filter((e) => eventTiming({ ...e, status: 'PUBLISHED' }, now).ended && !KEEP_PAST.some((re) => re.test(e.name)));
  if (!ended.length) {
    console.log('Nothing to refresh: no ended demo events match.');
    return;
  }

  const earliest = Math.min(...ended.map((e) => eventTiming(e, now).start.getTime()));
  const days = fixedDays ?? Math.ceil((now.getTime() + lead * DAY - earliest) / DAY);
  const movingIds = ended.map((e) => e.id);

  const plan = [];
  for (const e of ended) {
    const { start, end } = eventTiming(e, now);
    const next = { start: plus(start, days), end: plus(end, days) };
    const stillEnded = next.end <= now;
    // Clashes with bookings that stay where they are (the moved events keep their gaps among themselves)
    const conflicts = (
      await findScheduleConflicts({ ...e, startsAt: next.start, endsAt: next.end, excludeEventId: e.id })
    ).filter((c) => !movingIds.includes(c.eventId));
    plan.push({ event: e, start, next, stillEnded, conflicts, move: !stillEnded && (force || !conflicts.length) });
  }

  console.log(`${apply ? 'Moving' : 'Dry run: would move'} events by ${days} days (now ${when(now)} PKT)\n`);
  for (const p of plan) {
    const tag = p.move ? (p.event.status === 'COMPLETED' ? 'move, COMPLETED -> PUBLISHED' : `move, stays ${p.event.status}`)
      : p.stillEnded ? 'skip: still in the past after the move (use a larger --days)' : 'skip: venue clash (--force to move anyway)';
    console.log(`  ${p.event.id.slice(0, 8)}  ${p.event.name}`);
    console.log(`            ${when(p.start)}  ->  ${when(p.next.start)}   [${tag}]`);
    for (const c of p.conflicts) console.log(`            clash: ${c.message}`);
  }
  const moving = plan.filter((p) => p.move);
  console.log(`\n${moving.length} of ${plan.length} event(s) ${apply ? 'moved' : 'would move'}.`);
  if (!apply) {
    if (moving.length) console.log('Run again with --apply to make the change.');
    return;
  }
  if (!moving.length) return;

  // Snapshot first, so a failed or unwanted refresh can be undone
  const ids = moving.map((p) => p.event.id);
  const before = await prisma.event.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, status: true, ...Object.fromEntries(SHIFTED.map((f) => [f, true])) } });
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  const file = path.join(SNAPSHOT_DIR, `demo-refresh-${now.toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify({ refreshedAt: now.toISOString(), days, events: before.map((e) => ({ ...e, ...Object.fromEntries(SHIFTED.map((f) => [f, iso(e[f])])) })) }, null, 2));

  await prisma.$transaction(
    before.map((e) =>
      prisma.event.update({
        where: { id: e.id },
        data: {
          ...Object.fromEntries(SHIFTED.filter((f) => e[f]).map((f) => [f, plus(e[f], days)])),
          ...(e.status === 'COMPLETED' ? { status: 'PUBLISHED' } : {}),
        },
      }),
    ),
  );
  console.log(`Saved the old values to ${file}`);
  console.log(`Undo with: npm run demo:refresh -- --undo "${file}"`);
}

async function undo(file) {
  if (!file || !fs.existsSync(file)) return fail(`snapshot not found: ${file ?? '(none given)'}`);
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  const current = await prisma.event.findMany({
    where: { id: { in: snap.events.map((e) => e.id) } },
    select: { id: true, status: true, ...Object.fromEntries(SHIFTED.map((f) => [f, true])) },
  });
  const byId = new Map(current.map((e) => [e.id, e]));
  const restore = [];
  for (const old of snap.events) {
    const now = byId.get(old.id);
    // Only put back events still exactly where the refresh left them; anything edited since is reported instead
    const untouched = now && SHIFTED.every((f) => iso(now[f]) === iso(old[f] && plus(new Date(old[f]), snap.days)));
    console.log(`  ${old.id.slice(0, 8)}  ${old.name}  ${untouched ? '-> restored' : now ? '(changed since the refresh, left alone)' : '(deleted, skipped)'}`);
    if (untouched) restore.push(old);
  }
  await prisma.$transaction(
    restore.map((old) =>
      prisma.event.update({
        where: { id: old.id },
        data: {
          ...Object.fromEntries(SHIFTED.map((f) => [f, old[f] ? new Date(old[f]) : null])),
          // Events the refresh republished go back to COMPLETED; the completion job would do the same anyway
          ...(old.status === 'COMPLETED' ? { status: 'COMPLETED' } : {}),
        },
      }),
    ),
  );
  console.log(`\n${restore.length} of ${snap.events.length} event(s) restored.`);
}

try {
  if (has('undo')) await undo(value('undo'));
  else await refresh();
} catch (err) {
  fail(err.stack || err.message);
} finally {
  await prisma.$disconnect();
}
