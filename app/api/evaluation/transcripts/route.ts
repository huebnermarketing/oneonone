import { NextRequest, NextResponse } from 'next/server'
import { ADMIN, badRequest, parseQuery, withApiAuth } from '@/lib/api'
import { evaluationQuery } from '@/lib/validation/misc'
import { evaluationScope } from '@/lib/evaluation-scope'
import { transcriptsMarkdown } from '@/lib/recording-evaluation'
import { logDataExport } from '@/lib/audit'

export const dynamic = 'force-dynamic'

/**
 * GET /api/evaluation/transcripts?from&to&departmentId — every recorded transcript in the range as one
 * Markdown file (summary, scores, transcript with speaker names) to add to a Claude Project. Audit-logged.
 */
export const GET = withApiAuth(ADMIN, async (req: NextRequest, { user }) => {
  const q = parseQuery(req, evaluationQuery)
  const { markdown, count } = await transcriptsMarkdown(evaluationScope(q, user.timeZone), `${q.from} to ${q.to}`)
  if (count === 0) throw badRequest('No recorded meetings with a transcript in this range.')
  await logDataExport(user.id, 'MeetingTranscripts', { format: 'md', from: q.from, to: q.to, departmentId: q.departmentId ?? null, meetings: count })
  return new NextResponse(markdown, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="one-on-one-transcripts-${q.from}-to-${q.to}.md"`,
      'Cache-Control': 'no-store',
    },
  })
})
