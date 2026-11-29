import { getCurrentUser } from '@/lib/auth-helpers'
import { UserRole } from '@prisma/client'
import { filterOptions, listMeetings, parseFilters, parsePage, parseTab, type MeetingListRow } from '@/lib/meeting-list'
import { isUpcoming, keyPointsList, qualityValue, recordingState, recurrenceLabel, sentimentLabel, viewerSide, type MeetingRowView } from '@/lib/meeting-row'
import { absencesForMeetings } from '@/lib/absences'
import { getPolicies } from '@/lib/settings'
import { MeetingsClient } from './meetings-client'

export default async function MeetingsPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser()
  if (!user) return null
  const searchParams = await props.searchParams
  const tab = parseTab(searchParams.tab)
  const filters = parseFilters(searchParams, user.role)
  const now = new Date()

  const [list, options, policies] = await Promise.all([
    listMeetings({ user, tab, page: parsePage(searchParams.page), filters, now }),
    filterOptions(user),
    getPolicies(),
  ])

  // Keka: leave / holiday on upcoming meetings on this page
  const absences = await absencesForMeetings(list.rows.filter((m) => isUpcoming(m, now)))

  const toView = (m: MeetingListRow): MeetingRowView => {
    const side = viewerSide(m, user)
    const participant = m.employeeId === user.id || m.reporterId === user.id
    const canManage = user.role === UserRole.SUPER_ADMIN || m.reporterId === user.id
    const seesRecording = canManage || (side === 'employee' && policies.employeeCanViewRecording)
    const upcoming = isUpcoming(m, now)
    const rec = m.recording
    const requestedBy = m.rescheduleRequestedById === m.employeeId ? m.employee.name : m.rescheduleRequestedById === m.reporterId ? m.reporter.name : 'An admin'
    return {
      id: m.id,
      meetingDate: m.meetingDate.toISOString(),
      durationMinutes: m.durationMinutes,
      status: m.status,
      meetingType: m.meetingType,
      meetingLink: m.meetingLink,
      formSubmitted: !!m.formSubmittedAt,
      employeeId: m.employeeId,
      reporterId: m.reporterId,
      employee: { name: m.employee.name, image: m.employee.image, title: m.employee.title, department: m.employee.department?.name ?? null },
      reporter: { name: m.reporter.name, image: m.reporter.image, title: m.reporter.title },
      side,
      recurrence: recurrenceLabel(m.recurringSchedule?.frequency),
      reschedule:
        m.status === 'SCHEDULED' && m.rescheduleDate
          ? { date: m.rescheduleDate.toISOString(), requestedBy: requestedBy || 'Someone', byMe: m.rescheduleRequestedById === user.id }
          : null,
      calendarDeclined: !!m.calendarDeclinedAt && upcoming,
      reasons: m.reasons,
      recording:
        rec && seesRecording
          ? {
              state: recordingState(rec.status),
              durationSec: rec.duration,
              hasAudio: !!rec.audioKey,
              quality: qualityValue(rec.qualityScore),
              sentiment: sentimentLabel(rec.sentiment),
              summary: rec.summary,
              keyPoints: keyPointsList(rec.keyPoints),
            }
          : null,
      canManage,
      canReschedule: participant && m.status === 'SCHEDULED' && !m.rescheduleDate && upcoming,
      canFillForm: m.employeeId === user.id && m.status === 'SCHEDULED' && !m.formSubmittedAt && upcoming,
    }
  }

  return (
    <MeetingsClient
      rows={list.rows.map(toView)}
      absences={absences}
      tab={tab}
      filters={filters}
      counts={list.counts}
      reasonCounts={list.reasonCounts}
      total={list.total}
      offset={list.offset}
      pageSize={list.pageSize}
      hasAny={list.hasAny}
      managers={options.managers}
      departments={options.departments}
      currentUserId={user.id}
      userRole={user.role}
      workingDays={policies.workingDays}
      requireFormBeforeComplete={policies.requireFormBeforeComplete}
    />
  )
}
