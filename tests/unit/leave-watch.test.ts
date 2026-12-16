import { describe, it, expect, vi } from 'vitest'
import { prismaMock } from '../helpers/prisma-mock'

vi.mock('@/lib/absences', async (orig) => {
  const real = await orig<typeof import('@/lib/absences')>()
  return { ...real, absencesForMeetings: vi.fn(async () => ({})), blockingAbsence: vi.fn(async () => null) }
})

import { cancelMeetingsOnLeave, leaveReason, recurringOccurrenceSkip, LEAVE_CANCEL_ACTOR } from '@/lib/leave-watch'
import { absencesForMeetings, blockingAbsence } from '@/lib/absences'
import { cancelCalendarOccurrence, deleteCalendarEvent } from '@/lib/google-calendar'
import { sendMeetingCancelledEmail, sendMeetingCancelledForLeaveEmail, sendMeetingSkippedEmail } from '@/lib/email'

const now = new Date('2026-11-27T06:00:00.000Z')
const when = new Date('2026-12-02T06:00:00.000Z')
const employee = { id: 'emp', name: 'Asha', email: 'asha@test.com' }
const reporter = { id: 'rep', name: 'Ravi', email: 'ravi@test.com' }
const booked = (extra: Record<string, unknown> = {}) => ({
  id: 'm1', status: 'SCHEDULED', meetingDate: when, durationMinutes: 30, employeeId: 'emp', reporterId: 'rep',
  employee, reporter, calendarEvent: { googleEventId: 'g1' }, recurringSchedule: null, ...extra,
})

describe('leaveReason', () => {
  it('phrases the reason for each reader', () => {
    expect(leaveReason({ date: 'd', kind: 'leave' }, 'Asha', false)).toBe('Asha is on leave that day')
    expect(leaveReason({ date: 'd', kind: 'leave' }, 'Asha', true)).toBe('you are on leave that day')
    expect(leaveReason({ date: 'd', kind: 'leave', half: 'FIRST' }, 'Asha', false)).toBe('Asha is on half-day leave at that time')
    expect(leaveReason({ date: 'd', kind: 'holiday' }, 'Ravi', true)).toBe("it's a public holiday for you")
  })
})

describe('cancelMeetingsOnLeave', () => {
  it('cancels a booked meeting when the employee is on approved leave and tells both people', async () => {
    prismaMock.meeting.findMany.mockResolvedValue([booked()])
    prismaMock.meeting.update.mockResolvedValue(booked({ status: 'CANCELLED' }))
    vi.mocked(absencesForMeetings).mockResolvedValue({ m1: { employee: { date: '2026-12-02', kind: 'leave' } } })

    expect(await cancelMeetingsOnLeave(now)).toEqual({ checked: 1, cancelled: 1, failed: 0 })
    const where = prismaMock.meeting.findMany.mock.calls[0][0].where
    expect(where.status).toEqual({ in: ['SCHEDULED', 'PROPOSED'] })
    expect(where.meetingDate.lte).toEqual(new Date(now.getTime() + 60 * 86_400_000))
    expect(prismaMock.meeting.update.mock.calls[0][0].data).toMatchObject({ status: 'CANCELLED' })
    expect(deleteCalendarEvent).toHaveBeenCalledWith('g1', 'rep')
    // audit names the system, reason in the log
    expect(prismaMock.auditLog.create.mock.calls[0][0].data.details).toMatchObject({ status: 'CANCELLED', reason: 'Asha is on leave that day (Keka)' })
    // own wording to each person; the generic "X cancelled" email is not sent
    const calls = vi.mocked(sendMeetingCancelledForLeaveEmail).mock.calls.map((c) => [c[0], c[2], c[3]])
    expect(calls).toEqual([
      ['ravi@test.com', 'Asha', 'Asha is on leave that day'],
      ['asha@test.com', 'Ravi', 'you are on leave that day'],
    ])
    expect(sendMeetingCancelledEmail).not.toHaveBeenCalled()
    expect(LEAVE_CANCEL_ACTOR).toContain('automatic')
  })

  it("cancels on the manager's holiday too", async () => {
    prismaMock.meeting.findMany.mockResolvedValue([booked()])
    prismaMock.meeting.update.mockResolvedValue(booked({ status: 'CANCELLED' }))
    vi.mocked(absencesForMeetings).mockResolvedValue({ m1: { reporter: { date: '2026-12-02', kind: 'holiday' } } })
    expect(await cancelMeetingsOnLeave(now)).toEqual({ checked: 1, cancelled: 1, failed: 0 })
    expect(vi.mocked(sendMeetingCancelledForLeaveEmail).mock.calls[0][3]).toBe("it's a public holiday for you")
    expect(vi.mocked(sendMeetingCancelledForLeaveEmail).mock.calls[1][3]).toBe("it's a public holiday for Ravi")
  })

  it('leaves meetings alone for pending leave or no leave', async () => {
    prismaMock.meeting.findMany.mockResolvedValue([booked(), booked({ id: 'm2' })])
    vi.mocked(absencesForMeetings).mockResolvedValue({ m1: { employee: { date: '2026-12-02', kind: 'pending' } } })
    expect(await cancelMeetingsOnLeave(now)).toEqual({ checked: 2, cancelled: 0, failed: 0 })
    expect(prismaMock.meeting.update).not.toHaveBeenCalled()
    expect(sendMeetingCancelledForLeaveEmail).not.toHaveBeenCalled()
  })

  it('keeps going when one cancellation fails', async () => {
    prismaMock.meeting.findMany.mockResolvedValue([booked(), booked({ id: 'm2' })])
    vi.mocked(absencesForMeetings).mockResolvedValue({ m1: { employee: { date: 'd', kind: 'leave' } }, m2: { employee: { date: 'd', kind: 'leave' } } })
    prismaMock.meeting.update.mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce(booked({ id: 'm2', status: 'CANCELLED' }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await cancelMeetingsOnLeave(now)).toEqual({ checked: 2, cancelled: 1, failed: 1 })
  })
})

describe('recurringOccurrenceSkip', () => {
  const schedule = { id: 's1', reporterId: 'rep', employeeId: 'emp', durationMinutes: 30, googleRecurringEventId: 'series', reporter, employee }

  it('books normally when nobody is away', async () => {
    expect(await recurringOccurrenceSkip(schedule, when)).toEqual({ skipped: false })
    expect(cancelCalendarOccurrence).not.toHaveBeenCalled()
  })

  it('skips on leave: removes the Google occurrence and tells both', async () => {
    vi.mocked(blockingAbsence).mockResolvedValue({ who: 'employee', absence: { date: '2026-12-02', kind: 'leave', half: 'FIRST' } })
    expect(await recurringOccurrenceSkip(schedule, when)).toEqual({ skipped: true, reason: 'Asha: Half-day leave' })
    expect(cancelCalendarOccurrence).toHaveBeenCalledWith('series', 'rep', when)
    expect(vi.mocked(sendMeetingSkippedEmail).mock.calls.map((c) => [c[0], c[2]])).toEqual([[reporter.email, 'Asha'], [employee.email, 'Ravi']])
  })

  it('still skips when Google removal fails', async () => {
    vi.mocked(blockingAbsence).mockResolvedValue({ who: 'reporter', absence: { date: '2026-12-02', kind: 'holiday' } })
    vi.mocked(cancelCalendarOccurrence).mockRejectedValue(new Error('no token'))
    expect((await recurringOccurrenceSkip({ ...schedule }, when)).skipped).toBe(true)
  })
})
