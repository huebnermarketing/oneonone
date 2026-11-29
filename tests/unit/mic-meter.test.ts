import { describe, expect, it } from 'vitest'
import { rms, rmsToLevel, silentFor, slotPeaks, SILENCE_LEVEL, SILENCE_WARN_SECONDS } from '@/components/recording/mic-meter'

describe('rms', () => {
  it('is 0 for an empty or silent buffer', () => {
    expect(rms([])).toBe(0)
    expect(rms(new Float32Array(16))).toBe(0)
  })
  it('matches the amplitude of a constant signal', () => {
    expect(rms([0.5, -0.5, 0.5, -0.5])).toBeCloseTo(0.5)
  })
})

describe('rmsToLevel', () => {
  it('clamps to 0..1 and handles bad input', () => {
    expect(rmsToLevel(0)).toBe(0)
    expect(rmsToLevel(-1)).toBe(0)
    expect(rmsToLevel(Number.NaN)).toBe(0)
    expect(rmsToLevel(1)).toBe(1)
  })
  it('puts normal speech well above the silence threshold and room noise below it', () => {
    expect(rmsToLevel(0.05)).toBeGreaterThan(0.3)
    expect(rmsToLevel(0.002)).toBeLessThan(SILENCE_LEVEL)
  })
})

describe('silentFor', () => {
  it('needs a full window of quiet seconds', () => {
    expect(silentFor(Array(SILENCE_WARN_SECONDS - 1).fill(0))).toBe(false)
    expect(silentFor(Array(SILENCE_WARN_SECONDS).fill(0))).toBe(true)
  })
  it('resets when anyone speaks inside the window', () => {
    const levels = [...Array(20).fill(0), 0.5, ...Array(SILENCE_WARN_SECONDS - 1).fill(0)]
    expect(silentFor(levels)).toBe(false)
    expect(silentFor([...levels, 0])).toBe(true)
  })
})

describe('slotPeaks', () => {
  it('returns null for slots past the recorded time', () => {
    const out = slotPeaks([0.2, 0.4], 4, 8)
    expect(out).toEqual([0.4, null, null, null])
  })
  it('keeps the loudest second in each slot', () => {
    expect(slotPeaks([0.1, 0.9, 0.3, 0.2], 2, 4)).toEqual([0.9, 0.3])
  })
  it('works when there are more slots than seconds', () => {
    const out = slotPeaks([0.5], 120, 60)
    expect(out[0]).toBe(0.5)
    expect(out[1]).toBe(0.5)
    expect(out[2]).toBeNull()
    expect(out).toHaveLength(120)
  })
})
