// The hole thread spec's boundary checks: a well-formed spec loads with its
// two numbers and optional name, any positive pair with pitch below nominal is
// accepted, and the retired `designation` field is refused by name.
import { describe, it, expect } from 'vitest'
import { loadPartDoc } from '@/persistence/docSchema'

function doc(thread: unknown): Record<string, unknown> {
  return {
    kind: 'part',
    features: [{
      id: 'h1',
      kind: 'hole',
      hole: { sketch: '@sk1', diameter: 5, depth_mode: 'blind', depth: 6, thread },
    }],
  }
}

const M6 = { nominal: 6, pitch: 1 }

describe('hole thread document validation', () => {
  it('accepts a thread spec and keeps its payload', () => {
    const result = loadPartDoc(doc(M6))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const hole = (result.doc.features as Record<string, unknown>[])[0].hole as Record<string, unknown>
    expect(hole.thread).toEqual(M6)
  })

  it('accepts an own size and a non-M name', () => {
    expect(loadPartDoc(doc({ nominal: 7, pitch: 1 })).ok).toBe(true)
    expect(loadPartDoc(doc({ nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' })).ok).toBe(true)
  })

  it('refuses the retired designation field by its own name', () => {
    const result = loadPartDoc(doc({ designation: 'M6x1', nominal: 6, pitch: 1 }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('features[0].hole.thread.designation')
    expect(result.error.message).toContain('designation')
  })

  it('rejects non-positive numbers and a pitch not below the nominal', () => {
    const zeroNominal = loadPartDoc(doc({ nominal: 0, pitch: 0.5 }))
    expect(zeroNominal.ok).toBe(false)
    if (!zeroNominal.ok) expect(zeroNominal.error.field).toBe('features[0].hole.thread.nominal')
    const zero = loadPartDoc(doc({ nominal: 7, pitch: 0 }))
    expect(zero.ok).toBe(false)
    if (!zero.ok) expect(zero.error.field).toBe('features[0].hole.thread.pitch')
    const tooFine = loadPartDoc(doc({ nominal: 7, pitch: 7 }))
    expect(tooFine.ok).toBe(false)
    if (!tooFine.ok) expect(tooFine.error.field).toBe('features[0].hole.thread.pitch')
  })

  it('rejects a missing nominal and a non-record spec', () => {
    const missing = loadPartDoc(doc({ pitch: 1 }))
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error.field).toBe('features[0].hole.thread.nominal')
    const result = loadPartDoc(doc('M6x1'))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('features[0].hole.thread')
  })
})
