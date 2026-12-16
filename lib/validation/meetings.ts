import { z } from 'zod'
import { dateOnly, isoDate, meetingDuration, meetingDurationWithDefault, meetingLink, meetingType, optionalText, recurringFrequency, dayOfWeek, hhmm, uuid } from './common'

const zoomLinkRule = <T extends { meetingType?: 'IN_PERSON' | 'ZOOM' | null; meetingLink?: string | null }>(v: T, ctx: z.RefinementCtx) => {
  if (v.meetingType === 'ZOOM' && !v.meetingLink) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['meetingLink'], message: 'Zoom meeting invite link is required when scheduling over Zoom.' })
  }
}

export const listMeetingsQuery = z.object({
  start: isoDate.optional(),
  end: isoDate.optional(),
})

export const createMeetingSchema = z
  .object({
    employeeId: uuid,
    meetingDate: isoDate,
    durationMinutes: meetingDurationWithDefault,
    meetingType: meetingType.default('IN_PERSON'),
    meetingLink: meetingLink.nullish(),
  })
  .superRefine(zoomLinkRule)

export const updateMeetingSchema = z
  .object({
    meetingDate: isoDate.optional(),
    status: z.enum(['SCHEDULED', 'COMPLETED']).optional(),
    meetingType: meetingType.optional(),
    meetingLink: meetingLink.nullish(),
  })
  .superRefine(zoomLinkRule)

export const suggestMeetingSchema = z.object({
  meetingDate: isoDate,
  /** Omit to keep the meeting's current length */
  durationMinutes: meetingDuration.optional(),
})

export const rescheduleMeetingSchema = z.object({
  meetingDate: isoDate,
  /** Omit to keep the meeting's current length */
  durationMinutes: meetingDuration.optional(),
  reason: z.string().trim().max(500).optional(),
})

export const cancelMeetingSchema = z.object({
  reason: z.string().trim().max(500).optional(),
})

export const meetingNotesSchema = z.object({
  notes: z.string().max(50000).nullable(),
})

export const meetingFormSchema = z.object({
  draft: z.boolean().optional().default(false),
  checkInPersonal: optionalText(),
  checkInProfessional: optionalText(),
  priorityGoalProfessional: optionalText(),
  priorityGoalAgency: optionalText(),
  progressReport: optionalText(),
  goodNews: optionalText(),
  supportNeeded: optionalText(),
  priorityDiscussions: optionalText(),
  headsUp: optionalText(),
  anythingElse: optionalText(),
})

/** Owner/admin correction of submitted answers: any subset of the form fields */
export const meetingFormEditSchema = meetingFormSchema.omit({ draft: true })

export const attachmentQuery = z.object({ attachmentId: uuid.optional() })
export const attachmentDeleteQuery = z.object({ attachmentId: uuid })

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const createAttachmentSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  fileType: z.string().trim().min(1).max(255),
  fileSize: z.number().int().positive().max(MAX_ATTACHMENT_BYTES, 'File must be 10 MB or smaller'),
})

export const availabilityDateQuery = z.object({ date: dateOnly, /** Omit to use the meeting's own length */ duration: meetingDuration.optional() })

export const availabilityQuery = z.object({
  employeeId: uuid,
  date: dateOnly.optional(),
  duration: meetingDurationWithDefault,
})

export const recurringAvailabilityQuery = z.object({
  employeeId: uuid,
  dayOfWeek,
  timeOfDay: hhmm,
  frequency: recurringFrequency.default('BIWEEKLY'),
  duration: meetingDurationWithDefault,
})

export const processRecordingSchema = z.object({
  totalChunks: z.number().int().min(1).max(10000),
  duration: z.number().int().min(0).max(24 * 60 * 60).optional().default(0),
  language: z.string().trim().min(2).max(10).optional(),
  /** Multi-part recording: chunk ranges [start, end) to keep, in order (omit = one part, all chunks) */
  parts: z.array(z.object({ start: z.number().int().min(0), end: z.number().int().min(1) })).max(50).optional(),
})

export const reprocessRecordingSchema = z.object({
  /** Stage to restart from. Omit to redo the earliest stage whose output is missing. */
  from: z.enum(['TRANSCRIBE', 'ANALYZE']).optional(),
  language: z.string().trim().min(2).max(10).optional(),
})

/** GET /api/meetings/leave-days — Keka leave/holidays for a pair: the caller + employeeId, or a meeting's two people. */
export const leaveDaysQuery = z
  .object({
    employeeId: uuid.optional(),
    meetingId: uuid.optional(),
    from: dateOnly,
    to: dateOnly,
  })
  .refine((q) => !!q.employeeId !== !!q.meetingId, { message: 'Pass employeeId or meetingId' })
  .refine((q) => q.from <= q.to && (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= 62, { message: 'Range must be 0–62 days' })

/** GET /api/meetings/export — date range in the viewer's zone; the page's filters are read by parseFilters */
export const meetingExportQuery = z
  .object({ from: dateOnly, to: dateOnly })
  .refine((q) => q.from <= q.to, { message: 'From must be on or before To', path: ['to'] })

/** Upload a recording file: start */
export const recordingImportStartBody = z.object({ fileName: z.string().trim().min(1).max(255), size: z.number().int().positive() })
/** Upload a recording file: all chunks sent */
export const recordingImportCompleteBody = z.object({ language: z.string().trim().max(10).optional() })
export const recordingChunkQuery = z.object({ index: z.coerce.number().int().min(0).max(1000) })
/** Manual transcript */
export const manualTranscriptBody = z.object({ text: z.string().max(400_000), language: z.string().trim().max(10).optional() })
