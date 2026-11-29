import { describe, expect, it } from 'vitest'
import { backdropFirstNames } from '@/lib/signin-backdrop'
import { buildColumns } from '@/components/auth/signin-backdrop'

describe('backdropFirstNames', () => {
  it('keeps only first names, never surnames', () => {
    expect(backdropFirstNames(['Priya Shah', 'Rahul  Mehta Kumar'])).toEqual(['Priya', 'Rahul'])
  })
  it('drops blanks, emails and duplicates (case-insensitive)', () => {
    expect(backdropFirstNames(['', '  ', 'someone@company.com', 'Priya Shah', 'priya Patel', 'PRIYA'])).toEqual(['Priya'])
  })
  it('tidies all-caps / all-lower names and keeps mixed case', () => {
    expect(backdropFirstNames(['ANKIT R', 'neha s', 'DeShawn K'])).toEqual(['Ankit', 'Neha', 'DeShawn'])
  })
  it('skips values that are not names', () => {
    expect(backdropFirstNames(['(test) user', '123 Bot', 'Jo-Anne Smith'])).toEqual(['Jo-Anne'])
  })
  it('drops placeholder accounts', () => {
    expect(backdropFirstNames(['Test Reporter', 'New Employee', 'Admin', 'Priya Shah'])).toEqual(['Priya'])
  })
  it('caps the list', () => {
    const many = Array.from({ length: 100 }, (_, i) => `Name${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))} X`)
    expect(backdropFirstNames(many, 10)).toHaveLength(10)
  })
})

describe('buildColumns', () => {
  it('is deterministic (server and client render the same)', () => {
    expect(buildColumns(['Priya', 'Rahul'])).toEqual(buildColumns(['Priya', 'Rahul']))
  })
  it('works with no names', () => {
    const cols = buildColumns([])
    expect(cols).toHaveLength(7)
    expect(cols.flat().every((c) => c.person === null)).toBe(true)
  })
  it('only ever shows names it was given', () => {
    const names = ['Priya', 'Rahul', 'Neha']
    expect(cols(names).every((n) => names.includes(n))).toBe(true)
  })
})

function cols(names: string[]) {
  return buildColumns(names).flat().map((c) => c.person ?? '')
}
