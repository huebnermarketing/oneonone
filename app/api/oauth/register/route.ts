import { type NextRequest } from 'next/server'
import { registerClient } from '@/lib/mcp-oauth'
import { CORS, oauthError, oauthJson } from '@/lib/oauth-http'

/** POST /api/oauth/register — dynamic client registration (RFC 7591). Only Claude / loopback redirect URIs. */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    return oauthJson(await registerClient(body), 201, CORS)
  } catch (err) {
    return oauthError(err)
  }
}
export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS })
}
