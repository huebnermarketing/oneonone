'use client'

import { useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Calendar, Plus, Search, X } from 'lucide-react'
import { UserRole } from '@prisma/client'
import { Select } from '@/components/ui/select'
import { Pagination } from '@/components/ui/pagination'
import { cn } from '@/lib/utils'
import { REASON_META, ACTION_REASONS, type ActionReason, type MeetingRowView, type MeetingTab } from '@/lib/meeting-row'
import type { MeetingFilters } from '@/lib/meeting-list'
import type { MeetingAbsenceInfo } from '@/lib/absence-format'
import { MeetingRows } from './meeting-rows'
import { ExportMeetingsButton } from './export-meetings'

interface Option {
  id: string
  name: string
}

export interface MeetingsClientProps {
  /** The current page only — tabs, filters, counts and paging are done on the server (lib/meeting-list.ts) */
  rows: MeetingRowView[]
  absences: Record<string, MeetingAbsenceInfo>
  tab: MeetingTab
  filters: MeetingFilters
  counts: Record<MeetingTab, number>
  reasonCounts: Record<ActionReason, number>
  total: number
  offset: number
  pageSize: number
  hasAny: boolean
  managers: Option[]
  departments: Option[]
  currentUserId: string
  userRole: UserRole
  workingDays: number[]
  requireFormBeforeComplete: boolean
}

const TABS: { key: MeetingTab; label: string }[] = [
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'action', label: 'Needs action' },
  { key: 'past', label: 'Past' },
]

const DOT: Record<'red' | 'amber' | 'purple', string> = { red: 'bg-red-500', amber: 'bg-amber-500', purple: 'bg-purple-500' }

type NavState = { tab: MeetingTab; page: number } & MeetingFilters

const filterSelect =
  'h-9 rounded-lg border-0 bg-off-white dark:bg-dark-gray py-0 pl-3 pr-8 text-[13px] focus:ring-2 focus:ring-orange/40'

export function MeetingsClient(props: MeetingsClientProps) {
  const { rows, tab, filters, counts, reasonCounts, total, offset, pageSize, hasAny, userRole } = props
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [search, setSearch] = useState(filters.q ?? '')
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const isEmployee = userRole === UserRole.EMPLOYEE
  const isAdmin = userRole === UserRole.SUPER_ADMIN
  const canSchedule = !isEmployee

  const current: NavState = { tab, page: Math.floor(offset / pageSize) + 1, ...filters }

  const navigate = (patch: Partial<NavState>) => {
    const next: NavState = { ...current, page: 1, ...patch }
    const q = new URLSearchParams()
    if (next.tab !== 'upcoming') q.set('tab', next.tab)
    if (next.page > 1) q.set('page', String(next.page))
    if (next.q) q.set('q', next.q)
    if (next.managerId) q.set('manager', next.managerId)
    if (next.departmentId) q.set('dept', next.departmentId)
    if (next.type) q.set('type', next.type)
    if (next.recur) q.set('recur', next.recur)
    if (next.range) q.set('range', String(next.range))
    if (next.tab === 'action' && next.reason) q.set('reason', next.reason)
    const qs = q.toString()
    startTransition(() => router.push(qs ? `/meetings?${qs}` : '/meetings', { scroll: false }))
  }

  const onSearch = (value: string) => {
    setSearch(value)
    if (searchTimer.current) clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(() => navigate({ q: value.trim() || undefined }), 350)
  }

  const anyFilter = !!(filters.q || filters.managerId || filters.departmentId || filters.type || filters.recur || filters.range)
  const clearFilters = () => {
    setSearch('')
    navigate({ q: undefined, managerId: undefined, departmentId: undefined, type: undefined, recur: undefined, range: undefined, reason: undefined })
  }

  const attention = ACTION_REASONS.filter((r) => reasonCounts[r] > 0).map((r) => {
    const n = reasonCounts[r]
    const [one, many] = REASON_META[r].chip
    const label = r === 'form' && isEmployee ? (n === 1 ? 'form to fill' : 'forms to fill') : n === 1 ? one : many
    return { reason: r, n, label, active: tab === 'action' && filters.reason === r }
  })

  if (!hasAny) {
    return (
      <div className="space-y-6">
        <Header canSchedule={canSchedule} subtitle={subtitleFor(userRole)} filters={filters} />
        <div className="rounded-2xl bg-white dark:bg-charcoal border border-off-white dark:border-medium-gray/20 p-8 text-center">
          <Calendar className="w-12 h-12 text-light-gray mx-auto mb-3" aria-hidden="true" />
          <h2 className="text-lg font-semibold text-dark-gray dark:text-white mb-1">No meetings yet</h2>
          <p className="text-sm text-medium-gray max-w-md mx-auto mb-4">
            {canSchedule
              ? 'Get started by scheduling your first one-on-one meeting or a recurring schedule.'
              : 'Your manager will schedule one-on-one meetings with you.'}
          </p>
          {canSchedule && (
            <Link
              href="/meetings/new"
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-orange text-white rounded-xl font-medium hover:bg-orange-hover transition-colors text-sm"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              Schedule meeting
            </Link>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="space-y-4">
        <Header canSchedule={canSchedule} subtitle={subtitleFor(userRole)} filters={filters} />
        {attention.length > 0 && (
          <div role="group" aria-label="Needs attention" className="flex flex-wrap items-center gap-2">
            {attention.map((a) => (
              <button
                key={a.reason}
                type="button"
                aria-pressed={a.active}
                onClick={() => navigate({ tab: 'action', reason: a.active ? undefined : a.reason })}
                className={cn(
                  'inline-flex items-center gap-2 h-8 px-3 rounded-full bg-white dark:bg-charcoal text-[13px] text-dark-gray dark:text-white transition-colors focus-visible:ring-2 focus-visible:ring-orange/50 focus-visible:outline-none',
                  a.active
                    ? 'border-[1.5px] border-dark-gray dark:border-white'
                    : 'border border-light-gray/50 dark:border-medium-gray/30 hover:border-light-gray'
                )}
              >
                <span aria-hidden="true" className={cn('w-[7px] h-[7px] rounded-full', DOT[REASON_META[a.reason].tone])} />
                <span className="font-bold tabular-nums">{a.n}</span>
                {a.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <section
        aria-busy={isPending}
        className={cn(
          'rounded-2xl bg-white dark:bg-charcoal border border-off-white dark:border-medium-gray/20 overflow-hidden transition-opacity',
          isPending && 'opacity-60'
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 px-4 sm:px-5 border-b border-off-white dark:border-medium-gray/20">
          <div role="tablist" aria-label="Meetings" className="-mb-px flex gap-5 sm:gap-7 overflow-x-auto overflow-y-hidden scrollbar-none">
            {TABS.map((t) => {
              const selected = t.key === tab
              const n = counts[t.key]
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => !selected && navigate({ tab: t.key, reason: undefined })}
                  className={cn(
                    'inline-flex items-center gap-2 h-14 border-b-2 text-sm whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:text-dark-gray',
                    selected
                      ? 'border-orange font-semibold text-dark-gray dark:text-white'
                      : 'border-transparent font-medium text-medium-gray hover:text-dark-gray dark:hover:text-white'
                  )}
                >
                  {t.label}
                  <span
                    className={cn(
                      'inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full text-xs font-semibold tabular-nums',
                      t.key === 'action' && n > 0
                        ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                        : selected
                          ? 'bg-dark-gray text-white dark:bg-white dark:text-dark-gray'
                          : 'bg-off-white text-dark-gray/70 dark:bg-dark-gray dark:text-white/70'
                    )}
                  >
                    {n}
                  </span>
                </button>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 py-2.5">
            {!isEmployee && (
              <label className="relative w-full sm:w-56">
                <span className="sr-only">Search person</span>
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-medium-gray" aria-hidden="true" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => onSearch(e.target.value)}
                  placeholder="Search person"
                  className="w-full h-9 pl-8 pr-3 rounded-lg bg-off-white dark:bg-dark-gray text-[13px] text-dark-gray dark:text-white placeholder:text-medium-gray border-0 focus:outline-none focus:ring-2 focus:ring-orange/40"
                />
              </label>
            )}
            {isAdmin && props.managers.length > 0 && (
              <Select aria-label="Manager" value={filters.managerId ?? ''} onChange={(e) => navigate({ managerId: e.target.value || undefined })} className={filterSelect}>
                <option value="">All managers</option>
                {props.managers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </Select>
            )}
            {!isEmployee && props.departments.length > 0 && (
              <Select aria-label="Department" value={filters.departmentId ?? ''} onChange={(e) => navigate({ departmentId: e.target.value || undefined })} className={filterSelect}>
                <option value="">All departments</option>
                {props.departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </Select>
            )}
            <Select
              aria-label="Meeting type"
              value={filters.type ?? ''}
              onChange={(e) => navigate({ type: (e.target.value || undefined) as MeetingFilters['type'] })}
              className={filterSelect}
            >
              <option value="">Any type</option>
              <option value="IN_PERSON">In person</option>
              <option value="ZOOM">Zoom</option>
            </Select>
            <Select
              aria-label="Recurrence"
              value={filters.recur ?? ''}
              onChange={(e) => navigate({ recur: (e.target.value || undefined) as MeetingFilters['recur'] })}
              className={filterSelect}
            >
              <option value="">Recurring + one-off</option>
              <option value="yes">Recurring only</option>
              <option value="no">One-off only</option>
            </Select>
            <Select
              aria-label="Date range"
              value={filters.range ? String(filters.range) : ''}
              onChange={(e) => navigate({ range: e.target.value ? (Number(e.target.value) as MeetingFilters['range']) : undefined })}
              className={filterSelect}
            >
              <option value="">Any date</option>
              <option value="7">Within 7 days</option>
              <option value="30">Within 30 days</option>
            </Select>
            {anyFilter && (
              <button
                type="button"
                onClick={clearFilters}
                className="h-9 px-2.5 rounded-lg text-[13px] font-semibold text-orange-700 dark:text-orange hover:bg-off-white dark:hover:bg-dark-gray"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {tab === 'action' && filters.reason && (
          <div className="flex items-center gap-2 px-4 sm:px-5 py-2.5 bg-off-white/60 dark:bg-dark-gray/40 border-b border-off-white dark:border-medium-gray/20 text-[13px] text-medium-gray">
            Showing only
            <span className="inline-flex items-center gap-1 h-7 pl-2.5 pr-1 rounded-full bg-dark-gray dark:bg-white text-white dark:text-dark-gray font-medium">
              {REASON_META[filters.reason].issue}
              <button
                type="button"
                onClick={() => navigate({ reason: undefined })}
                aria-label="Show all issues"
                className="w-[22px] h-[22px] rounded-full bg-white/15 dark:bg-dark-gray/15 flex items-center justify-center"
              >
                <X className="w-3 h-3" aria-hidden="true" />
              </button>
            </span>
          </div>
        )}

        {rows.length > 0 ? (
          <MeetingRows
            rows={rows}
            tab={tab}
            absences={props.absences}
            currentUserId={props.currentUserId}
            isEmployee={isEmployee}
            showManager={!isEmployee}
            workingDays={props.workingDays}
            requireFormBeforeComplete={props.requireFormBeforeComplete}
          />
        ) : (
          <div className="px-5 py-14 text-center">
            <p className="text-[15px] font-semibold text-dark-gray dark:text-white">
              {anyFilter || filters.reason ? 'No meetings match these filters' : EMPTY_TAB[tab]}
            </p>
            {anyFilter && (
              <button
                type="button"
                onClick={clearFilters}
                className="mt-3 h-10 px-4 rounded-xl border border-off-white dark:border-medium-gray/30 text-sm font-semibold text-dark-gray dark:text-white hover:bg-off-white dark:hover:bg-dark-gray"
              >
                Clear filters
              </button>
            )}
          </div>
        )}

        <Pagination
          offset={offset}
          limit={pageSize}
          total={total}
          onChange={(next) => navigate({ ...filters, page: Math.floor(next / pageSize) + 1 })}
          noun="meetings"
          className="px-4 sm:px-5 py-3 border-t border-off-white dark:border-medium-gray/20"
        />
      </section>
    </div>
  )
}

const EMPTY_TAB: Record<MeetingTab, string> = {
  upcoming: 'No upcoming meetings',
  action: 'Nothing needs your attention',
  past: 'No past meetings yet',
}

function subtitleFor(role: UserRole) {
  if (role === UserRole.SUPER_ADMIN) return 'Every one-on-one across the company'
  if (role === UserRole.REPORTER) return 'One-on-ones with your team'
  return 'Your one-on-ones with your manager'
}

function Header({ canSchedule, subtitle, filters }: { canSchedule: boolean; subtitle: string; filters: MeetingFilters }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0 flex-[1_1_240px]">
        <h1 className="text-2xl sm:text-3xl font-bold text-dark-gray dark:text-white">Meetings</h1>
        <p className="mt-1 text-sm sm:text-base text-medium-gray">{subtitle}</p>
      </div>
      {canSchedule && (
        <div className="flex flex-wrap gap-2.5 flex-none">
          <Link
            href="/meetings/recurring"
            className="inline-flex items-center h-11 px-4 sm:px-5 rounded-xl border border-light-gray/60 dark:border-medium-gray/40 bg-white dark:bg-charcoal text-sm font-semibold text-dark-gray dark:text-white hover:bg-off-white dark:hover:bg-dark-gray transition-colors focus-visible:ring-2 focus-visible:ring-orange/50 focus-visible:outline-none"
          >
            Recurring schedules
          </Link>
          <ExportMeetingsButton filters={filters} />
          <Link
            href="/meetings/new"
            className="inline-flex items-center gap-2 h-11 px-4 sm:px-5 rounded-xl bg-orange text-white text-sm font-semibold hover:bg-orange-hover transition-colors focus-visible:ring-2 focus-visible:ring-orange/50 focus-visible:ring-offset-2 focus-visible:outline-none"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            Schedule meeting
          </Link>
        </div>
      )}
    </div>
  )
}
