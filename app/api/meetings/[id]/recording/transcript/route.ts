import { NextRequest, NextResponse } from 'next/server'
import { ApiError, REPORTER_OR_ADMIN, badRequest, conflict, parseBody, withApiAuth } from '@/lib/api'
import { checkRateLimit } from '@/lib/rate-limit'
import { isAiConfigured } from '@/lib/ai'
import { saveManualTranscript } from '@/lib/recording-import'
import { normalizeTranscript, transcriptProblem } from '@/lib/transcript-import'
import { PipelineError, startJob } from '@/lib/recording-pipeline'
import { deleteS3Prefix, isS3Configured } from '@/lib/s3'
import { logRecordingProcessed } from '@/lib/audit'
import { manualTranscriptBody } from '@/lib/validation/meetings'

export const dynamic = 'force-dynamic'

/**
 * POST /api/meetings/[id]/recording/transcript { text, language? } — a meeting that wasn't recorded: store
 * pasted / uploaded transcript text (timestamps stripped) and analyse it like a recording (no audio).
 */
export const POST = withApiAuth(REPORTER_OR_ADMIN, async (req: NextRequest, { user, params }) => {
  const { allowed } = checkRateLimit(req, 'recordings')
  if (!allowed) throw new ApiError(429, 'Too many requests')
  if (!(await isAiConfigured())) throw badRequest('AI provider API key not configured. Set it in Admin → Settings → AI Provider.')
  const body = await parseBody(req, manualTranscriptBody)
  const text = normalizeTranscript(body.text)
  const problem = transcriptProblem(text)
  if (problem) throw badRequest(problem)

  const language = body.language && body.language !== 'auto' ? body.language : null
  const { recordingId, replacedAudioPrefix } = await saveManualTranscript(params.id, user, text, language)
  // an abandoned in-app session's chunks are no longer needed
  if (replacedAudioPrefix && (await isS3Configured())) await deleteS3Prefix(replacedAudioPrefix).catch(() => 0)

  let job
  try {
    job = await startJob({ meetingId: params.id, kind: 'PROCESS', fromStage: 'ANALYZE', triggeredById: user.id })
  } catch (err) {
    if (err instanceof PipelineError) throw err.code === 'BUSY' ? conflict(err.message) : badRequest(err.message)
    throw err
  }
  await logRecordingProcessed(user.id, params.id, { recordingId, jobId: job.id, source: 'manual_transcript', words: text.split(/\s+/).length })
  return NextResponse.json({ message: 'Analysis started', recordingId, jobId: job.id })
})
