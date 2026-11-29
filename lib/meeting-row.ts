/**
 * Client-safe rules for one row of the Meetings page: which "needs action" reasons apply to a
 * meeting for the viewer, and the small labels a row shows (recurrence, recording state, sentiment,
 * relative time). The server mirrors `actionReasons` as Prisma filters in lib/meeting-list.ts —
 * keep the two in step (tests/unit/meeting-list.test.ts covers both).
 */

export const MEETING_TABS = ['upcoming', 'action', 'past'] as const
export type MeetingTab = (typeof MEETING_TABS)[number]

export const ACTION_REASONS = ['form', 'declined', 'reschedule', 'leave', 'recording', 'complete'] as const
export type ActionReason = (typeof ACTION_REASONS)[number]

/** A form not submitted counts as "needs action" this close to the meeting. */
export const FORM_DUE_HOURS = 48
/** Past problems (failed recording, not marked complete) older than this drop off the Needs action tab. */
export const ACTION_LOOKBACK_DAYS = 30
/** A meeting stays "upcoming" (joinable, not yet "not marked complete") until this long after it starts — the longest meeting length. */
export const IN_PROGRESS_MINUTES = 30

const HOUR = 3_600_000
const DAY = 86_400_000

export const REASON_META: Record<ActionReason, { chip: [one: string, many: string]; issue: string; tone: 'red' | 'amber' | 'purple' }> = {
  form: { chip: ['form not submitted', 'forms not submitted'], issue: 'Check-in form not submitted', tone: 'red' },
  declined: { chip: ['declined in calendar', 'declined in calendar'], issue: 'Declined in Google Calendar', tone: 'red' },
  reschedule: { chip: ['reschedule request', 'reschedule requests'], issue: 'Reschedule requested', tone: 'amber' },
  leave: { chip: ['clashes with leave', 'clash with leave'], issue: 'Clashes with leave or holiday', tone: 'purple' },
  recording: { chip: ['recording failed', 'recordings failed'], issue: 'Recording failed', tone: 'red' },
  complete: { chip: ['not marked complete', 'not marked complete'], issue: 'Meeting passed, not marked complete', tone: 'amber' },
}

export interface Viewer {
  id: string
  role: 'SUPER_ADMIN' | 'REPORTER' | 'EMPLOYEE' | string
}

export interface ReasonInput {
  employeeId: string
  reporterId: string
  status: string
  meetingDate: Date | string
  formSubmittedAt: Date | string | null
  calendarDeclinedAt?: Date | string | null
  leaveAlertedAt?: Date | string | null
  rescheduleDate?: Date | string | null
  rescheduleRequestedById?: string | null
  recordingStatus?: string | null
}

/**
 * The viewer is on the employee side of their own meetings; on the manager side of meetings they
 * run (or, for an admin, every other meeting).
 */
export function viewerSide(m: { employeeId: string; reporterId: string }, viewer: Viewer): 'employee' | 'manager' | null {
  if (m.employeeId === viewer.id) return 'employee'
  if (viewer.role === 'SUPER_ADMIN' || m.reporterId === viewer.id) return 'manager'
  return null
}

const t = (d: Date | string) => new Date(d).getTime()

/** True while a booked meeting has not started yet or is still running. */
export function isUpcoming(m: { status: string; meetingDate: Date | string }, now: Date): boolean {
  return (m.status === 'SCHEDULED' || m.status === 'PROPOSED') && t(m.meetingDate) >= now.getTime() - IN_PROGRESS_MINUTES * 60_000
}

/** Every reason this meeting needs the viewer's attention, most urgent first. */
export function actionReasons(m: ReasonInput, viewer: Viewer, now: Date): ActionReason[] {
  const side = viewerSide(m, viewer)
  if (!side) return []
  const manager = side === 'manager'
  const at = t(m.meetingDate)
  const nowMs = now.getTime()
  const upcomingBooked = m.status === 'SCHEDULED' && at >= nowMs - IN_PROGRESS_MINUTES * 60_000
  const recent = at >= nowMs - ACTION_LOOKBACK_DAYS * DAY
  const out: ActionReason[] = []
  if (upcomingBooked && !m.formSubmittedAt && at <= nowMs + FORM_DUE_HOURS * HOUR) out.push('form')
  if (manager && upcomingBooked && m.calendarDeclinedAt) out.push('declined')
  if (m.status === 'SCHEDULED' && m.rescheduleDate && m.rescheduleRequestedById !== viewer.id) out.push('reschedule')
  if (manager && upcomingBooked && m.leaveAlertedAt) out.push('leave')
  if (manager && m.status !== 'CANCELLED' && recent && m.recordingStatus === 'FAILED') out.push('recording')
  if (manager && m.status === 'SCHEDULED' && at < nowMs - IN_PROGRESS_MINUTES * 60_000 && recent) out.push('complete')
  return out
}

/** "in 45 min", "in 3 h", "tomorrow"-style text is the caller's; this covers the same-day distance. */
export function relativeTime(d: Date | string, now: Date): string {
  const diff = t(d) - now.getTime()
  const mins = Math.round(diff / 60_000)
  if (Math.abs(mins) < 1) return 'now'
  if (mins > 0) {
    if (mins < 60) return `in ${mins} min`
    const h = Math.round(mins / 60)
    if (h < 24) return `in ${h} h`
    const days = Math.round(mins / 1440)
    return `in ${days} day${days === 1 ? '' : 's'}`
  }
  const ago = -mins
  if (ago < 60) return `${ago} min ago`
  const h = Math.round(ago / 60)
  if (h < 24) return `${h} h ago`
  const days = Math.round(ago / 1440)
  return `${days} day${days === 1 ? '' : 's'} ago`
}

export function recurrenceLabel(frequency: string | null | undefined): string | null {
  if (frequency === 'WEEKLY') return 'Weekly'
  if (frequency === 'BIWEEKLY') return 'Every 2 weeks'
  if (frequency === 'MONTHLY') return 'Monthly'
  return null
}

export type RecordingState = 'none' | 'uploading' | 'processing' | 'ready' | 'failed'

export function recordingState(status: string | null | undefined): RecordingState {
  switch (status) {
    case 'COMPLETED':
      return 'ready'
    case 'FAILED':
      return 'failed'
    case 'UPLOADING':
      return 'uploading'
    case 'UPLOADED':
    case 'TRANSCRIBING':
    case 'ANALYZING':
      return 'processing'
    default:
      return 'none'
  }
}

export type SentimentLabel = 'positive' | 'neutral' | 'negative'

/** The analysis stores `{ score, label, … }`; anything else is treated as no sentiment. */
export function sentimentLabel(sentiment: unknown): SentimentLabel | null {
  const label = (sentiment as { label?: unknown } | null)?.label
  return label === 'positive' || label === 'neutral' || label === 'negative' ? label : null
}

/** Quality 1–100 from the analysis; 0 / missing means "not analysed". */
export function qualityValue(score: number | null | undefined): number | null {
  return typeof score === 'number' && score > 0 ? Math.min(100, Math.round(score)) : null
}

/** Zoom link opens 15 minutes before the start and stays until the meeting would have ended. */
export function isJoinable(m: { meetingType: string; meetingLink: string | null; meetingDate: Date | string; durationMinutes: number; status: string }, now: Date): boolean {
  if (m.meetingType !== 'ZOOM' || !m.meetingLink || m.status !== 'SCHEDULED') return false
  const start = t(m.meetingDate)
  return now.getTime() >= start - 15 * 60_000 && now.getTime() <= start + m.durationMinutes * 60_000
}

export function keyPointsList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '').slice(0, 6) : []
}

/** One row as the Meetings page client receives it (serializable, already permission-trimmed). */
export interface MeetingRowView {
  id: string
  meetingDate: string
  durationMinutes: number
  status: string
  meetingType: string
  meetingLink: string | null
  formSubmitted: boolean
  employeeId: string
  reporterId: string
  employee: { name: string; image: string | null; title: string | null; department: string | null }
  reporter: { name: string; image: string | null; title: string | null }
  side: 'employee' | 'manager' | null
  recurrence: string | null
  reschedule: { date: string; requestedBy: string; byMe: boolean } | null
  calendarDeclined: boolean
  reasons: ActionReason[]
  /** Null when the viewer may not see recordings (employee + policy off) or there is none */
  recording: {
    state: RecordingState
    durationSec: number | null
    hasAudio: boolean
    quality: number | null
    sentiment: SentimentLabel | null
    summary: string | null
    keyPoints: string[]
  } | null
  canManage: boolean
  canReschedule: boolean
  canFillForm: boolean
}
