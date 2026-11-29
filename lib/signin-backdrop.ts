import { prisma } from '@/lib/prisma'
import { TtlCache } from '@/lib/ttl-cache'

/**
 * First names of active people for the sign-in page's moving calendar. The sign-in page is public, so
 * only first names leave the server (no surnames, initials, emails or roles), and leavers drop out
 * because only active users are read.
 */

export const BACKDROP_NAME_LIMIT = 48
/** Placeholder accounts ("Test Reporter", "New Employee", "Admin") aren't people */
const NOT_NAMES = new Set(['test', 'new', 'admin', 'user', 'demo', 'super', 'system', 'hr', 'info', 'support'])

/** Unique, tidy first names from full names; skips blanks and email-like values. Order is kept. */
export function backdropFirstNames(fullNames: string[], limit = BACKDROP_NAME_LIMIT): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const full of fullNames) {
    const first = (full ?? '').trim().split(/\s+/)[0] ?? ''
    if (!first || first.includes('@') || !/^\p{L}[\p{L}'-]*$/u.test(first)) continue
    // "PRIYA" / "priya" → "Priya"; mixed case ("DeShawn") is kept as typed
    const tidy = first === first.toUpperCase() || first === first.toLowerCase() ? first.charAt(0).toUpperCase() + first.slice(1).toLowerCase() : first
    const key = tidy.toLowerCase()
    if (seen.has(key) || NOT_NAMES.has(key)) continue
    seen.add(key)
    out.push(tidy)
    if (out.length >= limit) break
  }
  return out
}

const cache = new TtlCache<string[]>({ ttlMs: 60 * 60 * 1000, errorTtlMs: 60 * 1000 })

/** Cached for an hour; an empty list (DB down, fresh install) just shows cards without names. */
export function getBackdropNames(): Promise<string[]> {
  return cache.get(
    'names',
    async () => {
      const users = await prisma.user.findMany({
        where: { isActive: true },
        select: { name: true },
        orderBy: { createdAt: 'asc' },
        take: 300,
      })
      return backdropFirstNames(users.map((u) => u.name))
    },
    []
  )
}
