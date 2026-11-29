import { requirePageRole } from '@/lib/auth-helpers'
import { UserRole } from '@prisma/client'
import { ScheduleMeetingClient } from './schedule-meeting-client'
import { getPolicies } from '@/lib/settings'
import { prisma } from '@/lib/prisma'

export default async function NewMeetingPage(props: { searchParams: Promise<{ type?: string | string[] }> }) {
  const user = await requirePageRole([UserRole.REPORTER, UserRole.SUPER_ADMIN])
  const { type } = await props.searchParams
  const [workHours, policies, people] = await Promise.all([
    prisma.user.findUnique({ where: { id: user.id }, select: { workDayStart: true, workDayEnd: true } }),
    getPolicies(),
    // Reporter: their direct reports. Admin: every active user except themselves.
    prisma.user.findMany({
      where: user.role === UserRole.SUPER_ADMIN ? { isActive: true, id: { not: user.id } } : { isActive: true, reportsToId: user.id },
      select: { id: true, name: true, email: true, department: { select: { name: true } } },
      orderBy: { name: 'asc' },
    }),
  ])

  return (
    <ScheduleMeetingClient
      employees={people.map((p) => ({ id: p.id, name: p.name, email: p.email, department: p.department?.name ?? null }))}
      initialMode={(Array.isArray(type) ? type[0] : type) === 'recurring' ? 'recurring' : 'one-time'}
      workDayStart={workHours?.workDayStart}
      workDayEnd={workHours?.workDayEnd}
      workingDays={policies.workingDays}
    />
  )
}
