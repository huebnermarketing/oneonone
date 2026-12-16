import { describe, it, expect, vi } from 'vitest'
import { prismaMock } from '../helpers/prisma-mock'

vi.mock('@/lib/ai', async (orig) => {
  const real = await orig<typeof import('@/lib/ai')>()
  return { ...real, getAiClient: vi.fn(async () => ({ client: {}, config: { chatModel: 'model-x' } })), chatJson: vi.fn() }
})

import {
  evaluateMeeting,
  listEvaluationRows,
  normalizeEvaluation,
  normalizeSummary,
  readableTranscript,
  summarizeEvaluations,
  transcriptsMarkdown,
  CLAUDE_PROMPT,
  type EvaluationRow,
} from '@/lib/recording-evaluation'
import { evaluationScope } from '@/lib/evaluation-scope'
import { chatJson } from '@/lib/ai'

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ')

describe('normalizeEvaluation', () => {
  it('clamps scores to 1–5, computes overall, keeps known flags', () => {
    const e = normalizeEvaluation({
      scores: { goals: 5, feedback: 9, actions: 0, engagement: '4', listening: 3.6 },
      strengths: ['clear goals', '', 'a', 'b', 'c'],
      improvements: 'not a list',
      flag: { level: 'urgent', reason: '  Employee mentions   looking for a new job ' },
      headline: 'Sprint review',
    })
    expect(e.scores).toEqual({ goals: 5, feedback: 5, actions: 1, engagement: 4, listening: 4 })
    expect(e.overall).toBe(3.8)
    expect(e.strengths).toEqual(['clear goals', 'a', 'b'])
    expect(e.improvements).toEqual([])
    expect(e.flag).toEqual({ level: 'urgent', reason: 'Employee mentions looking for a new job' })
  })
  it('garbage in → safe defaults; a flag without a reason is dropped', () => {
    const e = normalizeEvaluation('nonsense')
    expect(e.overall).toBe(1)
    expect(e.flag).toEqual({ level: 'none', reason: '' })
    expect(normalizeEvaluation({ flag: { level: 'watch', reason: '' } }).flag.level).toBe('none')
    expect(normalizeEvaluation({ flag: { level: 'panic', reason: 'x' } }).flag.level).toBe('none')
  })
})

describe('readableTranscript', () => {
  it('names each turn when speaker labels exist', () => {
    const turns = [{ speaker: 'REPORTER', text: 'How is it going?' }, { speaker: 'EMPLOYEE', text: 'Good. ' }]
    expect(readableTranscript('raw', turns, 'Ravi', 'Asha')).toBe('Ravi: How is it going?\n\nAsha: Good.')
    expect(readableTranscript(' raw text ', null, 'Ravi', 'Asha')).toBe('raw text')
  })
})

describe('evaluateMeeting', () => {
  const meeting = (transcript: string, status = 'COMPLETED') => ({
    employee: { name: 'Asha' },
    reporter: { name: 'Ravi' },
    recording: { status, transcript, speakerTurns: null },
  })

  it('skips missing, unfinished or too-short recordings without calling the AI', async () => {
    prismaMock.meeting.findUnique.mockResolvedValueOnce(null)
    expect(await evaluateMeeting('m1')).toBeNull()
    prismaMock.meeting.findUnique.mockResolvedValueOnce(meeting(words(500), 'ANALYZING'))
    expect(await evaluateMeeting('m1')).toBeNull()
    prismaMock.meeting.findUnique.mockResolvedValueOnce(meeting(words(20)))
    expect(await evaluateMeeting('m1')).toBeNull()
    expect(chatJson).not.toHaveBeenCalled()
  })

  it('scores with the chat model and stores the normalized result', async () => {
    prismaMock.meeting.findUnique.mockResolvedValueOnce(meeting(words(200)))
    vi.mocked(chatJson).mockResolvedValueOnce({ scores: { goals: 4, feedback: 4, actions: 4, engagement: 4, listening: 4 }, flag: { level: 'none' } })
    const e = await evaluateMeeting('m1')
    expect(e?.overall).toBe(4)
    const call = vi.mocked(chatJson).mock.calls[0][1]
    expect(call.model).toBe('model-x')
    expect(call.user).toContain('Manager: Ravi')
    expect(call.user).toContain('word199')
    const update = prismaMock.meetingRecording.update.mock.calls[0][0]
    expect(update.where).toEqual({ meetingId: 'm1' })
    expect(update.data.evaluation).toMatchObject({ overall: 4 })
    expect(update.data.evaluatedAt).toBeInstanceOf(Date)
  })
})

const ev = normalizeEvaluation({ scores: { goals: 3, feedback: 3, actions: 3, engagement: 3, listening: 3 }, headline: 'h', flag: { level: 'watch', reason: 'low morale' } })

describe('listEvaluationRows', () => {
  it('only analysed recordings in range (department optional), never transcripts', async () => {
    prismaMock.meeting.findMany.mockResolvedValue([
      {
        id: 'm1',
        meetingDate: new Date('2026-12-01T05:00:00Z'),
        employee: { name: 'Asha', title: null, department: { name: 'SaaS' } },
        reporter: { name: 'Ravi' },
        recording: { qualityScore: 72, summary: 's', evaluation: ev, evaluatedAt: new Date(), duration: 1500 },
      },
      {
        id: 'm2',
        meetingDate: new Date('2026-11-01T05:00:00Z'),
        employee: { name: 'Neha', title: 'QA', department: null },
        reporter: { name: 'Ravi' },
        recording: { qualityScore: null, summary: null, evaluation: { junk: true }, evaluatedAt: null, duration: null },
      },
    ])
    const scope = { from: new Date('2026-11-01T00:00:00Z'), to: new Date('2026-12-31T00:00:00Z'), departmentId: 'd1' }
    const rows = await listEvaluationRows(scope)
    const arg = prismaMock.meeting.findMany.mock.calls[0][0]
    expect(arg.where).toEqual({
      meetingDate: { gte: scope.from, lte: scope.to },
      employee: { departmentId: 'd1' },
      recording: { status: 'COMPLETED', transcript: { not: null } },
    })
    expect(arg.select.recording.select).not.toHaveProperty('transcript')
    expect(rows[0]).toMatchObject({ meetingId: 'm1', department: 'SaaS', quality: 72, minutes: 25, evaluation: ev })
    expect(rows[1]).toMatchObject({ department: '', evaluation: null, summary: '' })
  })
})

describe('summarizeEvaluations', () => {
  it('sends only evaluated rows (no transcripts) and normalizes the answer', async () => {
    const row = (id: string, evaluation: typeof ev | null) =>
      ({ meetingId: id, date: '2026-12-01T05:00:00.000Z', employee: 'Asha', title: '', department: 'SaaS', manager: 'Ravi', quality: 70, minutes: 20, evaluation, summary: 'talked about goals' }) as EvaluationRow
    vi.mocked(chatJson).mockResolvedValueOnce({ overview: 'ok', themes: ['a'], risks: 'x' })
    const s = await summarizeEvaluations([row('m1', ev), row('m2', null)])
    expect(s).toEqual({ overview: 'ok', themes: ['a'], concerns: [], morale: '', risks: [], recommendations: [] })
    const user = vi.mocked(chatJson).mock.calls[0][1].user
    expect(user).toContain('1 evaluated')
    expect(user).toContain('low morale')
    expect(user).not.toContain('Asha')
    await expect(summarizeEvaluations([row('m2', null)])).rejects.toThrow('Evaluate some recordings first')
  })
  it('normalizeSummary caps lists', () => {
    expect(normalizeSummary({ themes: Array(10).fill('t') }).themes).toHaveLength(6)
  })
})

describe('transcriptsMarkdown', () => {
  it('one section per meeting with names, scores, summary and transcript', async () => {
    prismaMock.meeting.findMany.mockResolvedValue([
      {
        id: 'm1',
        meetingDate: new Date('2026-12-01T05:00:00Z'),
        employee: { name: 'Asha', title: 'Developer', department: { name: 'SaaS' } },
        reporter: { name: 'Ravi' },
        recording: { transcript: 'hello there', speakerTurns: [{ speaker: 'EMPLOYEE', text: 'Hi Ravi' }], summary: 'Sprint chat', qualityScore: 80, evaluation: ev },
      },
    ])
    const { markdown, count } = await transcriptsMarkdown({ from: new Date(), to: new Date() }, 'Dec')
    expect(count).toBe(1)
    expect(markdown).toContain('# One-on-one transcripts: Dec')
    expect(markdown).toContain('## 2026-12-01: Asha with Ravi')
    expect(markdown).toContain('- Department: SaaS')
    expect(markdown).toContain('overall 3')
    expect(markdown).toContain('**AI summary:** Sprint chat')
    expect(markdown).toContain('Asha: Hi Ravi')
    expect(CLAUDE_PROMPT).toContain('Flagged meetings')
  })
})

describe('evaluationScope', () => {
  it('turns day keys into the viewer-zone day bounds and caps the range', () => {
    const s = evaluationScope({ from: '2026-12-01', to: '2026-12-31' }, 'Asia/Kolkata')
    expect(s.from.toISOString()).toBe('2026-11-30T18:30:00.000Z')
    expect(s.to.toISOString()).toBe('2026-12-31T18:29:59.999Z')
    expect(() => evaluationScope({ from: '2025-01-01', to: '2026-12-31' }, 'UTC')).toThrow('one year')
  })
})
