'use client'

import { useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { Modal } from '@/components/ui/modal'
import { Button } from '@/components/ui/button'
import { DatePicker } from '@/components/ui/date-picker'
import { useToast } from '@/components/ui/toast'
import { useTimeZone } from '@/components/providers/timezone-provider'
import { toDateKey } from '@/lib/dates'
import type { MeetingFilters } from '@/lib/meeting-list'

const DAY = 86_400_000

/** Query string for the export: the page's filters (not tab / range / reason) plus the date range. */
export function exportQuery(filters: MeetingFilters, from: string, to: string): string {
  const q = new URLSearchParams({ from, to })
  if (filters.q) q.set('q', filters.q)
  if (filters.managerId) q.set('manager', filters.managerId)
  if (filters.departmentId) q.set('dept', filters.departmentId)
  if (filters.type) q.set('type', filters.type)
  if (filters.recur) q.set('recur', filters.recur)
  return q.toString()
}

/** "Export" on the Meetings page: pick a date range, download an .xlsx (one row per meeting). */
export function ExportMeetingsButton({ filters }: { filters: MeetingFilters }) {
  const tz = useTimeZone()
  const { toastError } = useToast()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [from, setFrom] = useState(() => toDateKey(new Date(Date.now() - 90 * DAY), tz))
  const [to, setTo] = useState(() => toDateKey(new Date(Date.now() + 30 * DAY), tz))
  const filtered = !!(filters.q || filters.managerId || filters.departmentId || filters.type || filters.recur)

  const download = async () => {
    if (!from || !to || from > to) {
      toastError('Pick a From date on or before the To date.')
      return
    }
    setBusy(true)
    try {
      const res = await fetch(`/api/meetings/export?${exportQuery(filters, from, to)}`)
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.error || 'Export failed')
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `one-on-ones-${from}-to-${to}.xlsx`
      a.click()
      URL.revokeObjectURL(url)
      setOpen(false)
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Export failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2 h-11 px-4 sm:px-5 rounded-xl border border-light-gray/60 dark:border-medium-gray/40 bg-white dark:bg-charcoal text-sm font-semibold text-dark-gray dark:text-white hover:bg-off-white dark:hover:bg-dark-gray transition-colors focus-visible:ring-2 focus-visible:ring-orange/50 focus-visible:outline-none"
      >
        <Download className="w-4 h-4" aria-hidden="true" />
        Export
      </button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        busy={busy}
        title="Export meetings"
        description="An Excel file with one row per meeting: status (Done, Pending, Upcoming, Cancelled…), form, recording, manager and department. Filters are already on in Excel."
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="accent" onClick={download} disabled={busy}>
              {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Download className="w-4 h-4" aria-hidden="true" />}
              <span className="ml-2">Download .xlsx</span>
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <DatePicker label="From" value={from} onChange={setFrom} max={to || undefined} />
          <DatePicker label="To" value={to} onChange={setTo} min={from || undefined} />
        </div>
        <p className="mt-4 text-sm text-medium-gray">
          {filtered ? 'Uses the filters set on this page (search, manager, department, format, recurring).' : 'Includes every meeting you can see in this range.'}
        </p>
      </Modal>
    </>
  )
}
