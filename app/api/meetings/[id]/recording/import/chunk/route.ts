import { NextRequest, NextResponse } from 'next/server'
import { REPORTER_OR_ADMIN, badRequest, parseQuery, withApiAuth } from '@/lib/api'
import { IMPORT_CHUNK_BYTES, receiveChunk } from '@/lib/recording-import'
import { recordingChunkQuery } from '@/lib/validation/meetings'

export const dynamic = 'force-dynamic'

/** POST /api/meetings/[id]/recording/import/chunk?index=N — raw bytes of one 8 MB piece of the file. */
export const POST = withApiAuth(REPORTER_OR_ADMIN, async (req: NextRequest, { user, params }) => {
  const { index } = parseQuery(req, recordingChunkQuery)
  const bytes = Buffer.from(await req.arrayBuffer())
  if (bytes.length === 0 || bytes.length > IMPORT_CHUNK_BYTES) throw badRequest('Bad chunk size')
  return NextResponse.json(await receiveChunk(params.id, user, index, bytes))
})
