import { describe, it, expect } from 'vitest'
import { notePressHit, pressHitFor } from '../pressHit'

describe('pressHit record', () => {
  it('answers the noted layer for the same event object', () => {
    const e = new Event('pointerdown')
    notePressHit(e, 'dimensionLabel')
    expect(pressHitFor(e)).toBe('dimensionLabel')
  })

  it('answers null for a resolved miss', () => {
    const e = new Event('pointerdown')
    notePressHit(e, null)
    expect(pressHitFor(e)).toBeNull()
  })

  it('answers undefined for an event that was never noted', () => {
    const noted = new Event('pointerdown')
    notePressHit(noted, 'face')
    expect(pressHitFor(new Event('pointerdown'))).toBeUndefined()
  })

  it('keeps only the last press: an earlier event reads undefined', () => {
    const first = new Event('pointerdown')
    const second = new Event('pointerdown')
    notePressHit(first, 'face')
    notePressHit(second, null)
    expect(pressHitFor(first)).toBeUndefined()
    expect(pressHitFor(second)).toBeNull()
  })
})
