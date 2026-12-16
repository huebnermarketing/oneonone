import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { prismaMock } from '../helpers/prisma-mock'
import {
  authenticateBearer,
  authorizationServerMetadata,
  checkAuthorizeRequest,
  consentToken,
  exchangeToken,
  isAllowedRedirectUri,
  protectedResourceMetadata,
  registerClient,
  sha256,
  verifyConsentToken,
  verifyPkce,
  OAuthError,
} from '@/lib/mcp-oauth'

const verifier = 'a'.repeat(43) + 'B-._~'
const challenge = createHash('sha256').update(verifier).digest('base64url')
const now = new Date('2026-12-16T10:00:00Z')
const CB = 'https://claude.ai/api/mcp/auth_callback'

describe('redirect URI allowlist', () => {
  it('allows Claude callbacks and loopback, refuses everything else', () => {
    expect(isAllowedRedirectUri(CB)).toBe(true)
    expect(isAllowedRedirectUri('https://claude.com/api/mcp/auth_callback')).toBe(true)
    expect(isAllowedRedirectUri('http://localhost:33418/callback')).toBe(true)
    expect(isAllowedRedirectUri('http://127.0.0.1:5000/cb')).toBe(true)
    expect(isAllowedRedirectUri('https://evil.example/api/mcp/auth_callback')).toBe(false)
    expect(isAllowedRedirectUri('https://claude.ai.evil.example/api/mcp/auth_callback')).toBe(false)
    expect(isAllowedRedirectUri('http://claude.ai/api/mcp/auth_callback')).toBe(false)
    expect(isAllowedRedirectUri('https://claude.ai/other')).toBe(false)
    expect(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback#x')).toBe(false)
    expect(isAllowedRedirectUri('not a url')).toBe(false)
  })
})

describe('PKCE', () => {
  it('S256 verifies the right verifier only', () => {
    expect(verifyPkce(verifier, challenge)).toBe(true)
    expect(verifyPkce(verifier + 'x', challenge)).toBe(false)
    expect(verifyPkce('short', challenge)).toBe(false)
  })
})

describe('metadata', () => {
  it('points the resource at the authorization server endpoints', () => {
    expect(protectedResourceMetadata('https://app.example.com')).toMatchObject({ resource: 'https://app.example.com/api/mcp', authorization_servers: ['https://app.example.com'] })
    expect(authorizationServerMetadata('https://app.example.com')).toMatchObject({
      authorization_endpoint: 'https://app.example.com/oauth/authorize',
      token_endpoint: 'https://app.example.com/api/oauth/token',
      registration_endpoint: 'https://app.example.com/api/oauth/register',
      code_challenge_methods_supported: ['S256'],
    })
  })
})

describe('registerClient', () => {
  it('registers a public client with allowed redirect URIs', async () => {
    prismaMock.mcpClient.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...data, createdAt: now }))
    const res = await registerClient({ client_name: 'Claude', redirect_uris: [CB] })
    expect(res.client_id).toMatch(/^mcp_/)
    expect(res.token_endpoint_auth_method).toBe('none')
  })
  it('refuses other redirect URIs', async () => {
    await expect(registerClient({ redirect_uris: ['https://evil.example/cb'] })).rejects.toBeInstanceOf(OAuthError)
    await expect(registerClient({})).rejects.toMatchObject({ code: 'invalid_redirect_uri' })
  })
})

describe('checkAuthorizeRequest', () => {
  const q = { client_id: 'mcp_1', redirect_uri: CB, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 's1' }
  it('accepts a valid request', async () => {
    prismaMock.mcpClient.findUnique.mockResolvedValue({ clientId: 'mcp_1', name: 'Claude', redirectUris: [CB] })
    expect(await checkAuthorizeRequest(q)).toMatchObject({ ok: true, params: { clientId: 'mcp_1', redirectUri: CB, state: 's1' } })
  })
  it('rejects unknown clients, unregistered redirects, missing PKCE', async () => {
    prismaMock.mcpClient.findUnique.mockResolvedValue(null)
    expect((await checkAuthorizeRequest(q)).ok).toBe(false)
    prismaMock.mcpClient.findUnique.mockResolvedValue({ clientId: 'mcp_1', name: 'Claude', redirectUris: ['https://claude.com/api/mcp/auth_callback'] })
    expect((await checkAuthorizeRequest(q)).ok).toBe(false)
    prismaMock.mcpClient.findUnique.mockResolvedValue({ clientId: 'mcp_1', name: 'Claude', redirectUris: [CB] })
    expect((await checkAuthorizeRequest({ ...q, code_challenge_method: 'plain' })).ok).toBe(false)
  })
})

describe('exchangeToken', () => {
  const code = 'the-code'
  const row = { id: 'c1', codeHash: sha256(code), clientId: 'mcp_1', userId: 'u1', redirectUri: CB, codeChallenge: challenge, scope: 'meetings:read', expiresAt: new Date(now.getTime() + 60_000), usedAt: null }
  const body = { grant_type: 'authorization_code', code, client_id: 'mcp_1', redirect_uri: CB, code_verifier: verifier }

  it('issues tokens for a valid code + verifier (admins only), stores hashes', async () => {
    prismaMock.mcpAuthCode.findUnique.mockResolvedValue(row)
    prismaMock.mcpAuthCode.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.user.findUnique.mockResolvedValue({ isActive: true, role: 'SUPER_ADMIN' })
    const t = await exchangeToken(body, now)
    expect(t).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'meetings:read' })
    const data = prismaMock.mcpToken.create.mock.calls[0][0].data
    expect(data.accessHash).toBe(sha256(t.access_token))
    expect(data.refreshHash).toBe(sha256(t.refresh_token))
    expect(JSON.stringify(data)).not.toContain(t.access_token)
  })

  it('refuses reuse, wrong verifier, wrong redirect, non-admins, expired codes', async () => {
    prismaMock.mcpAuthCode.findUnique.mockResolvedValue(row)
    prismaMock.mcpAuthCode.updateMany.mockResolvedValue({ count: 0 })
    await expect(exchangeToken(body, now)).rejects.toThrow('already used')

    prismaMock.mcpAuthCode.updateMany.mockResolvedValue({ count: 1 })
    await expect(exchangeToken({ ...body, code_verifier: 'b'.repeat(43) }, now)).rejects.toThrow('PKCE')
    await expect(exchangeToken({ ...body, redirect_uri: 'https://claude.com/api/mcp/auth_callback' }, now)).rejects.toThrow('redirect_uri')
    prismaMock.user.findUnique.mockResolvedValue({ isActive: true, role: 'REPORTER' })
    await expect(exchangeToken(body, now)).rejects.toThrow('may not use')

    prismaMock.mcpAuthCode.findUnique.mockResolvedValue({ ...row, expiresAt: new Date(now.getTime() - 1) })
    await expect(exchangeToken(body, now)).rejects.toThrow('expired')
    await expect(exchangeToken({ grant_type: 'password' }, now)).rejects.toMatchObject({ code: 'unsupported_grant_type' })
  })

  it('rotates refresh tokens', async () => {
    prismaMock.mcpToken.findUnique.mockResolvedValue({ id: 't1', clientId: 'mcp_1', userId: 'u1', scope: 'meetings:read', revokedAt: null, refreshExpiresAt: new Date(now.getTime() + 1000) })
    prismaMock.mcpToken.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.user.findUnique.mockResolvedValue({ isActive: true, role: 'SUPER_ADMIN' })
    const t = await exchangeToken({ grant_type: 'refresh_token', refresh_token: 'r', client_id: 'mcp_1' }, now)
    expect(t.refresh_token).not.toBe('r')
    expect(prismaMock.mcpToken.updateMany.mock.calls[0][0]).toEqual({ where: { id: 't1', revokedAt: null }, data: { revokedAt: now } })
    prismaMock.mcpToken.updateMany.mockResolvedValue({ count: 0 })
    await expect(exchangeToken({ grant_type: 'refresh_token', refresh_token: 'r', client_id: 'mcp_1' }, now)).rejects.toThrow('already used')
    await expect(exchangeToken({ grant_type: 'refresh_token', refresh_token: 'r', client_id: 'other' }, now)).rejects.toThrow('invalid')
  })
})

describe('authenticateBearer', () => {
  const token = (extra = {}, user = {}) => ({
    id: 't1', revokedAt: null, accessExpiresAt: new Date(now.getTime() + 1000), lastUsedAt: null,
    user: { id: 'u1', name: 'Nishant', role: 'SUPER_ADMIN', timeZone: 'Asia/Kolkata', isActive: true, ...user }, ...extra,
  })
  it('returns the caller for a live admin token', async () => {
    prismaMock.mcpToken.findUnique.mockResolvedValue(token())
    expect(await authenticateBearer('Bearer abc', now)).toEqual({ id: 'u1', name: 'Nishant', role: 'SUPER_ADMIN', timeZone: 'Asia/Kolkata' })
    expect(prismaMock.mcpToken.findUnique.mock.calls[0][0].where).toEqual({ accessHash: sha256('abc') })
  })
  it('null for missing, expired, revoked, inactive or demoted', async () => {
    expect(await authenticateBearer(null, now)).toBeNull()
    expect(await authenticateBearer('Basic abc', now)).toBeNull()
    for (const t of [token({ revokedAt: now }), token({ accessExpiresAt: now }), token({}, { isActive: false }), token({}, { role: 'REPORTER' })]) {
      prismaMock.mcpToken.findUnique.mockResolvedValue(t)
      expect(await authenticateBearer('Bearer abc', now)).toBeNull()
    }
  })
})

describe('consent token', () => {
  it('binds user and params', () => {
    const p = { clientId: 'mcp_1', redirectUri: CB, codeChallenge: challenge, state: 's' }
    const t = consentToken('u1', p)
    expect(verifyConsentToken(t, 'u1', p)).toBe(true)
    expect(verifyConsentToken(t, 'u2', p)).toBe(false)
    expect(verifyConsentToken(t, 'u1', { ...p, redirectUri: 'https://claude.com/api/mcp/auth_callback' })).toBe(false)
    expect(verifyConsentToken('', 'u1', p)).toBe(false)
  })
})
