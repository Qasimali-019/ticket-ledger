/**
 * Which events the app shows, without any phone API (tested in tests/logic.test.mjs).
 *   open     events to work at: what the server lists (it leaves out ended ones), or without a connection the saved
 *            list minus the events that have ended by this phone's clock
 *   closing  events that are over (or were taken away) while scans of theirs still wait on this phone: not shown, but
 *            kept until those scans are uploaded or handed in
 *   gone     events with nothing left: their ticket list is deleted from the phone
 */
const HOUR = 60 * 60 * 1000;

/** Ended by the clock. Lists saved by older versions have no `endsAt`: a day and a half after the event's date. */
export function hasEnded(event, now = Date.now()) {
  const end = event.endsAt ? new Date(event.endsAt).getTime() : new Date(event.date).getTime() + 36 * HOUR;
  return Number.isFinite(end) && now >= end;
}

/**
 * fresh: the server's list, or null without a connection. saved: the list saved last. closing: the events closing so
 * far. waiting: { eventId: scans not uploaded yet }.
 */
export function sortEvents({ fresh, saved = [], closing = [], waiting = {}, now = Date.now() }) {
  const open = fresh || saved.filter((e) => !hasEnded(e, now));
  const openIds = new Set(open.map((e) => e.id));
  const rest = [...new Map([...saved, ...closing].filter((e) => !openIds.has(e.id)).map((e) => [e.id, e])).values()];
  return { open, closing: rest.filter((e) => waiting[e.id] > 0), gone: rest.filter((e) => !(waiting[e.id] > 0)) };
}
