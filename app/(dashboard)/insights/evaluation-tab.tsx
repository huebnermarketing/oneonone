'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, Check, ChevronDown, Copy, Download, FileText, Flag, Loader2, Sparkles, Square } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useToast } from '@/components/ui/toast'
import { useFormat } from '@/components/providers/timezone-provider'
import { CLAUDE_PROMPT, RUBRIC, SCORE_BATCH, type CompanySummary, type EvaluationRowView as EvaluationRow } from '@/lib/evaluation-rubric'

/**
 * Insights → Evaluation (super admins). Scores recordings on a fixed rubric (cached per recording), then shows
 * flagged meetings, a per-meeting scorecard and an AI company summary; transcripts can be downloaded for a
 * Claude Project. Date range + department come from the page's filter bar.
 */

type Sort = 'newest' | 'lowest' | 'highest'

const scoreTone = (n: number) =>
  n >= 4 ? 'bg-green-500/10 text-green-700 dark:text-green-400' : n >= 3 ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300' : 'bg-red-500/10 text-red-700 dark:text-red-400'

function Score({ value, strong }: { value: number; strong?: boolean }) {
  return (
    <span className={cn('inline-flex items-center justify-center min-w-8 h-7 px-1.5 rounded-lg text-sm tabular-nums', strong ? 'font-bold' : 'font-semibold', scoreTone(value))}>
      {strong ? value.toFixed(1) : value}
    </span>
  )
}

function FlagBadge({ level }: { level: 'watch' | 'urgent' }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 h-6 px-2 rounded-full text-xs font-bold',
        level === 'urgent' ? 'bg-red-500/10 text-red-700 dark:text-red-400' : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
      )}
    >
      <Flag className="w-3 h-3" aria-hidden="true" />
      {level === 'urgent' ? 'Urgent' : 'Watch'}
    </span>
  )
}

const card = 'rounded-2xl bg-white dark:bg-charcoal border border-off-white dark:border-medium-gray/20'

export function EvaluationTab({ from, to, departmentId }: { from: string; to: string; departmentId: string }) {
  const f = useFormat()
  const { toastError, toastSuccess } = useToast()
  const [rows, setRows] = useState<EvaluationRow[]>([])
  const [limited, setLimited] = useState(false)
  const [loading, setLoading] = useState(true)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const stopRef = useRef(false)
  const [summary, setSummary] = useState<{ summary: CompanySummary; basedOn: number } | null>(null)
  const [summarizing, setSummarizing] = useState(false)
  const [sort, setSort] = useState<Sort>('newest')
  const [open, setOpen] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [downloading, setDownloading] = useState(false)

  const query = useMemo(() => {
    const q = new URLSearchParams({ from, to })
    if (departmentId) q.set('departmentId', departmentId)
    return q.toString()
  }, [from, to, departmentId])

  const load = useCallback(async () => {
    setLoading(true)
    setSummary(null)
    try {
      const res = await fetch(`/api/evaluation?${query}`)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || 'Could not load recordings')
      setRows(body.rows)
      setLimited(!!body.limited)
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Could not load recordings')
    } finally {
      setLoading(false)
    }
  }, [query, toastError])

  useEffect(() => {
    if (from && to && from <= to) load()
  }, [from, to, load])

  const pending = rows.filter((r) => !r.evaluation)
  const scored = rows.filter((r) => r.evaluation)
  const flagged = scored
    .filter((r) => r.evaluation!.flag.level !== 'none')
    .sort((a, b) => (a.evaluation!.flag.level === b.evaluation!.flag.level ? b.date.localeCompare(a.date) : a.evaluation!.flag.level === 'urgent' ? -1 : 1))
  const avg = scored.length ? Math.round((scored.reduce((n, r) => n + r.evaluation!.overall, 0) / scored.length) * 10) / 10 : null

  const sorted = useMemo(() => {
    const list = [...rows]
    if (sort === 'newest') return list.sort((a, b) => b.date.localeCompare(a.date))
    const val = (r: EvaluationRow) => r.evaluation?.overall ?? (sort === 'lowest' ? 99 : -1)
    return list.sort((a, b) => (sort === 'lowest' ? val(a) - val(b) : val(b) - val(a)))
  }, [rows, sort])

  const evaluateAll = async () => {
    const ids = pending.map((r) => r.meetingId)
    stopRef.current = false
    setProgress({ done: 0, total: ids.length })
    let failed = 0
    for (let i = 0; i < ids.length && !stopRef.current; i += SCORE_BATCH) {
      const batch = ids.slice(i, i + SCORE_BATCH)
      try {
        const res = await fetch('/api/evaluation/score', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ meetingIds: batch }),
        })
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error || 'Evaluation failed')
        const byId = new Map<string, EvaluationRow['evaluation']>(
          (body.results as { meetingId: string; evaluation: EvaluationRow['evaluation'] }[]).map((r) => [r.meetingId, r.evaluation])
        )
        failed += batch.filter((id) => !byId.get(id)).length
        setRows((prev) => prev.map((r) => (byId.get(r.meetingId) ? { ...r, evaluation: byId.get(r.meetingId)! } : r)))
      } catch (err) {
        toastError(err instanceof Error ? err.message : 'Evaluation failed')
        break
      }
      setProgress({ done: Math.min(i + batch.length, ids.length), total: ids.length })
    }
    setProgress(null)
    if (failed > 0) toastError(`${failed} recording${failed === 1 ? '' : 's'} could not be scored (too short or no clear conversation).`)
    else if (!stopRef.current) toastSuccess('Recordings evaluated')
  }

  const summarize = async () => {
    setSummarizing(true)
    try {
      const res = await fetch('/api/evaluation/summary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to, ...(departmentId && { departmentId }) }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || 'Could not build the summary')
      setSummary({ summary: body.summary, basedOn: body.basedOn })
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Could not build the summary')
    } finally {
      setSummarizing(false)
    }
  }

  const downloadTranscripts = async () => {
    setDownloading(true)
    try {
      const res = await fetch(`/api/evaluation/transcripts?${query}`)
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.error || 'Download failed')
      }
      const url = URL.createObjectURL(await res.blob())
      const a = document.createElement('a')
      a.href = url
      a.download = `one-on-one-transcripts-${from}-to-${to}.md`
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Download failed')
    } finally {
      setDownloading(false)
    }
  }

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(CLAUDE_PROMPT)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toastError('Could not copy. Select the prompt text and copy it instead.')
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="w-8 h-8 text-orange animate-spin" aria-label="Loading" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Status + run */}
      <section className={cn(card, 'p-5 sm:p-6 flex flex-wrap items-center justify-between gap-5')}>
        <dl className="flex flex-wrap gap-x-10 gap-y-3">
          {[
            ['Recordings', rows.length],
            ['Evaluated', scored.length],
            ['Flagged', flagged.length],
            ['Average score', avg === null ? '—' : `${avg.toFixed(1)} / 5`],
          ].map(([label, value]) => (
            <div key={label as string}>
              <dt className="text-xs font-semibold uppercase tracking-wide text-medium-gray">{label}</dt>
              <dd className="mt-1 text-2xl font-bold tabular-nums text-dark-gray dark:text-white">{value}</dd>
            </div>
          ))}
        </dl>
        {progress ? (
          <div className="flex items-center gap-4 min-w-[260px] flex-1 sm:flex-none">
            <div className="flex-1">
              <p className="text-sm font-medium text-dark-gray dark:text-white" role="status">
                Evaluating {progress.done} of {progress.total}…
              </p>
              <div className="mt-2 h-2 rounded-full bg-off-white dark:bg-dark-gray overflow-hidden">
                <div className="h-full bg-orange transition-[width] duration-500" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }} />
              </div>
            </div>
            <button
              type="button"
              onClick={() => (stopRef.current = true)}
              className="inline-flex items-center gap-2 h-10 px-4 rounded-xl border border-light-gray/60 dark:border-medium-gray/40 text-sm font-semibold text-dark-gray dark:text-white hover:bg-off-white dark:hover:bg-dark-gray"
            >
              <Square className="w-3.5 h-3.5" aria-hidden="true" />
              Stop
            </button>
          </div>
        ) : pending.length > 0 ? (
          <div className="flex flex-col items-start sm:items-end gap-1.5">
            <button
              type="button"
              onClick={evaluateAll}
              className="inline-flex items-center gap-2 h-11 px-5 rounded-xl bg-orange text-white text-sm font-semibold hover:bg-orange-hover transition-colors focus-visible:ring-2 focus-visible:ring-orange/50 focus-visible:ring-offset-2 focus-visible:outline-none"
            >
              <Sparkles className="w-4 h-4" aria-hidden="true" />
              Evaluate {pending.length} recording{pending.length === 1 ? '' : 's'}
            </button>
            <span className="text-xs text-medium-gray">Scores are saved; next time only new recordings are evaluated.</span>
          </div>
        ) : rows.length > 0 ? (
          <span className="inline-flex items-center gap-2 text-sm font-medium text-green-700 dark:text-green-400">
            <Check className="w-4 h-4" aria-hidden="true" />
            Every recording in this range is evaluated
          </span>
        ) : null}
      </section>

      {limited && (
        <p className="text-sm text-amber-700 dark:text-amber-300">Showing the newest 500 recordings. Narrow the dates or pick a department to see the rest.</p>
      )}

      {rows.length === 0 ? (
        <div className={cn(card, 'p-10 text-center')}>
          <FileText className="w-10 h-10 text-light-gray mx-auto mb-3" aria-hidden="true" />
          <p className="font-semibold text-dark-gray dark:text-white">No analysed recordings in this range</p>
          <p className="mt-1 text-sm text-medium-gray">Pick a wider date range or another department.</p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            {/* Company summary */}
            <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="eval-summary">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <h2 id="eval-summary" className="text-lg font-semibold text-dark-gray dark:text-white">
                  Company summary
                </h2>
                <button
                  type="button"
                  onClick={summarize}
                  disabled={summarizing || scored.length === 0 || !!progress}
                  className="inline-flex items-center gap-2 h-10 px-4 rounded-xl border border-light-gray/60 dark:border-medium-gray/40 text-sm font-semibold text-dark-gray dark:text-white hover:bg-off-white dark:hover:bg-dark-gray disabled:opacity-50"
                >
                  {summarizing ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Sparkles className="w-4 h-4" aria-hidden="true" />}
                  {summary ? 'Refresh' : 'Generate summary'}
                </button>
              </div>
              {summary ? (
                <div className="space-y-4 text-sm text-dark-gray dark:text-white/90">
                  <p className="leading-relaxed">{summary.summary.overview}</p>
                  {summary.summary.morale && (
                    <p>
                      <span className="font-semibold">Morale: </span>
                      {summary.summary.morale}
                    </p>
                  )}
                  {(
                    [
                      ['Recurring themes', summary.summary.themes],
                      ['Employee concerns', summary.summary.concerns],
                      ['Risks', summary.summary.risks],
                      ['Recommended actions', summary.summary.recommendations],
                    ] as const
                  )
                    .filter(([, items]) => items.length > 0)
                    .map(([title, items]) => (
                      <div key={title}>
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-medium-gray mb-1.5">{title}</h3>
                        <ul className="list-disc pl-5 space-y-1">
                          {items.map((t, i) => (
                            <li key={i}>{t}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  <p className="text-xs text-medium-gray">Based on {summary.basedOn} evaluated meetings. AI-generated: check before acting on it.</p>
                </div>
              ) : (
                <p className="text-sm text-medium-gray">
                  {scored.length === 0
                    ? 'Evaluate the recordings first; the summary is built from their scores and AI summaries.'
                    : `Themes, concerns, morale and risks across ${scored.length} evaluated meetings.`}
                </p>
              )}
            </section>

            {/* Flagged */}
            <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="eval-flagged">
              <h2 id="eval-flagged" className="text-lg font-semibold text-dark-gray dark:text-white mb-4 flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-500" aria-hidden="true" />
                Flagged meetings
              </h2>
              {flagged.length === 0 ? (
                <p className="text-sm text-medium-gray">{scored.length === 0 ? 'Shown after evaluation.' : 'Nothing flagged in the evaluated meetings.'}</p>
              ) : (
                <ul className="divide-y divide-off-white dark:divide-medium-gray/20 -my-2">
                  {flagged.map((r) => (
                    <li key={r.meetingId} className="py-3 flex items-start gap-3">
                      <FlagBadge level={r.evaluation!.flag.level as 'watch' | 'urgent'} />
                      <div className="min-w-0 flex-1">
                        <Link href={`/meetings/${r.meetingId}`} className="text-sm font-semibold text-dark-gray dark:text-white hover:underline">
                          {r.employee} × {r.manager}
                        </Link>
                        <p className="text-xs text-medium-gray">
                          {f.date(r.date, 'short')}
                          {r.department && ` · ${r.department}`}
                        </p>
                        <p className="mt-1 text-sm text-dark-gray/80 dark:text-white/80">{r.evaluation!.flag.reason}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {/* Scorecard */}
          <section className={cn(card, 'overflow-hidden')} aria-labelledby="eval-scorecard">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 sm:px-6 py-4 border-b border-off-white dark:border-medium-gray/20">
              <h2 id="eval-scorecard" className="text-lg font-semibold text-dark-gray dark:text-white">
                Meeting scorecard
              </h2>
              <label className="flex items-center gap-2 text-sm text-medium-gray">
                Sort
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value as Sort)}
                  className="h-9 rounded-lg border-0 bg-off-white dark:bg-dark-gray py-0 pl-3 pr-8 text-[13px] text-dark-gray dark:text-white focus:ring-2 focus:ring-orange/40"
                >
                  <option value="newest">Newest first</option>
                  <option value="lowest">Lowest score first</option>
                  <option value="highest">Highest score first</option>
                </select>
              </label>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] text-sm">
                <thead>
                  <tr className="text-left text-xs font-semibold uppercase tracking-wide text-medium-gray">
                    <th className="px-5 sm:px-6 py-3">Meeting</th>
                    {RUBRIC.map((r) => (
                      <th key={r.key} className="px-2 py-3 text-center" title={r.hint}>
                        {r.label}
                      </th>
                    ))}
                    <th className="px-2 py-3 text-center">Overall</th>
                    <th className="px-3 py-3">Flag</th>
                    <th className="px-3 py-3 w-10">
                      <span className="sr-only">Details</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-off-white dark:divide-medium-gray/20">
                  {sorted.map((r) => {
                    const e = r.evaluation
                    const isOpen = open === r.meetingId
                    return (
                      <Fragment key={r.meetingId}>
                        <tr className="align-middle hover:bg-off-white/60 dark:hover:bg-dark-gray/40">
                          <td className="px-5 sm:px-6 py-3 min-w-[260px]">
                            <Link href={`/meetings/${r.meetingId}`} className="font-semibold text-dark-gray dark:text-white hover:underline">
                              {r.employee} × {r.manager}
                            </Link>
                            <p className="text-xs text-medium-gray">
                              {f.date(r.date, 'short')}
                              {r.department && ` · ${r.department}`}
                              {r.minutes ? ` · ${r.minutes} min` : ''}
                            </p>
                            {e?.headline && <p className="mt-0.5 text-xs text-dark-gray/70 dark:text-white/70 line-clamp-1">{e.headline}</p>}
                          </td>
                          {e ? (
                            <>
                              {RUBRIC.map((k) => (
                                <td key={k.key} className="px-2 py-3 text-center">
                                  <Score value={e.scores[k.key]} />
                                </td>
                              ))}
                              <td className="px-2 py-3 text-center">
                                <Score value={e.overall} strong />
                              </td>
                              <td className="px-3 py-3">{e.flag.level !== 'none' ? <FlagBadge level={e.flag.level} /> : <span className="text-medium-gray">—</span>}</td>
                              <td className="px-3 py-3">
                                <button
                                  type="button"
                                  aria-label={isOpen ? 'Hide details' : 'Show details'}
                                  aria-expanded={isOpen}
                                  onClick={() => setOpen(isOpen ? null : r.meetingId)}
                                  className="p-1.5 rounded-lg text-medium-gray hover:bg-off-white dark:hover:bg-dark-gray"
                                >
                                  <ChevronDown className={cn('w-4 h-4 transition-transform', isOpen && 'rotate-180')} aria-hidden="true" />
                                </button>
                              </td>
                            </>
                          ) : (
                            <td colSpan={RUBRIC.length + 3} className="px-2 py-3 text-medium-gray">
                              Not evaluated yet
                            </td>
                          )}
                        </tr>
                        {e && isOpen && (
                          <tr className="bg-off-white/50 dark:bg-dark-gray/30">
                            <td colSpan={RUBRIC.length + 4} className="px-5 sm:px-6 py-4">
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-sm">
                                <div>
                                  <h3 className="text-xs font-semibold uppercase tracking-wide text-medium-gray mb-1.5">What went well</h3>
                                  <ul className="list-disc pl-5 space-y-1 text-dark-gray dark:text-white/90">
                                    {(e.strengths.length ? e.strengths : ['—']).map((t, i) => (
                                      <li key={i}>{t}</li>
                                    ))}
                                  </ul>
                                </div>
                                <div>
                                  <h3 className="text-xs font-semibold uppercase tracking-wide text-medium-gray mb-1.5">Coaching tips for the manager</h3>
                                  <ul className="list-disc pl-5 space-y-1 text-dark-gray dark:text-white/90">
                                    {(e.improvements.length ? e.improvements : ['—']).map((t, i) => (
                                      <li key={i}>{t}</li>
                                    ))}
                                  </ul>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {/* Claude */}
      <section className={cn(card, 'p-5 sm:p-6')} aria-labelledby="eval-claude">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-[1_1_420px]">
            <h2 id="eval-claude" className="text-lg font-semibold text-dark-gray dark:text-white">
              Review the transcripts in Claude
            </h2>
            <p className="mt-1 text-sm text-medium-gray">
              For deeper questions than the scorecard answers. Use the company Claude account only: transcripts are confidential.
            </p>
            <ol className="mt-4 space-y-2 text-sm text-dark-gray dark:text-white/90 list-decimal pl-5">
              <li>Download the transcripts for this range (one Markdown file with each meeting&apos;s people, scores, AI summary and transcript).</li>
              <li>
                In Claude, create a Project (for example &ldquo;1:1 review {from} to {to}&rdquo;) and add the file to the Project&apos;s knowledge.
              </li>
              <li>Start a chat in that Project, paste the prompt below, and ask follow-up questions from there.</li>
            </ol>
          </div>
          <button
            type="button"
            onClick={downloadTranscripts}
            disabled={downloading || rows.length === 0}
            className="inline-flex items-center gap-2 h-11 px-5 rounded-xl border border-light-gray/60 dark:border-medium-gray/40 text-sm font-semibold text-dark-gray dark:text-white hover:bg-off-white dark:hover:bg-dark-gray disabled:opacity-50 flex-none"
          >
            {downloading ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Download className="w-4 h-4" aria-hidden="true" />}
            Download transcripts (.md)
          </button>
        </div>
        <div className="mt-5 rounded-xl bg-off-white dark:bg-dark-gray p-4">
          <div className="flex items-center justify-between gap-3 mb-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-medium-gray">Prompt</span>
            <button
              type="button"
              onClick={copyPrompt}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-semibold text-dark-gray dark:text-white hover:bg-white dark:hover:bg-charcoal"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-green-600" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy prompt'}
            </button>
          </div>
          <pre className="whitespace-pre-wrap font-sans text-sm text-dark-gray dark:text-white/90">{CLAUDE_PROMPT}</pre>
        </div>
      </section>
    </div>
  )
}
