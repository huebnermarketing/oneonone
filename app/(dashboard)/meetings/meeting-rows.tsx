'use client'

import { Fragment, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Bell,
  CalendarCheck,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  MapPin,
  Pencil,
  Play,
  Repeat,
  RotateCw,
  Video,
  type LucideIcon,
} from 'lucide-react'
import { Avatar } from '@/components/ui/avatar'
import { AudioPlayer } from '@/components/ui/audio-player'
import { useToast } from '@/components/ui/toast'
import { useFormat } from '@/components/providers/timezone-provider'
import { cn } from '@/lib/utils'
import { formatDuration } from '@/lib/meeting-duration'
import { absenceChips, type MeetingAbsenceInfo } from '@/lib/absence-format'
import { FORM_DUE_HOURS, REASON_META, isJoinable, isUpcoming, relativeTime, type MeetingRowView, type MeetingTab } from '@/lib/meeting-row'
import { RescheduleDialog } from './[id]/reschedule'
import { FORM_REQUIRED_MESSAGE } from './[id]/messages'

/** Column layouts per tab: fluid columns with a minimum, so they share the screen width and never overlap. */
const GRID: Record<MeetingTab, string> = {
  upcoming:
    'grid-cols-[minmax(108px,0.8fr)_minmax(180px,2fr)_minmax(88px,0.8fr)_minmax(100px,0.9fr)_minmax(124px,1.6fr)_minmax(88px,0.8fr)_104px]',
  action: 'grid-cols-[minmax(104px,0.9fr)_minmax(180px,1.6fr)_minmax(200px,2.2fr)_minmax(88px,0.8fr)_104px]',
  past: 'grid-cols-[minmax(84px,0.8fr)_minmax(160px,2fr)_minmax(76px,0.7fr)_minmax(84px,0.8fr)_minmax(96px,0.9fr)_minmax(96px,0.9fr)_minmax(80px,0.8fr)_104px]',
}

const HEADERS: Record<MeetingTab, string[]> = {
  upcoming: ['Time', 'WHO', 'Type', 'Check-in form', 'Details', 'Status', 'Actions'],
  action: ['Meeting', 'WHO', 'Issue', 'Status', 'Actions'],
  past: ['Date', 'WHO', 'Type', 'Recording', 'Quality', 'Sentiment', 'Status', 'Actions'],
}

type Tone = 'green' | 'red' | 'amber' | 'blue' | 'purple' | 'gray' | 'faint'
const TEXT: Record<Tone, string> = {
  green: 'text-green-700 dark:text-green-400',
  red: 'text-red-700 dark:text-red-400',
  amber: 'text-amber-700 dark:text-amber-400',
  blue: 'text-blue-700 dark:text-blue-400',
  purple: 'text-purple-700 dark:text-purple-400',
  gray: 'text-medium-gray',
  faint: 'text-light-gray',
}
const DOT: Record<Tone, string> = {
  green: 'bg-green-500',
  red: 'bg-red-500',
  amber: 'bg-amber-500',
  blue: 'bg-blue-500',
  purple: 'bg-purple-500',
  gray: 'bg-light-gray',
  faint: 'bg-light-gray/60',
}

interface RowsProps {
  rows: MeetingRowView[]
  tab: MeetingTab
  absences: Record<string, MeetingAbsenceInfo>
  currentUserId: string
  isEmployee: boolean
  showManager: boolean
  workingDays: number[]
  requireFormBeforeComplete: boolean
}

interface Action {
  key: string
  label: string
  icon: LucideIcon
  href?: string
  external?: boolean
  onClick?: () => void
  busy?: boolean
  pressed?: boolean
}

export function MeetingRows({ rows, tab, absences, currentUserId, isEmployee, showManager, workingDays, requireFormBeforeComplete }: RowsProps) {
  const router = useRouter()
  const f = useFormat()
  const { toastError, toastSuccess } = useToast()
  const [now] = useState(() => new Date())
  const [expanded, setExpanded] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [rescheduling, setRescheduling] = useState<MeetingRowView | null>(null)

  const call = async (key: string, url: string, init: RequestInit, done: string) => {
    setBusy(key)
    try {
      const res = await fetch(url, init)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(typeof body?.error === 'string' ? body.error : 'Something went wrong')
      toastSuccess(done)
      router.refresh()
    } catch (e) {
      toastError(e instanceof Error ? e.message : 'Something went wrong')
    } finally {
      setBusy(null)
    }
  }

  const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

  const actionsFor = (m: MeetingRowView): { primary: Action | null; rest: Action[] } => {
    const list: Action[] = []
    const reasons = new Set(m.reasons)
    if (tab === 'past') {
      const rec = m.recording
      const hasPanel = !!rec && (rec.hasAudio && rec.state === 'ready' ? true : !!rec.summary || rec.keyPoints.length > 0)
      if (hasPanel) {
        const open = expanded === m.id
        const playable = rec!.hasAudio && rec!.state === 'ready'
        list.push({
          key: 'expand',
          label: open ? 'Hide summary' : playable ? 'Play recording and show summary' : 'Show summary',
          icon: open ? ChevronUp : playable ? Play : ChevronDown,
          pressed: open,
          onClick: () => setExpanded(open ? null : m.id),
        })
      }
      if (reasons.has('complete') && m.canManage) list.unshift(completeAction(m))
      return { primary: null, rest: list }
    }

    let primary: Action | null = null
    if (m.canFillForm) primary = { key: 'form', label: 'Fill check-in form', icon: Pencil, href: `/meetings/${m.id}/form` }
    if (isJoinable(m, now)) {
      const join: Action = { key: 'join', label: 'Join Zoom', icon: Video, href: m.meetingLink!, external: true }
      if (primary) list.push(join)
      else primary = join
    }
    if (!primary && m.reschedule && !m.reschedule.byMe) primary = { key: 'review', label: 'Review reschedule request', icon: CalendarCheck, href: `/meetings/${m.id}` }
    if (!primary && reasons.has('complete') && m.canManage) primary = completeAction(m)
    if (!primary && reasons.has('recording') && m.canManage && m.recording?.hasAudio) {
      primary = {
        key: 'retry',
        label: 'Retry processing',
        icon: RotateCw,
        busy: busy === `retry:${m.id}`,
        onClick: () => call(`retry:${m.id}`, `/api/meetings/${m.id}/recording/reprocess`, json('POST', {}), 'Processing started'),
      }
    }
    if (reasons.has('form') && m.side === 'manager' && m.canManage) {
      list.push({
        key: 'remind',
        label: 'Send form reminder',
        icon: Bell,
        busy: busy === `remind:${m.id}`,
        onClick: () => call(`remind:${m.id}`, `/api/meetings/${m.id}/form/remind`, { method: 'POST' }, 'Reminder sent'),
      })
    }
    if (m.canReschedule) list.push({ key: 'reschedule', label: 'Reschedule', icon: CalendarClock, onClick: () => setRescheduling(m) })
    return { primary, rest: list }
  }

  const completeAction = (m: MeetingRowView): Action => ({
    key: 'complete',
    label: 'Mark complete',
    icon: CheckCircle2,
    busy: busy === `complete:${m.id}`,
    onClick: () =>
      requireFormBeforeComplete && !m.formSubmitted
        ? toastError(FORM_REQUIRED_MESSAGE)
        : call(`complete:${m.id}`, `/api/meetings/${m.id}`, json('PATCH', { status: 'COMPLETED' }), 'Meeting marked complete'),
  })

  // ── groups ──
  const groups: { key: string; label: string; rows: MeetingRowView[] }[] = []
  for (const m of rows) {
    let key: string
    let label: string
    if (tab === 'upcoming') {
      key = f.dateKey(m.meetingDate)
      const rel = f.relativeDay(m.meetingDate, now)
      const day = f.dayHeading(m.meetingDate, 'short')
      label = rel === 'today' ? `Today · ${day}` : rel === 'tomorrow' ? `Tomorrow · ${day}` : day
    } else if (tab === 'action') {
      key = isUpcoming(m, now) ? 'ahead' : 'after'
      label = key === 'ahead' ? 'Before upcoming meetings' : 'After past meetings'
    } else {
      label = f.monthYear(m.meetingDate)
      key = label
    }
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.rows.push(m)
    else groups.push({ key, label, rows: [m] })
  }

  // ── cells ──
  const when = (m: MeetingRowView) => {
    const time = f.time(m.meetingDate)
    const len = formatDuration(m.durationMinutes)
    return tab === 'upcoming'
      ? { top: time, bottom: `${len} · ${relativeTime(m.meetingDate, now)}` }
      : { top: f.dayHeading(m.meetingDate, 'short'), bottom: `${time} · ${len}` }
  }

  const status = (m: MeetingRowView): { label: string; tone: Tone } => {
    if (m.status === 'COMPLETED') return { label: 'Completed', tone: 'green' }
    if (m.status === 'CANCELLED') return { label: 'Cancelled', tone: 'red' }
    if (m.status === 'PROPOSED') return { label: 'Proposed', tone: 'amber' }
    return isUpcoming(m, now) ? { label: 'Scheduled', tone: 'blue' } : { label: 'Pending', tone: 'amber' }
  }

  const form = (m: MeetingRowView): { label: string; tone: Tone } => {
    if (m.formSubmitted) return { label: 'Submitted', tone: 'green' }
    if (m.status !== 'SCHEDULED') return { label: '—', tone: 'faint' }
    const due = new Date(m.meetingDate).getTime() <= now.getTime() + FORM_DUE_HOURS * 3_600_000
    return due ? { label: 'Not submitted', tone: 'red' } : { label: 'Not due yet', tone: 'faint' }
  }

  const details = (m: MeetingRowView): { label: string; tone: Tone }[] => {
    const out: { label: string; tone: Tone }[] = []
    if (m.reschedule) out.push({ label: `Reschedule requested → ${f.meetingShort(m.reschedule.date)}`, tone: 'amber' })
    if (m.calendarDeclined) out.push({ label: 'Declined in calendar', tone: 'red' })
    for (const c of absenceChips(absences[m.id], m, currentUserId)) {
      out.push({ label: c.label, tone: c.kind === 'holiday' ? 'purple' : c.kind === 'pending' ? 'amber' : 'red' })
    }
    return out
  }

  const issues = (m: MeetingRowView) =>
    m.reasons.map((r) => {
      let detail = ''
      if (r === 'form') detail = m.side === 'employee' ? 'Fill it in before the meeting' : `Meeting ${relativeTime(m.meetingDate, now)}`
      if (r === 'declined') detail = `${m.employee.name || 'The employee'} declined the invite`
      if (r === 'reschedule' && m.reschedule) detail = `${m.reschedule.requestedBy} asked for ${f.meetingShort(m.reschedule.date)}`
      if (r === 'leave') detail = absenceChips(absences[m.id], m, currentUserId).map((c) => c.label).join(' · ') || 'Approved leave or holiday in Keka'
      if (r === 'recording') detail = m.recording?.hasAudio ? 'Retry processing from here' : 'No audio saved; record again from the meeting'
      if (r === 'complete') detail = m.formSubmitted ? 'Check-in form submitted' : 'Check-in form not submitted'
      return { reason: r, title: REASON_META[r].issue, detail, tone: REASON_META[r].tone }
    })

  const who = (m: MeetingRowView) => (isEmployee ? { name: m.reporter.name, image: m.reporter.image, sub: m.reporter.title } : { name: m.employee.name, image: m.employee.image, sub: m.employee.title || m.employee.department })

  const sentiment = (s: string | null): { label: string; tone: Tone } | null =>
    s === 'positive' ? { label: 'Positive', tone: 'green' } : s === 'negative' ? { label: 'Negative', tone: 'red' } : s === 'neutral' ? { label: 'Neutral', tone: 'gray' } : null

  const recording = (m: MeetingRowView): { label: string; tone: Tone } => {
    const r = m.recording
    if (!r || r.state === 'none') return { label: '—', tone: 'faint' }
    if (r.state === 'ready') return { label: r.durationSec ? `${Math.max(1, Math.round(r.durationSec / 60))} min` : 'Ready', tone: 'gray' }
    if (r.state === 'failed') return { label: 'Failed', tone: 'red' }
    if (r.state === 'uploading') return { label: 'Uploading', tone: 'blue' }
    return { label: 'Processing', tone: 'blue' }
  }

  const open = (m: MeetingRowView) => router.push(`/meetings/${m.id}`)

  // ── pieces ──
  const dot = (tone: Tone) => <span aria-hidden="true" className={cn('w-[7px] h-[7px] rounded-full flex-none', DOT[tone])} />

  const person = (m: MeetingRowView) => {
    const p = who(m)
    return (
      <div className="flex items-center gap-3 min-w-0">
        <Avatar name={p.name} src={p.image} size="sm" alt="" className="bg-off-white dark:bg-dark-gray text-dark-gray dark:text-white font-semibold" />
        <div className="min-w-0">
          {/* Name and "× manager" wrap as two units on narrow columns instead of being cut off */}
          <p className="text-sm leading-snug flex flex-wrap items-baseline gap-x-1.5">
            <Link href={`/meetings/${m.id}`} onClick={(e) => e.stopPropagation()} className="font-semibold text-dark-gray dark:text-white hover:text-orange-700 dark:hover:text-orange focus-visible:underline focus-visible:outline-none">
              {p.name || 'Unknown'}
            </Link>
            {showManager && (
              <span className="whitespace-nowrap text-dark-gray/70 dark:text-white/70">
                <span aria-hidden="true" className="mr-1.5 text-light-gray">
                  ×
                </span>
                <span className="sr-only">with </span>
                {m.reporter.name}
              </span>
            )}
          </p>
          {p.sub && <p className="text-xs text-medium-gray truncate">{p.sub}</p>}
        </div>
      </div>
    )
  }

  const whenCell = (m: MeetingRowView) => {
    const w = when(m)
    return (
      <div className="min-w-0">
        <p className="text-sm font-semibold text-dark-gray dark:text-white whitespace-nowrap">{w.top}</p>
        <p className="text-xs leading-snug text-medium-gray">{w.bottom}</p>
        {m.recurrence && (
          <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-cyan-700 dark:text-cyan-400" title="Recurring meeting">
            <Repeat className="w-3 h-3" aria-hidden="true" />
            <span className="sr-only">Recurring: </span>
            {m.recurrence}
          </p>
        )}
      </div>
    )
  }

  const typeCell = (m: MeetingRowView) => (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-dark-gray/80 dark:text-white/80 whitespace-nowrap">
      {m.meetingType === 'ZOOM' ? <Video className="w-4 h-4 text-medium-gray" aria-hidden="true" /> : <MapPin className="w-4 h-4 text-medium-gray" aria-hidden="true" />}
      {m.meetingType === 'ZOOM' ? 'Zoom' : 'In person'}
    </span>
  )

  const labeled = ({ label, tone, className }: { label: string; tone: Tone; className?: string }) =>
    tone === 'faint' && label === '—' ? (
      <span aria-label="None" className="text-[13px] text-light-gray">—</span>
    ) : (
      <span className={cn('inline-flex items-center gap-1.5 text-[13px] text-dark-gray/80 dark:text-white/80', className)}>
        {dot(tone)}
        {label}
      </span>
    )

  const actions = (m: MeetingRowView) => {
    const { primary, rest } = actionsFor(m)
    const all = primary ? [primary, ...rest] : rest
    return (
      <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
        {all.map((a, i) => {
          const isPrimary = primary !== null && i === 0
          const cls = cn(
            'w-8 h-8 rounded-lg flex items-center justify-center flex-none transition-colors focus-visible:ring-2 focus-visible:ring-orange/50 focus-visible:outline-none disabled:opacity-50',
            isPrimary ? 'bg-orange text-white hover:bg-orange-hover' : 'text-dark-gray/80 dark:text-white/80 hover:bg-off-white dark:hover:bg-dark-gray',
            a.pressed && 'bg-off-white dark:bg-dark-gray'
          )
          const Icon = a.busy ? Loader2 : a.icon
          const icon = <Icon className={cn('w-4 h-4', a.busy && 'animate-spin')} aria-hidden="true" />
          if (a.href) {
            return a.external ? (
              <a key={a.key} href={a.href} target="_blank" rel="noopener noreferrer" title={a.label} aria-label={a.label} className={cls}>
                {icon}
              </a>
            ) : (
              <Link key={a.key} href={a.href} title={a.label} aria-label={a.label} className={cls}>
                {icon}
              </Link>
            )
          }
          return (
            <button key={a.key} type="button" onClick={a.onClick} disabled={a.busy} title={a.label} aria-label={a.label} aria-expanded={a.key === 'expand' ? !!a.pressed : undefined} className={cls}>
              {icon}
            </button>
          )
        })}
      </div>
    )
  }

  const quality = (m: MeetingRowView) => {
    const q = m.recording?.quality
    if (q == null) return <span aria-label="None" className="text-[13px] text-light-gray">—</span>
    const bar = q >= 80 ? 'bg-green-500' : q >= 60 ? 'bg-blue-500' : 'bg-amber-500'
    return (
      <span className="inline-flex items-center gap-2.5" title={`Meeting quality ${q} of 100`}>
        <span className="text-sm font-bold tabular-nums text-dark-gray dark:text-white w-7">{q}</span>
        <span aria-hidden="true" className="block w-12 h-1.5 rounded-full bg-off-white dark:bg-dark-gray overflow-hidden">
          <span className={cn('block h-full rounded-full', bar)} style={{ width: `${q}%` }} />
        </span>
      </span>
    )
  }

  const panel = (m: MeetingRowView) => {
    const r = m.recording!
    return (
      <div className="mx-4 mb-4 xl:ml-[124px] rounded-xl border border-off-white dark:border-medium-gray/20 bg-off-white/50 dark:bg-dark-gray/40 p-4 sm:p-5 space-y-4">
        {r.hasAudio && r.state === 'ready' && <AudioPlayer src={`/api/meetings/${m.id}/recording/stream`} knownDuration={r.durationSec} label="Meeting recording" />}
        {(r.summary || r.keyPoints.length > 0) && (
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            {r.summary && (
              <div>
                <h3 className="text-[11px] font-bold tracking-wider text-medium-gray uppercase mb-1.5">AI summary</h3>
                <p className="text-sm leading-relaxed text-dark-gray dark:text-white/90">{r.summary}</p>
              </div>
            )}
            {r.keyPoints.length > 0 && (
              <div>
                <h3 className="text-[11px] font-bold tracking-wider text-medium-gray uppercase mb-1.5">Key points</h3>
                <ul className="list-disc pl-4 space-y-1 text-[13px] leading-snug text-dark-gray dark:text-white/90">
                  {r.keyPoints.map((p, i) => (
                    <li key={i}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  const headers = HEADERS[tab].map((h) => (h === 'WHO' ? (isEmployee ? 'Manager' : 'Employee') : h))
  const rowBase = 'cursor-pointer transition-colors hover:bg-off-white/60 dark:hover:bg-dark-gray/40'

  return (
    <>
      {/* Desktop table */}
      <div className="hidden xl:block overflow-x-auto">
        <div role="table" aria-label="Meetings" className="min-w-[860px]">
          <div role="row" className={cn('grid gap-3 px-5 py-2.5 bg-off-white/60 dark:bg-dark-gray/40 border-b border-off-white dark:border-medium-gray/20', GRID[tab])}>
            {headers.map((h, i) => (
              <span key={h} role="columnheader" className={cn('text-[11px] font-bold tracking-wider uppercase text-medium-gray', i === headers.length - 1 && 'text-right')}>
                {h}
              </span>
            ))}
          </div>
          {groups.map((g) => (
            <div key={g.key} role="rowgroup">
              <div role="row" className="px-5 py-2 bg-[#F7F7F9] dark:bg-dark-gray/30 border-b border-off-white dark:border-medium-gray/20">
                <span role="cell" className="text-xs font-semibold tracking-wide text-medium-gray">
                  {g.label} <span className="font-normal">· {g.rows.length} {g.rows.length === 1 ? 'meeting' : 'meetings'}</span>
                </span>
              </div>
              {g.rows.map((m) => {
                const s = status(m)
                return (
                  <Fragment key={m.id}>
                    <div role="row" onClick={() => open(m)} className={cn('grid items-center gap-3 px-5 py-3 border-b border-off-white/70 dark:border-medium-gray/10', GRID[tab], rowBase)}>
                      <div role="cell">{whenCell(m)}</div>
                      <div role="cell" className="min-w-0">{person(m)}</div>
                      {tab === 'upcoming' && (
                        <>
                          <div role="cell">{typeCell(m)}</div>
                          <div role="cell">{labeled(form(m))}</div>
                          <div role="cell" className="min-w-0 space-y-0.5">
                            {details(m).length === 0 ? (
                              <span aria-label="None" className="text-[13px] text-light-gray">—</span>
                            ) : (
                              details(m).map((d) => (
                                <p key={d.label} className={cn('text-xs font-semibold leading-snug [overflow-wrap:anywhere]', TEXT[d.tone])}>
                                  {d.label}
                                </p>
                              ))
                            )}
                          </div>
                        </>
                      )}
                      {tab === 'action' && (
                        <div role="cell" className="min-w-0 space-y-1.5">
                          {issues(m).map((it) => (
                            <div key={it.reason} className="flex items-start gap-2.5">
                              <span aria-hidden="true" className={cn('mt-1.5 w-2 h-2 rounded-full flex-none', DOT[it.tone])} />
                              <div className="min-w-0">
                                <p className="text-[13px] font-semibold text-dark-gray dark:text-white">{it.title}</p>
                                <p className="text-xs text-medium-gray [overflow-wrap:anywhere]">{it.detail}</p>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {tab === 'past' && (
                        <>
                          <div role="cell">{typeCell(m)}</div>
                          <div role="cell">
                            {(() => {
                              const r = recording(m)
                              return r.tone === 'faint' ? (
                                <span aria-label="None" className="text-[13px] text-light-gray">—</span>
                              ) : (
                                <span className={cn('text-[13px] whitespace-nowrap', r.tone === 'gray' ? 'text-dark-gray dark:text-white' : cn('font-semibold', TEXT[r.tone]))}>{r.label}</span>
                              )
                            })()}
                          </div>
                          <div role="cell">{quality(m)}</div>
                          <div role="cell">
                            {(() => {
                              const sv = sentiment(m.recording?.sentiment ?? null)
                              return sv ? labeled({ label: sv.label, tone: sv.tone, className: cn('font-semibold', TEXT[sv.tone]) }) : <span aria-label="None" className="text-[13px] text-light-gray">—</span>
                            })()}
                          </div>
                        </>
                      )}
                      <div role="cell">{labeled(s)}</div>
                      <div role="cell">{actions(m)}</div>
                    </div>
                    {tab === 'past' && expanded === m.id && m.recording && panel(m)}
                  </Fragment>
                )
              })}
            </div>
          ))}
        </div>
      </div>

      {/* Phone / tablet cards */}
      <div className="xl:hidden">
        {groups.map((g) => (
          <div key={g.key}>
            <h2 className="px-4 sm:px-5 py-2 bg-[#F7F7F9] dark:bg-dark-gray/30 border-b border-off-white dark:border-medium-gray/20 text-xs font-semibold tracking-wide text-medium-gray">
              {g.label} <span className="font-normal">· {g.rows.length}</span>
            </h2>
            <ul>
              {g.rows.map((m) => {
                const s = status(m)
                const fm = form(m)
                const w = when(m)
                const extra = tab === 'action' ? issues(m).map((it) => ({ label: it.title, tone: it.tone as Tone })) : tab === 'upcoming' ? details(m) : []
                const sv = sentiment(m.recording?.sentiment ?? null)
                return (
                  <li key={m.id} className="border-b border-off-white/70 dark:border-medium-gray/10">
                    <div onClick={() => open(m)} className={cn('px-4 sm:px-5 py-3.5 space-y-2.5', rowBase)}>
                      <div className="flex items-start justify-between gap-3">
                        {person(m)}
                        {labeled({ ...s, className: 'flex-none' })}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-medium-gray">
                        <span className="font-semibold text-dark-gray dark:text-white">{w.top}</span>
                        <span>{w.bottom}</span>
                        {typeCell(m)}
                        {m.recurrence && (
                          <span className="inline-flex items-center gap-1 font-semibold text-cyan-700 dark:text-cyan-400">
                            <Repeat className="w-3 h-3" aria-hidden="true" />
                            {m.recurrence}
                          </span>
                        )}
                        {tab === 'upcoming' && fm.label !== '—' && <span className={cn('font-semibold', TEXT[fm.tone === 'faint' ? 'gray' : fm.tone])}>Form: {fm.label.toLowerCase()}</span>}
                        {tab === 'past' && m.recording?.quality != null && <span>Quality <b className="text-dark-gray dark:text-white">{m.recording.quality}</b></span>}
                        {tab === 'past' && sv && <span className={cn('font-semibold', TEXT[sv.tone])}>{sv.label}</span>}
                      </div>
                      {extra.length > 0 && (
                        <div className="flex flex-wrap gap-x-3 gap-y-1">
                          {extra.map((d) => (
                            <span key={d.label} className={cn('text-xs font-semibold', TEXT[d.tone])}>
                              {d.label}
                            </span>
                          ))}
                        </div>
                      )}
                      {actions(m)}
                    </div>
                    {tab === 'past' && expanded === m.id && m.recording && panel(m)}
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </div>

      {rescheduling && (
        <RescheduleDialog
          open
          onClose={() => setRescheduling(null)}
          meetingId={rescheduling.id}
          durationMinutes={rescheduling.durationMinutes}
          workingDays={workingDays}
          otherPartyName={(rescheduling.side === 'employee' ? rescheduling.reporter.name : rescheduling.employee.name) || 'the other participant'}
          title="Reschedule meeting"
        />
      )}
    </>
  )
}
