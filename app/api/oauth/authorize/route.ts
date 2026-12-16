import { NextResponse, type NextRequest } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { appOrigin, checkAuthorizeRequest, issueCode, MCP_ROLES, redirectWith, verifyConsentToken } from '@/lib/mcp-oauth'
import { createAuditLog } from '@/lib/audit'
import { readParams } from '@/lib/oauth-http'

/**
 * POST /api/oauth/authorize — the consent form (app/oauth/authorize) posts here. Allow → one-time code to
 * Claude's callback; Deny → access_denied. Needs the signed-in session and the form's HMAC token.
 */
export async function POST(req: NextRequest) {
  const form = await readParams(req)
  const check = await checkAuthorizeRequest(form)
  if (!check.ok) return NextResponse.json({ error: 'invalid_request', error_description: check.message }, { status: 400 })
  const { params } = check
  const iss = appOrigin(req.nextUrl.origin)

  const session = await getServerSession(authOptions)
  const userId = session?.user?.id
  if (!userId || !verifyConsentToken(form.consent ?? '', userId, params)) {
    return NextResponse.json({ error: 'invalid_request', error_description: 'Consent expired. Start the connection again from Claude.' }, { status: 400 })
  }

  if (form.decision !== 'allow') {
    return NextResponse.redirect(redirectWith(params.redirectUri, { error: 'access_denied', state: params.state, iss }), 303)
  }

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { isActive: true, role: true } })
  if (!user?.isActive || !MCP_ROLES.includes(user.role)) {
    return NextResponse.redirect(redirectWith(params.redirectUri, { error: 'access_denied', state: params.state, iss }), 303)
  }

  const code = await issueCode(params, userId)
  await createAuditLog({ userId, action: 'LOGIN', entityType: 'ClaudeConnector', entityId: params.clientId, details: { client: check.client.name } })
  return NextResponse.redirect(redirectWith(params.redirectUri, { code, state: params.state, iss }), 303)
}
