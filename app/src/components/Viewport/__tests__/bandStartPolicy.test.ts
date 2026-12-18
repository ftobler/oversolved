import { describe, it, expect } from 'vitest'
import { shouldOpenRubberBand } from '@/components/Viewport/bandStartPolicy'
import { DIMENSION_LABEL_LAYER_NAME, FACE_LAYER_NAME } from '@/picking/layerNames'

// `pressHit: undefined` is an unresolved press: the gate falls back to hover,
// the rule every case below used before the press record existed.
describe('shouldOpenRubberBand', () => {
  it('opens for idle select on empty space', () => {
    expect(shouldOpenRubberBand({ activeTool: null, dimensionPickCount: 0, hasHover: false, pressHit: undefined })).toBe(true)
  })

  it('opens for the drag tool on empty space', () => {
    expect(shouldOpenRubberBand({ activeTool: 'drag', dimensionPickCount: 0, hasHover: false, pressHit: undefined })).toBe(true)
  })

  it('opens for the dimension tool before any pick is taken', () => {
    expect(shouldOpenRubberBand({ activeTool: 'dimension', dimensionPickCount: 0, hasHover: false, pressHit: undefined })).toBe(true)
  })

  it('does not open once a dimension pick is pending', () => {
    expect(shouldOpenRubberBand({ activeTool: 'dimension', dimensionPickCount: 1, hasHover: false, pressHit: undefined })).toBe(false)
    expect(shouldOpenRubberBand({ activeTool: 'dimension', dimensionPickCount: 1, hasHover: false, pressHit: null })).toBe(false)
  })

  it('does not open with two dimension picks pending', () => {
    expect(shouldOpenRubberBand({ activeTool: 'dimension', dimensionPickCount: 2, hasHover: false, pressHit: undefined })).toBe(false)
  })

  it('does not open while a hover is live on an unresolved press, whatever the tool', () => {
    for (const tool of [null, 'drag', 'dimension'] as const) {
      expect(shouldOpenRubberBand({ activeTool: tool, dimensionPickCount: 0, hasHover: true, pressHit: undefined })).toBe(false)
    }
  })

  it('does not open for a drawing tool', () => {
    for (const tool of ['line', 'circle', 'arc', 'rect', 'project', 'spline', 'point'] as const) {
      expect(shouldOpenRubberBand({ activeTool: tool, dimensionPickCount: 0, hasHover: false, pressHit: undefined })).toBe(false)
      expect(shouldOpenRubberBand({ activeTool: tool, dimensionPickCount: 0, hasHover: false, pressHit: null })).toBe(false)
    }
  })

  it('does not open for a press that hit a target, even with no hover', () => {
    // The post-drop state: the label's hover went out while it was dragged, so
    // a second press on the still label sees no hover at all.
    for (const tool of [null, 'drag', 'dimension'] as const) {
      expect(shouldOpenRubberBand({ activeTool: tool, dimensionPickCount: 0, hasHover: false, pressHit: DIMENSION_LABEL_LAYER_NAME })).toBe(false)
      expect(shouldOpenRubberBand({ activeTool: tool, dimensionPickCount: 0, hasHover: false, pressHit: FACE_LAYER_NAME })).toBe(false)
    }
  })

  it('opens for a resolved miss even with a stale hover', () => {
    expect(shouldOpenRubberBand({ activeTool: null, dimensionPickCount: 0, hasHover: true, pressHit: null })).toBe(true)
    expect(shouldOpenRubberBand({ activeTool: 'drag', dimensionPickCount: 0, hasHover: true, pressHit: null })).toBe(true)
    expect(shouldOpenRubberBand({ activeTool: 'dimension', dimensionPickCount: 0, hasHover: true, pressHit: null })).toBe(true)
  })
})
