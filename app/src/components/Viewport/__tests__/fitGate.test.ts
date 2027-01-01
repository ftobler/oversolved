// The load-time fit is armed by the first-solve callback, one macrotask before
// the solved part reaches the viewport through the store publication. Until
// that publication lands, fitToContent can only find the reference planes, and
// its fallback succeeds: the one fit would be spent framing them.
import { describe, it, expect } from 'vitest'
import { fitGate } from '@/components/Viewport/fitGate'

const solved = { force: false, editingSketch: false, solveApplied: 1 }

describe('fitGate', () => {
  it('holds an unforced fit until an applied solve has been published', () => {
    expect(fitGate({ ...solved, solveApplied: 0 })).toBe('hold')
  })

  it('attempts once the applied solve is published outside a sketch edit', () => {
    expect(fitGate(solved)).toBe('attempt')
    expect(fitGate({ ...solved, solveApplied: 7 })).toBe('attempt')
  })

  it('holds while a sketch edit owns the camera, even after the solve landed', () => {
    expect(fitGate({ ...solved, editingSketch: true })).toBe('hold')
  })

  it('lets a forced fit (the cube\'s Home) answer to neither hold', () => {
    expect(fitGate({ force: true, editingSketch: true, solveApplied: 0 })).toBe('attempt')
    expect(fitGate({ force: true, editingSketch: false, solveApplied: 0 })).toBe('attempt')
  })

  it('applies the assembly-passed facts (no sketch edit, assembly marker)', () => {
    const assemblySolved = { force: false, editingSketch: false, solveApplied: 1, hasParts: true, hasPartBounds: true }
    expect(fitGate({ ...assemblySolved, solveApplied: 0 })).toBe('hold')
    expect(fitGate(assemblySolved)).toBe('attempt')
  })

  it('holds a part record whose entries have no vertex bounds yet', () => {
    expect(fitGate({ ...solved, hasParts: true, hasPartBounds: false })).toBe('hold')
    expect(fitGate({ ...solved, hasParts: true, hasPartBounds: true })).toBe('attempt')
  })

  it('keeps an empty assembly from auto-fitting planes unless forced', () => {
    expect(fitGate({ ...solved, hasParts: false, emptyPartsFits: false })).toBe('hold')
    expect(fitGate({ ...solved, hasParts: false, emptyPartsFits: true })).toBe('attempt')
    expect(fitGate({ ...solved, force: true, hasParts: false, emptyPartsFits: false })).toBe('attempt')
  })

  it('holds an assembly load fit while a part gesture owns the scene, unless forced', () => {
    expect(fitGate({ ...solved, hasParts: true, hasPartBounds: true, manipulating: true })).toBe('hold')
    expect(fitGate({ ...solved, force: true, hasParts: true, hasPartBounds: true, manipulating: true })).toBe('attempt')
  })
})
