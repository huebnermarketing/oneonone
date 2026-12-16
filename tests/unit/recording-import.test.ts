import { describe, it, expect, vi, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { prismaMock } from '../helpers/prisma-mock'

vi.mock('@/lib/s3', () => ({
  isS3Configured: vi.fn(async () => true),
  uploadToS3: vi.fn(async () => undefined),
  generateSessionKey: (id: string) => `recordings/${id}/123`,
  finalRecordingKey: (p: string) => `${p}/final.webm`,
}))

import { assertCanAddRecording, finishImport, IMPORT_CHUNK_BYTES, importDir, receiveChunk, saveManualTranscript, startImport } from '@/lib/recording-import'
import { runFfmpeg } from '@/lib/openai'
import { uploadToS3 } from '@/lib/s3'

const owner = { id: 'rep', role: 'REPORTER' as const }
const meeting = (rec: Record<string, unknown> | null = null, extra = {}) => ({ id: 'm1', employeeId: 'emp', reporterId: 'rep', status: 'SCHEDULED', recording: rec, ...extra })

beforeEach(() => {
  prismaMock.user.findUnique.mockResolvedValue({ reportsToId: null })
})

describe('assertCanAddRecording', () => {
  it('owner may add when nothing is recorded', async () => {
    prismaMock.meeting.findUnique.mockResolvedValue(meeting())
    await expect(assertCanAddRecording('m1', owner)).resolves.toMatchObject({ id: 'm1' })
  })
  it('refuses others, cancelled meetings, finished or processing recordings, and a live session by someone else', async () => {
    prismaMock.meeting.findUnique.mockResolvedValue(meeting())
    await expect(assertCanAddRecording('m1', { id: 'emp', role: 'EMPLOYEE' })).rejects.toMatchObject({ status: 403 })
    prismaMock.meeting.findUnique.mockResolvedValue(meeting(null, { status: 'CANCELLED' }))
    await expect(assertCanAddRecording('m1', owner)).rejects.toThrow('cancelled')
    prismaMock.meeting.findUnique.mockResolvedValue(meeting({ status: 'COMPLETED' }))
    await expect(assertCanAddRecording('m1', owner)).rejects.toThrow('already has a recording')
    prismaMock.meeting.findUnique.mockResolvedValue(meeting({ status: 'TRANSCRIBING' }))
    await expect(assertCanAddRecording('m1', owner)).rejects.toMatchObject({ status: 409 })
    prismaMock.meeting.findUnique.mockResolvedValue(meeting({ status: 'UPLOADING', startedById: 'admin', updatedAt: new Date() }))
    await expect(assertCanAddRecording('m1', owner)).rejects.toMatchObject({ status: 409 })
    // a stale or failed session can be replaced
    prismaMock.meeting.findUnique.mockResolvedValue(meeting({ status: 'FAILED' }))
    await expect(assertCanAddRecording('m1', owner)).resolves.toBeTruthy()
  })
})

describe('upload a recording (real ffmpeg)', () => {
  it('validates the file, assembles chunks at their offsets, extracts audio and stores final.webm', async () => {
    await expect(startImport('m1', owner, { fileName: 'notes.pdf', size: 5000 })).rejects.toThrow('Unsupported')
    await expect(startImport('m1', owner, { fileName: 'a.mp4', size: 600 * 1024 * 1024 })).rejects.toThrow('larger than')

    // a 3-second video with a sine audio track
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'import-test-'))
    const src = path.join(work, 'call.mp4')
    await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=5:duration=3', '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-shortest', '-c:v', 'mpeg4', '-c:a', 'aac', src])
    const bytes = await fs.readFile(src)

    prismaMock.meeting.findUnique.mockResolvedValue(meeting())
    prismaMock.meetingRecording.upsert.mockResolvedValue({ id: 'rec-test' })
    const started = await startImport('m1', owner, { fileName: 'call.mp4', size: bytes.length })
    expect(started).toEqual({ uploadId: 'rec-test', chunkBytes: IMPORT_CHUNK_BYTES, chunks: 1 })
    expect(prismaMock.meetingRecording.upsert.mock.calls[0][0].update).toMatchObject({ status: 'UPLOADING', audioKey: 'recordings/m1/123', startedById: 'rep', transcript: null })

    prismaMock.meetingRecording.findUnique.mockResolvedValue({ id: 'rec-test', status: 'UPLOADING', startedById: 'rep', audioKey: 'recordings/m1/123' })
    await expect(receiveChunk('m1', owner, 0, bytes.subarray(1))).rejects.toThrow('should be')
    await expect(receiveChunk('m1', { id: 'other', role: 'SUPER_ADMIN' }, 0, bytes)).rejects.toThrow('No upload')
    expect(await receiveChunk('m1', owner, 0, bytes)).toEqual({ received: 1, chunks: 1 })

    const done = await finishImport('m1', owner)
    expect(done.recordingId).toBe('rec-test')
    expect(done.duration).toBe(3)
    const [audio, key, type] = vi.mocked(uploadToS3).mock.calls[0]
    expect(key).toBe('recordings/m1/123/final.webm')
    expect(type).toBe('audio/webm')
    expect((audio as Buffer).subarray(0, 4)).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) // EBML / WebM
    expect(prismaMock.meetingRecording.update.mock.calls.at(-1)![0].data).toMatchObject({ audioKey: 'recordings/m1/123/final.webm', duration: 3, status: 'UPLOADED' })
    // temp files are gone
    await expect(fs.stat(importDir('rec-test'))).rejects.toThrow()
    await fs.rm(work, { recursive: true, force: true })
  }, 60_000)

  it('a file with no audio is refused clearly', async () => {
    const work = await fs.mkdtemp(path.join(os.tmpdir(), 'import-test-'))
    const src = path.join(work, 'silent.mp4')
    await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=5:duration=1', '-c:v', 'mpeg4', src])
    const bytes = await fs.readFile(src)
    prismaMock.meeting.findUnique.mockResolvedValue(meeting())
    prismaMock.meetingRecording.upsert.mockResolvedValue({ id: 'rec-noaudio' })
    await startImport('m1', owner, { fileName: 'silent.mp4', size: bytes.length })
    prismaMock.meetingRecording.findUnique.mockResolvedValue({ id: 'rec-noaudio', status: 'UPLOADING', startedById: 'rep', audioKey: 'recordings/m1/123' })
    await receiveChunk('m1', owner, 0, bytes)
    await expect(finishImport('m1', owner)).rejects.toThrow('No audio found')
    await fs.rm(work, { recursive: true, force: true })
  }, 60_000)
})

describe('saveManualTranscript', () => {
  it('stores the text with no audio and clears old analysis', async () => {
    prismaMock.meeting.findUnique.mockResolvedValue(meeting({ status: 'FAILED' }))
    prismaMock.meetingRecording.findUnique.mockResolvedValue({ id: 'r1', audioKey: 'recordings/m1/9/final.webm' })
    prismaMock.meetingRecording.upsert.mockResolvedValue({ id: 'r1' })
    const res = await saveManualTranscript('m1', owner, 'Asha: hello', 'en')
    expect(res).toEqual({ recordingId: 'r1', replacedAudioPrefix: 'recordings/m1/9' })
    const data = prismaMock.meetingRecording.upsert.mock.calls[0][0].update
    expect(data).toMatchObject({ transcript: 'Asha: hello', language: 'en', audioKey: null, duration: null, status: 'UPLOADED', summary: null, qualityScore: null })
  })
})
