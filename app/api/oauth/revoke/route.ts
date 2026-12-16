import { type NextRequest } from 'next/server'
import { revokeToken } from '@/lib/mcp-oauth'
import { CORS, oauthJson, readParams } from '@/lib/oauth-http'

/** POST /api/oauth/revoke (RFC 7009): always 200. */
export async function POST(req: NextRequest) {
  const { token } = await readParams(req)
  await revokeToken(token ?? '').catch(() => undefined)
  return oauthJson({}, 200, CORS)
}
export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS })
}
