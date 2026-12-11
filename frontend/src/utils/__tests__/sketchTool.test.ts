import { describe, it, expect } from 'vitest'
import { NEEDS_OPEN_SKETCH, sketchToolGate } from '@/utils/sketchTool'

describe('sketchToolGate', () => {
  it('is true while a sketch is the open edit', () => {
    expect(sketchToolGate('Sketch1')).toBe(true)
  })

  it('reports one reason when no sketch is open', () => {
    expect(sketchToolGate(null)).toBe(NEEDS_OPEN_SKETCH)
  })
})
