/**
 * When gate staff are free to work for another organizer.
 *
 * A person has at most one open membership (one organization at a time), and that stays so. But gate staff are hired
 * per event: once every event they were put on has ended (or was cancelled), they are free, and accepting another
 * organizer's invitation ends the old membership. Until then they can't be taken away from their event. Every other
 * role (admins, managers, finance, sales agents) leaves an organization only by being removed from it.
 */
import { AccessError } from './orgAccess.js';
import { eventTiming, TIMING_SELECT } from './eventTiming.js';
import { formatPktDate, formatPktTime } from './eventScheduleService.js';

/** The last end of the events this person still works at for the organization, or null when there are none. */
export async function dutyUntil(db, userId, companyId, now = new Date()) {
  const rows = await db.staffEventAssignment.findMany({
    where: { staffId: userId, event: { companyId, status: { notIn: ['CANCELLED', 'REJECTED', 'COMPLETED'] } } },
    select: { event: { select: TIMING_SELECT } },
  });
  const ends = rows.map((r) => eventTiming(r.event, now)).filter((t) => !t.ended).map((t) => t.end.getTime());
  return ends.length ? new Date(Math.max(...ends)) : null;
}

/**
 * Whether organization `companyId` may have this person: { open } is their open membership elsewhere (with its
 * company), to be ended when they accept; null when they have none. Throws a 409 when they are not free.
 */
export async function freeToJoin(db, userId, companyId, { self = false } = {}) {
  const open = await db.organizationMember.findFirst({
    where: { userId, status: { not: 'REMOVED' } },
    include: { company: { select: { id: true, userId: true, companyName: true } }, user: { select: { name: true, email: true } } },
  });
  if (!open) return { open: null };
  if (open.companyId === companyId) throw new AccessError(409, self ? 'You are already a member of this organization.' : 'This person is already a member of your organization.');
  if (open.role !== 'GATE_STAFF') throw new AccessError(409, self ? 'You already belong to another organization. Leave it before joining a new one.' : 'This person already belongs to another organization.');
  const until = open.status === 'ACTIVE' ? await dutyUntil(db, userId, open.companyId) : null;
  if (until) {
    const at = `${formatPktDate(until)} at ${formatPktTime(until)}`;
    throw new AccessError(409, self
      ? `You are on gate duty for ${open.company.companyName} until ${at}. You can accept this invitation after that.`
      : `This person is on gate duty for another organizer until ${at}. You can invite them after that.`, 'ON_DUTY_ELSEWHERE');
  }
  return { open };
}
