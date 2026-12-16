import { type NextRequest } from 'next/server'
import { appOrigin, authorizationServerMetadata } from '@/lib/mcp-oauth'
import { CORS, oauthJson } from '@/lib/oauth-http'

/** /.well-known/oauth-authorization-server (rewritten here): OAuth endpoints for the Claude connector. */
export function GET(req: NextRequest) {
  return oauthJson(authorizationServerMetadata(appOrigin(req.nextUrl.origin)), 200, CORS)
}
export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS })
}
