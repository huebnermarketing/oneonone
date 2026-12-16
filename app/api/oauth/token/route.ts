import { type NextRequest } from 'next/server'
import { exchangeToken } from '@/lib/mcp-oauth'
import { CORS, oauthError, oauthJson, readParams } from '@/lib/oauth-http'

/** POST /api/oauth/token — authorization_code (PKCE) and refresh_token grants. */
export async function POST(req: NextRequest) {
  try {
    return oauthJson(await exchangeToken(await readParams(req)), 200, CORS)
  } catch (err) {
    return oauthError(err)
  }
}
export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS })
}
