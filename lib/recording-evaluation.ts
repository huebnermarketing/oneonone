import { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { chatJson, getAiClient } from './ai'
import { RUBRIC, isEvaluation, normalizeEvaluation, normalizeSummary, type CompanySummary, type Evaluation } from './evaluation-rubric'

export * from './evaluation-rubric'

/**
 * Insights → Evaluation (super admins): each analysed recording is scored once on a fixed rubric and
 * cached on MeetingRecording.evaluation (cleared when the transcript / analysis changes). The tab shows a
 * per-meeting scorecard, flagged meetings and an AI company summary built from the stored evaluations
 * (never from raw transcripts). Transcripts can also be downloaded as one Markdown file for a Claude Project.
 */

/** Below this many words a transcript is not scored (silence, a test, a cut-off recording). */
export const MIN_WORDS = 60
/** Most meetings one evaluation view / summary / transcript file covers */
export const EVALUATION_MAX_MEETINGS = 500
/** Evaluations sent to the company summary (newest first) */
export const SUMMARY_MAX = 200

interface Turn {
  speaker: 'REPORTER' | 'EMPLOYEE'
  text: string
}

/** Transcript with names on each turn when speaker labels exist; plain text otherwise. */
export function readableTranscript(transcript: string, turns: unknown, managerName: string, employeeName: string): string {
  if (Array.isArray(turns) && turns.length > 0) {
    return (turns as Turn[])
      .filter((t) => t && typeof t.text === 'string')
      .map((t) => `${t.speaker === 'EMPLOYEE' ? employeeName : managerName}: ${t.text.trim()}`)
      .join('\n\n')
  }
  return transcript.trim()
}

export const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0)

const SYSTEM = `You review recorded one-on-one meetings between a manager and an employee for the company's leadership.
Score ONLY from what is said in the transcript. Never invent content. The transcript may mix English, Hindi and Gujarati; answer in English.

Rubric (each 1-5; 1 = absent or poor, 3 = adequate, 5 = excellent):
${RUBRIC.map((r) => `- ${r.key}: ${r.label}: ${r.hint}`).join('\n')}

Flag the meeting only when leadership or HR should look at it:
- "urgent": the employee talks about leaving, harassment, discrimination, a serious conflict, burnout or a health/safety concern, or the manager behaves unprofessionally
- "watch": clear disengagement, repeated unresolved blockers, low morale, a strained relationship
- "none": otherwise
Keep the flag reason factual and short (no quotes of personal details beyond what is needed).

Reply with JSON only:
{"scores":{"goals":n,"feedback":n,"actions":n,"engagement":n,"listening":n},
 "strengths":["max 3 short items"],"improvements":["max 3 short, practical coaching tips for the manager"],
 "flag":{"level":"none|watch|urgent","reason":"one sentence or empty"},
 "headline":"one line: what the meeting was about"}`

/** Score one meeting's recording and store it. Returns null when there is nothing to score. */
export async function evaluateMeeting(meetingId: string): Promise<Evaluation | null> {
  const m = await prisma.meeting.findUnique({
    where: { id: meetingId },
    select: {
      employee: { select: { name: true } },
      reporter: { select: { name: true } },
      recording: { select: { status: true, transcript: true, speakerTurns: true } },
    },
  })
  const rec = m?.recording
  if (!m || !rec || rec.status !== 'COMPLETED' || !rec.transcript) return null
  const managerName = m.reporter.name || 'Manager'
  const employeeName = m.employee.name || 'Employee'
  const body = readableTranscript(rec.transcript, rec.speakerTurns, managerName, employeeName)
  if (wordCount(body) < MIN_WORDS) return null

  const { client, config } = await getAiClient()
  const raw = await chatJson<unknown>(client, {
    model: config.chatModel,
    system: SYSTEM,
    user: `Manager: ${managerName}\nEmployee: ${employeeName}\n\nTranscript:\n---\n${body}\n---`,
    temperature: 0.2,
    maxTokens: 700,
  })
  const evaluation = normalizeEvaluation(raw)
  await prisma.meetingRecording.update({
    where: { meetingId },
    data: { evaluation: evaluation as unknown as Prisma.InputJsonValue, evaluatedAt: new Date() },
  })
  return evaluation
}

export interface EvaluationScope {
  from: Date
  to: Date
  departmentId?: string
}

/** Analysed recordings in the range (newest first), with their stored evaluation. No transcripts. */
export async function listEvaluationRows(scope: EvaluationScope) {
  const rows = await prisma.meeting.findMany({
    where: {
      meetingDate: { gte: scope.from, lte: scope.to },
      ...(scope.departmentId && { employee: { departmentId: scope.departmentId } }),
      recording: { status: 'COMPLETED', transcript: { not: null } },
    },
    select: {
      id: true,
      meetingDate: true,
      employee: { select: { name: true, title: true, department: { select: { name: true } } } },
      reporter: { select: { name: true } },
      recording: { select: { qualityScore: true, summary: true, evaluation: true, evaluatedAt: true, duration: true } },
    },
    orderBy: { meetingDate: 'desc' },
    take: EVALUATION_MAX_MEETINGS,
  })
  return rows.map((m) => ({
    meetingId: m.id,
    date: m.meetingDate.toISOString(),
    employee: m.employee.name ?? '',
    title: m.employee.title ?? '',
    department: m.employee.department?.name ?? '',
    manager: m.reporter.name ?? '',
    quality: m.recording?.qualityScore ?? null,
    minutes: m.recording?.duration ? Math.round(m.recording.duration / 60) : null,
    evaluation: isEvaluation(m.recording?.evaluation) ? (m.recording!.evaluation as unknown as Evaluation) : null,
    summary: m.recording?.summary ?? '',
  }))
}

export type EvaluationRow = Awaited<ReturnType<typeof listEvaluationRows>>[number]

/** Company-wide summary from stored evaluations + AI meeting summaries (never transcripts). */
export async function summarizeEvaluations(rows: EvaluationRow[]): Promise<CompanySummary> {
  const scored = rows.filter((r) => r.evaluation).slice(0, SUMMARY_MAX)
  if (scored.length === 0) throw new Error('Evaluate some recordings first')
  const lines = scored.map((r) =>
    JSON.stringify({
      date: r.date.slice(0, 10),
      department: r.department || 'Unassigned',
      overall: r.evaluation!.overall,
      scores: r.evaluation!.scores,
      flag: r.evaluation!.flag.level === 'none' ? undefined : r.evaluation!.flag,
      headline: r.evaluation!.headline,
      summary: r.summary.slice(0, 400),
    })
  )
  const { client, config } = await getAiClient()
  const raw = await chatJson<unknown>(client, {
    model: config.chatModel,
    system: `You brief company leadership on their managers' one-on-one meetings. Use ONLY the data given; never invent people, numbers or events. Do not name individual employees; refer to departments or patterns. Reply with JSON only:
{"overview":"3-4 sentences","themes":["recurring topics, max 6"],"concerns":["recurring employee concerns, max 6"],"morale":"1-2 sentences on morale and its direction over the period","risks":["risks leadership should act on, max 5"],"recommendations":["practical actions for leadership or managers, max 5"]}`,
    user: `${scored.length} evaluated one-on-ones (newest first):\n${lines.join('\n')}`,
    temperature: 0.3,
    maxTokens: 1200,
  })
  return normalizeSummary(raw)
}

/** All transcripts in the range as one Markdown file (for a Claude Project). */
export async function transcriptsMarkdown(scope: EvaluationScope, label: string): Promise<{ markdown: string; count: number }> {
  const rows = await prisma.meeting.findMany({
    where: {
      meetingDate: { gte: scope.from, lte: scope.to },
      ...(scope.departmentId && { employee: { departmentId: scope.departmentId } }),
      recording: { status: 'COMPLETED', transcript: { not: null } },
    },
    select: {
      id: true,
      meetingDate: true,
      employee: { select: { name: true, title: true, department: { select: { name: true } } } },
      reporter: { select: { name: true } },
      recording: { select: { transcript: true, speakerTurns: true, summary: true, qualityScore: true, evaluation: true } },
    },
    orderBy: { meetingDate: 'asc' },
    take: EVALUATION_MAX_MEETINGS,
  })
  const parts = [
    `# One-on-one transcripts: ${label}`,
    '',
    `${rows.length} recorded meetings. Confidential: internal leadership review only.`,
    '',
  ]
  for (const m of rows) {
    const managerName = m.reporter.name || 'Manager'
    const employeeName = m.employee.name || 'Employee'
    const ev = isEvaluation(m.recording?.evaluation) ? (m.recording!.evaluation as unknown as Evaluation) : null
    parts.push(
      '---',
      '',
      `## ${m.meetingDate.toISOString().slice(0, 10)}: ${employeeName} with ${managerName}`,
      '',
      `- Employee: ${employeeName}${m.employee.title ? ` (${m.employee.title})` : ''}`,
      `- Department: ${m.employee.department?.name ?? 'Unassigned'}`,
      `- Manager: ${managerName}`,
      ...(m.recording?.qualityScore != null ? [`- In-app quality score: ${m.recording.qualityScore}/100`] : []),
      ...(ev ? [`- Evaluation (1-5): overall ${ev.overall}; ${RUBRIC.map((r) => `${r.label} ${ev.scores[r.key]}`).join(', ')}`] : []),
      ...(m.recording?.summary ? ['', `**AI summary:** ${m.recording.summary}`] : []),
      '',
      '### Transcript',
      '',
      readableTranscript(m.recording?.transcript ?? '', m.recording?.speakerTurns, managerName, employeeName),
      ''
    )
  }
  return { markdown: parts.join('\n'), count: rows.length }
}

