import { MeetingType, Prisma, UserRole } from '@prisma/client'
import { prisma } from './prisma'
import {
  ACTION_LOOKBACK_DAYS,
  ACTION_REASONS,
  FORM_DUE_HOURS,
  IN_PROGRESS_MINUTES,
  MEETING_TABS,
  actionReasons,
  type ActionReason,
  type MeetingTab,
} from './meeting-row'

/**
 * Server-side data for the Meetings page: three tabs (Upcoming / Needs action / Past), filters,
 * counts and paging — never every meeting loaded into the page. The "needs action" rules live in
 * lib/meeting-row.ts (`actionReasons`, client-safe); `reasonWhere` below is the same rules as
 * Prisma filters, so counts and paging happen in the database.
 */

export { MEETING_TABS, ACTION_REASONS }
export type { MeetingTab, ActionReason }

export const MEETINGS_PAGE_SIZE = 15
export const RANGE_DAYS = [7, 30] as const

export interface MeetingFilters {
  q?: string
  /** Manager (reporter) — admin only */
  managerId?: string
  /** Employee's department — not for employees */
  departmentId?: string
  type?: MeetingType
  recur?: 'yes' | 'no'
  /** Within N days of now (ahead on Upcoming, back on Past, either way on Needs action) */
  range?: (typeof RANGE_DAYS)[number]
  /** Needs action tab only */
  reason?: ActionReason
}

type Query = Record<string, string | string[] | undefined>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined

/** Tab from the query. The old tabs (all / one-time / recurring) land on Upcoming. */
export function parseTab(value: string | string[] | undefined): MeetingTab {
  const v = one(value)
  return (MEETING_TABS as readonly string[]).includes(v ?? '') ? (v as MeetingTab) : 'upcoming'
}

/** 1-based page number from a query value; anything invalid is page 1. */
export function parsePage(value: string | string[] | undefined): number {
  const n = Number.parseInt(one(value) ?? '', 10)
  return Number.isFinite(n) && n >= 1 ? n : 1
}

/** Filters from the query, dropping what this role may not use. Old `?tab=recurring|one-time` links keep working. */
export function parseFilters(query: Query, role: UserRole): MeetingFilters {
  const f: MeetingFilters = {}
  const q = one(query.q)
  if (q && role !== UserRole.EMPLOYEE) f.q = q.slice(0, 80)
  const manager = one(query.manager)
  if (manager && role === UserRole.SUPER_ADMIN) f.managerId = manager
  const dept = one(query.dept)
  if (dept && role !== UserRole.EMPLOYEE) f.departmentId = dept
  const type = one(query.type)
  if (type === 'ZOOM' || type === 'IN_PERSON') f.type = type
  const legacyTab = one(query.tab)
  const recur = one(query.recur) ?? (legacyTab === 'recurring' ? 'yes' : legacyTab === 'one-time' ? 'no' : undefined)
  if (recur === 'yes' || recur === 'no') f.recur = recur
  const range = Number(one(query.range))
  if ((RANGE_DAYS as readonly number[]).includes(range)) f.range = range as MeetingFilters['range']
  const reason = one(query.reason)
  if ((ACTION_REASONS as readonly string[]).includes(reason ?? '')) f.reason = reason as ActionReason
  return f
}

/** Clamp a requested page into [1, last page] and return its offset. */
export function pageWindow(page: number, total: number, pageSize: number) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const current = Math.min(Math.max(1, page), pages)
  return { page: current, pages, offset: (current - 1) * pageSize }
}

/** Which meetings a user sees on the list: employee → theirs, reporter → either side, admin → all. */
export function meetingScope(user: { id: string; role: UserRole }): Prisma.MeetingWhereInput {
  if (user.role === UserRole.EMPLOYEE) return { employeeId: user.id }
  if (user.role === UserRole.REPORTER) return { OR: [{ employeeId: user.id }, { reporterId: user.id }] }
  return {}
}

const minutesAgo = (now: Date, m: number) => new Date(now.getTime() - m * 60_000)
const daysFrom = (now: Date, d: number) => new Date(now.getTime() + d * 86_400_000)

/** Booked or proposed, not started yet or still running — same as `isUpcoming`. */
export function upcomingWhere(now: Date): Prisma.MeetingWhereInput {
  return { status: { in: ['SCHEDULED', 'PROPOSED'] }, meetingDate: { gte: minutesAgo(now, IN_PROGRESS_MINUTES) } }
}

export function tabBaseWhere(tab: Exclude<MeetingTab, 'action'>, now: Date): Prisma.MeetingWhereInput {
  return tab === 'upcoming' ? upcomingWhere(now) : { NOT: upcomingWhere(now) }
}

/** The filter bar as a where clause. */
export function filterWhere(filters: MeetingFilters, tab: MeetingTab, now: Date): Prisma.MeetingWhereInput {
  const and: Prisma.MeetingWhereInput[] = []
  if (filters.q) {
    const contains = { contains: filters.q, mode: 'insensitive' as const }
    and.push({
      OR: [
        { employee: { name: contains } },
        { reporter: { name: contains } },
        { employee: { title: contains } },
        { employee: { department: { name: contains } } },
      ],
    })
  }
  if (filters.managerId) and.push({ reporterId: filters.managerId })
  if (filters.departmentId) and.push({ employee: { departmentId: filters.departmentId } })
  if (filters.type) and.push({ meetingType: filters.type })
  if (filters.recur) and.push({ recurringScheduleId: filters.recur === 'yes' ? { not: null } : null })
  if (filters.range) {
    const ahead = daysFrom(now, filters.range)
    const back = daysFrom(now, -filters.range)
    and.push({ meetingDate: tab === 'upcoming' ? { lte: ahead } : tab === 'past' ? { gte: back } : { gte: back, lte: ahead } })
  }
  return and.length ? { AND: and } : {}
}

type Actor = { id: string; role: UserRole }

/** Meetings where the actor is the employee / the manager side (admin: everyone else's). Null = none. */
function sideWhere(user: Actor) {
  const employee: Prisma.MeetingWhereInput = { employeeId: user.id }
  const manager: Prisma.MeetingWhereInput | null =
    user.role === UserRole.EMPLOYEE ? null : user.role === UserRole.SUPER_ADMIN ? { NOT: { employeeId: user.id } } : { reporterId: user.id }
  const either: Prisma.MeetingWhereInput = user.role === UserRole.SUPER_ADMIN ? {} : manager ? { OR: [employee, manager] } : employee
  return { manager, either }
}

/** One "needs action" reason as a where clause (mirror of `actionReasons`). Null when it can't apply to this actor. */
export function reasonWhere(reason: ActionReason, user: Actor, now: Date): Prisma.MeetingWhereInput | null {
  const { manager, either } = sideWhere(user)
  const booked: Prisma.MeetingWhereInput = { status: 'SCHEDULED', meetingDate: { gte: minutesAgo(now, IN_PROGRESS_MINUTES) } }
  const recent = daysFrom(now, -ACTION_LOOKBACK_DAYS)
  switch (reason) {
    case 'form':
      return {
        AND: [either, { status: 'SCHEDULED', formSubmittedAt: null, meetingDate: { gte: minutesAgo(now, IN_PROGRESS_MINUTES), lte: new Date(now.getTime() + FORM_DUE_HOURS * 3_600_000) } }],
      }
    case 'declined':
      return manager && { AND: [manager, booked, { calendarDeclinedAt: { not: null } }] }
    case 'reschedule':
      return {
        AND: [
          either,
          { status: 'SCHEDULED', rescheduleDate: { not: null } },
          { OR: [{ rescheduleRequestedById: null }, { rescheduleRequestedById: { not: user.id } }] },
        ],
      }
    case 'leave':
      return manager && { AND: [manager, booked, { leaveAlertedAt: { not: null } }] }
    case 'recording':
      return manager && { AND: [manager, { status: { not: 'CANCELLED' }, meetingDate: { gte: recent }, recording: { is: { status: 'FAILED' } } }] }
    case 'complete':
      return manager && { AND: [manager, { status: 'SCHEDULED', meetingDate: { lt: minutesAgo(now, IN_PROGRESS_MINUTES), gte: recent } }] }
  }
}

/** Any (or one) reason. Matches nothing when no reason applies to the actor. */
export function actionWhere(user: Actor, now: Date, only?: ActionReason): Prisma.MeetingWhereInput {
  const parts = (only ? [only] : ACTION_REASONS).map((r) => reasonWhere(r, user, now)).filter((w): w is Prisma.MeetingWhereInput => !!w)
  return parts.length ? { OR: parts } : { id: { in: [] } }
}

/**
 * Split the window [offset, offset + limit) of the combined list [first…, rest…] into the slice
 * taken from each part.
 */
export function splitWindow(offset: number, limit: number, firstTotal: number) {
  const firstTake = Math.max(0, Math.min(limit, firstTotal - offset))
  return {
    upcoming: { skip: Math.min(offset, firstTotal), take: firstTake },
    rest: { skip: Math.max(0, offset - firstTotal), take: limit - firstTake },
  }
}

/** Only what a list row renders (no form answers, notes, emails or transcript). */
export const meetingListSelect = {
  id: true,
  meetingDate: true,
  durationMinutes: true,
  status: true,
  meetingType: true,
  meetingLink: true,
  formSubmittedAt: true,
  employeeId: true,
  reporterId: true,
  recurringScheduleId: true,
  rescheduleDate: true,
  rescheduleRequestedById: true,
  calendarDeclinedAt: true,
  leaveAlertedAt: true,
  recurringSchedule: { select: { frequency: true } },
  employee: { select: { name: true, image: true, title: true, department: { select: { name: true } } } },
  reporter: { select: { name: true, image: true, title: true } },
  recording: {
    select: { status: true, duration: true, audioKey: true, qualityScore: true, sentiment: true, summary: true, keyPoints: true },
  },
} satisfies Prisma.MeetingSelect

export type MeetingListRow = Prisma.MeetingGetPayload<{ select: typeof meetingListSelect }> & { reasons: ActionReason[] }

export interface MeetingListResult {
  rows: MeetingListRow[]
  /** Rows in the current tab (after filters and, on Needs action, the reason filter). */
  total: number
  page: number
  pageSize: number
  offset: number
  /** Rows in the action tab that are still ahead (the "Before upcoming meetings" group comes first). */
  counts: Record<MeetingTab, number>
  reasonCounts: Record<ActionReason, number>
  /** Anything at all in scope — false shows the first-run empty state. */
  hasAny: boolean
}

export async function listMeetings(opts: {
  user: Actor
  tab: MeetingTab
  page: number
  filters?: MeetingFilters
  now?: Date
  pageSize?: number
}): Promise<MeetingListResult> {
  const now = opts.now ?? new Date()
  const pageSize = opts.pageSize ?? MEETINGS_PAGE_SIZE
  const filters = opts.filters ?? {}
  const scope = meetingScope(opts.user)
  const base: Prisma.MeetingWhereInput = { AND: [scope, filterWhere(filters, opts.tab, now)] }
  const count = (w: Prisma.MeetingWhereInput) => prisma.meeting.count({ where: { AND: [base, w] } })

  const reasonList = [...ACTION_REASONS]
  const [hasAny, upcoming, past, action, ...perReason] = await Promise.all([
    prisma.meeting.count({ where: scope, take: 1 }),
    count(tabBaseWhere('upcoming', now)),
    count(tabBaseWhere('past', now)),
    count(actionWhere(opts.user, now)),
    ...reasonList.map((r) => {
      const w = reasonWhere(r, opts.user, now)
      return w ? count(w) : Promise.resolve(0)
    }),
  ])
  const reasonCounts = Object.fromEntries(reasonList.map((r, i) => [r, perReason[i]])) as Record<ActionReason, number>
  const counts = { upcoming, action, past }

  let rows: Prisma.MeetingGetPayload<{ select: typeof meetingListSelect }>[]
  let total: number
  let page: number
  let offset: number

  if (opts.tab === 'action') {
    const inTab: Prisma.MeetingWhereInput = { AND: [base, actionWhere(opts.user, now, filters.reason)] }
    const ahead: Prisma.MeetingWhereInput = { meetingDate: { gte: minutesAgo(now, IN_PROGRESS_MINUTES) } }
    const [tabTotal, aheadTotal] = await Promise.all([
      filters.reason ? prisma.meeting.count({ where: inTab }) : Promise.resolve(action),
      prisma.meeting.count({ where: { AND: [inTab, ahead] } }),
    ])
    total = tabTotal
    ;({ page, offset } = pageWindow(opts.page, total, pageSize))
    const w = splitWindow(offset, pageSize, aheadTotal)
    const [first, rest] = await Promise.all([
      w.upcoming.take > 0
        ? prisma.meeting.findMany({ where: { AND: [inTab, ahead] }, orderBy: [{ meetingDate: 'asc' }, { id: 'asc' }], skip: w.upcoming.skip, take: w.upcoming.take, select: meetingListSelect })
        : Promise.resolve([]),
      w.rest.take > 0 && total - aheadTotal > w.rest.skip
        ? prisma.meeting.findMany({ where: { AND: [inTab, { NOT: ahead }] }, orderBy: [{ meetingDate: 'desc' }, { id: 'desc' }], skip: w.rest.skip, take: w.rest.take, select: meetingListSelect })
        : Promise.resolve([]),
    ])
    rows = [...first, ...rest]
  } else {
    total = counts[opts.tab]
    ;({ page, offset } = pageWindow(opts.page, total, pageSize))
    rows =
      total > 0
        ? await prisma.meeting.findMany({
            where: { AND: [base, tabBaseWhere(opts.tab, now)] },
            orderBy: opts.tab === 'upcoming' ? [{ meetingDate: 'asc' }, { id: 'asc' }] : [{ meetingDate: 'desc' }, { id: 'desc' }],
            skip: offset,
            take: pageSize,
            select: meetingListSelect,
          })
        : []
  }

  return {
    rows: rows.map((m) => ({
      ...m,
      reasons: actionReasons({ ...m, recordingStatus: m.recording?.status ?? null }, opts.user, now),
    })),
    total,
    page,
    pageSize,
    offset,
    counts,
    reasonCounts,
    hasAny: hasAny > 0,
  }
}

/** Options for the Manager and Department filters, limited to what the viewer can see. */
export async function filterOptions(user: Actor) {
  if (user.role === UserRole.EMPLOYEE) return { managers: [], departments: [] }
  const managers =
    user.role === UserRole.SUPER_ADMIN
      ? await prisma.user.findMany({ where: { meetingsAsReporter: { some: {} } }, select: { id: true, name: true }, orderBy: { name: 'asc' } })
      : []
  const departments = await prisma.department.findMany({
    where:
      user.role === UserRole.SUPER_ADMIN
        ? { users: { some: {} } }
        : { users: { some: { OR: [{ meetingsAsEmployee: { some: { reporterId: user.id } } }, { id: user.id }] } } },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  })
  return { managers, departments }
}
