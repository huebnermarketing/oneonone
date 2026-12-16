import { redirect } from 'next/navigation'
import { getServerSession } from 'next-auth'
import { Check, ShieldCheck } from 'lucide-react'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { appOrigin, checkAuthorizeRequest, consentToken, MCP_ROLES, redirectWith } from '@/lib/mcp-oauth'
import { AppIcon } from '@/components/brand/logo'

export const dynamic = 'force-dynamic'

const ACCESS = [
  'Meetings: who met whom, when, and status (done, pending, upcoming, cancelled)',
  "Employees' check-in form answers and managers' notes",
  'Recording transcripts, AI summaries and evaluations',
  'People and departments',
]

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-off-white dark:bg-dark-gray flex items-center justify-center px-6 py-10">
      <div className="w-full max-w-[440px] rounded-3xl bg-white dark:bg-charcoal border border-off-white dark:border-medium-gray/20 shadow-sm px-7 sm:px-9 py-9 flex flex-col gap-6">
        {children}
      </div>
    </div>
  )
}

/**
 * OAuth consent for the Claude connector. Signed out → sign in and come back here. Only active super admins
 * can allow; the form posts to /api/oauth/authorize with an HMAC tied to this user and these params.
 */
export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams
  const q = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]))
  const check = await checkAuthorizeRequest(q)
  if (!check.ok) {
    return (
      <Shell>
        <AppIcon size="lg" />
        <div>
          <h1 className="text-2xl font-bold text-dark-gray dark:text-white">Can&apos;t connect</h1>
          <p className="mt-2 text-medium-gray">{check.message}</p>
        </div>
      </Shell>
    )
  }

  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    const back = `/oauth/authorize?${new URLSearchParams(q as Record<string, string>).toString()}`
    redirect(`/auth/signin?callbackUrl=${encodeURIComponent(back)}`)
  }
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { name: true, email: true, isActive: true, role: true } })
  const { params, client } = check
  const denyUrl = redirectWith(params.redirectUri, { error: 'access_denied', state: params.state, iss: appOrigin() })

  if (!user?.isActive || !MCP_ROLES.includes(user.role)) {
    return (
      <Shell>
        <AppIcon size="lg" />
        <div>
          <h1 className="text-2xl font-bold text-dark-gray dark:text-white">Admins only</h1>
          <p className="mt-2 text-medium-gray">Only One-on-One super admins can connect the app to Claude. Ask an admin if you need this.</p>
        </div>
        <a
          href={denyUrl}
          className="inline-flex items-center justify-center h-12 rounded-xl border border-light-gray/60 dark:border-medium-gray/40 text-sm font-semibold text-dark-gray dark:text-white hover:bg-off-white dark:hover:bg-dark-gray"
        >
          Back to {client.name}
        </a>
      </Shell>
    )
  }

  return (
    <Shell>
      <div className="flex items-center gap-3">
        <AppIcon size="md" />
        <span className="text-medium-gray">→</span>
        <span className="text-sm font-semibold text-dark-gray dark:text-white">{client.name}</span>
      </div>
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-dark-gray dark:text-white">Allow {client.name} to read <span className="whitespace-nowrap">One-on-One?</span></h1>
        <p className="mt-2 text-sm text-medium-gray">
          Signed in as <span className="font-semibold text-dark-gray dark:text-white">{user.name || user.email}</span>. {client.name} will be able to read:
        </p>
      </div>
      <ul className="space-y-2.5">
        {ACCESS.map((a) => (
          <li key={a} className="flex gap-2.5 text-sm text-dark-gray dark:text-white/90">
            <Check className="w-4 h-4 mt-0.5 text-green-600 flex-none" aria-hidden="true" />
            {a}
          </li>
        ))}
      </ul>
      <p className="flex gap-2.5 text-xs leading-relaxed text-medium-gray">
        <ShieldCheck className="w-4 h-4 flex-none" aria-hidden="true" />
        Read-only: nothing can be changed. Every request is written to the audit log. Disconnect any time in Claude&apos;s connector settings.
      </p>
      <form method="post" action="/api/oauth/authorize" className="grid grid-cols-2 gap-3">
        {Object.entries({ ...q }).map(([k, v]) => (v === undefined ? null : <input key={k} type="hidden" name={k} value={v} />))}
        <input type="hidden" name="consent" value={consentToken(session.user.id, params)} />
        <button
          type="submit"
          name="decision"
          value="deny"
          className="h-12 rounded-xl border border-light-gray/60 dark:border-medium-gray/40 text-sm font-semibold text-dark-gray dark:text-white hover:bg-off-white dark:hover:bg-dark-gray"
        >
          Deny
        </button>
        <button type="submit" name="decision" value="allow" className="h-12 rounded-xl bg-orange text-white text-sm font-semibold hover:bg-orange-hover">
          Allow
        </button>
      </form>
    </Shell>
  )
}
