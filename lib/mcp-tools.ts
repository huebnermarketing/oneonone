import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { endOfDayInTz, formattersFor, resolveTimeZone, startOfDayInTz, toDateKey } from './dates'
import { exportStatus, type ExportStatus } from './meeting-export'
import { keyPointsList, recordingState, sentimentLabel } from './meeting-row'
import { FORM_FIELDS } from './form-fields'
import { isEvaluation, listEvaluationRows, readableTranscript, type Evaluation } from './recording-evaluation'
import type { McpCaller } from './mcp-oauth'

/**
 * Read-only tools the Claude connector exposes (app/api/mcp). Callers are always active SUPER_ADMINs
 * (lib/mcp-oauth.ts), so tools see every meeting, like the admin pages do. Nothing here writes.
 * Dates in and out are in the caller's own time zone.
 */

const DAY = 86_400_000
const STATUSES: ExportStatus[] = ['Done', 'Pending', 'In progress', 'Upcoming', 'Reschedule pending', 'Cancelled']

export class ToolInputError extends Error {}

type Args = Record<string, unknown>

const str = (a: Args, k: string, max = 200): string | undefined => {
  const v = a[k]
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string') throw new ToolInputError(`${k} must be a string`)
  return v.trim().slice(0, max) || undefined
}
const int = (a: Args, k: string, def: number, max: number): number => {
  const v = a[k]
  if (v === undefined || v === null) return def
  const n = Math.floor(Number(v))
  if (!Number.isFinite(n) || n < 1) throw new ToolInputError(`${k} must be a positive number`)
  return Math.min(n, max)
}
const dateKey = (a: Args, k: string): string | undefined => {
  const v = str(a, k, 10)
  if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ToolInputError(`${k} must be YYYY-MM-DD`)
  return v
}

/** from/to day keys (caller zone) → instants; defaults: last `defaultDays` days through today; max 1 year */
export function rangeOf(a: Args, tz: string, now: Date, defaultDays = 30, aheadDays = 0) {
  const to = dateKey(a, 'to') ?? toDateKey(new Date(now.getTime() + aheadDays * DAY), tz)
  const from = dateKey(a, 'from') ?? toDateKey(new Date(now.getTime() - defaultDays * DAY), tz)
  if (from > to) throw new ToolInputError('from must be on or before to')
  const start = startOfDayInTz(from, tz)
  const end = endOfDayInTz(to, tz)
  if (end.getTime() - start.getTime() > 367 * DAY) throw new ToolInputError('Pick a range of one year or less')
  return { from, to, start, end }
}

const contains = (v: string) => ({ contains: v, mode: 'insensitive' as const })

const DATE_ARGS = {
  from: { type: 'string', description: 'Start date YYYY-MM-DD (your time zone)' },
  to: { type: 'string', description: 'End date YYYY-MM-DD (your time zone)' },
}

export interface ToolDef {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  run: (args: Args, ctx: { caller: McpCaller; now: Date }) => Promise<unknown>
}

function evaluationView(e: Evaluation | null) {
  return e ? { overall: e.overall, scores: e.scores, flag: e.flag.level === 'none' ? null : e.flag, headline: e.headline, strengths: e.strengths, coachingTips: e.improvements } : null
}

export const TOOLS: ToolDef[] = [
  {
    name: 'list_meetings',
    title: 'List one-on-one meetings',
    description:
      "One-on-one meetings in a date range with their status: Done (marked complete), Pending (time passed, not marked complete), In progress, Upcoming, Reschedule pending, Cancelled. Filter by status, employee, manager or department (names, partial match). Use it for questions like whose one-on-one is pending. Defaults to the last 30 days plus the next 30.",
    inputSchema: {
      type: 'object',
      properties: {
        ...DATE_ARGS,
        status: { type: 'string', enum: STATUSES },
        employee: { type: 'string', description: 'Employee name (partial)' },
        manager: { type: 'string', description: 'Manager name (partial)' },
        department: { type: 'string', description: 'Department name (partial)' },
        limit: { type: 'integer', minimum: 1, maximum: 300, default: 100 },
      },
      additionalProperties: false,
    },
    async run(a, { caller, now }) {
      const tz = resolveTimeZone(caller.timeZone)
      const r = rangeOf(a, tz, now, 30, 30)
      const status = str(a, 'status') as ExportStatus | undefined
      if (status && !STATUSES.includes(status)) throw new ToolInputError(`status must be one of ${STATUSES.join(', ')}`)
      const employee = str(a, 'employee')
      const manager = str(a, 'manager')
      const department = str(a, 'department')
      const limit = int(a, 'limit', 100, 300)
      const and: Prisma.MeetingWhereInput[] = [{ meetingDate: { gte: r.start, lte: r.end } }]
      if (employee) and.push({ employee: { name: contains(employee) } })
      if (manager) and.push({ reporter: { name: contains(manager) } })
      if (department) and.push({ employee: { department: { name: contains(department) } } })
      // status is computed from several columns: narrow in SQL where it's simple, then filter exactly
      if (status === 'Done') and.push({ status: 'COMPLETED' })
      else if (status === 'Cancelled') and.push({ status: 'CANCELLED' })
      else if (status) and.push({ status: { in: ['SCHEDULED', 'PROPOSED'] } })
      const rows = await prisma.meeting.findMany({
        where: { AND: and },
        select: {
          id: true,
          meetingDate: true,
          durationMinutes: true,
          status: true,
          rescheduleDate: true,
          formSubmittedAt: true,
          recurringScheduleId: true,
          meetingType: true,
          employee: { select: { name: true, title: true, department: { select: { name: true } } } },
          reporter: { select: { name: true } },
          recording: { select: { status: true } },
        },
        orderBy: { meetingDate: 'asc' },
        take: 2000,
      })
      const f = formattersFor(tz)
      const all = rows.map((m) => ({ m, s: exportStatus(m, now) })).filter((x) => !status || x.s === status)
      return {
        range: { from: r.from, to: r.to, timeZone: tz },
        total: all.length,
        shown: Math.min(all.length, limit),
        meetings: all.slice(0, limit).map(({ m, s }) => ({
          id: m.id,
          when: f.dateTime(m.meetingDate, 'short'),
          employee: m.employee.name,
          jobTitle: m.employee.title,
          department: m.employee.department?.name ?? null,
          manager: m.reporter.name,
          status: s,
          formSubmitted: !!m.formSubmittedAt,
          recording: recordingState(m.recording?.status),
          recurring: !!m.recurringScheduleId,
          format: m.meetingType === 'ZOOM' ? 'Zoom' : 'In person',
          minutes: m.durationMinutes,
        })),
      }
    },
  },
  {
    name: 'get_meeting',
    title: 'Get one meeting',
    description:
      "Everything about one meeting: people, time, status, the employee's check-in form answers, the manager's notes, the AI summary, key points, sentiment, quality score, the rubric evaluation (if run) and the tasks agreed. Use list_meetings or search_transcripts to find the id.",
    inputSchema: { type: 'object', properties: { meeting_id: { type: 'string' } }, required: ['meeting_id'], additionalProperties: false },
    async run(a, { caller, now }) {
      const id = str(a, 'meeting_id', 64)
      if (!id) throw new ToolInputError('meeting_id is required')
      const m = await prisma.meeting.findUnique({
        where: { id },
        select: {
          id: true,
          meetingDate: true,
          durationMinutes: true,
          status: true,
          rescheduleDate: true,
          meetingType: true,
          formSubmittedAt: true,
          notes: true,
          recurringSchedule: { select: { frequency: true } },
          employee: { select: { name: true, title: true, department: { select: { name: true } } } },
          reporter: { select: { name: true, title: true } },
          ...Object.fromEntries(FORM_FIELDS.map((f) => [f.key, true])),
          recording: { select: { status: true, summary: true, keyPoints: true, sentiment: true, qualityScore: true, evaluation: true, duration: true, transcript: true } },
          todos: { select: { title: true, status: true, priority: true, dueDate: true, assignedTo: { select: { name: true } } } },
        },
      })
      if (!m) throw new ToolInputError('No meeting with that id')
      const tz = resolveTimeZone(caller.timeZone)
      const f = formattersFor(tz)
      const row = m as unknown as Record<string, string | null>
      const rec = m.recording
      return {
        id: m.id,
        when: f.dateTime(m.meetingDate, 'long'),
        minutes: m.durationMinutes,
        status: exportStatus(m, now),
        format: m.meetingType === 'ZOOM' ? 'Zoom' : 'In person',
        recurring: m.recurringSchedule?.frequency ?? null,
        employee: { name: m.employee.name, jobTitle: m.employee.title, department: m.employee.department?.name ?? null },
        manager: { name: m.reporter.name, jobTitle: m.reporter.title },
        checkInForm: m.formSubmittedAt
          ? Object.fromEntries(FORM_FIELDS.map((fld) => [fld.title, row[fld.key] ?? null]))
          : 'Not submitted',
        managerNotes: m.notes || null,
        recording: rec
          ? {
              state: recordingState(rec.status),
              minutes: rec.duration ? Math.round(rec.duration / 60) : null,
              summary: rec.summary,
              keyPoints: keyPointsList(rec.keyPoints),
              sentiment: sentimentLabel(rec.sentiment),
              qualityScore: rec.qualityScore,
              evaluation: evaluationView(isEvaluation(rec.evaluation) ? (rec.evaluation as unknown as Evaluation) : null),
              transcriptAvailable: !!rec.transcript,
            }
          : null,
        tasks: m.todos.map((t) => ({ title: t.title, status: t.status, priority: t.priority, owner: t.assignedTo.name, due: t.dueDate ? f.dateOnly(t.dueDate.toISOString().slice(0, 10), 'short') : null })),
      }
    },
  },
  {
    name: 'get_transcript',
    title: 'Get a meeting transcript',
    description: 'The full transcript of one recorded meeting, with the speaker named on each turn when known.',
    inputSchema: { type: 'object', properties: { meeting_id: { type: 'string' } }, required: ['meeting_id'], additionalProperties: false },
    async run(a, { caller }) {
      const id = str(a, 'meeting_id', 64)
      if (!id) throw new ToolInputError('meeting_id is required')
      const m = await prisma.meeting.findUnique({
        where: { id },
        select: {
          meetingDate: true,
          employee: { select: { name: true } },
          reporter: { select: { name: true } },
          recording: { select: { transcript: true, speakerTurns: true, language: true } },
        },
      })
      if (!m) throw new ToolInputError('No meeting with that id')
      if (!m.recording?.transcript) return { transcript: null, note: 'This meeting has no transcript.' }
      const f = formattersFor(resolveTimeZone(caller.timeZone))
      const manager = m.reporter.name || 'Manager'
      const employee = m.employee.name || 'Employee'
      return {
        meeting: `${employee} with ${manager}, ${f.dateTime(m.meetingDate, 'short')}`,
        language: m.recording.language,
        transcript: readableTranscript(m.recording.transcript, m.recording.speakerTurns, manager, employee),
      }
    },
  },
  {
    name: 'search_transcripts',
    title: 'Search transcripts',
    description: 'Find recorded meetings whose transcript mentions a word or phrase (case-insensitive) and return matching snippets. Defaults to the last 90 days.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Word or phrase' }, ...DATE_ARGS, limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
      required: ['query'],
      additionalProperties: false,
    },
    async run(a, { caller, now }) {
      const query = str(a, 'query', 100)
      if (!query || query.length < 2) throw new ToolInputError('query must be at least 2 characters')
      const tz = resolveTimeZone(caller.timeZone)
      const r = rangeOf(a, tz, now, 90)
      const limit = int(a, 'limit', 20, 50)
      const rows = await prisma.meeting.findMany({
        where: { meetingDate: { gte: r.start, lte: r.end }, recording: { transcript: contains(query) } },
        select: { id: true, meetingDate: true, employee: { select: { name: true } }, reporter: { select: { name: true } }, recording: { select: { transcript: true } } },
        orderBy: { meetingDate: 'desc' },
        take: limit,
      })
      const f = formattersFor(tz)
      return {
        range: { from: r.from, to: r.to },
        matches: rows.map((m) => ({
          id: m.id,
          meeting: `${m.employee.name} with ${m.reporter.name}, ${f.dateTime(m.meetingDate, 'short')}`,
          snippets: snippets(m.recording?.transcript ?? '', query),
        })),
      }
    },
  },
  {
    name: 'list_evaluations',
    title: 'List meeting evaluations',
    description:
      'Rubric evaluations of recorded meetings (scores 1-5 for goals & progress, feedback quality, action items, employee engagement, manager listening; overall; flags urgent/watch with reason; coaching tips). Evaluations are run from Insights → Evaluation in the app; meetings not evaluated yet are counted. Defaults to the last 30 days.',
    inputSchema: {
      type: 'object',
      properties: { ...DATE_ARGS, department: { type: 'string', description: 'Department name (partial)' }, flagged_only: { type: 'boolean', default: false } },
      additionalProperties: false,
    },
    async run(a, { caller, now }) {
      const tz = resolveTimeZone(caller.timeZone)
      const r = rangeOf(a, tz, now, 30)
      const department = str(a, 'department')
      const dept = department ? await prisma.department.findFirst({ where: { name: contains(department) }, select: { id: true, name: true } }) : null
      if (department && !dept) throw new ToolInputError(`No department matching "${department}"`)
      const rows = await listEvaluationRows({ from: r.start, to: r.end, ...(dept && { departmentId: dept.id }) })
      const scored = rows.filter((x) => x.evaluation)
      const flaggedOnly = a.flagged_only === true
      const f = formattersFor(tz)
      const list = (flaggedOnly ? scored.filter((x) => x.evaluation!.flag.level !== 'none') : rows).map((x) => ({
        meetingId: x.meetingId,
        when: f.date(x.date, 'short'),
        employee: x.employee,
        manager: x.manager,
        department: x.department || null,
        inAppQualityScore: x.quality,
        evaluation: evaluationView(x.evaluation),
      }))
      return {
        range: { from: r.from, to: r.to },
        department: dept?.name ?? 'All',
        recordings: rows.length,
        evaluated: scored.length,
        notEvaluatedYet: rows.length - scored.length,
        averageOverall: scored.length ? Math.round((scored.reduce((n, x) => n + x.evaluation!.overall, 0) / scored.length) * 10) / 10 : null,
        meetings: list,
      }
    },
  },
  {
    name: 'list_people',
    title: 'List people',
    description: 'Active people in the app with job title, department, manager and role. Filter by name or department (partial match).',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, department: { type: 'string' } },
      additionalProperties: false,
    },
    async run(a) {
      const name = str(a, 'name')
      const department = str(a, 'department')
      const users = await prisma.user.findMany({
        where: { isActive: true, ...(name && { name: contains(name) }), ...(department && { department: { name: contains(department) } }) },
        select: { name: true, title: true, role: true, department: { select: { name: true } }, reportsTo: { select: { name: true } } },
        orderBy: { name: 'asc' },
        take: 500,
      })
      return {
        count: users.length,
        people: users.map((u) => ({ name: u.name, jobTitle: u.title, department: u.department?.name ?? null, manager: u.reportsTo?.name ?? null, role: u.role })),
      }
    },
  },
  {
    name: 'list_departments',
    title: 'List departments',
    description: 'Departments with how many active people are in each.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run() {
      const depts = await prisma.department.findMany({
        select: { name: true, _count: { select: { users: { where: { isActive: true } } } } },
        orderBy: { name: 'asc' },
      })
      return { departments: depts.map((d) => ({ name: d.name, activePeople: d._count.users })) }
    },
  },
]

/** Up to `max` snippets of ±`radius` characters around each match. */
export function snippets(text: string, query: string, max = 3, radius = 160): string[] {
  const out: string[] = []
  const lower = text.toLowerCase()
  const q = query.toLowerCase()
  let from = 0
  while (out.length < max) {
    const i = lower.indexOf(q, from)
    if (i < 0) break
    const start = Math.max(0, i - radius)
    const end = Math.min(text.length, i + q.length + radius)
    out.push(`${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < text.length ? '…' : ''}`)
    from = end
  }
  return out
}
