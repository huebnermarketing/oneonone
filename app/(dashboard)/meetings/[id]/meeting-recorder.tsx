'use client'

import { useState, useRef, useEffect, useCallback, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import {
  Mic,
  MicOff,
  Square,
  MonitorSpeaker,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Play,
  Pause,
  RefreshCw,
  Globe,
  CloudUpload,
  Sparkles,
  Plus,
  Trash2,
} from 'lucide-react'
import { useToast } from '@/components/ui/toast'
import { useConfirm } from '@/components/ui/confirm-modal'
import { MicTroubleshooting } from './mic-troubleshooting'
import { MicPicker } from './mic-picker'
import { Select } from '@/components/ui/select'
import { plural } from '@/lib/ui'
import { useRecordingHost } from '@/components/recording/recording-context'
import { AudioPlayer } from '@/components/ui/audio-player'
import { RecordingTimeline } from '@/components/recording/recording-timeline'
import { createMicMeter, silentFor, type MicMeter } from '@/components/recording/mic-meter'
import { CallAudioError, canCaptureCallAudio, captureCallAudio, mixStreams, type CallCapture, type Mix } from '@/components/recording/call-audio'
import { AddRecordingActions } from './add-recording'

// ---------------------------------------------------------------------------
// Types & Constants
// ---------------------------------------------------------------------------

const CALL_AUDIO_KEY = 'ami-recorder-include-call'
const noopSubscribe = () => () => {}

export interface MeetingRecorderProps {
  meetingId: string
  hasExistingRecording: boolean
  recordingStatus?: string
  errorMessage?: string | null
  meetingStatus?: string
  maxRecordingMins?: number
  /** Combined audio file exists in S3 (reprocess can re-transcribe without re-recording) */
  hasAudio?: boolean
  /** Transcript exists (reprocess can re-run analysis only) */
  hasTranscript?: boolean
  /** Who the meeting is with — shown in the floating recording bar on other pages */
  meetingLabel?: string
}

interface PipelineJob {
  id: string
  kind: 'PROCESS' | 'REPROCESS'
  stage: string
  status: 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED'
  attempt: number
  error: string | null
}

const PROCESSING_STAGES = [
  { status: 'UPLOADING', label: 'Uploading audio to S3...', progress: 10 },
  { status: 'UPLOADED', label: 'Preparing for transcription...', progress: 25 },
  { status: 'TRANSCRIBING', label: 'Transcribing audio...', progress: 50 },
  { status: 'ANALYZING', label: 'Analyzing transcript...', progress: 80 },
  { status: 'COMPLETED', label: 'Complete!', progress: 100 },
]

const LANGUAGE_OPTIONS = [
  { code: 'auto', label: 'Auto-detect' },
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi (हिन्दी)' },
  { code: 'gu', label: 'Gujarati (ગુજરાતી) - Auto-detect' },
  { code: 'mr', label: 'Marathi (मराठी)' },
  { code: 'ta', label: 'Tamil (தமிழ்)' },
  { code: 'te', label: 'Telugu (తెలుగు)' },
  { code: 'kn', label: 'Kannada (ಕನ್ನಡ)' },
  { code: 'ml', label: 'Malayalam (മലയാളം)' },
  { code: 'bn', label: 'Bengali (বাংলা)' },
  { code: 'pa', label: 'Punjabi (ਪੰਜਾਬੀ)' },
  { code: 'ur', label: 'Urdu (اردو)' },
]

const DEFAULT_MAX_MINS = 25
/** "Add another part" needs at least this much of the limit left */
const MIN_PART_SECONDS = 5

/** One finished part (Stop → part saved). Chunk range [start, end) of the shared upload session. */
interface RecordedPart {
  id: number
  start: number
  end: number
  seconds: number
  size: number
  /** Object URL for the preview player (revoked on delete / discard / unmount) */
  url: string
  /** Microphone level per second (0..1), drawn on the recording timeline */
  levels: number[]
}
const CHUNK_UPLOAD_INTERVAL = 30_000 // Upload chunks every 30 seconds

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function MeetingRecorder({
  meetingId,
  hasExistingRecording,
  recordingStatus: initialStatus,
  errorMessage: initialError,
  meetingStatus,
  maxRecordingMins = DEFAULT_MAX_MINS,
  hasAudio = false,
  hasTranscript = false,
  meetingLabel = 'Meeting',
}: MeetingRecorderProps) {
  const MAX_DURATION = maxRecordingMins * 60
  const router = useRouter()

  // Recording state
  const [isRecording, setIsRecording] = useState(false)
  const [isPaused, setIsPaused] = useState(false)
  const [recordingTime, setRecordingTime] = useState(0)
  /** Finished parts, in recording order (Record → Stop → Add another part → … → Submit) */
  const [parts, setParts] = useState<RecordedPart[]>([])
  /** Last part whose final upload failed — must be retried or dropped before submitting */
  const [unsavedPart, setUnsavedPart] = useState<{ blob: Blob; seconds: number; levels: number[] } | null>(null)
  /** Live microphone level (waveform) for the part being recorded; one peak per second in liveLevels */
  const [meter, setMeter] = useState<MicMeter | null>(null)
  const meterRef = useRef<MicMeter | null>(null)
  const [liveLevels, setLiveLevels] = useState<number[]>([])
  const [selectedLanguage, setSelectedLanguage] = useState('auto')
  // '' = system default microphone (never remembered between visits)
  const [selectedMic, setSelectedMic] = useState('')
  const [micBlocked, setMicBlocked] = useState(false)
  const [micPermGranted, setMicPermGranted] = useState(false)
  const [micRetryCount, setMicRetryCount] = useState(0)
  /** Remote call (Meet / Zoom in a tab): mix the shared tab's audio with the mic. Remembered per browser. */
  const [includeCall, setIncludeCall] = useState(() => {
    try {
      return typeof window !== 'undefined' && localStorage.getItem(CALL_AUDIO_KEY) === '1'
    } catch {
      return false
    }
  })
  const callSupported = useSyncExternalStore(noopSubscribe, canCaptureCallAudio, () => false)
  const callRef = useRef<CallCapture | null>(null)
  const mixRef = useRef<Mix | null>(null)
  /** Call audio stopped being shared mid-recording (mic carries on) */
  const [callLost, setCallLost] = useState(false)
  const [callActive, setCallActive] = useState(false)
  const [micLabel, setMicLabel] = useState('')

  // Chunk upload state
  const [chunksUploaded, setChunksUploaded] = useState(0)
  const [isUploadingChunk, setIsUploadingChunk] = useState(false)
  const [chunkError, setChunkError] = useState<string | null>(null)

  // Finalize / processing state
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [currentStatus, setCurrentStatus] = useState(initialStatus)
  const [currentError, setCurrentError] = useState(initialError)
  const [didStartUpload, setDidStartUpload] = useState(false)

  // Refs
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const chunkUploadIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const [job, setJob] = useState<PipelineJob | null>(null)
  const [isReprocessing, setIsReprocessing] = useState(false)
  const { toastError, toastSuccess } = useToast()
  const confirm = useConfirm()
  // App-wide host (components/recording): keeps this recorder alive across pages + floating bar
  const host = useRecordingHost()

  // Chunk tracking refs (avoid stale closures)
  const sessionKeyRef = useRef<string | null>(null)
  const chunkSequenceRef = useRef(0)
  const lastUploadedIndexRef = useRef(0)
  const isUploadingChunkRef = useRef(false)
  /** First chunk sequence number of the part being recorded */
  const partStartRef = useRef(0)
  const partIdRef = useRef(0)
  const partsRef = useRef<RecordedPart[]>([])
  /** Latest stopRecording — lets the auto-stop effect run without depending on the function identity */
  const stopRecordingRef = useRef<() => void>(() => {})

  // --- helpers ---
  const fmt = (s: number) =>
    `${Math.floor(s / 60)
      .toString()
      .padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`

  const getProgress = useCallback(
    () =>
      PROCESSING_STAGES.find((s) => s.status === currentStatus) ?? {
        status: currentStatus,
        label: 'Processing...',
        progress: 0,
      },
    [currentStatus]
  )

  // --- polling for processing status ---
  const pollStatus = useCallback(async () => {
    try {
      const res = await fetch(`/api/meetings/${meetingId}/recording`)
      if (!res.ok) return
      const data = await res.json()
      const rec = data.recording
      if (!rec) return
      setCurrentStatus(rec.status)
      setCurrentError(rec.errorMessage)
      setJob(data.job ?? null)
      if (rec.status === 'COMPLETED' || rec.status === 'FAILED') {
        if (pollingRef.current) {
          clearInterval(pollingRef.current)
          pollingRef.current = null
        }
        // FAILED too: the page then knows the combined audio exists and offers Re-transcribe
        router.refresh()
      }
    } catch {
      // ignore
    }
  }, [meetingId, router])

  useEffect(() => {
    const shouldPoll = ['UPLOADING', 'UPLOADED', 'TRANSCRIBING', 'ANALYZING'].includes(
      currentStatus ?? ''
    )
    if (shouldPoll && !pollingRef.current) {
      pollingRef.current = setInterval(pollStatus, 3000)
    }
    return () => {
      if (pollingRef.current) {
        clearInterval(pollingRef.current)
        pollingRef.current = null
      }
    }
  }, [currentStatus, pollStatus])

  // Part preview URLs are revoked on delete/discard; anything left goes on unmount
  useEffect(() => {
    partsRef.current = parts
  }, [parts])
  useEffect(() => () => partsRef.current.forEach((p) => URL.revokeObjectURL(p.url)), [])

  // The max length (Admin → Settings) covers all parts together
  const usedSeconds = parts.reduce((n, p) => n + p.seconds, 0)
  const remainingSeconds = MAX_DURATION - usedSeconds

  // cleanup on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      if (pollingRef.current) clearInterval(pollingRef.current)
      if (chunkUploadIntervalRef.current) clearInterval(chunkUploadIntervalRef.current)
      if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop())
      meterRef.current?.stop()
      mixRef.current?.stop()
      callRef.current?.stop()
    }
  }, [])

  /** One second of recording: advance the clock and keep that second's loudest moment for the timeline */
  const tick = () => {
    setRecordingTime((t) => t + 1)
    const peak = meterRef.current?.takePeak() ?? 0
    setLiveLevels((l) => [...l, peak])
  }

  // Watch for permission changes when mic is blocked (event + polling fallback)
  useEffect(() => {
    if (!micBlocked) return
    let permStatus: PermissionStatus | null = null
    let pollTimer: ReturnType<typeof setInterval> | null = null

    const checkGranted = () => {
      if (permStatus?.state === 'granted') {
        setMicPermGranted(true)
        if (pollTimer) clearInterval(pollTimer)
      }
    }

    navigator.permissions
      ?.query({ name: 'microphone' as PermissionName })
      .then((status) => {
        permStatus = status
        checkGranted()
        status.addEventListener('change', checkGranted)
        pollTimer = setInterval(checkGranted, 2000)
      })
      .catch(() => { /* not supported */ })

    return () => {
      permStatus?.removeEventListener('change', checkGranted)
      if (pollTimer) clearInterval(pollTimer)
    }
  }, [micBlocked])

  // auto-stop when all parts together reach the max duration
  useEffect(() => {
    if (usedSeconds + recordingTime >= MAX_DURATION && isRecording) stopRecordingRef.current()
  }, [recordingTime, usedSeconds, isRecording, MAX_DURATION])

  // --- chunk upload logic ---
  const uploadPendingChunks = useCallback(async (): Promise<boolean> => {
    if (isUploadingChunkRef.current) return false
    if (!sessionKeyRef.current) return false

    // Snapshot the current length BEFORE any async work so new chunks
    // that arrive during the upload are not accidentally marked as sent.
    const snapshotEnd = chunksRef.current.length
    const startIdx = lastUploadedIndexRef.current
    if (snapshotEnd <= startIdx) return true // nothing to upload

    const newChunks = chunksRef.current.slice(startIdx, snapshotEnd)

    isUploadingChunkRef.current = true
    setIsUploadingChunk(true)
    setChunkError(null)

    try {
      const blob = new Blob(newChunks, { type: 'audio/webm' })
      const form = new FormData()
      form.append('file', blob, `chunk_${chunkSequenceRef.current}.webm`)
      form.append('sequence', chunkSequenceRef.current.toString())

      const res = await fetch(`/api/meetings/${meetingId}/recording/upload`, {
        method: 'POST',
        body: form,
      })

      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.detail || body.error || `Chunk upload failed (${res.status})`)
      }

      lastUploadedIndexRef.current = snapshotEnd // use snapshot, not live length
      chunkSequenceRef.current++
      setChunksUploaded((n) => n + 1)
      return true
    } catch (err) {
      setChunkError(err instanceof Error ? err.message : 'Chunk upload failed')
      return false
    } finally {
      isUploadingChunkRef.current = false
      setIsUploadingChunk(false)
    }
  }, [meetingId])

  // --- recording controls ---
  const releaseCall = () => {
    mixRef.current?.stop()
    mixRef.current = null
    callRef.current?.stop()
    callRef.current = null
    setCallActive(false)
  }

  const toggleIncludeCall = (on: boolean) => {
    setIncludeCall(on)
    try {
      localStorage.setItem(CALL_AUDIO_KEY, on ? '1' : '0')
    } catch {}
  }

  const startRecording = async () => {
    try {
      setSubmitError(null)
      setChunkError(null)

      // One recording per browser: another meeting (here or in another tab) is still recording / unsaved
      const other = host?.busyElsewhere(meetingId)
      if (other) {
        throw new Error(`A recording is already in progress for ${other.label}. Stop and save it before starting another.`)
      }

      // 1. Check secure context (HTTPS required for microphone in most browsers)
      if (typeof window !== 'undefined' && !window.isSecureContext) {
        throw new Error(
          'Microphone access requires HTTPS. Please access this site via https:// instead of http://.'
        )
      }

      // 2. Check if getUserMedia is available
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(
          'Your browser does not support audio recording. Please use a modern browser like Chrome, Safari, or Firefox.'
        )
      }

      // 3. Request microphone (also handles permission prompt)
      setMicBlocked(false)
      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            sampleRate: 44100,
            ...(selectedMic ? { deviceId: { exact: selectedMic } } : {}),
          },
        })
      } catch (micErr: any) {
        console.error('[Recording] Microphone error:', micErr.name, micErr.message)
        if (micErr.name === 'NotAllowedError' || micErr.name === 'PermissionDeniedError') {
          setMicRetryCount((n) => n + 1)
          setMicBlocked(true)
          return
        }
        if (micErr.name === 'OverconstrainedError' && selectedMic) {
          setSelectedMic('')
          throw new Error('The selected microphone is no longer available. Switched to the system default — press Start Recording again.')
        }
        if (micErr.name === 'NotFoundError' || micErr.name === 'DevicesNotFoundError') {
          throw new Error(
            'No microphone found. Please connect a microphone and try again.'
          )
        }
        if (micErr.name === 'NotReadableError' || micErr.name === 'TrackStartError') {
          throw new Error(
            'Microphone is in use by another application. Close other apps using the mic and try again.'
          )
        }
        throw new Error(micErr.message || 'Could not access microphone. Please check your browser settings.')
      }
      streamRef.current = stream
      setMicLabel(stream.getAudioTracks()[0]?.label ?? '')

      // Remote call: share the meeting tab's audio and mix it with the mic (components/recording/call-audio.ts)
      let recordStream = stream
      setCallLost(false)
      if (includeCall && callSupported) {
        try {
          const call = await captureCallAudio()
          callRef.current = call
          mixRef.current = mixStreams([stream, call.stream])
          recordStream = mixRef.current.stream
          setCallActive(true)
          call.onEnded(() => setCallLost(true))
        } catch (err) {
          stream.getTracks().forEach((t) => t.stop())
          releaseCall()
          throw err instanceof CallAudioError ? err : new Error('Could not include the call audio.')
        }
      }

      // 2. Start the server session once (creates DB record, returns S3 prefix); later parts reuse it
      //    and keep counting chunk sequence numbers, so each part is a range of the same session
      if (!sessionKeyRef.current) {
        const sessionRes = await fetch(`/api/meetings/${meetingId}/recording/presign`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contentType: 'audio/webm' }),
        })
        if (!sessionRes.ok) {
          const body = await sessionRes.json().catch(() => ({}))
          stream.getTracks().forEach((t) => t.stop())
          releaseCall()
          throw new Error(body.detail || body.error || 'Failed to start recording session')
        }
        const { sessionKey } = await sessionRes.json()
        sessionKeyRef.current = sessionKey
        chunkSequenceRef.current = 0
        setChunksUploaded(0)
      }
      partStartRef.current = chunkSequenceRef.current
      lastUploadedIndexRef.current = 0

      // 3. Start MediaRecorder (a new WebM stream per part)
      chunksRef.current = []
      const recorder = new MediaRecorder(recordStream, { mimeType: 'audio/webm;codecs=opus' })
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      mediaRecorderRef.current = recorder
      recorder.start(5000) // fire ondataavailable every 5 seconds

      // Live mic level for the timeline (display only; the recording itself is untouched)
      meterRef.current?.stop()
      meterRef.current = createMicMeter(recordStream)
      setMeter(meterRef.current)
      setLiveLevels([])

      setIsRecording(true)
      setRecordingTime(0)
      timerRef.current = setInterval(tick, 1000)

      // 4. Start periodic chunk upload (every 30 s)
      chunkUploadIntervalRef.current = setInterval(() => {
        uploadPendingChunks()
      }, CHUNK_UPLOAD_INTERVAL)
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Could not start recording. Check microphone access.'
      )
    }
  }

  const pauseRecording = () => {
    if (!mediaRecorderRef.current || !isRecording) return
    if (isPaused) {
      mediaRecorderRef.current.resume()
      meterRef.current?.takePeak() // ignore what was heard while paused
      timerRef.current = setInterval(tick, 1000)
    } else {
      mediaRecorderRef.current.pause()
      if (timerRef.current) clearInterval(timerRef.current)
    }
    setIsPaused(!isPaused)
  }

  /** Upload the part's last chunks (with retries) and add it to the list; keeps it as "unsaved" if that fails. */
  const savePart = async (blob: Blob, seconds: number, levels: number[]) => {
    let ok = false
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 1000 * attempt))
      ok = await uploadPendingChunks()
    }
    if (!ok) {
      setUnsavedPart({ blob, seconds, levels })
      return
    }
    setUnsavedPart(null)
    const start = partStartRef.current
    const end = chunkSequenceRef.current
    if (end <= start) {
      toastError('Nothing was recorded in that part.')
      return
    }
    setParts((prev) => [...prev, { id: ++partIdRef.current, start, end, seconds, size: blob.size, url: URL.createObjectURL(blob), levels: levels.slice(0, seconds) }])
    // the next part starts after this one, even if this part is deleted later
    partStartRef.current = end
  }

  const stopRecording = async () => {
    const recorder = mediaRecorderRef.current
    if (!recorder || !isRecording) return
    const seconds = recordingTime
    const levels = liveLevels

    // Stop recorder & mic; the final dataavailable fires before onstop
    const blob = await new Promise<Blob>((resolve) => {
      recorder.onstop = () => resolve(new Blob(chunksRef.current, { type: 'audio/webm' }))
      recorder.stop()
    })
    if (timerRef.current) clearInterval(timerRef.current)
    if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop())
    if (chunkUploadIntervalRef.current) clearInterval(chunkUploadIntervalRef.current)
    releaseCall()
    setCallLost(false)
    meterRef.current?.stop()
    meterRef.current = null
    setMeter(null)
    setIsRecording(false)
    setIsPaused(false)
    setRecordingTime(0)

    await savePart(blob, seconds, levels)
  }

  const deletePart = async (part: RecordedPart, index: number) => {
    const ok = await confirm(`Delete part ${index + 1} (${fmt(part.seconds)})? It won't be included in the transcript.`, {
      title: 'Delete this part?',
      confirmText: 'Delete part',
      cancelText: 'Keep it',
      variant: 'danger',
    })
    if (!ok) return
    URL.revokeObjectURL(part.url)
    setParts((prev) => prev.filter((p) => p.id !== part.id))
  }
  useEffect(() => {
    stopRecordingRef.current = stopRecording
  })

  // Tell the app-wide host about this session (floating bar, keep-alive, tab-close warning)
  const busy = isRecording || parts.length > 0 || !!unsavedPart || isSubmitting
  const sessionSeconds = usedSeconds + recordingTime
  useEffect(() => {
    host?.report({ meetingId, label: meetingLabel, busy, recording: isRecording, paused: isPaused, seconds: sessionSeconds })
  }, [host, meetingId, meetingLabel, busy, isRecording, isPaused, sessionSeconds])
  const pauseRef = useRef<() => void>(() => {})
  useEffect(() => {
    pauseRef.current = pauseRecording
  })
  useEffect(() => {
    host?.registerControls(meetingId, { togglePause: () => pauseRef.current() })
    return () => host?.registerControls(meetingId, null)
  }, [host, meetingId])
  // Unmounted while still busy can only mean the app is going away: clear the bar
  useEffect(() => () => host?.report({ meetingId, label: '', busy: false, recording: false, paused: false, seconds: 0 }), [host, meetingId])

  const discardRecording = async () => {
    if (parts.length > 1) {
      const ok = await confirm(`Discard all ${parts.length} parts? This cannot be undone.`, {
        title: 'Discard recording?',
        confirmText: 'Discard all',
        cancelText: 'Keep',
        variant: 'danger',
      })
      if (!ok) return
    }
    parts.forEach((p) => URL.revokeObjectURL(p.url))
    setParts([])
    setUnsavedPart(null)
    partStartRef.current = 0
    setRecordingTime(0)
    chunksRef.current = []
    sessionKeyRef.current = null
    chunkSequenceRef.current = 0
    lastUploadedIndexRef.current = 0
    setChunksUploaded(0)
    setChunkError(null)

    // Delete the session from server (cleans up S3 chunks)
    try {
      await fetch(`/api/meetings/${meetingId}/recording`, { method: 'DELETE' })
    } catch {
      // ignore
    }
  }

  // --- finalize: tell server to combine chunks + transcribe ---
  const submitRecording = async () => {
    if (unsavedPart || parts.length === 0) return
    setIsSubmitting(true)
    setSubmitError(null)
    setCurrentStatus('UPLOADING')
    setDidStartUpload(true)

    try {
      // Upload any remaining chunks first
      const ok = await uploadPendingChunks()
      if (!ok && chunkSequenceRef.current === 0) {
        throw new Error('No audio chunks were uploaded. Please try recording again.')
      }

      // Call finalize
      const res = await fetch(`/api/meetings/${meetingId}/recording/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          totalChunks: chunkSequenceRef.current,
          duration: usedSeconds,
          language: selectedLanguage !== 'auto' ? selectedLanguage : undefined,
          parts: parts.map(({ start, end }) => ({ start, end })),
        }),
      })

      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.error || 'Failed to start processing')
      }

      // Clear client state, start polling
      parts.forEach((p) => URL.revokeObjectURL(p.url))
      setParts([])
      setRecordingTime(0)
      setCurrentStatus('TRANSCRIBING')
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Upload failed'
      setSubmitError(msg)
      setCurrentStatus('FAILED')
      setCurrentError(msg)
    } finally {
      setIsSubmitting(false)
    }
  }

  // --- retry ---
  const handleRetry = async () => {
    // Deleting is permanent (audio removed from S3) — never on one click
    const ok = await confirm(
      hasAudio || hasTranscript
        ? 'This permanently deletes the recording, including its audio, so you can record again. To retry processing instead, use Re-transcribe.'
        : 'This permanently deletes this recording attempt and any uploaded audio so you can record again.',
      { title: 'Delete recording?', confirmText: 'Delete and record again', variant: 'danger' }
    )
    if (!ok) return
    try {
      await fetch(`/api/meetings/${meetingId}/recording`, { method: 'DELETE' })
    } catch {
      // ignore
    }
    setCurrentStatus(undefined)
    setCurrentError(null)
    setSubmitError(null)
    setDidStartUpload(false)
    sessionKeyRef.current = null
    chunkSequenceRef.current = 0
    lastUploadedIndexRef.current = 0
    setChunksUploaded(0)
    router.refresh()
  }

  /** Re-run the pipeline on the stored audio/transcript — no re-recording. */
  const handleReprocess = async (from: 'TRANSCRIBE' | 'ANALYZE') => {
    const ok = await confirm(
      from === 'TRANSCRIBE'
        ? 'Re-transcribe the stored audio and regenerate the analysis? The current transcript and analysis will be replaced.'
        : 'Regenerate the summary, key points, to-dos and quality score from the existing transcript?',
      { title: from === 'TRANSCRIBE' ? 'Re-transcribe recording' : 'Re-run analysis', confirmText: 'Reprocess' }
    )
    if (!ok) return
    setIsReprocessing(true)
    try {
      const res = await fetch(`/api/meetings/${meetingId}/recording/reprocess`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || 'Failed to start reprocessing')
      setDidStartUpload(true)
      setCurrentError(null)
      setCurrentStatus(from === 'TRANSCRIBE' ? 'TRANSCRIBING' : 'ANALYZING')
      toastSuccess(body.message || 'Reprocessing started')
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Failed to start reprocessing')
    } finally {
      setIsReprocessing(false)
    }
  }

  const reprocessButtons = (
    <div className="flex flex-wrap items-center gap-2">
      {hasAudio && (
        <button
          onClick={() => handleReprocess('TRANSCRIBE')}
          disabled={isReprocessing}
          className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-orange hover:bg-orange/10 rounded-xl transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${isReprocessing ? 'animate-spin' : ''}`} />
          Re-transcribe
        </button>
      )}
      {hasTranscript && (
        <button
          onClick={() => handleReprocess('ANALYZE')}
          disabled={isReprocessing}
          className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-orange hover:bg-orange/10 rounded-xl transition-colors disabled:opacity-50"
        >
          <Sparkles className="w-4 h-4" />
          Re-run analysis
        </button>
      )}
    </div>
  )

  // ---------------------------------------------------------------------------
  // Render: stale UPLOADING state (recording was interrupted by navigating away)
  // ---------------------------------------------------------------------------
  const isStaleUpload =
    currentStatus === 'UPLOADING' && !didStartUpload && hasExistingRecording

  if (isStaleUpload) {
    return (
      <div className="rounded-2xl bg-amber-500/5 border border-amber-500/20 p-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-full bg-amber-500/10 flex items-center justify-center">
              <AlertCircle className="w-6 h-6 text-amber-500" />
            </div>
            <div>
              <p className="font-medium text-dark-gray dark:text-white">Recording Interrupted</p>
              <p className="text-sm text-medium-gray">
                A previous recording session was not completed. Start a new recording to continue.
              </p>
            </div>
          </div>
          <button
            onClick={handleRetry}
            aria-label="Start new recording"
            className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-orange hover:bg-orange/10 rounded-xl transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            Start Over
          </button>
        </div>
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // Render: processing (active upload or server-side processing)
  // ---------------------------------------------------------------------------
  const isProcessing = ['UPLOADING', 'UPLOADED', 'TRANSCRIBING', 'ANALYZING'].includes(
    currentStatus ?? ''
  )

  if ((hasExistingRecording || didStartUpload) && isProcessing) {
    const progress = getProgress()
    return (
      <div className="rounded-2xl bg-blue-500/5 border border-blue-500/20 p-6 space-y-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-blue-500/10 flex items-center justify-center">
            <Loader2 className="w-6 h-6 text-blue-500 animate-spin" />
          </div>
          <div className="flex-1">
            <p className="font-medium text-dark-gray dark:text-white">
              {job?.kind === 'REPROCESS' ? 'Reprocessing Recording' : 'Processing Recording'}
            </p>
            <p className="text-sm text-medium-gray">
              {progress.label}
              {job && job.attempt > 1 && ` (attempt ${job.attempt})`}
            </p>
          </div>
          <p className="text-2xl font-bold text-blue-500">{progress.progress}%</p>
        </div>
        <div className="w-full h-3 bg-blue-500/10 rounded-full overflow-hidden">
          <div
            className="h-full bg-blue-500 rounded-full transition-all duration-500 ease-out"
            style={{ width: `${progress.progress}%` }}
          />
        </div>
        <div className="flex justify-between text-xs">
          {PROCESSING_STAGES.slice(0, 4).map((stage, i) => {
            const active = currentStatus === stage.status
            const past = PROCESSING_STAGES.findIndex((s) => s.status === currentStatus) > i
            return (
              <div
                key={stage.status}
                className={`flex items-center gap-1 ${
                  active
                    ? 'text-blue-500 font-medium'
                    : past
                      ? 'text-green-500'
                      : 'text-medium-gray'
                }`}
              >
                {past ? (
                  <CheckCircle2 className="w-3 h-3" />
                ) : active ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <div className="w-3 h-3 rounded-full border border-current" />
                )}
                <span className="hidden sm:inline">
                  {stage.status === 'UPLOADING' && 'Upload'}
                  {stage.status === 'UPLOADED' && 'Prepare'}
                  {stage.status === 'TRANSCRIBING' && 'Transcribe'}
                  {stage.status === 'ANALYZING' && 'Analyze'}
                </span>
              </div>
            )
          })}
        </div>
        <p className="text-xs text-medium-gray text-center">
          This may take 1–3 minutes depending on the recording length
        </p>
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // Render: completed
  // ---------------------------------------------------------------------------
  if ((hasExistingRecording || didStartUpload) && currentStatus === 'COMPLETED') {
    return (
      <div className="rounded-2xl bg-green-500/5 border border-green-500/20 p-6">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-green-500/10 flex items-center justify-center">
            <CheckCircle2 className="w-6 h-6 text-green-500" />
          </div>
          <div className="flex-1">
            <p className="font-medium text-dark-gray dark:text-white">Recording Complete</p>
            <p className="text-sm text-medium-gray">Transcript and analysis available below</p>
          </div>
          {reprocessButtons}
        </div>
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // Render: failed
  // ---------------------------------------------------------------------------
  if ((hasExistingRecording || didStartUpload) && currentStatus === 'FAILED') {
    return (
      <div className="rounded-2xl bg-red-500/5 border border-red-500/20 p-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-full bg-red-500/10 flex items-center justify-center">
              <AlertCircle className="w-6 h-6 text-red-500" />
            </div>
            <div>
              <p className="font-medium text-dark-gray dark:text-white">Recording Failed</p>
              <p className="text-sm text-medium-gray">
                {currentError || 'An error occurred while processing'}
              </p>
              {currentError?.includes('API key') && (
                <p className="text-xs text-red-400 mt-1">
                  Configure the AI provider API key in Admin → Settings
                </p>
              )}
              {currentError?.includes('S3') && (
                <p className="text-xs text-red-400 mt-1">
                  Configure AWS S3 in Admin → Settings → Recording Storage
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-col items-end gap-1">
            {reprocessButtons}
            <button
              onClick={handleRetry}
              aria-label="Discard and record again"
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-medium-gray hover:bg-red-500/10 hover:text-red-500 rounded-xl transition-colors"
            >
              <Mic className="w-4 h-4" />
              {hasAudio || hasTranscript ? 'Discard & record again' : 'Delete & record again'}
            </button>
          </div>
        </div>
        {job?.status === 'FAILED' && job.attempt > 1 && (
          <p className="text-xs text-medium-gray mt-3">Failed after {job.attempt} attempts at stage {job.stage.toLowerCase()}.</p>
        )}
      </div>
    )
  }

  // ---------------------------------------------------------------------------
  // Render: default (record / preview / submit)
  // ---------------------------------------------------------------------------
  return (
    <div className="rounded-2xl bg-white dark:bg-charcoal border border-off-white dark:border-medium-gray/20 p-6">
      {/* The page already titles this section ("Meeting Recording") */}
      {!isRecording && (
        <div className="flex justify-end mb-4">
          <span className="text-xs text-medium-gray">
            {parts.length > 0 ? `${fmt(usedSeconds)} of ${maxRecordingMins} min used` : `Max ${maxRecordingMins} minutes in total`}
          </span>
        </div>
      )}

      {meetingStatus === 'PROPOSED' && !isRecording && parts.length === 0 && !hasExistingRecording && (
        <div className="mb-4 p-3 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-blue-500 flex-shrink-0" />
          <p className="text-sm text-blue-600 dark:text-blue-400">
            You can start recording even before the employee accepts the meeting request.
          </p>
        </div>
      )}

      {submitError && !micBlocked && (
        <div className="mb-4 p-3 rounded-xl bg-red-500/10 border border-red-500/20">
          <p className="text-sm text-red-600 dark:text-red-400 font-medium">{submitError}</p>
        </div>
      )}

      {/* ---- Recording in progress: one track for the whole allowance, drawn from the live mic level ---- */}
      {isRecording && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <span
                role="status"
                className={`inline-flex items-center gap-2 h-8 px-3 rounded-full text-[13px] font-bold ${
                  isPaused ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'bg-red-500/10 text-red-700 dark:text-red-300'
                }`}
              >
                <span className={`w-2 h-2 rounded-full ${isPaused ? 'bg-amber-500' : 'bg-red-500 animate-pulse'}`} />
                {isPaused ? 'Paused' : 'REC'}
                {parts.length > 0 && <span className="font-medium opacity-80">· Part {parts.length + 1}</span>}
              </span>
              <span
                className={`font-mono text-4xl sm:text-[44px] font-bold leading-none tabular-nums ${
                  isPaused ? 'text-medium-gray' : 'text-dark-gray dark:text-white'
                }`}
              >
                {fmt(usedSeconds + recordingTime)}
              </span>
              <span className="text-sm leading-snug text-medium-gray">
                of {maxRecordingMins}:00
                <br />
                {fmt(Math.max(0, remainingSeconds - recordingTime))} left
              </span>
            </div>
            <div className="flex gap-2.5">
              <button
                onClick={pauseRecording}
                aria-label={isPaused ? 'Resume recording' : 'Pause recording'}
                className={`inline-flex items-center gap-2 h-11 px-5 rounded-xl text-sm font-semibold border transition-colors ${
                  isPaused
                    ? 'border-amber-300 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:border-amber-500/40 dark:text-amber-300'
                    : 'border-off-white bg-white text-dark-gray hover:bg-off-white dark:border-medium-gray/30 dark:bg-transparent dark:text-white dark:hover:bg-dark-gray'
                }`}
              >
                {isPaused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
                {isPaused ? 'Resume' : 'Pause'}
              </button>
              <button
                onClick={stopRecording}
                aria-label="Stop recording"
                className="inline-flex items-center gap-2 h-11 px-5 rounded-xl text-sm font-semibold bg-red-600 text-white hover:bg-red-700 transition-colors"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                Stop
              </button>
            </div>
          </div>

          <RecordingTimeline
            meter={meter}
            levels={[...parts.flatMap((p) => p.levels), ...liveLevels]}
            partSeconds={parts.map((p) => p.seconds)}
            maxSeconds={MAX_DURATION}
            paused={isPaused}
          />

          {callLost && (
            <div role="alert" className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
              <p className="text-sm text-amber-700 dark:text-amber-300">
                Call audio stopped being shared, so only your microphone is being recorded now. To get the other person back, stop this part and
                start a new one with the meeting tab shared.
              </p>
            </div>
          )}

          {!isPaused && meter && silentFor(liveLevels) && (
            <div role="alert" className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center gap-2">
              <MicOff className="w-4 h-4 text-amber-600 flex-shrink-0" />
              <p className="text-sm text-amber-700 dark:text-amber-300">
                We can&apos;t hear anything. Check that the microphone is on and not muted.
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs text-medium-gray">
            <span className="inline-flex items-center gap-2">
              {isUploadingChunk ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500" />
                  <span className="text-blue-500">Backing up to server...</span>
                </>
              ) : chunksUploaded > 0 ? (
                <>
                  <CloudUpload className="w-3.5 h-3.5 text-green-600" />
                  <span className="text-green-700 dark:text-green-400">{plural(chunksUploaded, 'backup')} saved to S3</span>
                </>
              ) : (
                <>
                  <CloudUpload className="w-3.5 h-3.5" />
                  <span>Audio backs up to S3 every 30s</span>
                </>
              )}
              {chunkError && <span className="text-yellow-600">· Backup warning: {chunkError} (will retry)</span>}
            </span>
            <span className="inline-flex items-center gap-3 min-w-0">
              {callActive && (
                <span className={`inline-flex items-center gap-1.5 ${callLost ? 'text-amber-600' : 'text-green-700 dark:text-green-400'}`}>
                  <MonitorSpeaker className="w-3.5 h-3.5 flex-shrink-0" />
                  {callLost ? 'Call audio stopped' : 'Call audio included'}
                </span>
              )}
              {micLabel && (
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <Mic className="w-3.5 h-3.5 flex-shrink-0" />
                  <span className="truncate max-w-[260px]">{micLabel}</span>
                </span>
              )}
            </span>
          </div>
        </div>
      )}

      {/* ---- Parts recorded so far: review, add another part, submit ---- */}
      {!isRecording && (parts.length > 0 || unsavedPart) && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-medium text-dark-gray dark:text-white">
              {plural(parts.length, 'part')} recorded <span className="text-medium-gray font-normal">· {fmt(usedSeconds)} total</span>
            </p>
            <p className="text-xs text-medium-gray">{fmt(Math.max(0, remainingSeconds))} left of {maxRecordingMins} min</p>
          </div>

          {parts.length > 0 && (
            <ol className="space-y-2" aria-label="Recorded parts">
              {parts.map((p, i) => (
                <li key={p.id} className="flex items-center gap-3 rounded-xl border border-off-white dark:border-medium-gray/20 bg-off-white/40 dark:bg-dark-gray/40 px-3 py-2">
                  <span className="text-sm font-medium text-dark-gray dark:text-white whitespace-nowrap">Part {i + 1}</span>
                  <AudioPlayer src={p.url} knownDuration={p.seconds} compact label={`Part ${i + 1}`} className="flex-1" />
                  <button
                    type="button"
                    onClick={() => deletePart(p, i)}
                    disabled={isSubmitting}
                    aria-label={`Delete part ${i + 1}`}
                    className="p-2 rounded-lg text-medium-gray hover:text-red-500 hover:bg-red-500/10 transition-colors disabled:opacity-50"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </li>
              ))}
            </ol>
          )}

          {unsavedPart && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 flex flex-wrap items-center gap-3">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
              <p className="flex-1 min-w-0 text-sm text-dark-gray dark:text-white">
                The last part ({fmt(unsavedPart.seconds)}) couldn&apos;t be saved to the server{chunkError ? `: ${chunkError}` : ''}.
              </p>
              <button type="button" onClick={() => savePart(unsavedPart.blob, unsavedPart.seconds, unsavedPart.levels)} disabled={isUploadingChunk} className="text-sm font-medium text-orange hover:underline disabled:opacity-50">
                {isUploadingChunk ? 'Retrying...' : 'Retry upload'}
              </button>
              <button type="button" onClick={() => setUnsavedPart(null)} className="text-sm text-medium-gray hover:text-red-500">
                Drop it
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={discardRecording}
              disabled={isSubmitting}
              aria-label="Discard recording"
              className="px-4 py-2 text-sm font-medium text-medium-gray hover:text-red-500 transition-colors disabled:opacity-50"
            >
              {parts.length > 1 ? 'Discard all' : 'Discard'}
            </button>
            <button
              type="button"
              onClick={startRecording}
              disabled={isSubmitting || !!unsavedPart || remainingSeconds < MIN_PART_SECONDS}
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-xl border border-light-gray/60 dark:border-medium-gray/40 bg-white dark:bg-charcoal text-dark-gray dark:text-white hover:bg-off-white dark:hover:bg-dark-gray disabled:opacity-50 transition-colors"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              Add another part
            </button>
            <button
              onClick={submitRecording}
              disabled={isSubmitting || parts.length === 0 || !!unsavedPart}
              aria-label="Save and transcribe recording"
              className="flex items-center gap-2 px-6 py-2 text-sm font-medium bg-orange text-white rounded-xl hover:bg-orange/90 disabled:opacity-50 transition-colors"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Finalizing...
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  Save &amp; Transcribe
                </>
              )}
            </button>
          </div>
          <p className="text-xs text-medium-gray text-center">
            {remainingSeconds < MIN_PART_SECONDS
              ? `The ${maxRecordingMins}-minute limit is used up. Save to transcribe.`
              : 'Parts are joined in order and transcribed together. No parts can be added after saving.'}
          </p>
        </div>
      )}

      {/* ---- Microphone blocked ---- */}
      {!isRecording && micBlocked && (
        <MicTroubleshooting
          micPermGranted={micPermGranted}
          micRetryCount={micRetryCount}
          onRetry={() => { setMicBlocked(false); setMicPermGranted(false); startRecording() }}
        />
      )}

      {/* ---- Start recording ---- */}
      {!isRecording && parts.length === 0 && !unsavedPart && !micBlocked && (
        <div className="text-center space-y-5">
          {/* Recording setup: language + microphone side by side */}
          <div className="grid gap-4 sm:grid-cols-2 max-w-xl mx-auto text-left">
            <div className="min-w-0">
              <label htmlFor="recording-language" className="flex items-center gap-1.5 text-xs font-medium text-medium-gray mb-1.5">
                <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                Language
              </label>
              <Select
                id="recording-language"
                value={selectedLanguage}
                onChange={(e) => setSelectedLanguage(e.target.value)}
                className="px-3 py-2.5 truncate focus:ring-orange/50"
              >
                {LANGUAGE_OPTIONS.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.label}
                  </option>
                ))}
              </Select>
            </div>
            <MicPicker value={selectedMic} onChange={setSelectedMic} />
          </div>
          {/* Remote call: record the other person too (shared Meet / Zoom tab audio) */}
          <div className="max-w-xl mx-auto text-left rounded-xl border border-off-white dark:border-medium-gray/20 px-4 py-3">
            {callSupported ? (
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  role="switch"
                  checked={includeCall}
                  onChange={(e) => toggleIncludeCall(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded accent-orange"
                />
                <span>
                  <span className="flex items-center gap-1.5 text-sm font-medium text-dark-gray dark:text-white">
                    <MonitorSpeaker className="w-4 h-4" aria-hidden="true" />
                    Include call audio (remote meeting)
                  </span>
                  <span className="block mt-0.5 text-xs text-medium-gray">
                    For Google Meet or Zoom in a browser tab. When you press Start, pick the meeting&apos;s tab and keep &ldquo;Also share tab
                    audio&rdquo; ticked. Works in Chrome and Edge; headphones give the cleanest recording.
                  </span>
                </span>
              </label>
            ) : (
              <p className="flex items-start gap-2 text-xs text-medium-gray">
                <MonitorSpeaker className="w-4 h-4 flex-none" aria-hidden="true" />
                Recording the other side of a remote call needs Chrome or Edge on a computer. You can also upload the call&apos;s recording afterwards.
              </p>
            )}
          </div>
          <button
            onClick={startRecording}
            aria-label="Start recording"
            className="inline-flex items-center gap-3 px-8 py-4 text-lg font-medium bg-gradient-to-r from-red-500 to-orange text-white rounded-2xl hover:opacity-90 transition-opacity shadow-lg"
          >
            <div className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center">
              <Mic className="w-5 h-5" />
            </div>
            Start Recording
          </button>
          <p className="text-xs text-medium-gray">
            {selectedLanguage === 'auto'
              ? 'Language will be auto-detected. Select a specific language for better accuracy.'
              : `Recording will be transcribed in ${LANGUAGE_OPTIONS.find((l) => l.code === selectedLanguage)?.label}`}
          </p>
          <AddRecordingActions
            meetingId={meetingId}
            language={selectedLanguage}
            onStarted={(status) => {
              setDidStartUpload(true)
              setCurrentError(null)
              setCurrentStatus(status)
            }}
          />
        </div>
      )}
    </div>
  )
}
