import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { UserRole } from '@prisma/client'
import { prisma } from './prisma'

/**
 * OAuth 2.1 authorization server for the Claude connector (MCP). Claude registers itself (dynamic client
 * registration), sends the person to /oauth/authorize (Google sign-in through the app + consent), swaps the
 * code for tokens with PKCE, then calls /api/mcp with the bearer token. Codes and tokens are stored only as
 * SHA-256 hashes. Only active SUPER_ADMINs can connect, checked at consent, at refresh and on every call.
 */

export const MCP_SCOPE = 'meetings:read'
export const CODE_TTL_MS = 5 * 60 * 1000
export const ACCESS_TTL_MS = 60 * 60 * 1000
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const MCP_ROLES: UserRole[] = [UserRole.SUPER_ADMIN]

/** Public origin of the app (issuer, resource). NEXTAUTH_URL wins over the request's own origin (proxies). */
export function appOrigin(fallback?: string): string {
  return (process.env.NEXTAUTH_URL || fallback || 'http://localhost:3000').replace(/\/+$/, '')
}

export const mcpResource = (origin: string) => `${origin}/api/mcp`

export function protectedResourceMetadata(origin: string) {
  return {
    resource: mcpResource(origin),
    authorization_servers: [origin],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'One-on-One',
  }
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [MCP_SCOPE],
  }
}

/**
 * Where a code may be sent: Claude's callback (claude.ai / claude.com), extra ones from MCP_REDIRECT_URIS
 * (comma-separated, exact), and loopback addresses on any port (Claude Code / Desktop, RFC 8252).
 */
export function isAllowedRedirectUri(uri: string): boolean {
  let u: URL
  try {
    u = new URL(uri)
  } catch {
    return false
  }
  if (u.hash || u.username || u.password) return false
  const extra = (process.env.MCP_REDIRECT_URIS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (extra.includes(uri)) return true
  if (u.protocol === 'https:' && ['claude.ai', 'claude.com'].includes(u.hostname) && u.pathname === '/api/mcp/auth_callback') return true
  if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return true
  return false
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
export const newSecret = (bytes = 32) => randomBytes(bytes).toString('base64url')

/** PKCE S256: BASE64URL(SHA256(verifier)) === challenge, compared in constant time. */
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'))
  const expected = Buffer.from(challenge)
  return computed.length === expected.length && timingSafeEqual(computed, expected)
}

export class OAuthError extends Error {
  constructor(
    public code: 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'unauthorized_client' | 'unsupported_grant_type' | 'invalid_client_metadata' | 'invalid_redirect_uri' | 'access_denied',
    message: string,
    public status = 400
  ) {
    super(message)
  }
}

// ── registration ────────────────────────────────────────────────────

export async function registerClient(body: { client_name?: unknown; redirect_uris?: unknown }) {
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === 'string') : []
  if (uris.length === 0 || uris.length > 10) throw new OAuthError('invalid_redirect_uri', 'redirect_uris is required (1–10)')
  const bad = uris.find((u) => !isAllowedRedirectUri(u))
  if (bad) throw new OAuthError('invalid_redirect_uri', `redirect_uri not allowed: ${bad}`)
  const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 100) : 'MCP client'
  const client = await prisma.mcpClient.create({ data: { clientId: `mcp_${newSecret(18)}`, name, redirectUris: uris } })
  return {
    client_id: client.clientId,
    client_name: client.name,
    redirect_uris: client.redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
  }
}

// ── authorize ───────────────────────────────────────────────────────

export interface AuthorizeParams {
  clientId: string
  redirectUri: string
  codeChallenge: string
  state?: string
  scope?: string
}

export type AuthorizeCheck =
  | { ok: true; client: { clientId: string; name: string }; params: AuthorizeParams }
  /** Bad client / redirect: never redirect, show the error on our page */
  | { ok: false; message: string }

/** Validate an /oauth/authorize request (query params). */
export async function checkAuthorizeRequest(q: Record<string, string | undefined>): Promise<AuthorizeCheck> {
  const clientId = q.client_id ?? ''
  const redirectUri = q.redirect_uri ?? ''
  const client = clientId ? await prisma.mcpClient.findUnique({ where: { clientId } }) : null
  if (!client) return { ok: false, message: 'Unknown application. Remove the connector in Claude and add it again.' }
  if (!client.redirectUris.includes(redirectUri)) return { ok: false, message: 'This sign-in link is not valid for the application.' }
  if (q.response_type !== 'code') return { ok: false, message: 'Unsupported request (response_type must be code).' }
  if (q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9\-_]{43}$/.test(q.code_challenge ?? '')) {
    return { ok: false, message: 'Unsupported request (PKCE S256 is required).' }
  }
  return {
    ok: true,
    client: { clientId: client.clientId, name: client.name },
    params: { clientId, redirectUri, codeChallenge: q.code_challenge!, state: q.state, scope: MCP_SCOPE },
  }
}

/** URL to send the browser back to, with code or error, and state. */
export function redirectWith(redirectUri: string, values: Record<string, string | undefined>): string {
  const u = new URL(redirectUri)
  for (const [k, v] of Object.entries(values)) if (v !== undefined) u.searchParams.set(k, v)
  return u.toString()
}

export async function issueCode(params: AuthorizeParams, userId: string, now = new Date()): Promise<string> {
  const code = newSecret()
  await prisma.mcpAuthCode.create({
    data: {
      codeHash: sha256(code),
      clientId: params.clientId,
      userId,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      scope: params.scope ?? MCP_SCOPE,
      expiresAt: new Date(now.getTime() + CODE_TTL_MS),
    },
  })
  return code
}

// ── token ───────────────────────────────────────────────────────────

async function assertCanConnect(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { isActive: true, role: true } })
  if (!user?.isActive || !MCP_ROLES.includes(user.role)) throw new OAuthError('invalid_grant', 'This account may not use the connector')
}

async function issueTokens(clientId: string, userId: string, scope: string, now: Date) {
  const access = newSecret()
  const refresh = newSecret()
  await prisma.mcpToken.create({
    data: {
      accessHash: sha256(access),
      refreshHash: sha256(refresh),
      clientId,
      userId,
      scope,
      accessExpiresAt: new Date(now.getTime() + ACCESS_TTL_MS),
      refreshExpiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
    },
  })
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope }
}

/** POST /api/oauth/token (form or JSON body). */
export async function exchangeToken(body: Record<string, string | undefined>, now = new Date()) {
  const clientId = body.client_id ?? ''
  if (body.grant_type === 'authorization_code') {
    const code = body.code ?? ''
    const row = code ? await prisma.mcpAuthCode.findUnique({ where: { codeHash: sha256(code) } }) : null
    if (!row || row.expiresAt <= now) throw new OAuthError('invalid_grant', 'Code is invalid or expired')
    // single use: claim it atomically before anything else
    const claimed = await prisma.mcpAuthCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } })
    if (claimed.count === 0) throw new OAuthError('invalid_grant', 'Code was already used')
    if (row.clientId !== clientId) throw new OAuthError('invalid_grant', 'Code was issued to another client')
    if (row.redirectUri !== body.redirect_uri) throw new OAuthError('invalid_grant', 'redirect_uri does not match')
    if (!verifyPkce(body.code_verifier ?? '', row.codeChallenge)) throw new OAuthError('invalid_grant', 'PKCE verification failed')
    await assertCanConnect(row.userId)
    return issueTokens(row.clientId, row.userId, row.scope, now)
  }

  if (body.grant_type === 'refresh_token') {
    const refresh = body.refresh_token ?? ''
    const row = refresh ? await prisma.mcpToken.findUnique({ where: { refreshHash: sha256(refresh) } }) : null
    if (!row || row.revokedAt || row.refreshExpiresAt <= now || row.clientId !== clientId) {
      throw new OAuthError('invalid_grant', 'Refresh token is invalid or expired')
    }
    // rotate: the old pair stops working
    const revoked = await prisma.mcpToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: now } })
    if (revoked.count === 0) throw new OAuthError('invalid_grant', 'Refresh token was already used')
    await assertCanConnect(row.userId)
    return issueTokens(row.clientId, row.userId, row.scope, now)
  }

  throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token')
}

/** POST /api/oauth/revoke — revoke by access or refresh token (always 200, RFC 7009). */
export async function revokeToken(token: string, now = new Date()) {
  if (!token) return
  const hash = sha256(token)
  await prisma.mcpToken.updateMany({ where: { OR: [{ accessHash: hash }, { refreshHash: hash }], revokedAt: null }, data: { revokedAt: now } })
}

export interface McpCaller {
  id: string
  name: string | null
  role: UserRole
  timeZone: string | null
}

/** Bearer token → the connected user, or null (expired, revoked, user inactive or no longer an admin). */
export async function authenticateBearer(header: string | null, now = new Date()): Promise<McpCaller | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '')
  if (!m) return null
  const row = await prisma.mcpToken.findUnique({
    where: { accessHash: sha256(m[1]) },
    select: { id: true, revokedAt: true, accessExpiresAt: true, lastUsedAt: true, user: { select: { id: true, name: true, role: true, timeZone: true, isActive: true } } },
  })
  if (!row || row.revokedAt || row.accessExpiresAt <= now) return null
  if (!row.user.isActive || !MCP_ROLES.includes(row.user.role)) return null
  // at most one write a minute
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > 60_000) {
    await prisma.mcpToken.update({ where: { id: row.id }, data: { lastUsedAt: now } }).catch(() => undefined)
  }
  return { id: row.user.id, name: row.user.name, role: row.user.role, timeZone: row.user.timeZone }
}

export function wwwAuthenticate(origin: string, error?: 'invalid_token'): string {
  return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"${error ? `, error="${error}"` : ''}`
}

// ── consent form CSRF ───────────────────────────────────────────────


/** Ties the consent form to the signed-in user and these exact request params. */
export function consentToken(userId: string, p: AuthorizeParams): string {
  const secret = process.env.NEXTAUTH_SECRET || 'dev-secret'
  return createHmac('sha256', secret).update([userId, p.clientId, p.redirectUri, p.codeChallenge, p.state ?? ''].join('\n')).digest('base64url')
}

export function verifyConsentToken(token: string, userId: string, p: AuthorizeParams): boolean {
  const expected = Buffer.from(consentToken(userId, p))
  const given = Buffer.from(token)
  return expected.length === given.length && timingSafeEqual(expected, given)
}
