import { describe, it, expect } from 'vitest'
import { normalizeTranscript, transcriptProblem } from '@/lib/transcript-import'
import { extensionOf, extractAudioArgs, isAllowedImportFile, chunkCount, parseFfmpegDuration, IMPORT_CHUNK_BYTES } from '@/lib/recording-import'

describe('normalizeTranscript', () => {
  it('strips a WebVTT export to dialogue, keeping speakers', () => {
    const vtt = `WEBVTT

NOTE exported from Meet
something

1
00:00:01.000 --> 00:00:04.000
<v Asha>Hi Ravi, thanks for
<v Asha>making time.

2
00:00:04.500 --> 00:00:07.000
<v Ravi>Sure, how is the sprint going?
`
    expect(normalizeTranscript(vtt)).toBe('Asha: Hi Ravi, thanks for making time.\n\nRavi: Sure, how is the sprint going?')
  })

  it('strips SRT numbering and timestamps and joins split lines', () => {
    const srt = `1\r\n00:00:01,000 --> 00:00:03,000\r\nWe talked about the\r\nrelease plan.\r\n\r\n2\r\n00:00:03,500 --> 00:00:05,000\r\nAnd training.\r\n`
    expect(normalizeTranscript(srt)).toBe('We talked about the release plan.\n\nAnd training.')
  })

  it('removes leading stamps from plain exports and repeated caption lines', () => {
    const txt = '[00:01] Asha: Hello\n[00:01] Asha: Hello\n00:05 Ravi: Hi there\n'
    expect(normalizeTranscript(txt)).toBe('Asha: Hello\n\nRavi: Hi there')
  })

  it('leaves normal prose alone', () => {
    expect(normalizeTranscript('First paragraph.\n\nSecond one,\nsame paragraph.')).toBe('First paragraph.\n\nSecond one, same paragraph.')
  })
})

describe('transcriptProblem', () => {
  it('needs enough words and not too much text', () => {
    expect(transcriptProblem('too short')).toMatch('too short')
    expect(transcriptProblem(Array(40).fill('word').join(' '))).toBeNull()
    expect(transcriptProblem('x'.repeat(300_001))).toMatch('too long')
  })
})

describe('recording import helpers', () => {
  it('file types', () => {
    expect(extensionOf('Zoom Meeting.M4A')).toBe('m4a')
    expect(isAllowedImportFile('meet.mp4')).toBe(true)
    expect(isAllowedImportFile('notes.pdf')).toBe(false)
    expect(isAllowedImportFile('noext')).toBe(false)
  })
  it('chunks', () => {
    expect(chunkCount(IMPORT_CHUNK_BYTES)).toBe(1)
    expect(chunkCount(IMPORT_CHUNK_BYTES + 1)).toBe(2)
  })
  it('ffmpeg audio extraction and duration parsing', () => {
    expect(extractAudioArgs('in', 'out')).toEqual(['-y', '-i', 'in', '-vn', '-sn', '-dn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '48k', '-f', 'webm', 'out'])
    expect(parseFfmpegDuration('  Duration: 00:25:13.48, start: 0.000000, bitrate: 128 kb/s')).toBe(1513)
    expect(parseFfmpegDuration('nothing')).toBe(0)
  })
})
