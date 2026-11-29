import { describe, it, expect, vi } from 'vitest'
import { UserRole } from '@prisma/client'
import { prismaMock } from '../helpers/prisma-mock'

vi.mock('@/lib/notify', () => ({ formReminder: vi.fn(async () => ({ ok: true, failures: [] })) }))
vi.mock('@/lib/settings', () => ({ getPolicies: vi.fn(async () => ({ enableEmailReminders: true })) }))

import { sendFormReminderNow, FORM_REMINDER_ENTITY } from '@/lib/form-reminder'
import * as notify from '@/lib/notify'

const now = new Date('2026-11-30T10:00:00Z')
const row = (extra: Record<string, unknown> = {}) => ({
  id: 'm1',
  employeeId: 'e',
  reporterId: 'r',
  status: 'SCHEDULED',
  meetingDate: new Date('2026-12-01T05:00:00Z'),
  formSubmittedAt: null,
  employee: { id: 'e', name: 'Asha', email: 'asha@test.com', isActive: true },
  reporter: { name: 'Ravi' },
  ...extra,
})
const owner = { id: 'r', role: UserRole.REPORTER }

describe('sendFormReminderNow', () => {
  it('nudges the employee, marks the cron reminder sent and audits it', async () => {
    prismaMock.meeting.findUnique.mockResolvedValue(row())
    prismaMock.auditLog.findFirst.mockResolvedValue(null)

    expect(await sendFormReminderNow('m1', owner, now)).toEqual({ ok: true, failures: [] })
    expect(vi.mocked(notify.formReminder).mock.calls[0][0]).toMatchObject({ meetingId: 'm1', reporterName: 'Ravi', email: true })
    expect(prismaMock.meeting.update).toHaveBeenCalledWith({ where: { id: 'm1' }, data: { formReminderSent: true } })
    expect(prismaMock.auditLog.create.mock.calls[0][0].data).toMatchObject({ entityType: FORM_REMINDER_ENTITY, entityId: 'm1', userId: 'r' })
  })

  it('only the owner or an admin, only for upcoming unsubmitted forms', async () => {
    prismaMock.meeting.findUnique.mockResolvedValue(row())
    await expect(sendFormReminderNow('m1', { id: 'x', role: UserRole.REPORTER }, now)).rejects.toMatchObject({ status: 403 })
    await expect(sendFormReminderNow('m1', { id: 'e', role: UserRole.EMPLOYEE }, now)).rejects.toMatchObject({ status: 403 })

    prismaMock.meeting.findUnique.mockResolvedValue(row({ formSubmittedAt: now }))
    await expect(sendFormReminderNow('m1', owner, now)).rejects.toMatchObject({ status: 400 })
    prismaMock.meeting.findUnique.mockResolvedValue(row({ meetingDate: new Date('2026-11-29T10:00:00Z') }))
    await expect(sendFormReminderNow('m1', owner, now)).rejects.toMatchObject({ status: 400 })
    expect(notify.formReminder).not.toHaveBeenCalled()
  })

  it('at most once every 6 hours per meeting', async () => {
    prismaMock.meeting.findUnique.mockResolvedValue(row())
    prismaMock.auditLog.findFirst.mockResolvedValue({ id: 'log' })
    await expect(sendFormReminderNow('m1', { id: 'a', role: UserRole.SUPER_ADMIN }, now)).rejects.toMatchObject({ status: 429 })
    expect(prismaMock.auditLog.findFirst.mock.calls[0][0].where.createdAt).toEqual({ gte: new Date('2026-11-30T04:00:00Z') })
  })
})
