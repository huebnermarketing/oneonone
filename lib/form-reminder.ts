import { prisma } from './prisma'
import * as notify from './notify'
import { createAuditLog } from './audit'
import { getPolicies } from './settings'
import { canManageMeeting, type ActorRef } from './meeting-access'
import { ApiError, badRequest, forbidden, notFound } from './api-errors'

/** A manual nudge for the same meeting at most this often. */
export const REMIND_COOLDOWN_HOURS = 6
export const FORM_REMINDER_ENTITY = 'MeetingFormReminder'

/**
 * The meeting owner (or an admin) nudges the employee to fill the check-in form now, from the
 * Meetings list. In-app always, email when reminders are on. Also marks the automatic cron
 * reminder as sent so the employee is not nudged twice.
 */
export async function sendFormReminderNow(meetingId: string, actor: ActorRef, now = new Date()) {
  const meeting = await prisma.meeting.findUnique({
    where: { id: meetingId },
    select: {
      id: true,
      employeeId: true,
      reporterId: true,
      status: true,
      meetingDate: true,
      formSubmittedAt: true,
      employee: { select: { id: true, name: true, email: true, isActive: true } },
      reporter: { select: { name: true } },
    },
  })
  if (!meeting) throw notFound('Meeting')
  if (!canManageMeeting(actor, meeting)) throw forbidden('Only the meeting owner or an admin can send a reminder')
  if (meeting.status !== 'SCHEDULED' || meeting.meetingDate.getTime() < now.getTime()) throw badRequest('Reminders are only for upcoming meetings')
  if (meeting.formSubmittedAt) throw badRequest('The check-in form is already submitted')
  if (!meeting.employee.isActive) throw badRequest('This employee is no longer active')

  const recent = await prisma.auditLog.findFirst({
    where: { entityType: FORM_REMINDER_ENTITY, entityId: meeting.id, createdAt: { gte: new Date(now.getTime() - REMIND_COOLDOWN_HOURS * 3_600_000) } },
    select: { id: true },
  })
  if (recent) throw new ApiError(429, `A reminder was already sent in the last ${REMIND_COOLDOWN_HOURS} hours`)

  const { enableEmailReminders } = await getPolicies()
  const result = await notify.formReminder({
    meetingId: meeting.id,
    date: meeting.meetingDate,
    employee: meeting.employee,
    reporterName: meeting.reporter.name,
    email: enableEmailReminders,
  })
  await prisma.meeting.update({ where: { id: meeting.id }, data: { formReminderSent: true } })
  await createAuditLog({ userId: actor.id, action: 'UPDATE', entityType: FORM_REMINDER_ENTITY, entityId: meeting.id, details: { failures: result.failures } })
  return { ok: result.ok, failures: result.failures }
}
