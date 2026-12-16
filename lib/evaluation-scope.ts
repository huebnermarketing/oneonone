import { badRequest } from './api-errors'
import { endOfDayInTz, resolveTimeZone, startOfDayInTz } from './dates'
import type { EvaluationScope } from './recording-evaluation'

/** Longest range one evaluation view covers */
export const EVALUATION_MAX_DAYS = 366

/** Day keys in the viewer's zone → the instants the evaluation queries use. */
export function evaluationScope(q: { from: string; to: string; departmentId?: string }, timeZone: string | null | undefined): EvaluationScope {
  const tz = resolveTimeZone(timeZone)
  const from = startOfDayInTz(q.from, tz)
  const to = endOfDayInTz(q.to, tz)
  if (to.getTime() - from.getTime() > EVALUATION_MAX_DAYS * 86_400_000) throw badRequest('Pick a range of one year or less')
  return { from, to, ...(q.departmentId && { departmentId: q.departmentId }) }
}
