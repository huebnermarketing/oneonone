/**
 * Manual transcripts (client-safe): text pasted or loaded from .txt / .vtt / .srt is cleaned to plain
 * dialogue — WEBVTT headers, cue numbers, timestamps and VTT voice tags removed; "Name: text" lines kept so
 * the speaker labelling step can use them. Server-side the same function runs again before saving.
 */

export const TRANSCRIPT_MIN_WORDS = 30
export const TRANSCRIPT_MAX_CHARS = 300_000
export const TRANSCRIPT_FILE_TYPES = ['.txt', '.vtt', '.srt', '.md'] as const

const TIMESTAMP_LINE = /^\s*(\d{1,2}:)?\d{1,2}:\d{2}([.,]\d{1,3})?\s*-->\s*(\d{1,2}:)?\d{1,2}:\d{2}([.,]\d{1,3})?.*$/
const CUE_NUMBER = /^\s*\d+\s*$/
const VTT_HEADER = /^(WEBVTT|NOTE|STYLE|REGION)\b/
/** A leading "[00:12:34]" or "00:12:34" stamp on a line of a plain transcript export */
/** "Asha:" / "Ravi Shah:" at the start of a line */
const SPEAKER = /^([^\s:]{1,40}(?: [^\s:]{1,40}){0,3}):\s/
const LEADING_STAMP = /^\s*\[?(\d{1,2}:)?\d{1,2}:\d{2}(\.\d+)?\]?\s*[-–—]?\s*/

export function normalizeTranscript(raw: string): string {
  const lines = raw.replace(/\r\n?/g, '\n').replace(/^﻿/, '').split('\n')
  const out: string[] = []
  let inBlock = false // skip NOTE / STYLE blocks until the next blank line
  for (const line of lines) {
    if (VTT_HEADER.test(line.trim())) {
      inBlock = !/^WEBVTT/.test(line.trim())
      continue
    }
    if (inBlock) {
      if (!line.trim()) inBlock = false
      continue
    }
    if (TIMESTAMP_LINE.test(line) || CUE_NUMBER.test(line)) continue
    let text = line
      .replace(/<v\s+([^>]+)>/g, '$1: ') // <v Asha>Hello → Asha: Hello
      .replace(/<\/?[^>]+>/g, '') // other cue tags
      .replace(LEADING_STAMP, '')
      .trim()
    if (!text) {
      if (out.length && out[out.length - 1] !== '') out.push('')
      continue
    }
    text = text.replace(/\s+/g, ' ')
    // rolling captions repeat the previous line
    if (text === out[out.length - 1] || (out[out.length - 1] === '' && text === out[out.length - 2])) continue
    out.push(text)
  }
  // subtitle files split sentences over cues: join consecutive lines of the same paragraph
  const paragraphs: string[] = []
  let current = ''
  for (const l of out) {
    if (l === '') {
      if (current) paragraphs.push(current)
      current = ''
    } else if (SPEAKER.test(l)) {
      // a new speaker turn starts a new paragraph; the same speaker again just continues it
      const who = l.match(SPEAKER)![1]
      if (current && current.match(SPEAKER)?.[1] === who) current = `${current} ${l.slice(who.length + 1).trim()}`
      else {
        if (current) paragraphs.push(current)
        current = l
      }
    } else current = current ? `${current} ${l}` : l
  }
  if (current) paragraphs.push(current)
  // drop identical consecutive paragraphs (rolling captions repeat lines)
  return paragraphs.filter((p, i) => p !== paragraphs[i - 1]).join('\n\n').trim()
}

export const transcriptWordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0)

/** Null when fine, otherwise what's wrong. */
export function transcriptProblem(text: string): string | null {
  if (text.length > TRANSCRIPT_MAX_CHARS) return 'That transcript is too long (300,000 characters max).'
  if (transcriptWordCount(text) < TRANSCRIPT_MIN_WORDS) return `That's too short to analyse (at least ${TRANSCRIPT_MIN_WORDS} words).`
  return null
}
