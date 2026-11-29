import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import path from 'node:path'

// tests/setup.ts mocks @/lib/email; the layout is pure, so test the real module
const { emailLayout } = await vi.importActual<typeof import('@/lib/email')>('@/lib/email')

describe('emailLayout logo bar', () => {
  const prev = process.env.NEXTAUTH_URL
  afterEach(() => {
    process.env.NEXTAUTH_URL = prev
  })

  it('shows the app icon from the public folder by absolute URL, with the brand name', () => {
    process.env.NEXTAUTH_URL = 'https://app.example.com/'
    const html = emailLayout({ preheader: 'p', heading: 'h', body: '<p>b</p>' })
    expect(html).toContain('src="https://app.example.com/email/logo-tile.png"')
    expect(html).toContain('>One-on-One</span>')
    expect(html).not.toMatch(/line-height:36px;">A<\/span>/)
  })

  it('the icon file exists where the URL points', () => {
    expect(existsSync(path.join(process.cwd(), 'public/email/logo-tile.png'))).toBe(true)
  })
})
