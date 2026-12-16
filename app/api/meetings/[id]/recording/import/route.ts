import { NextRequest, NextResponse } from 'next/server'
import { ApiError, REPORTER_OR_ADMIN, parseBody, withApiAuth } from '@/lib/api'
import { checkRateLimit } from '@/lib/rate-limit'
import { isAiConfigured } from '@/lib/ai'
import { badRequest } from '@/lib/api-errors'
import { startImport } from '@/lib/recording-import'
import { createAuditLog } from '@/lib/audit'
import { recordingImportStartBody } from '@/lib/validation/meetings'

export const dynamic = 'force-dynamic'

/** POST /api/meetings/[id]/recording/import { fileName, size } — start uploading a recording file (lib/recording-import.ts). */
export const POST = withApiAuth(REPORTER_OR_ADMIN, async (req: NextRequest, { user, params }) => {
  const { allowed } = checkRateLimit(req, 'recordings')
  if (!allowed) throw new ApiError(429, 'Too many requests')
  if (!(await isAiConfigured())) throw badRequest('AI provider API key not configured. Set it in Admin → Settings → AI Provider.')
  const body = await parseBody(req, recordingImportStartBody)
  const res = await startImport(params.id, user, body)
  await createAuditLog({ userId: user.id, action: 'CREATE', entityType: 'MeetingRecording', entityId: res.uploadId, details: { meetingId: params.id, action: 'import_started', fileName: body.fileName, size: body.size } })
  return NextResponse.json(res)
})
