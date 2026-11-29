import { describe, it, expect } from 'vitest'
import { UserRole } from '@prisma/client'
import { prismaMock } from '../helpers/prisma-mock'
import {
  actionWhere,
  filterWhere,
  listMeetings,
  meetingScope,
  pageWindow,
  parseFilters,
  parsePage,
  parseTab,
  reasonWhere,
  splitWindow,
  upcomingWhere,
} from '@/lib/meeting-list'
import {
  actionReasons,
  isJoinable,
  isUpcoming,
  keyPointsList,
  qualityValue,
  recordingState,
  recurrenceLabel,
  relativeTime,
  sentimentLabel,
  type ReasonInput,
} from '@/lib/meeting-row'

const now = new Date('2026-11-30T10:00:00Z')
const at = (mins: number) => new Date(now.getTime() + mins * 60_000)
const H = 60
const D = 24 * H

const admin = { id: 'a', role: UserRole.SUPER_ADMIN }
const reporter = { id: 'r', role: UserRole.REPORTER }
const employee = { id: 'e', role: UserRole.EMPLOYEE }

const meeting = (extra: Partial<ReasonInput> = {}): ReasonInput => ({
  employeeId: 'e',
  reporterId: 'r',
  status: 'SCHEDULED',
  meetingDate: at(3 * H),
  formSubmittedAt: null,
  ...extra,
})

describe('query parsing', () => {
  it('parses tab and page; old tabs land on Upcoming', () => {
    expect(parseTab('action')).toBe('action')
    expect(parseTab(['past', 'upcoming'])).toBe('past')
    expect(parseTab('recurring')).toBe('upcoming')
    expect(parseTab(undefined)).toBe('upcoming')
    expect(parsePage('3')).toBe(3)
    expect(parsePage('0')).toBe(1)
    expect(parsePage('abc')).toBe(1)
  })

  it('keeps only the filters the role may use', () => {
    const q = { q: ' asha ', manager: 'm1', dept: 'd1', type: 'ZOOM', recur: 'yes', range: '7', reason: 'form' }
    expect(parseFilters(q, UserRole.SUPER_ADMIN)).toEqual({ q: 'asha', managerId: 'm1', departmentId: 'd1', type: 'ZOOM', recur: 'yes', range: 7, reason: 'form' })
    expect(parseFilters(q, UserRole.REPORTER)).toEqual({ q: 'asha', departmentId: 'd1', type: 'ZOOM', recur: 'yes', range: 7, reason: 'form' })
    expect(parseFilters(q, UserRole.EMPLOYEE)).toEqual({ type: 'ZOOM', recur: 'yes', range: 7, reason: 'form' })
    expect(parseFilters({ type: 'X', range: '9', reason: 'nope', recur: 'maybe' }, UserRole.SUPER_ADMIN)).toEqual({})
  })

  it('maps the old ?tab=recurring / one-time links onto the recurrence filter', () => {
    expect(parseFilters({ tab: 'recurring' }, UserRole.EMPLOYEE)).toEqual({ recur: 'yes' })
    expect(parseFilters({ tab: 'one-time' }, UserRole.REPORTER)).toEqual({ recur: 'no' })
    expect(parseFilters({ tab: 'recurring', recur: 'no' }, UserRole.REPORTER)).toEqual({ recur: 'no' })
  })
})

describe('paging helpers', () => {
  it('clamps the page into range', () => {
    expect(pageWindow(1, 0, 15)).toEqual({ page: 1, pages: 1, offset: 0 })
    expect(pageWindow(9, 40, 15)).toEqual({ page: 3, pages: 3, offset: 30 })
  })

  it('splits a window across the first part then the rest', () => {
    expect(splitWindow(15, 15, 20)).toEqual({ upcoming: { skip: 15, take: 5 }, rest: { skip: 0, take: 10 } })
    expect(splitWindow(30, 15, 20)).toEqual({ upcoming: { skip: 20, take: 0 }, rest: { skip: 10, take: 15 } })
  })

  it('scopes by role', () => {
    expect(meetingScope(employee)).toEqual({ employeeId: 'e' })
    expect(meetingScope(reporter)).toEqual({ OR: [{ employeeId: 'r' }, { reporterId: 'r' }] })
    expect(meetingScope(admin)).toEqual({})
  })
})

describe('actionReasons', () => {
  it('flags a form not submitted only within 48 h of the meeting', () => {
    expect(actionReasons(meeting(), reporter, now)).toEqual(['form'])
    expect(actionReasons(meeting(), employee, now)).toEqual(['form'])
    expect(actionReasons(meeting({ meetingDate: at(3 * D) }), reporter, now)).toEqual([])
    expect(actionReasons(meeting({ formSubmittedAt: now }), reporter, now)).toEqual([])
  })

  it('declined, leave, failed recording and not-complete are for the manager side only', () => {
    const m = meeting({ formSubmittedAt: now, calendarDeclinedAt: now, leaveAlertedAt: now })
    expect(actionReasons(m, reporter, now)).toEqual(['declined', 'leave'])
    expect(actionReasons(m, admin, now)).toEqual(['declined', 'leave'])
    expect(actionReasons(m, employee, now)).toEqual([])

    const past = meeting({ meetingDate: at(-2 * D), formSubmittedAt: now, recordingStatus: 'FAILED' })
    expect(actionReasons(past, reporter, now)).toEqual(['recording', 'complete'])
    expect(actionReasons(past, employee, now)).toEqual([])
    expect(actionReasons({ ...past, meetingDate: at(-40 * D) }, reporter, now)).toEqual([])
    expect(actionReasons({ ...past, status: 'COMPLETED' }, reporter, now)).toEqual(['recording'])
  })

  it('a meeting still running is neither "not complete" nor past', () => {
    const running = meeting({ meetingDate: at(-10), formSubmittedAt: now })
    expect(actionReasons(running, reporter, now)).toEqual([])
    expect(isUpcoming(running, now)).toBe(true)
    expect(isUpcoming({ ...running, meetingDate: at(-45) }, now)).toBe(false)
  })

  it('a reschedule request needs the other side, not the one who asked', () => {
    const m = meeting({ formSubmittedAt: now, rescheduleDate: at(D), rescheduleRequestedById: 'e' })
    expect(actionReasons(m, reporter, now)).toEqual(['reschedule'])
    expect(actionReasons(m, employee, now)).toEqual([])
    expect(actionReasons(m, admin, now)).toEqual(['reschedule'])
  })

  it('nothing for meetings the viewer is not part of', () => {
    expect(actionReasons(meeting({ employeeId: 'x', reporterId: 'y' }), reporter, now)).toEqual([])
  })
})

describe('reasonWhere / actionWhere (database mirror)', () => {
  it('manager-only reasons are null for employees, and the OR skips them', () => {
    expect(reasonWhere('declined', employee, now)).toBeNull()
    expect(reasonWhere('complete', employee, now)).toBeNull()
    expect((actionWhere(employee, now) as { OR: unknown[] }).OR).toHaveLength(2)
    expect(actionWhere(employee, now, 'leave')).toEqual({ id: { in: [] } })
  })

  it('reporter: manager side is the meetings they run', () => {
    expect(reasonWhere('leave', reporter, now)).toEqual({
      AND: [{ reporterId: 'r' }, { status: 'SCHEDULED', meetingDate: { gte: at(-30) } }, { leaveAlertedAt: { not: null } }],
    })
    expect(reasonWhere('complete', reporter, now)).toEqual({
      AND: [{ reporterId: 'r' }, { status: 'SCHEDULED', meetingDate: { lt: at(-30), gte: at(-30 * D) } }],
    })
  })

  it('form and reschedule look at both sides; reschedule skips the viewer\'s own requests', () => {
    expect(reasonWhere('form', reporter, now)).toEqual({
      AND: [
        { OR: [{ employeeId: 'r' }, { reporterId: 'r' }] },
        { status: 'SCHEDULED', formSubmittedAt: null, meetingDate: { gte: at(-30), lte: at(48 * H) } },
      ],
    })
    expect(reasonWhere('reschedule', admin, now)).toEqual({
      AND: [{}, { status: 'SCHEDULED', rescheduleDate: { not: null } }, { OR: [{ rescheduleRequestedById: null }, { rescheduleRequestedById: { not: 'a' } }] }],
    })
  })
})

describe('filterWhere', () => {
  it('builds the filter bar', () => {
    expect(filterWhere({}, 'upcoming', now)).toEqual({})
    const w = filterWhere({ q: 'ash', managerId: 'm', departmentId: 'd', type: 'ZOOM', recur: 'no' }, 'past', now) as { AND: object[] }
    expect(w.AND).toContainEqual({ reporterId: 'm' })
    expect(w.AND).toContainEqual({ employee: { departmentId: 'd' } })
    expect(w.AND).toContainEqual({ meetingType: 'ZOOM' })
    expect(w.AND).toContainEqual({ recurringScheduleId: null })
    expect(JSON.stringify(w.AND[0])).toContain('"mode":"insensitive"')
  })

  it('date range looks ahead on Upcoming, back on Past, both ways on Needs action', () => {
    expect(filterWhere({ range: 7 }, 'upcoming', now)).toEqual({ AND: [{ meetingDate: { lte: at(7 * D) } }] })
    expect(filterWhere({ range: 7 }, 'past', now)).toEqual({ AND: [{ meetingDate: { gte: at(-7 * D) } }] })
    expect(filterWhere({ range: 30 }, 'action', now)).toEqual({ AND: [{ meetingDate: { gte: at(-30 * D), lte: at(30 * D) } }] })
  })
})

describe('listMeetings', () => {
  it('Upcoming: counts every tab and reason, pages one ordered query, tags reasons', async () => {
    // hasAny, upcoming, past, action, then the six reasons
    for (const n of [1, 20, 40, 3, 2, 0, 1, 0, 0, 0]) prismaMock.meeting.count.mockResolvedValueOnce(n)
    prismaMock.meeting.findMany.mockResolvedValueOnce([{ id: 'm1', ...meeting(), recording: null }])

    const res = await listMeetings({ user: reporter, tab: 'upcoming', page: 2, now })

    expect(res.counts).toEqual({ upcoming: 20, past: 40, action: 3 })
    expect(res.reasonCounts).toEqual({ form: 2, declined: 0, reschedule: 1, leave: 0, recording: 0, complete: 0 })
    expect(res).toMatchObject({ total: 20, page: 2, offset: 15, hasAny: true })
    expect(res.rows[0].reasons).toEqual(['form'])
    const call = prismaMock.meeting.findMany.mock.calls[0][0]
    expect(call).toMatchObject({
      where: { AND: [{ AND: [meetingScope(reporter), {}] }, upcomingWhere(now)] },
      orderBy: [{ meetingDate: 'asc' }, { id: 'asc' }],
      skip: 15,
      take: 15,
    })
    // a row never carries form answers, notes, emails or the transcript
    expect(call.select).not.toHaveProperty('notes')
    expect(call.select).not.toHaveProperty('checkInPersonal')
    expect(call.select.recording.select).not.toHaveProperty('transcript')
    expect(call.select.employee.select).not.toHaveProperty('email')
  })

  it('Needs action: meetings still ahead first (soonest first), then past ones (latest first)', async () => {
    // hasAny, upcoming, past, action, six reasons, then "ahead" in the tab
    for (const n of [1, 9, 9, 18, 5, 1, 2, 1, 3, 6, 12]) prismaMock.meeting.count.mockResolvedValueOnce(n)
    prismaMock.meeting.findMany.mockResolvedValueOnce([{ id: 'x', ...meeting(), recording: null }]).mockResolvedValueOnce([])

    const res = await listMeetings({ user: reporter, tab: 'action', page: 1, now, pageSize: 15 })

    expect(res.total).toBe(18)
    const [ahead, after] = prismaMock.meeting.findMany.mock.calls.map((c) => c[0])
    expect(ahead).toMatchObject({ orderBy: [{ meetingDate: 'asc' }, { id: 'asc' }], skip: 0, take: 12 })
    expect(after).toMatchObject({ orderBy: [{ meetingDate: 'desc' }, { id: 'desc' }], skip: 0, take: 3 })
  })

  it('Needs action with a reason filter counts only that reason', async () => {
    for (const n of [1, 9, 9, 18, 5, 1, 2, 1, 3, 6, 5, 0]) prismaMock.meeting.count.mockResolvedValueOnce(n)
    prismaMock.meeting.findMany.mockResolvedValueOnce([])
    const res = await listMeetings({ user: reporter, tab: 'action', page: 1, now, filters: { reason: 'complete' } })
    expect(res.total).toBe(5)
    expect(res.reasonCounts.complete).toBe(6)
  })

  it('employees skip the manager-only reason counts', async () => {
    for (const n of [0, 0, 0, 0, 0, 0]) prismaMock.meeting.count.mockResolvedValueOnce(n)
    const res = await listMeetings({ user: employee, tab: 'past', page: 1, now })
    expect(prismaMock.meeting.count).toHaveBeenCalledTimes(6)
    expect(res.hasAny).toBe(false)
    expect(prismaMock.meeting.findMany).not.toHaveBeenCalled()
  })
})

describe('row labels', () => {
  it('relative time', () => {
    expect(relativeTime(at(45), now)).toBe('in 45 min')
    expect(relativeTime(at(3 * H), now)).toBe('in 3 h')
    expect(relativeTime(at(2 * D), now)).toBe('in 2 days')
    expect(relativeTime(at(-1 * D), now)).toBe('1 day ago')
  })

  it('recurrence, recording state, sentiment, quality, key points', () => {
    expect(recurrenceLabel('BIWEEKLY')).toBe('Every 2 weeks')
    expect(recurrenceLabel(null)).toBeNull()
    expect(recordingState('TRANSCRIBING')).toBe('processing')
    expect(recordingState('COMPLETED')).toBe('ready')
    expect(recordingState(undefined)).toBe('none')
    expect(sentimentLabel({ score: 0.6, label: 'positive' })).toBe('positive')
    expect(sentimentLabel({ label: 'happy' })).toBeNull()
    expect(qualityValue(0)).toBeNull()
    expect(qualityValue(86.4)).toBe(86)
    expect(keyPointsList(['a', 3, '', 'b'])).toEqual(['a', 'b'])
  })

  it('Zoom is joinable from 15 minutes before until the end', () => {
    const z = { meetingType: 'ZOOM', meetingLink: 'https://zoom.us/j/1', status: 'SCHEDULED', durationMinutes: 30 }
    expect(isJoinable({ ...z, meetingDate: at(10) }, now)).toBe(true)
    expect(isJoinable({ ...z, meetingDate: at(20) }, now)).toBe(false)
    expect(isJoinable({ ...z, meetingDate: at(-25) }, now)).toBe(true)
    expect(isJoinable({ ...z, meetingDate: at(-31) }, now)).toBe(false)
    expect(isJoinable({ ...z, meetingType: 'IN_PERSON', meetingDate: at(5) }, now)).toBe(false)
  })
})
