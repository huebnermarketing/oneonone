import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { Prisma, type UserRole } from '@prisma/client'
import { prisma } from './prisma'
import { badRequest, conflict, notFound, ApiError } from './api-errors'
import { assertAccess, canManageMeeting } from './meeting-access'
import { finalRecordingKey, generateSessionKey, isS3Configured, uploadToS3 } from './s3'
import { resolveFfmpegPath } from './openai'

/**
 * Recordings that weren't made in the app's recorder:
 *  - Upload a recording: any audio/video file (Zoom .m4a/.mp4, Meet .mp4, a phone recording) is sent in
 *    chunks to a temp file on this server, ffmpeg extracts the audio to Opus WebM (`final.webm` in S3), and
 *    the pipeline starts at TRANSCRIBE.
 *  - Add transcript: pasted / .txt / .vtt / .srt text (lib/transcript-import.ts) is stored as the transcript
 *    and the pipeline starts at ANALYZE (no audio).
 * The in-app recorder's length limit (maxRecordingMins) doesn't apply; uploads are capped at IMPORT_MAX_MINUTES.
 */

export const IMPORT_MAX_BYTES = 500 * 1024 * 1024
/** Each upload request carries this much (well under the proxy's 50 MB body limit) */
export const IMPORT_CHUNK_BYTES = 8 * 1024 * 1024
export const IMPORT_MAX_MINUTES = 180
export const IMPORT_EXTENSIONS = ['mp3', 'm4a', 'mp4', 'wav', 'webm', 'ogg', 'oga', 'opus', 'aac', 'flac', 'mov', 'mkv', 'mpeg', 'mpga', '3gp', 'wma'] as const

export const extensionOf = (fileName: string) => fileName.toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1] ?? ''
export const isAllowedImportFile = (fileName: string) => (IMPORT_EXTENSIONS as readonly string[]).includes(extensionOf(fileName))

export const chunkCount = (size: number) => Math.ceil(size / IMPORT_CHUNK_BYTES)

/** ffmpeg: drop any video, mono Opus WebM (what the in-app recorder produces). */
export function extractAudioArgs(input: string, output: string): string[] {
  return ['-y', '-i', input, '-vn', '-sn', '-dn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '48k', '-f', 'webm', output]
}

/** Seconds from ffmpeg's "Duration: 00:12:34.56" line; 0 when missing. */
export function parseFfmpegDuration(stderr: string): number {
  const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  return m ? Math.round(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) : 0
}

/** Where an upload in progress is assembled (single PM2 instance → local disk is fine). */
export const importDir = (recordingId: string) => path.join(os.tmpdir(), 'oneonone-imports', recordingId)

interface ImportMeta {
  fileName: string
  size: number
  chunks: number
  received: number[]
  userId: string
  startedAt: string
}

const readMeta = async (dir: string): Promise<ImportMeta | null> =>
  JSON.parse(await fs.readFile(path.join(dir, 'meta.json'), 'utf8').catch(() => 'null')) as ImportMeta | null
const writeMeta = (dir: string, meta: ImportMeta) => fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta))

type Actor = { id: string; role: UserRole }

/**
 * The meeting can take a recording from this user now: they own it (or are admin), it isn't cancelled, it has
 * no finished recording and nothing is being processed or recorded live for it.
 */
export async function assertCanAddRecording(meetingId: string, user: Actor) {
  const meeting = await prisma.meeting.findUnique({
    where: { id: meetingId },
    select: { id: true, employeeId: true, reporterId: true, status: true, recording: { select: { id: true, status: true, startedById: true, updatedAt: true } } },
  })
  if (!meeting) throw notFound('Meeting')
  assertAccess(canManageMeeting(user, meeting), 'Only the meeting owner or an admin can add a recording')
  if (meeting.status === 'CANCELLED') throw badRequest('Cannot add a recording to a cancelled meeting')
  const rec = meeting.recording
  if (rec?.status === 'COMPLETED') throw badRequest('This meeting already has a recording. Delete it first to replace it.')
  if (rec && ['UPLOADED', 'TRANSCRIBING', 'ANALYZING'].includes(rec.status)) throw conflict('This meeting’s recording is being processed. Wait for it to finish.')
  if (rec?.status === 'UPLOADING' && rec.startedById && rec.startedById !== user.id && Date.now() - rec.updatedAt.getTime() < 5 * 60_000) {
    throw conflict('Someone else is recording or uploading for this meeting right now.')
  }
  return meeting
}

/** Clear any old analysis so a new transcript is analysed from scratch. */
const FRESH = {
  summary: null,
  keyPoints: Prisma.DbNull,
  autoTodos: Prisma.DbNull,
  sentiment: Prisma.DbNull,
  qualityScore: null,
  qualityDetails: Prisma.DbNull,
  speakerTurns: Prisma.DbNull,
  evaluation: Prisma.DbNull,
  evaluatedAt: null,
  errorMessage: null,
}

// ── upload ──────────────────────────────────────────────────────────

export async function startImport(meetingId: string, user: Actor, file: { fileName: string; size: number }) {
  if (!isAllowedImportFile(file.fileName)) throw badRequest(`Unsupported file. Use an audio or video file (${IMPORT_EXTENSIONS.join(', ')}).`)
  if (!Number.isInteger(file.size) || file.size < 1000) throw badRequest('The file is empty.')
  if (file.size > IMPORT_MAX_BYTES) throw badRequest(`The file is larger than ${IMPORT_MAX_BYTES / 1024 / 1024} MB. Export audio only (e.g. Zoom's .m4a) and try again.`)
  if (!(await isS3Configured())) throw new ApiError(503, 'S3 is not configured. Configure AWS S3 in Admin → Settings → Recording Storage first.')
  const meeting = await assertCanAddRecording(meetingId, user)

  const sessionKey = generateSessionKey(meeting.id)
  const data = { audioKey: sessionKey, duration: 0, fileSize: file.size, status: 'UPLOADING' as const, recordedAt: new Date(), startedById: user.id, transcript: null, language: null, ...FRESH }
  const recording = await prisma.meetingRecording.upsert({ where: { meetingId: meeting.id }, create: { meetingId: meeting.id, ...data }, update: data })

  const dir = importDir(recording.id)
  await fs.rm(dir, { recursive: true, force: true })
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'source'), Buffer.alloc(0))
  await writeMeta(dir, { fileName: file.fileName, size: file.size, chunks: chunkCount(file.size), received: [], userId: user.id, startedAt: new Date().toISOString() })
  return { uploadId: recording.id, chunkBytes: IMPORT_CHUNK_BYTES, chunks: chunkCount(file.size) }
}

/** Write chunk `index` at its offset (chunks may arrive again after a retry; writes are idempotent). */
export async function receiveChunk(meetingId: string, user: Actor, index: number, bytes: Buffer) {
  const recording = await prisma.meetingRecording.findUnique({ where: { meetingId }, select: { id: true, status: true, startedById: true } })
  if (!recording || recording.status !== 'UPLOADING' || recording.startedById !== user.id) throw badRequest('No upload in progress. Start again.')
  const dir = importDir(recording.id)
  const meta = await readMeta(dir)
  if (!meta) throw badRequest('Upload expired. Start again.')
  if (!Number.isInteger(index) || index < 0 || index >= meta.chunks) throw badRequest('Chunk out of range')
  const expected = index === meta.chunks - 1 ? meta.size - index * IMPORT_CHUNK_BYTES : IMPORT_CHUNK_BYTES
  if (bytes.length !== expected) throw badRequest(`Chunk ${index} should be ${expected} bytes`)

  const fh = await fs.open(path.join(dir, 'source'), 'r+')
  try {
    await fh.write(bytes, 0, bytes.length, index * IMPORT_CHUNK_BYTES)
  } finally {
    await fh.close()
  }
  if (!meta.received.includes(index)) meta.received.push(index)
  await writeMeta(dir, meta)
  // keep the session fresh for the "someone else is uploading" check
  await prisma.meetingRecording.update({ where: { meetingId }, data: { status: 'UPLOADING' } })
  return { received: meta.received.length, chunks: meta.chunks }
}

function ffmpeg(args: string[], timeoutMs: number): Promise<{ stderr: string }> {
  return resolveFfmpegPath().then(
    (bin) =>
      new Promise((resolve, reject) => {
        if (!bin) return reject(new Error('ffmpeg not available'))
        execFile(bin, args, { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 }, (err, _out, stderr) => (err ? reject(Object.assign(err, { stderr: String(stderr) })) : resolve({ stderr: String(stderr) })))
      })
  )
}

/**
 * All chunks are in: extract the audio, check its length, store final.webm in S3. Returns the duration.
 * The temp folder is removed whatever happens.
 */
export async function finishImport(meetingId: string, user: Actor): Promise<{ recordingId: string; duration: number }> {
  const recording = await prisma.meetingRecording.findUnique({ where: { meetingId }, select: { id: true, status: true, startedById: true, audioKey: true } })
  if (!recording || recording.status !== 'UPLOADING' || recording.startedById !== user.id || !recording.audioKey) throw badRequest('No upload in progress. Start again.')
  const dir = importDir(recording.id)
  try {
    const meta = await readMeta(dir)
    if (!meta) throw badRequest('Upload expired. Start again.')
    if (meta.received.length !== meta.chunks) throw badRequest(`Upload incomplete (${meta.received.length} of ${meta.chunks} parts). Try again.`)
    const source = path.join(dir, 'source')
    const output = path.join(dir, 'audio.webm')
    let stderr = ''
    try {
      stderr = (await ffmpeg(extractAudioArgs(source, output), 15 * 60_000)).stderr
    } catch (err) {
      const msg = String((err as { stderr?: string }).stderr ?? '')
      throw badRequest(/does not contain any stream|matches no streams|Invalid data/i.test(msg) ? 'No audio found in that file.' : 'Could not read that file as audio or video.')
    }
    const duration = parseFfmpegDuration(stderr)
    if (duration > IMPORT_MAX_MINUTES * 60) throw badRequest(`The recording is longer than ${IMPORT_MAX_MINUTES} minutes.`)
    const audio = await fs.readFile(output)
    if (audio.length < 1000) throw badRequest('No audio found in that file.')
    const key = finalRecordingKey(recording.audioKey)
    await uploadToS3(audio, key, 'audio/webm')
    await prisma.meetingRecording.update({ where: { meetingId }, data: { audioKey: key, fileSize: audio.length, duration, status: 'UPLOADED', errorMessage: null } })
    return { recordingId: recording.id, duration }
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

// ── manual transcript ───────────────────────────────────────────────

export async function saveManualTranscript(meetingId: string, user: Actor, transcript: string, language: string | null) {
  const meeting = await assertCanAddRecording(meetingId, user)
  const data = {
    transcript,
    language,
    audioKey: null,
    audioUrl: null,
    duration: null,
    fileSize: null,
    status: 'UPLOADED' as const,
    recordedAt: new Date(),
    startedById: user.id,
    ...FRESH,
  }
  const existing = await prisma.meetingRecording.findUnique({ where: { meetingId: meeting.id }, select: { id: true, audioKey: true } })
  const recording = await prisma.meetingRecording.upsert({ where: { meetingId: meeting.id }, create: { meetingId: meeting.id, ...data }, update: data })
  return { recordingId: recording.id, replacedAudioPrefix: existing?.audioKey ? existing.audioKey.replace(/\/final\.webm$/, '') : null }
}
