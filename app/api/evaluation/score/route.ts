import { NextRequest, NextResponse } from 'next/server'
import { ADMIN, badRequest, parseBody, withApiAuth } from '@/lib/api'
import { AiNotConfiguredError } from '@/lib/ai'
import { evaluationScoreBody } from '@/lib/validation/misc'
import { evaluateMeeting } from '@/lib/recording-evaluation'
import { createAuditLog } from '@/lib/audit'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

/**
 * POST /api/evaluation/score { meetingIds (1–3) } — score these recordings on the rubric (in parallel) and
 * store the result. The Evaluation tab calls it in batches. One failure doesn't stop the others.
 */
export const POST = withApiAuth(ADMIN, async (req: NextRequest, { user }) => {
  const { meetingIds } = await parseBody(req, evaluationScoreBody)
  const results = await Promise.all(
    meetingIds.map(async (meetingId) => {
      try {
        const evaluation = await evaluateMeeting(meetingId)
        return { meetingId, evaluation, skipped: !evaluation }
      } catch (err) {
        if (err instanceof AiNotConfiguredError) throw badRequest(err.message)
        console.error(`[evaluation] meeting ${meetingId} failed:`, err instanceof Error ? err.message : err)
        return { meetingId, evaluation: null, error: 'Could not evaluate this recording' }
      }
    })
  )
  await createAuditLog({
    userId: user.id,
    action: 'UPDATE',
    entityType: 'RecordingEvaluation',
    details: { meetingIds, scored: results.filter((r) => r.evaluation).length },
  })
  return NextResponse.json({ results })
})
