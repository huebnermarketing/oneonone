import { type NextRequest } from 'next/server'
import { appOrigin, protectedResourceMetadata } from '@/lib/mcp-oauth'
import { CORS, oauthJson } from '@/lib/oauth-http'

/** /.well-known/oauth-protected-resource (rewritten here): which authorization server guards /api/mcp. */
export function GET(req: NextRequest) {
  return oauthJson(protectedResourceMetadata(appOrigin(req.nextUrl.origin)), 200, CORS)
}
export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS })
}
