import { NextRequest, NextResponse } from 'next/server'
import { badRequest, parseQuery, REPORTER_OR_ADMIN, withApiAuth } from '@/lib/api'
import { endOfDayInTz, resolveTimeZone, startOfDayInTz } from '@/lib/dates'
import { parseFilters } from '@/lib/meeting-list'
import { EXPORT_MAX_DAYS, EXPORT_MAX_ROWS, loadExportMeetings, meetingsWorkbook } from '@/lib/meeting-export'
import { XLSX_MIME } from '@/lib/xlsx'
import { logDataExport } from '@/lib/audit'
import { meetingExportQuery } from '@/lib/validation/meetings'

export const dynamic = 'force-dynamic'

/**
 * GET /api/meetings/export?from=YYYY-MM-DD&to=YYYY-MM-DD[&q&manager&dept&type&recur]
 * .xlsx of meetings in the range (viewer's timezone), filtered like the Meetings page and scoped to the
 * viewer (admin: everyone; manager: their own and their team's). Audit-logged.
 */
export const GET = withApiAuth(REPORTER_OR_ADMIN, async (req: NextRequest, { user }) => {
  const { from, to } = parseQuery(req, meetingExportQuery)
  const timeZone = resolveTimeZone(user.timeZone)
  const start = startOfDayInTz(from, timeZone)
  const end = endOfDayInTz(to, timeZone)
  if (end.getTime() - start.getTime() > EXPORT_MAX_DAYS * 86_400_000) throw badRequest('Pick a range of one year or less')

  const filters = parseFilters(Object.fromEntries(req.nextUrl.searchParams), user.role)
  const now = new Date()
  const meetings = await loadExportMeetings(user, filters, start, end, now)
  if (meetings.length > EXPORT_MAX_ROWS) throw badRequest(`More than ${EXPORT_MAX_ROWS} meetings in this range. Narrow the dates or filters.`)

  const file = meetingsWorkbook(meetings, timeZone, process.env.NEXTAUTH_URL || req.nextUrl.origin, now)
  await logDataExport(user.id, 'Meetings', { format: 'xlsx', from, to, filters: { ...filters }, rows: meetings.length })

  return new NextResponse(new Uint8Array(file), {
    headers: {
      'Content-Type': XLSX_MIME,
      'Content-Disposition': `attachment; filename="one-on-ones-${from}-to-${to}.xlsx"`,
      'Cache-Control': 'no-store',
    },
  })
})
