'use client'

import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AlertCircle, Check, Loader2, MapPin, Video } from 'lucide-react'
import { RecurringFrequency } from '@prisma/client'
import { useToast } from '@/components/ui/toast'
import { DatePicker } from '@/components/ui/date-picker'
import { EmployeePicker, type PickableEmployee } from '@/components/forms/employee-picker'
import { SlotGrid } from '@/components/forms/slot-grid'
import { useLeaveDays } from '@/components/forms/use-leave-days'
import { useFormat } from '@/components/providers/timezone-provider'
import { DEFAULT_MEETING_DURATION, MEETING_DURATIONS, formatDuration, type MeetingDuration } from '@/lib/meeting-duration'
import { DAY_NAMES } from '@/lib/ui'
import { DEFAULT_WORKING_DAYS, WEEK_ORDER, WEEKDAY_SHORT } from '@/lib/working-days'
import { DEFAULT_TIMEZONE, toDateKey } from '@/lib/dates'
import { buildFallbackSlots, formatTimeOfDay, getNextOccurrenceDate, isSlotInPast, slotToTimeInTz, type FreeSlot } from '@/lib/slots'
import { getNextOccurrenceDates } from '@/lib/recurring-dates'
import { cn } from '@/lib/utils'

export type ScheduleMode = 'one-time' | 'recurring'

const FREQUENCIES: { value: RecurringFrequency; label: string; sentence: string }[] = [
  { value: 'WEEKLY', label: 'Weekly', sentence: 'Every week' },
  { value: 'BIWEEKLY', label: 'Bi-weekly', sentence: 'Every 2 weeks' },
  { value: 'MONTHLY', label: 'Monthly', sentence: 'Every month' },
]
const NEXT_MEETINGS = 5

interface ScheduleMeetingClientProps {
  employees: PickableEmployee[]
  initialMode?: ScheduleMode
  /** Admin → Settings → Policies → Working days */
  workingDays?: number[]
  /** Viewer's work hours ("HH:mm") — bound the one-time fallback grid when calendars are not connected */
  workDayStart?: string | null
  workDayEnd?: string | null
}

type CalendarStatus = { availabilityReady: boolean; message: string }

/** Segmented single choice (same look as the Length toggle). */
function Segmented<T extends string>({ label, value, options, onChange, className }: { label: string; value: T; options: { value: T; label: string; icon?: React.ReactNode }[]; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('grid gap-1 rounded-xl bg-off-white dark:bg-dark-gray p-1', className)} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'inline-flex items-center justify-center gap-1.5 min-h-[36px] px-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-gray/30 dark:focus-visible:ring-white/30',
            value === o.value ? 'bg-white dark:bg-charcoal text-dark-gray dark:text-white shadow-sm' : 'text-medium-gray hover:text-dark-gray dark:hover:text-white'
          )}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  )
}

function Step({ n, title, sub, right, children, className, bodyClassName }: { n: number; title: string; sub?: string | null; right?: React.ReactNode; children: React.ReactNode; className?: string; bodyClassName?: string }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className={cn('rounded-2xl bg-white dark:bg-charcoal border border-off-white dark:border-medium-gray/20 flex flex-col min-w-0', className)}>
      <div className="flex items-center gap-3 px-5 py-4 border-b border-off-white dark:border-medium-gray/20 shrink-0">
        <span aria-hidden="true" className="w-7 h-7 rounded-full bg-orange text-white text-[13px] font-bold flex items-center justify-center shrink-0">
          {n}
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={id} className="font-semibold text-dark-gray dark:text-white">
            <span className="sr-only">Step {n}: </span>
            {title}
          </h2>
          {sub && <p className="text-xs text-medium-gray truncate">{sub}</p>}
        </div>
        {right}
      </div>
      <div className={cn('p-5', bodyClassName)}>{children}</div>
    </section>
  )
}

const label = 'block text-[13px] font-semibold text-medium-gray mb-2'

export function ScheduleMeetingClient({ employees, initialMode = 'one-time', workingDays = DEFAULT_WORKING_DAYS, workDayStart, workDayEnd }: ScheduleMeetingClientProps) {
  const router = useRouter()
  const { toastError, toastSuccess } = useToast()
  const f = useFormat()
  const linkId = useId()
  const slotsHeadingId = useId()

  // ── shared ──
  const [mode, setMode] = useState<ScheduleMode>(initialMode)
  const [employeeId, setEmployeeId] = useState('')
  const [duration, setDuration] = useState<MeetingDuration>(DEFAULT_MEETING_DURATION)
  const [meetingType, setMeetingType] = useState<'IN_PERSON' | 'ZOOM'>('IN_PERSON')
  const [meetingLink, setMeetingLink] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [calendarStatus, setCalendarStatus] = useState<CalendarStatus | null>(null)
  const [calendarStatusLoading, setCalendarStatusLoading] = useState(false)

  // ── one-time ──
  const [date, setDate] = useState('')
  const [time, setTime] = useState<string | null>(null)
  const [slots, setSlots] = useState<FreeSlot[]>([])
  const [slotsLoading, setSlotsLoading] = useState(false)
  const [slotsFetched, setSlotsFetched] = useState(false)
  const [calendarUnavailable, setCalendarUnavailable] = useState(false)
  const [dayMessage, setDayMessage] = useState('')
  const [leaveNote, setLeaveNote] = useState('')
  const [workingHoursLabel, setWorkingHoursLabel] = useState<string | null>(null)

  // ── recurring ──
  const [frequency, setFrequency] = useState<RecurringFrequency>('BIWEEKLY')
  const [dayOfWeek, setDayOfWeek] = useState<number>(workingDays.includes(1) ? 1 : (workingDays[0] ?? 1))
  const [timeOfDay, setTimeOfDay] = useState('')
  const [recSlots, setRecSlots] = useState<FreeSlot[]>([])
  const [recSlotsLoading, setRecSlotsLoading] = useState(false)
  const [recHoursLabel, setRecHoursLabel] = useState<string | null>(null)
  const [recUnavailableMessage, setRecUnavailableMessage] = useState<string | null>(null)
  /** The weekday's next date whose slots are shown ("YYYY-MM-DD") */
  const [recDate, setRecDate] = useState('')
  const [reporterTimeZone, setReporterTimeZone] = useState<string>(DEFAULT_TIMEZONE)
  const [recCheckLoading, setRecCheckLoading] = useState(false)
  const [recCheck, setRecCheck] = useState<{ available: boolean | null; message: string | null; calendarUnavailable: boolean } | null>(null)

  const employee = useMemo(() => employees.find((e) => e.id === employeeId) ?? null, [employees, employeeId])
  // Keka: days either of you is away (greyed in the calendar, flagged in "Next meetings")
  const leaveDays = useLeaveDays({ employeeId: employeeId || null })
  const recurring = mode === 'recurring'

  // Calendar connection for the chosen person
  useEffect(() => {
    if (!employeeId) {
      setCalendarStatus(null)
      return
    }
    let cancelled = false
    setCalendarStatusLoading(true)
    fetch(`/api/meetings/availability?employeeId=${encodeURIComponent(employeeId)}`)
      .then((r) => r.json())
      .then((d) => !cancelled && setCalendarStatus({ availabilityReady: !!d.availabilityReady, message: d.message ?? '' }))
      .catch(() => !cancelled && setCalendarStatus(null))
      .finally(() => !cancelled && setCalendarStatusLoading(false))
    return () => {
      cancelled = true
    }
  }, [employeeId])

  // One-time: free slots for person + date + length
  useEffect(() => {
    setTime(null)
    if (!employeeId || !date) {
      setSlots([])
      setSlotsFetched(false)
      setCalendarUnavailable(false)
      setWorkingHoursLabel(null)
      return
    }
    let cancelled = false
    setSlotsLoading(true)
    setSlots([])
    setSlotsFetched(false)
    setDayMessage('')
    setLeaveNote('')
    fetch(`/api/meetings/availability?employeeId=${encodeURIComponent(employeeId)}&date=${encodeURIComponent(date)}&duration=${duration}`)
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return
        if (data.calendarUnavailable) {
          setCalendarUnavailable(true)
          setWorkingHoursLabel(null)
        } else {
          setCalendarUnavailable(false)
          setSlots(data.slots ?? [])
          setWorkingHoursLabel(data.workingHoursLabel ?? null)
          if (data.dateUnavailable) setDayMessage(data.message || 'No meetings can be booked on this day.')
          setLeaveNote(data.leaveNote ?? '')
        }
        setSlotsFetched(true)
      })
      .catch(() => !cancelled && toastError('Failed to load availability'))
      .finally(() => !cancelled && setSlotsLoading(false))
    return () => {
      cancelled = true
    }
  }, [employeeId, date, duration, toastError])

  // Recurring: free slots on the next chosen weekday
  useEffect(() => {
    setTimeOfDay('')
    if (!employeeId) {
      setRecSlots([])
      setRecHoursLabel(null)
      setRecUnavailableMessage(null)
      return
    }
    let cancelled = false
    setRecSlotsLoading(true)
    setRecSlots([])
    const day = getNextOccurrenceDate(dayOfWeek, f.timeZone)
    setRecDate(day)
    fetch(`/api/meetings/availability?employeeId=${encodeURIComponent(employeeId)}&date=${encodeURIComponent(day)}&duration=${duration}`)
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return
        if (!data.calendarUnavailable && Array.isArray(data.slots)) {
          setRecSlots(data.slots)
          setRecHoursLabel(data.workingHoursLabel ?? null)
          setRecUnavailableMessage(null)
          setReporterTimeZone(data.reporterTimeZone ?? DEFAULT_TIMEZONE)
        } else {
          // No calendar to check: offer your working hours, in your own zone (the schedule's time zone)
          setRecSlots([])
          setRecHoursLabel(null)
          setReporterTimeZone(f.timeZone)
          setRecUnavailableMessage(data.message || 'Calendar busy times are not available.')
        }
      })
      .catch(() => {
        if (cancelled) return
        setRecSlots([])
        toastError('Failed to load available slots')
      })
      .finally(() => !cancelled && setRecSlotsLoading(false))
    return () => {
      cancelled = true
    }
  }, [employeeId, dayOfWeek, duration, f.timeZone, toastError])

  // Recurring: is the first occurrence free on both calendars?
  const checkFirstOccurrence = useCallback(async () => {
    setRecCheckLoading(true)
    setRecCheck(null)
    try {
      const params = new URLSearchParams({ employeeId, dayOfWeek: String(dayOfWeek), timeOfDay, frequency, duration: String(duration) })
      const res = await fetch(`/api/meetings/availability/recurring?${params}`)
      const data = await res.json()
      if (res.ok) setRecCheck({ available: data.available ?? null, message: data.message ?? null, calendarUnavailable: data.calendarUnavailable ?? true })
    } catch {
      toastError('Failed to check availability')
    } finally {
      setRecCheckLoading(false)
    }
  }, [employeeId, dayOfWeek, timeOfDay, frequency, duration, toastError])

  useEffect(() => {
    if (recurring && employeeId && timeOfDay) checkFirstOccurrence()
    else setRecCheck(null)
  }, [recurring, employeeId, timeOfDay, checkFirstOccurrence])

  // Recurring: the next few meetings, flagged when either of you is away (those are skipped automatically)
  const upcoming = useMemo(() => {
    if (!recurring || !timeOfDay) return []
    return getNextOccurrenceDates(dayOfWeek, timeOfDay, frequency, reporterTimeZone, NEXT_MEETINGS)
  }, [recurring, dayOfWeek, timeOfDay, frequency, reporterTimeZone])
  const { onVisibleMonthChange } = leaveDays
  useEffect(() => {
    if (!employeeId || upcoming.length === 0) return
    const months = new Set(upcoming.map((d) => toDateKey(d, reporterTimeZone).slice(0, 7)))
    for (const m of months) {
      const [y, mo] = m.split('-').map(Number)
      const last = new Date(Date.UTC(y, mo, 0)).getUTCDate()
      onVisibleMonthChange(`${m}-01`, `${m}-${String(last).padStart(2, '0')}`)
    }
  }, [employeeId, upcoming, reporterTimeZone, onVisibleMonthChange])

  const recFallbackSlots = useMemo(
    () => (recUnavailableMessage && recDate ? buildFallbackSlots(recDate, f.timeZone, workDayStart, workDayEnd, duration) : []),
    [recUnavailableMessage, recDate, f.timeZone, workDayStart, workDayEnd, duration]
  )
  const recShownSlots = recUnavailableMessage ? recFallbackSlots : recSlots
  const selectedRecSlot = useMemo(
    () => recShownSlots.find((s) => slotToTimeInTz(s.start, reporterTimeZone) === timeOfDay)?.start ?? null,
    [recShownSlots, reporterTimeZone, timeOfDay]
  )

  const minDate = f.dateKey(new Date())
  const isToday = date === minDate
  const slotIsPast = useCallback((iso: string) => isToday && isSlotInPast(iso), [isToday])
  const fallbackSlots = useMemo(
    () => (date && calendarUnavailable ? buildFallbackSlots(date, f.timeZone, workDayStart, workDayEnd, duration) : []),
    [date, calendarUnavailable, f.timeZone, workDayStart, workDayEnd, duration]
  )

  const zoomMissing = meetingType === 'ZOOM' && !meetingLink.trim()
  const ready = !!employee && !zoomMissing && (recurring ? !!timeOfDay : !!time)
  const where = meetingType === 'ZOOM' ? 'over Zoom' : 'in person'
  const freq = FREQUENCIES.find((x) => x.value === frequency)!

  const summary = !employee
    ? 'Pick a team member to start.'
    : recurring
      ? `${freq.sentence} on ${DAY_NAMES[dayOfWeek]}${timeOfDay ? ` at ${formatTimeOfDay(timeOfDay)}` : ''} · ${formatDuration(duration)} ${where} with ${employee.name}${upcoming[0] ? ` · first on ${f.dayHeading(upcoming[0], 'short')}` : ' · pick a time'}`
      : `${date ? f.dateOnly(date, 'weekday') : 'Pick a date'}${time ? ` at ${f.time(time)}` : ''} · ${formatDuration(duration)} ${where} with ${employee.name}`

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!ready || !employee) return
    setSubmitting(true)
    try {
      const link = meetingType === 'ZOOM' ? meetingLink.trim() : undefined
      const res = recurring
        ? await fetch('/api/recurring-schedules', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ employeeId, frequency, dayOfWeek, timeOfDay, durationMinutes: duration, meetingType, meetingLink: link }),
          })
        : await fetch('/api/meetings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ employeeId, meetingDate: time, durationMinutes: duration, meetingType, meetingLink: link }),
          })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || (recurring ? 'Failed to create recurring schedule' : 'Failed to schedule meeting'))
      if (recurring) {
        toastSuccess('Recurring schedule created')
        router.push('/meetings')
        router.refresh()
      } else {
        toastSuccess(
          data.calendar?.calendar === 'no-calendar' || data.calendar?.calendar === 'failed'
            ? 'Meeting scheduled. It could not be added to Google Calendar — reconnect your calendar.'
            : 'Meeting scheduled and added to both calendars'
        )
        router.push(`/meetings/${data.id}`)
      }
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Something went wrong. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  const switchMode = (next: ScheduleMode) => {
    setMode(next)
    const q = next === 'recurring' ? '?type=recurring' : ''
    router.replace(`/meetings/new${q}`, { scroll: false })
  }

  const days = WEEK_ORDER.filter((d) => workingDays.includes(d))
  const step3Sub = !employee
    ? 'Free on both calendars'
    : recurring
      ? `Next ${DAY_NAMES[dayOfWeek]}${recHoursLabel ? ` · ${recHoursLabel}` : ''}`
      : date
        ? `${f.dateOnly(date, 'weekday')}${calendarUnavailable ? ' · your working hours' : workingHoursLabel ? ` · ${workingHoursLabel}` : ''}`
        : 'Pick a date first'

  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 flex-[1_1_280px]">
          <Link href="/meetings" className="text-sm text-medium-gray hover:text-dark-gray dark:hover:text-white">
            ← Meetings
          </Link>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold text-dark-gray dark:text-white">Schedule meeting</h1>
          <p className="mt-1 text-sm sm:text-base text-medium-gray">Pick the person, {recurring ? 'how it repeats' : 'the day'}, then a time that is free for both of you.</p>
        </div>
        <Segmented<ScheduleMode>
          label="Meeting kind"
          value={mode}
          onChange={switchMode}
          className="w-full sm:w-auto sm:min-w-[260px]"
          options={[
            { value: 'one-time', label: 'One-time' },
            { value: 'recurring', label: 'Recurring' },
          ]}
        />
      </div>

      <div className="grid gap-5 items-start lg:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.25fr)]">
        {/* 1 — Team member */}
        <Step
          n={1}
          title="Team member"
          right={<span className="text-xs text-medium-gray whitespace-nowrap">{employees.length} people</span>}
          className="lg:max-h-[680px]"
          bodyClassName="p-0 flex flex-col min-h-0 flex-1"
        >
          <EmployeePicker employees={employees} value={employeeId || null} onChange={setEmployeeId} className="border-0 rounded-none max-h-[360px] lg:max-h-none min-h-0 flex-1" />
          {employee && (
            <div className="px-5 py-3 border-t border-off-white dark:border-medium-gray/20 text-sm shrink-0" role="status">
              {calendarStatusLoading ? (
                <span className="flex items-center gap-2 text-medium-gray">
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  Checking calendars…
                </span>
              ) : calendarStatus ? (
                <span className="flex items-start gap-2 text-dark-gray dark:text-white">
                  {calendarStatus.availabilityReady ? (
                    <Check className="w-4 h-4 text-green-500 shrink-0 mt-0.5" aria-hidden="true" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" aria-hidden="true" />
                  )}
                  <span className="text-[13px]">{calendarStatus.message}</span>
                </span>
              ) : null}
            </div>
          )}
        </Step>

        {/* 2 — Repeat / Date */}
        <Step n={2} title={recurring ? 'Repeat' : 'Date'} bodyClassName="space-y-5">
          {recurring ? (
            <>
              <div>
                <span className={label}>Repeats</span>
                <Segmented<RecurringFrequency> label="Frequency" value={frequency} onChange={setFrequency} options={FREQUENCIES.map((x) => ({ value: x.value, label: x.label }))} />
              </div>
              <div>
                <span className={label}>Day</span>
                <div role="radiogroup" aria-label="Day of week" className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
                  {days.map((d) => (
                    <button
                      key={d}
                      type="button"
                      role="radio"
                      aria-checked={dayOfWeek === d}
                      aria-label={DAY_NAMES[d]}
                      onClick={() => setDayOfWeek(d)}
                      className={cn(
                        'min-h-[44px] rounded-xl border text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-dark-gray/30 dark:focus-visible:ring-white/30',
                        dayOfWeek === d
                          ? 'bg-dark-gray dark:bg-white border-dark-gray dark:border-white text-white dark:text-dark-gray'
                          : 'bg-off-white dark:bg-dark-gray border-off-white dark:border-medium-gray/20 text-dark-gray dark:text-white hover:border-medium-gray'
                      )}
                    >
                      {WEEKDAY_SHORT[d]}
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <DatePicker
              inline
              value={date}
              onChange={setDate}
              min={minDate}
              disabledWeekdays={[0, 1, 2, 3, 4, 5, 6].filter((d) => !workingDays.includes(d))}
              {...leaveDays}
            />
          )}

          <div className="grid gap-4 2xl:grid-cols-2">
            <div>
              <span className={label}>Length</span>
              <Segmented<string>
                label="Meeting length"
                value={String(duration)}
                onChange={(v) => setDuration(Number(v) as MeetingDuration)}
                options={MEETING_DURATIONS.map((d) => ({ value: String(d), label: formatDuration(d) }))}
              />
            </div>
            <div>
              <span className={label}>Where</span>
              <Segmented<'IN_PERSON' | 'ZOOM'>
                label="Meeting type"
                value={meetingType}
                onChange={setMeetingType}
                options={[
                  { value: 'IN_PERSON', label: 'In person', icon: <MapPin className="w-4 h-4" aria-hidden="true" /> },
                  { value: 'ZOOM', label: 'Zoom', icon: <Video className="w-4 h-4" aria-hidden="true" /> },
                ]}
              />
            </div>
          </div>
          {meetingType === 'ZOOM' && (
            <div>
              <label htmlFor={linkId} className={label}>
                Zoom invite link <span className="text-red-500">*</span>
              </label>
              <input
                id={linkId}
                type="url"
                value={meetingLink}
                onChange={(e) => setMeetingLink(e.target.value)}
                placeholder="https://zoom.us/j/..."
                className="w-full px-4 py-2.5 rounded-xl border border-off-white dark:border-medium-gray/20 bg-off-white dark:bg-dark-gray text-dark-gray dark:text-white placeholder:text-medium-gray focus:outline-none focus:ring-2 focus:ring-dark-gray/20 dark:focus:ring-white/20 text-sm"
              />
              <p className="mt-1.5 text-xs text-medium-gray">The Fathom recorder can join this call; the transcript syncs to the meeting after it ends.</p>
            </div>
          )}
        </Step>

        {/* 3 — Time */}
        <Step n={3} title="Time" sub={step3Sub} className="lg:col-span-2 xl:col-span-1" bodyClassName="space-y-5">
          <h3 id={slotsHeadingId} className="sr-only">
            Available time slots
          </h3>
          {!employee ? (
            <p className="py-8 text-center text-sm text-medium-gray">Pick a team member to see free times.</p>
          ) : recurring ? (
            <>
              {recSlotsLoading ? (
                <p className="flex items-center justify-center gap-2 py-8 text-sm text-medium-gray" role="status">
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  Checking both calendars for next {DAY_NAMES[dayOfWeek]}…
                </p>
              ) : recUnavailableMessage ? (
                <>
                  <p className="flex items-start gap-2 text-sm text-medium-gray">
                    <AlertCircle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{recUnavailableMessage} Every slot in your working hours is shown; {employee.name} can suggest another time.</span>
                  </p>
                  <SlotGrid slots={recFallbackSlots} value={selectedRecSlot} onChange={(iso) => setTimeOfDay(slotToTimeInTz(iso, reporterTimeZone))} aria-labelledby={slotsHeadingId} />
                </>
              ) : (
                <SlotGrid
                  slots={recSlots}
                  value={selectedRecSlot}
                  onChange={(iso) => setTimeOfDay(slotToTimeInTz(iso, reporterTimeZone))}
                  aria-labelledby={slotsHeadingId}
                  emptyMessage={<p className="py-6 text-center text-sm text-medium-gray">No free slots in your shared working hours that day. Try another day.</p>}
                />
              )}
              {timeOfDay && (
                <div className="space-y-3 pt-4 border-t border-off-white dark:border-medium-gray/20">
                  <p className="text-sm" role="status">
                    {recCheckLoading ? (
                      <span className="flex items-center gap-2 text-medium-gray">
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        Checking the first meeting on both calendars…
                      </span>
                    ) : recCheck?.message ? (
                      <span className={cn('flex items-start gap-2', recCheck.calendarUnavailable ? 'text-medium-gray' : recCheck.available ? 'text-green-700 dark:text-green-400' : 'text-amber-700 dark:text-amber-400')}>
                        {!recCheck.calendarUnavailable && (recCheck.available ? <Check className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" /> : <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />)}
                        {recCheck.message}
                      </span>
                    ) : null}
                  </p>
                  <div>
                    <p className="text-[13px] font-semibold text-medium-gray mb-2">Next meetings</p>
                    <ul className="space-y-1.5">
                      {upcoming.map((d) => {
                        const key = toDateKey(d, reporterTimeZone)
                        const hint = leaveDays.dateHints[key]
                        const skipped = leaveDays.disabledDates.includes(key)
                        return (
                          <li key={key} className="flex items-center justify-between gap-3 text-sm">
                            <span className={cn(skipped ? 'text-light-gray line-through' : 'text-dark-gray dark:text-white')}>
                              {f.dayHeading(d, 'short')} · {f.time(d)}
                            </span>
                            {hint && <span className={cn('text-xs font-semibold text-right', skipped ? 'text-purple-600 dark:text-purple-400' : 'text-amber-700 dark:text-amber-400')}>{skipped ? `${hint} — skipped` : hint}</span>}
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                </div>
              )}
            </>
          ) : !date ? (
            <p className="py-8 text-center text-sm text-medium-gray">Pick a date to see free times.</p>
          ) : (
            <>
              {leaveNote && (
                <p className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400" role="note">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  {leaveNote}
                </p>
              )}
              {slotsLoading ? (
                <p className="flex items-center justify-center gap-2 py-8 text-sm text-medium-gray" role="status">
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  Checking {employee.name}&apos;s and your calendar…
                </p>
              ) : calendarUnavailable ? (
                <>
                  <p className="flex items-start gap-2 text-sm text-medium-gray">
                    <AlertCircle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" aria-hidden="true" />
                    Calendar busy times aren&apos;t available, so every slot in your working hours is shown.
                  </p>
                  <SlotGrid slots={fallbackSlots} value={time} onChange={setTime} isPast={slotIsPast} aria-labelledby={slotsHeadingId} />
                </>
              ) : slotsFetched && slots.length === 0 ? (
                <p className="py-6 text-center text-sm text-medium-gray">{dayMessage || 'Both calendars are fully booked on this date. Try another day.'}</p>
              ) : (
                <SlotGrid slots={slots} value={time} onChange={setTime} isPast={slotIsPast} aria-labelledby={slotsHeadingId} />
              )}
            </>
          )}
        </Step>
      </div>

      {/* Summary + the one primary action, always in view */}
      {/* Spacer so the fixed bar never covers the last row */}
      <div aria-hidden="true" className="h-24 sm:h-16" />
      <div className="fixed z-40 left-0 right-0 bottom-16 lg:bottom-0 lg:left-72 px-4 lg:px-10 py-3.5 bg-white/95 dark:bg-charcoal/95 backdrop-blur border-t border-off-white dark:border-medium-gray/20 flex flex-wrap items-center gap-x-5 gap-y-3">
        <p className="flex-[1_1_320px] text-sm text-medium-gray" aria-live="polite">
          {summary}
        </p>
        <div className="flex items-center gap-2 ml-auto">
          <Link href="/meetings" className="h-11 px-4 rounded-xl inline-flex items-center text-sm font-semibold text-medium-gray hover:text-dark-gray dark:hover:text-white hover:bg-off-white dark:hover:bg-dark-gray">
            Cancel
          </Link>
          <button
            type="submit"
            disabled={!ready || submitting}
            title={zoomMissing ? 'Add the Zoom invite link' : undefined}
            className="h-11 px-5 rounded-xl inline-flex items-center gap-2 bg-orange text-white text-sm font-semibold hover:bg-orange-hover disabled:opacity-45 disabled:cursor-not-allowed transition-colors focus-visible:ring-2 focus-visible:ring-orange/50 focus-visible:ring-offset-2 focus-visible:outline-none"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {recurring ? 'Create recurring schedule' : 'Schedule meeting'}
          </button>
        </div>
      </div>
    </form>
  )
}
