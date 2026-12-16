'use client'

import { useRef, useState } from 'react'
import { FileText, Loader2, Upload } from 'lucide-react'
import { Modal } from '@/components/ui/modal'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast'
import { formatFileSize } from '@/lib/ui'
import { normalizeTranscript, transcriptProblem, transcriptWordCount, TRANSCRIPT_FILE_TYPES } from '@/lib/transcript-import'

/**
 * For meetings that weren't recorded in the app: upload a recording file (audio or video from Zoom, Meet, a
 * phone…) or add a transcript (paste, or load .txt / .vtt / .srt). Both end in the usual processing view.
 * Server side: lib/recording-import.ts.
 */

const ACCEPT_MEDIA = 'audio/*,video/*,.m4a,.mp3,.mp4,.wav,.webm,.ogg,.opus,.aac,.flac,.mov,.mkv'
const MAX_BYTES = 500 * 1024 * 1024

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'Something went wrong')
  return data
}

export function AddRecordingActions({
  meetingId,
  language,
  onStarted,
}: {
  meetingId: string
  language: string
  /** Processing has started on the server; show the processing view */
  onStarted: (status: 'TRANSCRIBING' | 'ANALYZING') => void
}) {
  const [open, setOpen] = useState<'upload' | 'transcript' | null>(null)
  return (
    <div className="pt-1">
      <p className="text-xs text-medium-gray mb-2">Not recorded here?</p>
      <div className="flex flex-wrap justify-center gap-2">
        <button
          type="button"
          onClick={() => setOpen('upload')}
          className="inline-flex items-center gap-2 h-9 px-3.5 rounded-xl border border-light-gray/60 dark:border-medium-gray/40 text-sm font-medium text-dark-gray dark:text-white hover:bg-off-white dark:hover:bg-dark-gray"
        >
          <Upload className="w-4 h-4" aria-hidden="true" />
          Upload a recording
        </button>
        <button
          type="button"
          onClick={() => setOpen('transcript')}
          className="inline-flex items-center gap-2 h-9 px-3.5 rounded-xl border border-light-gray/60 dark:border-medium-gray/40 text-sm font-medium text-dark-gray dark:text-white hover:bg-off-white dark:hover:bg-dark-gray"
        >
          <FileText className="w-4 h-4" aria-hidden="true" />
          Add transcript
        </button>
      </div>
      {open === 'upload' && (
        <UploadRecordingDialog
          meetingId={meetingId}
          language={language}
          onClose={() => setOpen(null)}
          onStarted={() => {
            setOpen(null)
            onStarted('TRANSCRIBING')
          }}
        />
      )}
      {open === 'transcript' && (
        <AddTranscriptDialog
          meetingId={meetingId}
          language={language}
          onClose={() => setOpen(null)}
          onStarted={() => {
            setOpen(null)
            onStarted('ANALYZING')
          }}
        />
      )}
    </div>
  )
}

function UploadRecordingDialog({ meetingId, language, onClose, onStarted }: { meetingId: string; language: string; onClose: () => void; onStarted: () => void }) {
  const { toastError } = useToast()
  const [file, setFile] = useState<File | null>(null)
  const [phase, setPhase] = useState<'idle' | 'uploading' | 'converting'>('idle')
  const [progress, setProgress] = useState(0)
  const cancelled = useRef(false)
  const busy = phase !== 'idle'

  const pick = (f: File | undefined) => {
    if (!f) return
    if (f.size > MAX_BYTES) {
      toastError('That file is larger than 500 MB. Export audio only (for example Zoom’s .m4a) and try again.')
      return
    }
    setFile(f)
  }

  const upload = async () => {
    if (!file) return
    cancelled.current = false
    setPhase('uploading')
    setProgress(0)
    try {
      const { chunkBytes, chunks } = await postJson(`/api/meetings/${meetingId}/recording/import`, { fileName: file.name, size: file.size })
      for (let i = 0; i < chunks; i++) {
        if (cancelled.current) return
        const piece = file.slice(i * chunkBytes, Math.min(file.size, (i + 1) * chunkBytes))
        let tries = 0
        for (;;) {
          const res = await fetch(`/api/meetings/${meetingId}/recording/import/chunk?index=${i}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: piece,
          }).catch(() => null)
          if (res?.ok) break
          if (++tries >= 3) {
            const data = res ? await res.json().catch(() => ({})) : {}
            throw new Error(data.error || 'Upload failed. Check your connection and try again.')
          }
          await new Promise((r) => setTimeout(r, 1500 * tries))
        }
        setProgress(Math.round(((i + 1) / chunks) * 100))
      }
      setPhase('converting')
      await postJson(`/api/meetings/${meetingId}/recording/import/complete`, { language })
      onStarted()
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Upload failed')
      setPhase('idle')
    }
  }

  return (
    <Modal
      open
      onClose={() => {
        cancelled.current = true
        onClose()
      }}
      busy={phase === 'converting'}
      title="Upload a recording"
      description="Any audio or video file of this meeting: a Zoom or Google Meet recording, or one from a phone. Only the audio is kept; it's transcribed and analysed like an in-app recording."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={phase === 'converting'}>
            Cancel
          </Button>
          <Button variant="accent" onClick={upload} disabled={!file || busy}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Upload className="w-4 h-4" aria-hidden="true" />}
            <span className="ml-2">{phase === 'uploading' ? `Uploading ${progress}%` : phase === 'converting' ? 'Preparing audio…' : 'Upload'}</span>
          </Button>
        </>
      }
    >
      <label
        className="flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-light-gray/60 dark:border-medium-gray/40 px-6 py-8 text-center cursor-pointer hover:bg-off-white/60 dark:hover:bg-dark-gray/40"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          if (!busy) pick(e.dataTransfer.files?.[0])
        }}
      >
        <Upload className="w-6 h-6 text-medium-gray" aria-hidden="true" />
        {file ? (
          <>
            <span className="text-sm font-semibold text-dark-gray dark:text-white break-all">{file.name}</span>
            <span className="text-xs text-medium-gray">{formatFileSize(file.size)} · choose another file</span>
          </>
        ) : (
          <>
            <span className="text-sm font-semibold text-dark-gray dark:text-white">Choose a file or drop it here</span>
            <span className="text-xs text-medium-gray">m4a, mp3, mp4, wav, webm, mov… up to 500 MB and 3 hours</span>
          </>
        )}
        <input type="file" accept={ACCEPT_MEDIA} className="sr-only" disabled={busy} onChange={(e) => pick(e.target.files?.[0])} />
      </label>
      {busy && (
        <div className="mt-4">
          <div className="h-2 rounded-full bg-off-white dark:bg-dark-gray overflow-hidden">
            <div className="h-full bg-orange transition-[width] duration-300" style={{ width: `${phase === 'converting' ? 100 : progress}%` }} />
          </div>
          <p className="mt-2 text-xs text-medium-gray" role="status">
            {phase === 'converting' ? 'Extracting the audio. Large video files can take a minute.' : 'Keep this page open until the upload finishes.'}
          </p>
        </div>
      )}
    </Modal>
  )
}

function AddTranscriptDialog({ meetingId, language, onClose, onStarted }: { meetingId: string; language: string; onClose: () => void; onStarted: () => void }) {
  const { toastError } = useToast()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const cleaned = normalizeTranscript(text)
  const problem = text.trim() ? transcriptProblem(cleaned) : null

  const load = async (f: File | undefined) => {
    if (!f) return
    if (f.size > 2 * 1024 * 1024) {
      toastError('That file is too large for a transcript (2 MB max).')
      return
    }
    setText(normalizeTranscript(await f.text()))
  }

  const submit = async () => {
    setBusy(true)
    try {
      await postJson(`/api/meetings/${meetingId}/recording/transcript`, { text: cleaned, language })
      onStarted()
    } catch (err) {
      toastError(err instanceof Error ? err.message : 'Could not save the transcript')
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="lg"
      title="Add transcript"
      description="Paste the conversation or load a transcript file (.txt, .vtt, .srt). Timestamps are removed; “Name: text” lines keep who said what. It's analysed like a recording, with no audio."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="accent" onClick={submit} disabled={busy || !text.trim() || !!problem}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <FileText className="w-4 h-4" aria-hidden="true" />}
            <span className="ml-2">Save and analyse</span>
          </Button>
        </>
      }
    >
      <div className="flex items-center justify-between gap-3 mb-2">
        <label htmlFor="manual-transcript" className="text-sm font-medium text-dark-gray dark:text-white">
          Transcript
        </label>
        <label className="inline-flex items-center gap-1.5 text-sm font-medium text-orange-700 dark:text-orange cursor-pointer hover:underline">
          <Upload className="w-3.5 h-3.5" aria-hidden="true" />
          Load a file
          <input type="file" accept={TRANSCRIPT_FILE_TYPES.join(',')} className="sr-only" disabled={busy} onChange={(e) => load(e.target.files?.[0])} />
        </label>
      </div>
      <textarea
        id="manual-transcript"
        value={text}
        onChange={(e) => setText(e.target.value)}
        disabled={busy}
        rows={14}
        placeholder={'Priya: How did the release go this week?\n\nRahul: Mostly fine, the test environment was down on Tuesday…'}
        className="w-full rounded-xl border border-light-gray/60 dark:border-medium-gray/40 bg-white dark:bg-dark-gray px-4 py-3 text-sm text-dark-gray dark:text-white focus:outline-none focus:ring-2 focus:ring-orange/40 resize-y"
      />
      <p className={`mt-2 text-xs ${problem ? 'text-red-600' : 'text-medium-gray'}`} role="status">
        {problem ?? (text.trim() ? `${transcriptWordCount(cleaned)} words` : 'At least 30 words.')}
      </p>
    </Modal>
  )
}
