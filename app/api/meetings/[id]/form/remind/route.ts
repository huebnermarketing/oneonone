import { NextRequest, NextResponse } from 'next/server'
import { REPORTER_OR_ADMIN, withApiAuth } from '@/lib/api'
import { sendFormReminderNow } from '@/lib/form-reminder'

export const dynamic = 'force-dynamic'

/**
 * POST /api/meetings/[id]/form/remind — the meeting owner or an admin nudges the employee to fill
 * the check-in form (Meetings list, Needs action). Upcoming SCHEDULED meetings with no submitted
 * form only; at most once per 6 hours per meeting (429).
 */
export const POST = withApiAuth(REPORTER_OR_ADMIN, async (_req: NextRequest, { user, params }) => {
  const result = await sendFormReminderNow(params.id, user)
  return NextResponse.json(result)
})
