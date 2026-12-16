import type { Prisma, UserRole } from '@prisma/client'
import { prisma } from './prisma'
import { filterWhere, meetingScope, type MeetingFilters } from './meeting-list'
import { IN_PROGRESS_MINUTES, recordingState } from './meeting-row'
import { buildXlsx, type XlsxColumn } from './xlsx'

/**
 * Meetings export (Meetings page → Export): one row per meeting in a date range, filtered like the page,
 * as an .xlsx people filter in Excel ("whose one-on-one is pending"). Scope follows the viewer's role.
 */

export const EXPORT_MAX_ROWS = 5000
/** Longest range one export may cover */
export const EXPORT_MAX_DAYS = 366

export type ExportStatus = 'Done' | 'Pending' | 'In progress' | 'Upcoming' | 'Reschedule pending' | 'Cancelled'

export interface ExportStatusInput {
  status: string
  meetingDate: Date
  rescheduleDate: Date | null
}

/**
 * Readable status for the sheet:
 *  Done = completed · Pending = time has passed but not marked complete · In progress = started in the last
 *  30 min · Reschedule pending = a new time was asked for · Upcoming · Cancelled.
 */
export function exportStatus(m: ExportStatusInput, now: Date): ExportStatus {
  if (m.status === 'COMPLETED') return 'Done'
  if (m.status === 'CANCELLED') return 'Cancelled'
  const at = m.meetingDate.getTime()
  if (at < now.getTime() - IN_PROGRESS_MINUTES * 60_000) return 'Pending'
  if (m.rescheduleDate) return 'Reschedule pending'
  if (at <= now.getTime()) return 'In progress'
  return 'Upcoming'
}

const RECORDING_LABEL: Record<ReturnType<typeof recordingState>, string> = {
  none: 'No',
  uploading: 'Uploading',
  processing: 'Processing',
  ready: 'Yes',
  failed: 'Failed',
}

const TYPE_LABEL: Record<string, string> = { IN_PERSON: 'In person', ZOOM: 'Zoom' }

export const EXPORT_COLUMNS: XlsxColumn[] = [
  { header: 'Date & time', width: 18 },
  { header: 'Employee', width: 24 },
  { header: 'Job title', width: 26 },
  { header: 'Department', width: 20 },
  { header: 'Manager', width: 24 },
  { header: 'Status', width: 18 },
  { header: 'Form submitted', width: 15 },
  { header: 'Recording', width: 12 },
  { header: 'One-off / Recurring', width: 18 },
  { header: 'Format', width: 11 },
  { header: 'Length (min)', width: 12 },
  { header: 'Link', width: 48 },
]

export const exportSelect = {
  id: true,
  meetingDate: true,
  durationMinutes: true,
  status: true,
  meetingType: true,
  formSubmittedAt: true,
  rescheduleDate: true,
  recurringScheduleId: true,
  employee: { select: { name: true, title: true, department: { select: { name: true } } } },
  reporter: { select: { name: true } },
  recording: { select: { status: true } },
} satisfies Prisma.MeetingSelect

export type ExportMeeting = Prisma.MeetingGetPayload<{ select: typeof exportSelect }>

export function exportRow(m: ExportMeeting, now: Date, baseUrl: string) {
  const status = exportStatus(m, now)
  return [
    m.meetingDate,
    m.employee.name ?? '',
    m.employee.title ?? '',
    m.employee.department?.name ?? '',
    m.reporter.name ?? '',
    status,
    status === 'Cancelled' ? '' : m.formSubmittedAt ? 'Yes' : 'No',
    RECORDING_LABEL[recordingState(m.recording?.status)],
    m.recurringScheduleId ? 'Recurring' : 'One-off',
    TYPE_LABEL[m.meetingType] ?? m.meetingType,
    m.durationMinutes,
    `${baseUrl.replace(/\/$/, '')}/meetings/${m.id}`,
  ]
}

/** Meetings in [from, to] the user may see, filtered like the Meetings page (tab and its range ignored). */
export async function loadExportMeetings(user: { id: string; role: UserRole }, filters: MeetingFilters, from: Date, to: Date, now = new Date()) {
  const { range: _range, reason: _reason, ...rest } = filters
  return prisma.meeting.findMany({
    where: { AND: [meetingScope(user), filterWhere(rest, 'past', now), { meetingDate: { gte: from, lte: to } }] },
    select: exportSelect,
    orderBy: { meetingDate: 'asc' },
    take: EXPORT_MAX_ROWS + 1,
  })
}

export function meetingsWorkbook(meetings: ExportMeeting[], timeZone: string, baseUrl: string, now = new Date()): Buffer {
  return buildXlsx({ name: 'Meetings', columns: EXPORT_COLUMNS, rows: meetings.map((m) => exportRow(m, now, baseUrl)), timeZone }, now)
}
