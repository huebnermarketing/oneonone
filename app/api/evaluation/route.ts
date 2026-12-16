import { NextRequest, NextResponse } from 'next/server'
import { ADMIN, parseQuery, withApiAuth } from '@/lib/api'
import { evaluationQuery } from '@/lib/validation/misc'
import { evaluationScope } from '@/lib/evaluation-scope'
import { EVALUATION_MAX_MEETINGS, listEvaluationRows } from '@/lib/recording-evaluation'

export const dynamic = 'force-dynamic'

/** GET /api/evaluation?from&to&departmentId — analysed recordings in the range with stored evaluations (super admins). */
export const GET = withApiAuth(ADMIN, async (req: NextRequest, { user }) => {
  const q = parseQuery(req, evaluationQuery)
  const rows = await listEvaluationRows(evaluationScope(q, user.timeZone))
  return NextResponse.json({ rows, limited: rows.length >= EVALUATION_MAX_MEETINGS })
})
