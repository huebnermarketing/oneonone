import { NextResponse, type NextRequest } from 'next/server'
import { OAuthError } from './mcp-oauth'

/** OAuth endpoints answer in RFC 6749 shape ({error, error_description}) with no caching. */
export function oauthJson(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache', ...headers } })
}

export function oauthError(err: unknown) {
  if (err instanceof OAuthError) return oauthJson({ error: err.code, error_description: err.message }, err.status)
  console.error('[oauth] unexpected error:', err instanceof Error ? err.message : err)
  return oauthJson({ error: 'server_error', error_description: 'Something went wrong' }, 500)
}

/** Form-encoded (standard) or JSON body as a flat string map. */
export async function readParams(req: NextRequest): Promise<Record<string, string>> {
  const type = req.headers.get('content-type') ?? ''
  if (type.includes('application/json')) {
    const json = (await req.json().catch(() => ({}))) as Record<string, unknown>
    return Object.fromEntries(Object.entries(json).filter(([, v]) => typeof v === 'string')) as Record<string, string>
  }
  const text = await req.text()
  return Object.fromEntries(new URLSearchParams(text))
}

/** CORS for browser-based MCP clients hitting discovery/token endpoints (no cookies involved). */
export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
}
