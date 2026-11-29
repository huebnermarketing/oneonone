import { describe, expect, it } from 'vitest'
import { authErrorMessage } from '@/lib/auth-errors'

const CODES = ['OAuthCallback', 'Callback', 'OAuthSignin', 'Configuration', 'AccessDenied', 'OAuthAccountNotLinked', 'Verification', 'AccountInactive', 'NotInKeka', 'KekaUnavailable', 'NotRegistered', 'Whatever', 'toString']

describe('authErrorMessage', () => {
  it('is null without an error', () => {
    expect(authErrorMessage(null)).toBeNull()
    expect(authErrorMessage('')).toBeNull()
  })
  it('treats cancelling at Google as information, not a failure', () => {
    expect(authErrorMessage('OAuthCallback')).toMatchObject({ tone: 'info' })
  })
  it('never shows setup details or the raw code on the public page', () => {
    for (const code of CODES) {
      const text = authErrorMessage(code)!.text
      expect(text).not.toMatch(/NEXTAUTH|GOOGLE_CLIENT|\.env|redirect URI|callback\/google/i)
      if (code === 'Whatever' || code === 'toString') expect(text).not.toContain(code)
    }
  })
})
