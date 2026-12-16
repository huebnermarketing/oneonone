import { NextRequest, NextResponse } from 'next/server'
import { REPORTER_OR_ADMIN, badRequest, conflict, parseBody, withApiAuth } from '@/lib/api'
import { finishImport } from '@/lib/recording-import'
import { PipelineError, startJob } from '@/lib/recording-pipeline'
import { logRecordingProcessed } from '@/lib/audit'
import { recordingImportCompleteBody } from '@/lib/validation/meetings'

export const dynamic = 'force-dynamic'
export const maxDuration = 900

/**
 * POST /api/meetings/[id]/recording/import/complete { language? } — every chunk is in: extract the audio
 * (ffmpeg), store it, then transcribe + analyse in the background like an in-app recording.
 */
export const POST = withApiAuth(REPORTER_OR_ADMIN, async (req: NextRequest, { user, params }) => {
  const { language } = await parseBody(req, recordingImportCompleteBody)
  const { recordingId, duration } = await finishImport(params.id, user)
  let job
  try {
    job = await startJob({ meetingId: params.id, kind: 'PROCESS', fromStage: 'TRANSCRIBE', language: language && language !== 'auto' ? language : undefined, triggeredById: user.id })
  } catch (err) {
    if (err instanceof PipelineError) throw err.code === 'BUSY' ? conflict(err.message) : badRequest(err.message)
    throw err
  }
  await logRecordingProcessed(user.id, params.id, { recordingId, jobId: job.id, source: 'upload', duration })
  return NextResponse.json({ message: 'Processing started', recordingId, jobId: job.id, duration })
})
