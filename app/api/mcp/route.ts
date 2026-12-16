import { NextResponse, type NextRequest } from 'next/server'
import { appOrigin, authenticateBearer, wwwAuthenticate } from '@/lib/mcp-oauth'
import { handleRpc, type JsonRpcRequest } from '@/lib/mcp-server'
import { CORS } from '@/lib/oauth-http'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * The Claude connector's MCP endpoint (Streamable HTTP, stateless, JSON responses). Bearer token from the
 * app's OAuth flow (lib/mcp-oauth.ts) — active super admins only. Read-only tools: lib/mcp-tools.ts.
 */
export async function POST(req: NextRequest) {
  const origin = appOrigin(req.nextUrl.origin)
  const caller = await authenticateBearer(req.headers.get('authorization'))
  if (!caller) {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized: connect One-on-One in Claude again' } },
      { status: 401, headers: { ...CORS, 'WWW-Authenticate': wwwAuthenticate(origin, req.headers.has('authorization') ? 'invalid_token' : undefined) } }
    )
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400, headers: CORS })
  }

  const messages = (Array.isArray(body) ? body : [body]) as JsonRpcRequest[]
  if (messages.length === 0 || messages.length > 20) {
    return NextResponse.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }, { status: 400, headers: CORS })
  }
  const responses = (await Promise.all(messages.map((m) => handleRpc(m, caller)))).filter((r) => r !== null)
  // only notifications → accepted, nothing to say
  if (responses.length === 0) return new Response(null, { status: 202, headers: CORS })
  return NextResponse.json(Array.isArray(body) ? responses : responses[0], { headers: { ...CORS, 'Cache-Control': 'no-store' } })
}

/** No server-initiated stream (stateless server). */
export function GET() {
  return new Response(null, { status: 405, headers: { ...CORS, Allow: 'POST' } })
}
export function DELETE() {
  return new Response(null, { status: 405, headers: { ...CORS, Allow: 'POST' } })
}
export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS })
}
