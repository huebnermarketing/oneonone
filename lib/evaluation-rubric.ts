/**
 * Client-safe part of Insights → Evaluation: the rubric, result types and normalizers, the Claude prompt.
 * Server code (scoring, queries, transcript file) is in lib/recording-evaluation.ts.
 */

export const RUBRIC = [
  { key: 'goals', label: 'Goals & progress', hint: 'Work goals, progress and blockers were discussed concretely' },
  { key: 'feedback', label: 'Feedback quality', hint: 'Specific, balanced, two-way feedback (not generic praise or only criticism)' },
  { key: 'actions', label: 'Action items', hint: 'Clear next steps with an owner and timing were agreed' },
  { key: 'engagement', label: 'Employee engagement', hint: 'The employee spoke openly, raised topics, sounded involved' },
  { key: 'listening', label: 'Manager listening', hint: 'The manager asked questions, listened, did not dominate' },
] as const

export type RubricKey = (typeof RUBRIC)[number]['key']
export type FlagLevel = 'none' | 'watch' | 'urgent'

export interface Evaluation {
  scores: Record<RubricKey, number>
  /** Average of the rubric, one decimal (1–5) */
  overall: number
  strengths: string[]
  improvements: string[]
  flag: { level: FlagLevel; reason: string }
  /** One line: what this meeting was about */
  headline: string
}

/** Meetings scored per request (in parallel) — keeps each call well under proxy timeouts */
export const SCORE_BATCH = 3

const clamp = (n: unknown, lo: number, hi: number) => {
  const v = Math.round(Number(n))
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo
}
const text = (v: unknown, max = 240) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '')
const list = (v: unknown, n = 3) => (Array.isArray(v) ? v.map((x) => text(x)).filter(Boolean).slice(0, n) : [])

/** Whatever the model returned → a valid Evaluation (scores 1–5, overall computed here, known flag levels). */
export function normalizeEvaluation(raw: unknown): Evaluation {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const s = (r.scores && typeof r.scores === 'object' ? r.scores : {}) as Record<string, unknown>
  const scores = Object.fromEntries(RUBRIC.map(({ key }) => [key, clamp(s[key], 1, 5)])) as Record<RubricKey, number>
  const overall = Math.round((RUBRIC.reduce((n, { key }) => n + scores[key], 0) / RUBRIC.length) * 10) / 10
  const f = (r.flag && typeof r.flag === 'object' ? r.flag : {}) as Record<string, unknown>
  const level: FlagLevel = f.level === 'urgent' || f.level === 'watch' ? f.level : 'none'
  const reason = text(f.reason)
  return {
    scores,
    overall,
    strengths: list(r.strengths),
    improvements: list(r.improvements),
    flag: { level: level !== 'none' && !reason ? 'none' : level, reason: level === 'none' ? '' : reason },
    headline: text(r.headline, 160),
  }
}

export function isEvaluation(v: unknown): v is Evaluation {
  return !!v && typeof v === 'object' && 'scores' in v && 'overall' in v && 'flag' in v
}

export interface CompanySummary {
  overview: string
  themes: string[]
  concerns: string[]
  morale: string
  risks: string[]
  recommendations: string[]
}

export function normalizeSummary(raw: unknown): CompanySummary {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    overview: text(r.overview, 900),
    themes: list(r.themes, 6),
    concerns: list(r.concerns, 6),
    morale: text(r.morale, 400),
    risks: list(r.risks, 5),
    recommendations: list(r.recommendations, 5),
  }
}

/** Prompt for a Claude Project holding the transcript file (copied from the Evaluation tab). */
export const CLAUDE_PROMPT = `The attached file holds our recorded one-on-one meetings (manager with employee), with transcripts, an AI summary and rubric scores.

Please evaluate them for leadership:
1. Company summary: recurring themes, employee concerns, morale and how it changes over the period.
2. Manager by manager: how well each runs one-on-ones (goals and progress, feedback quality, action items, employee engagement, listening), with one strength and one coaching tip each.
3. Flagged meetings: any that need HR or leadership attention (attrition risk, conflict, burnout, unprofessional behaviour), with date, people and why.
4. Top 5 actions leadership should take.

Use only what is in the file. Quote briefly where it helps, and say when the evidence is thin.`

/** A row of the Evaluation tab, as GET /api/evaluation returns it */
export interface EvaluationRowView {
  meetingId: string
  date: string
  employee: string
  title: string
  department: string
  manager: string
  quality: number | null
  minutes: number | null
  evaluation: Evaluation | null
  summary: string
}
