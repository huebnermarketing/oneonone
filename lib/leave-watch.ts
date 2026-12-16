import { prisma } from './prisma'
import { absenceLabel, absencesForMeetings, blockingAbsence, blocks, type DayAbsence } from './absences'
import { cancelCalendarOccurrence } from './google-calendar'
import * as notify from './notify'
import { cancelMeeting, meetingWithParties } from './meeting-state'

/**
 * Hourly Keka checks (called from /api/cron/meetings):
 *  - cancelMeetingsOnLeave: booked meetings in the next LEAVE_CANCEL_DAYS days where a participant is now
 *    on approved leave / a holiday at the meeting's time (half-day leave only when it overlaps) are
 *    cancelled by the system, removed from Google, and both people are emailed + notified in-app.
 *    Pending leave is ignored. Keka unreachable = nothing is cancelled (absences are fail-soft).
 *  - recurringOccurrenceSkip: the cron asks before booking a recurring occurrence; on leave / holiday the
 *    occurrence is not booked, it is removed from the Google series, and both people are told.
 * New bookings and reschedules onto leave are refused up front (assertNoConflict, lib/meeting-conflicts.ts).
 */

export const LEAVE_CANCEL_DAYS = 60
/** Shown as "Cancelled by" in the meeting's audit log */
export const LEAVE_CANCEL_ACTOR = 'One-on-One (automatic leave check)'

/** "Holiday" / "On leave" / "Half-day leave" — for messages. */
export const reasonOf = (a: DayAbsence) => absenceLabel(a)

/**
 * Why the meeting was cancelled, phrased for one reader: "Asha is on leave that day",
 * "you are on half-day leave at that time", "it's a public holiday for Asha".
 */
export function leaveReason(a: DayAbsence, name: string, isReader: boolean): string {
  const who = isReader ? 'you' : name
  const be = isReader ? 'are' : 'is'
  if (a.kind === 'holiday') return `it's a public holiday for ${who}`
  if (a.half) return `${who} ${be} on half-day leave at that time`
  return `${who} ${be} on leave that day`
}

export interface LeaveWatchResult {
  checked: number
  cancelled: number
  failed: number
}

export async function cancelMeetingsOnLeave(now = new Date()): Promise<LeaveWatchResult> {
  const result: LeaveWatchResult = { checked: 0, cancelled: 0, failed: 0 }
  const meetings = await prisma.meeting.findMany({
    where: {
      status: { in: ['SCHEDULED', 'PROPOSED'] },
      meetingDate: { gte: now, lte: new Date(now.getTime() + LEAVE_CANCEL_DAYS * 86_400_000) },
      employee: { isActive: true },
      reporter: { isActive: true },
    },
    ...meetingWithParties,
    orderBy: { meetingDate: 'asc' },
  })
  if (meetings.length === 0) return result
  const absences = await absencesForMeetings(meetings, now)

  for (const m of meetings) {
    result.checked++
    const a = absences[m.id]
    const away = blocks(a?.employee)
      ? { person: m.employee, absence: a!.employee! }
      : blocks(a?.reporter)
        ? { person: m.reporter, absence: a!.reporter! }
        : null
    if (!away) continue

    const name = away.person.name || (away.person.id === m.employeeId ? 'your team member' : 'your manager')
    try {
      await cancelMeeting(m, { id: away.person.id, name: LEAVE_CANCEL_ACTOR }, `${leaveReason(away.absence, name, false)} (Keka)`, { silent: true })
      result.cancelled++
      await notify.meetingCancelledForLeave({
        meetingId: m.id,
        date: m.meetingDate,
        reporter: m.reporter,
        employee: m.employee,
        whyFor: (readerId) => leaveReason(away.absence, name, readerId === away.person.id),
      })
    } catch (err) {
      result.failed++
      console.error(`[leave-watch] could not cancel meeting ${m.id}:`, err instanceof Error ? err.message : err)
    }
  }
  return result
}

interface ScheduleForSkip {
  id: string
  reporterId: string
  employeeId: string
  durationMinutes: number
  googleRecurringEventId: string | null
  reporter: { id: string; name: string | null; email: string }
  employee: { id: string; name: string | null; email: string }
}

/**
 * Should this recurring occurrence be skipped (approved leave / holiday for either person)? When yes, it is
 * removed from the Google series (best effort) and both people are told; the caller then advances the
 * schedule without booking it.
 */
export async function recurringOccurrenceSkip(schedule: ScheduleForSkip, at: Date): Promise<{ skipped: boolean; reason?: string }> {
  const away = await blockingAbsence(schedule.reporterId, schedule.employeeId, at, schedule.durationMinutes)
  if (!away) return { skipped: false }
  const who = away.who === 'employee' ? schedule.employee.name || 'Employee' : schedule.reporter.name || 'Manager'
  const reason = `${who}: ${reasonOf(away.absence)}`
  if (schedule.googleRecurringEventId) {
    await cancelCalendarOccurrence(schedule.googleRecurringEventId, schedule.reporterId, at).catch((err) =>
      console.warn(`[leave-watch] could not remove skipped occurrence from Google (schedule ${schedule.id}):`, err instanceof Error ? err.message : err)
    )
  }
  await notify.meetingSkipped({ scheduleId: schedule.id, date: at, reporter: schedule.reporter, employee: schedule.employee, reason })
  return { skipped: true, reason }
}
