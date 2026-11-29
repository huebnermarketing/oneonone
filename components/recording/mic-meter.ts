/**
 * Live microphone level for the recorder's waveform. Reads the same MediaStream the MediaRecorder
 * uses through a Web Audio analyser (nothing is recorded or sent anywhere). Components read the
 * level with useSyncExternalStore; the recorder takes the per-second peak for the timeline.
 */

/** Below this (0–1 scale) a second counts as silence. Speech sits around 0.3–0.8. */
export const SILENCE_LEVEL = 0.12
/** Seconds of continuous silence before the recorder warns that nothing is being heard. */
export const SILENCE_WARN_SECONDS = 10

/** RMS of a time-domain buffer → 0..1 on a perceptual (square-root) scale. */
export function rmsToLevel(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 0) return 0
  return Math.min(1, Math.sqrt(rms) * 1.6)
}

/** RMS of samples in [-1, 1]. */
export function rms(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

/** True when the last `seconds` entries of `levels` are all below the silence threshold. */
export function silentFor(levels: number[], seconds = SILENCE_WARN_SECONDS): boolean {
  if (levels.length < seconds) return false
  for (let i = levels.length - seconds; i < levels.length; i++) if (levels[i] >= SILENCE_LEVEL) return false
  return true
}

/**
 * Peak level per slot when `levels` (one value per second) is shown as `slots` bars covering
 * `maxSeconds`. Slots past the recorded time are null (drawn as empty track).
 */
export function slotPeaks(levels: number[], slots: number, maxSeconds: number): (number | null)[] {
  const per = maxSeconds / slots
  const out: (number | null)[] = []
  for (let i = 0; i < slots; i++) {
    const from = Math.floor(i * per)
    if (from >= levels.length) {
      out.push(null)
      continue
    }
    const to = Math.min(levels.length, Math.max(from + 1, Math.floor((i + 1) * per)))
    let peak = 0
    for (let s = from; s < to; s++) peak = Math.max(peak, levels[s])
    out.push(peak)
  }
  return out
}

export interface MicMeter {
  /** Current level 0..1 (updates ~8 times a second) */
  getLevel(): number
  subscribe(listener: () => void): () => void
  /** Highest level since the last call (then resets) — one value per recorded second */
  takePeak(): number
  /** The microphone's name, when the browser shares it */
  label: string
  stop(): void
}

const SAMPLE_MS = 120

/** Start metering a stream. Returns null when Web Audio is unavailable (the recorder still works). */
export function createMicMeter(stream: MediaStream): MicMeter | null {
  if (typeof window === 'undefined') return null
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctx) return null
  let ctx: AudioContext
  try {
    ctx = new Ctx()
  } catch {
    return null
  }
  const source = ctx.createMediaStreamSource(stream)
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 1024
  analyser.smoothingTimeConstant = 0.5
  source.connect(analyser)
  if (ctx.state === 'suspended') ctx.resume().catch(() => {})

  const buffer = new Float32Array(analyser.fftSize)
  const listeners = new Set<() => void>()
  let level = 0
  let peak = 0
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(buffer)
    level = rmsToLevel(rms(buffer))
    peak = Math.max(peak, level)
    listeners.forEach((l) => l())
  }, SAMPLE_MS)

  return {
    getLevel: () => level,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    takePeak() {
      const p = peak
      peak = 0
      return p
    },
    label: stream.getAudioTracks()[0]?.label ?? '',
    stop() {
      clearInterval(timer)
      listeners.clear()
      try {
        source.disconnect()
      } catch {}
      ctx.close().catch(() => {})
    },
  }
}
