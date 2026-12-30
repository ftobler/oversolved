// The thread table's own contract: proposals carry unique texts, every entry's
// tap drill can prepare its thread, the inch sizes are the standard ones, and
// the tap drill falls back to nominal minus pitch for an own size.
import { describe, it, expect } from 'vitest'
import {
  THREAD_TABLE, matchingThreadEntry, nearestShaftThread, nearestThread, tapDrill, threadEntryFor,
  threadLabel, threadName, threadSpecOf,
} from '../threadTable'

describe('the thread table', () => {
  it('gives every entry a unique text', () => {
    const names = THREAD_TABLE.map((e) => threadName(e))
    expect(new Set(names).size).toBe(names.length)
  })

  it('gives every entry a positive nominal, pitch and tap drill below the nominal', () => {
    for (const entry of THREAD_TABLE) {
      const name = threadName(entry)
      expect(entry.nominal, name).toBeGreaterThan(0)
      expect(entry.pitch, name).toBeGreaterThan(0)
      expect(entry.tapDrill, name).toBeGreaterThan(0)
      expect(entry.tapDrill, name).toBeLessThan(entry.nominal)
    }
  })

  // The published drill for one representative row per series, so a row edited
  // to a plausible-looking but wrong number cannot pass on the inequality above.
  const PUBLISHED_DRILLS: Record<string, number> = {
    'M2x0.4': 1.6,
    'M2.5x0.45': 2.05,
    'M3x0.5': 2.5,
    'M4x0.7': 3.3,
    'M5x0.8': 4.2,
    'M6x1': 5,
    'M8x1.25': 6.8,
    'M10x1.5': 8.5,
    'M12x1.75': 10.2,
    'M14x2': 12,
    'M16x2': 14,
    'M18x2.5': 15.5,
    'M20x2.5': 17.5,
    'M22x2.5': 19.5,
    'M24x3': 21,
    '1/4-20 UNC': 5.1054,
    '1/4-28 UNF': 5.4102,
    '5/16-18 UNC': 6.5278,
    '5/16-24 UNF': 6.9088,
    '3/8-16 UNC': 7.9375,
    '3/8-24 UNF': 8.4328,
  }

  it('pins the published tap drill of every table row', () => {
    for (const entry of THREAD_TABLE) {
      const name = threadName(entry)
      expect(PUBLISHED_DRILLS[name], `${name} has a published drill`).toBeDefined()
      expect(tapDrill(entry), name).toBeCloseTo(PUBLISHED_DRILLS[name], 4)
    }
    for (const name of Object.keys(PUBLISHED_DRILLS)) {
      expect(THREAD_TABLE.some((candidate) => threadName(candidate) === name), name).toBe(true)
    }
  })

  it('declares the metric numbers as nominal x pitch and leaves the name off', () => {
    for (const entry of THREAD_TABLE.filter((e) => e.system === 'metric')) {
      expect(entry.name).toBeUndefined()
      expect(threadName(entry)).toBe(`M${entry.nominal}x${entry.pitch}`)
    }
  })

  it('declares the unified entries with their inch names and numbers', () => {
    for (const entry of THREAD_TABLE.filter((e) => e.system !== 'metric')) {
      const match = /^(\d+)\/(\d+)-(\d+) (UNC|UNF)$/.exec(entry.name ?? '')
      expect(match, entry.name).not.toBeNull()
      const majorInch = Number(match![1]) / Number(match![2])
      expect(majorInch * 25.4, entry.name).toBeCloseTo(entry.nominal, 3)
      expect(25.4 / Number(match![3]), entry.name).toBeCloseTo(entry.pitch, 3)
      expect(entry.system, entry.name).toBe(match![4].toLowerCase())
      expect(threadName(entry)).toBe(entry.name)
    }
  })

  it('looks entries up by their numbers and labels them with the drill', () => {
    const m6 = threadEntryFor(6, 1)
    expect(m6).not.toBeNull()
    expect(matchingThreadEntry({ nominal: 6, pitch: 1 })).toBe(m6)
    expect(threadLabel(m6!)).toBe('M6x1 (drill 5)')
    expect(threadEntryFor(7, 1)).toBeNull()
    // The published drill follows the numbers even without a name.
    expect(tapDrill({ nominal: 6.35, pitch: 1.27 })).toBeCloseTo(5.1054, 4)
    // An own size has no table row, and its tap drill is nominal minus pitch.
    expect(tapDrill({ nominal: 7, pitch: 1 })).toBe(6)
    const spec = threadSpecOf(m6!)
    expect(spec).toEqual({ nominal: 6, pitch: 1 })
  })

  it('proposes a bore by tap drill or nominal and a shaft by nominal only', () => {
    expect(threadName(nearestThread(5))).toBe('M6x1')
    expect(threadName(nearestThread(6))).toBe('M6x1')
    expect(threadName(nearestShaftThread(5))).toBe('M5x0.8')
    expect(threadName(nearestShaftThread(5.1))).toBe('M5x0.8')
    expect(threadName(nearestShaftThread(10))).toBe('M10x1.5')
  })
})
