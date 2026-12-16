import { describe, it, expect } from 'vitest'
import { prismaMock } from '../helpers/prisma-mock'
import { EXPORT_COLUMNS, exportRow, exportStatus, loadExportMeetings, type ExportMeeting } from '@/lib/meeting-export'

const now = new Date('2026-12-16T10:00:00Z')
const min = (n: number) => new Date(now.getTime() + n * 60_000)
const m = (extra: Partial<ExportMeeting> = {}): ExportMeeting => ({
  id: 'm1',
  meetingDate: min(-24 * 60),
  durationMinutes: 15,
  status: 'SCHEDULED',
  meetingType: 'IN_PERSON',
  formSubmittedAt: null,
  rescheduleDate: null,
  recurringScheduleId: null,
  employee: { name: 'Asha', title: 'Developer', department: { name: 'SaaS' } },
  reporter: { name: 'Ravi' },
  recording: null,
  ...extra,
}) as ExportMeeting

describe('exportStatus', () => {
  it('maps every case', () => {
    expect(exportStatus(m({ status: 'COMPLETED' }), now)).toBe('Done')
    expect(exportStatus(m({ status: 'CANCELLED', meetingDate: min(60) }), now)).toBe('Cancelled')
    expect(exportStatus(m(), now)).toBe('Pending') // passed, not marked complete
    expect(exportStatus(m({ meetingDate: min(-10) }), now)).toBe('In progress')
    expect(exportStatus(m({ meetingDate: min(60) }), now)).toBe('Upcoming')
    expect(exportStatus(m({ meetingDate: min(60), rescheduleDate: min(120) }), now)).toBe('Reschedule pending')
    expect(exportStatus(m({ status: 'PROPOSED', meetingDate: min(-120) }), now)).toBe('Pending')
  })
})

describe('exportRow', () => {
  it('one cell per column, readable values, link to the meeting', () => {
    const row = exportRow(m({ recurringScheduleId: 's1', meetingType: 'ZOOM', formSubmittedAt: min(-2000), recording: { status: 'COMPLETED' } }), now, 'https://app.example.com/')
    expect(row).toHaveLength(EXPORT_COLUMNS.length)
    expect(row).toEqual([min(-24 * 60), 'Asha', 'Developer', 'SaaS', 'Ravi', 'Pending', 'Yes', 'Yes', 'Recurring', 'Zoom', 15, 'https://app.example.com/meetings/m1'])
  })
  it('cancelled meetings leave "Form submitted" blank', () => {
    expect(exportRow(m({ status: 'CANCELLED' }), now, '')[6]).toBe('')
  })
})

describe('loadExportMeetings', () => {
  it('scopes to the viewer, applies filters and the date range, ignores tab range/reason', async () => {
    prismaMock.meeting.findMany.mockResolvedValue([])
    const from = new Date('2026-12-01T00:00:00Z')
    const to = new Date('2026-12-31T23:59:59Z')
    await loadExportMeetings({ id: 'rep', role: 'REPORTER' }, { recur: 'yes', range: 7, reason: 'form' }, from, to, now)
    const arg = prismaMock.meeting.findMany.mock.calls[0][0]
    expect(arg.where.AND[0]).toEqual({ OR: [{ employeeId: 'rep' }, { reporterId: 'rep' }] })
    expect(arg.where.AND[1]).toEqual({ AND: [{ recurringScheduleId: { not: null } }] })
    expect(arg.where.AND[2]).toEqual({ meetingDate: { gte: from, lte: to } })
    expect(arg.take).toBe(5001)
    expect(arg.select.employee.select).not.toHaveProperty('email')
  })
})
