import { NextRequest, NextResponse } from 'next/server'
import { ADMIN, badRequest, parseBody, withApiAuth } from '@/lib/api'
import { AiNotConfiguredError } from '@/lib/ai'
import { evaluationQuery } from '@/lib/validation/misc'
import { evaluationScope } from '@/lib/evaluation-scope'
import { listEvaluationRows, summarizeEvaluations } from '@/lib/recording-evaluation'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

/** POST /api/evaluation/summary { from, to, departmentId? } — AI company summary from the stored evaluations. */
export const POST = withApiAuth(ADMIN, async (req: NextRequest, { user }) => {
  const q = await parseBody(req, evaluationQuery)
  const rows = await listEvaluationRows(evaluationScope(q, user.timeZone))
  if (!rows.some((r) => r.evaluation)) throw badRequest('Evaluate some recordings in this range first.')
  try {
    const summary = await summarizeEvaluations(rows)
    return NextResponse.json({ summary, basedOn: rows.filter((r) => r.evaluation).length, generatedAt: new Date().toISOString() })
  } catch (err) {
    if (err instanceof AiNotConfiguredError) throw badRequest(err.message)
    throw err
  }
})
