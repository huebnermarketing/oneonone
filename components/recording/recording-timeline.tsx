'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { cn } from '@/lib/utils'
import { slotPeaks, type MicMeter } from './mic-meter'

/** One bar per ~5 px of track width (bar + gap), so the track never overflows on a phone */
const PX_PER_SLOT = 5
const MIN_SLOTS = 40
const MAX_SLOTS = 180
const DEFAULT_SLOTS = 120
const MIN_BAR = 4
const MAX_BAR = 68

const noop = () => () => {}
const zero = () => 0

/**
 * The whole recording allowance as one track: what's been recorded so far is drawn as a waveform
 * from the real microphone level (one peak per second), the newest bar follows the live level, a
 * red line marks "now", and earlier parts are marked. Paused → grey and still.
 */
export function RecordingTimeline({
  meter,
  levels,
  partSeconds,
  maxSeconds,
  paused,
  className,
}: {
  meter: MicMeter | null
  /** One level (0..1) per recorded second across all parts, current part last */
  levels: number[]
  /** Length of each finished part in seconds (to mark where the next part starts) */
  partSeconds: number[]
  maxSeconds: number
  paused: boolean
  className?: string
}) {
  const live = useSyncExternalStore(meter?.subscribe ?? noop, meter?.getLevel ?? zero, zero)
  const trackRef = useRef<HTMLDivElement>(null)
  const [slots, setSlots] = useState(DEFAULT_SLOTS)
  useEffect(() => {
    const el = trackRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([entry]) => {
      const n = Math.floor(entry.contentRect.width / PX_PER_SLOT)
      setSlots(Math.max(MIN_SLOTS, Math.min(MAX_SLOTS, n)))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const peaks = slotPeaks(levels, slots, maxSeconds)
  const per = maxSeconds / slots
  const nowSlot = Math.min(slots - 1, Math.floor(levels.length / per))
  const nowPct = Math.min(100, (levels.length / maxSeconds) * 100)

  const markers: { pct: number; label: string }[] = []
  let acc = 0
  partSeconds.forEach((s, i) => {
    acc += s
    if (acc > 0 && acc < maxSeconds) markers.push({ pct: (acc / maxSeconds) * 100, label: `Part ${i + 2}` })
  })
  const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1].map((f) => Math.round((f * maxSeconds) / 60))

  return (
    <div className={cn('space-y-1.5', className)}>
      <div
        ref={trackRef}
        role="img"
        aria-label={paused ? 'Recording paused' : 'Live microphone level'}
        className="relative h-[92px] rounded-2xl bg-off-white dark:bg-dark-gray px-2.5 flex items-center gap-[2px]"
      >
        {peaks.map((p, i) => {
          const isNow = i === nowSlot
          // The "now" bar follows the microphone live; once its time has passed it keeps that stretch's peak
          const value = isNow && !paused && meter ? live : p
          if (value == null) return <span key={i} aria-hidden="true" className="flex-1 min-w-[2px] h-1 rounded-full bg-light-gray/40 dark:bg-medium-gray/30" />
          const height = Math.round(MIN_BAR + value * (MAX_BAR - MIN_BAR))
          return (
            <span
              key={i}
              aria-hidden="true"
              style={{ height }}
              className={cn(
                'flex-1 min-w-[2px] rounded-full transition-[height] duration-150 ease-out',
                paused ? 'bg-light-gray dark:bg-medium-gray/60' : isNow ? 'bg-red-500' : i >= nowSlot - 2 ? 'bg-orange' : 'bg-orange/70'
              )}
            />
          )
        })}
        {markers.map((m) => (
          <span key={m.label} aria-hidden="true" className="absolute top-2 bottom-2 border-l-2 border-dashed border-orange/70" style={{ left: `calc(10px + (100% - 20px) * ${m.pct / 100})` }}>
            <span className="absolute -bottom-0.5 left-1.5 text-[10px] font-bold text-orange-700 dark:text-orange whitespace-nowrap">{m.label}</span>
          </span>
        ))}
        {!paused && (
          <span aria-hidden="true" className="absolute top-2.5 bottom-2.5 w-0.5 bg-red-500 transition-[left] duration-1000 ease-linear" style={{ left: `calc(10px + (100% - 20px) * ${nowPct / 100})` }}>
            <span className="absolute -top-1 -left-1 w-2.5 h-2.5 rounded-full bg-red-500" />
          </span>
        )}
      </div>
      <div aria-hidden="true" className="flex justify-between px-2.5 text-[11px] text-light-gray dark:text-medium-gray">
        {ticks.map((t, i) => (
          <span key={i}>{t === 0 ? '0' : `${t} min`}</span>
        ))}
      </div>
    </div>
  )
}
