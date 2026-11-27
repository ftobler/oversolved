// The trim tool's pure half: which piece the hover aims at, what a click
// emits, and why it refuses. The cut query is stubbed (the real one is pinned
// in wasm-kernel/__tests__/sketchCuts.test.ts and the trim mutation test); the
// viewport plays no part in the decision.

import { describe, it, expect, vi } from 'vitest'
import type { Sketch, SketchFeature } from '@/types/cad'
import type { QueriedCut } from '@/utils/yamlMutations/sketchTrim'
import {
  TRIM_KERNEL_LOADING,
  createTrimTool,
  resolveTrimPreview,
  trimAimLatch,
  trimClickMutation,
  type TrimHoverInput,
  type TrimPreview,
  type TrimToolContext,
} from '@/tools/TrimTool'

const feature: SketchFeature = {
  id: 'sk', kind: 'sketch', plane: '@builtin_plane_front',
  entities: [
    { id: 'h', kind: 'line' }, { id: 'c', kind: 'circle' }, { id: 'e', kind: 'ellipse' },
    { id: 'c1', kind: 'line' }, { id: 'c2', kind: 'line' }, { id: 'c3', kind: 'line' }, { id: 'c4', kind: 'line' },
    { id: 'a', kind: 'line' }, { id: 'b', kind: 'line' },
  ],
  initial: {
    h: [0, 0, 10, 0], c: [20, 0, 5], e: [40, 0, 5, 3, 0],
    c1: [2, -1, 2, 1], c2: [4, -1, 4, 1], c3: [6, -1, 6, 1], c4: [8, -1, 8, 1],
    a: [10, 5, 30, 5], b: [10, -5, 30, -5],
  },
  constraints: [],
}
const solved: Sketch = {}

// Four cuts on the horizontal line, at x = 2, 4, 6 and 8, listed out of order
// as a query never would, so the bracket's own sort is what is pinned.
const LINE_CUTS: QueriedCut[] = [
  { at: [6, 0], by: 'c3' }, { at: [2, 0], by: 'c1' }, { at: [8, 0], by: 'c4' }, { at: [4, 0], by: 'c2' },
]

const hover = (overrides: Partial<TrimHoverInput>): TrimHoverInput => ({
  activeFeatureId: 'sk',
  feature,
  solved,
  hoveredSelectionId: 'entity:sk:h',
  cursor: [5, 0.2],
  cutsOf: id => (id === 'h' ? LINE_CUTS : []),
  ...overrides,
})

function context(preview: TrimPreview | null): TrimToolContext {
  return {
    normalSelection: new Set(),
    hoveredSelectionId: null,
    isPointerDown: false,
    activeFeatureId: 'sk',
    hoveredVertexId: null,
    hoveredVertexPosition: null,
    hoveredSnapKind: null,
    onMutation: vi.fn(),
    pushMode: vi.fn(),
    popMode: vi.fn(),
    trimPreview: preview,
  }
}

const click = (ctx: TrimToolContext) => createTrimTool().handlers.onClick!({ clientX: 0, clientY: 0 }, [0, 0], ctx)

describe('resolveTrimPreview', () => {
  it('a foot between cuts 2 and 3 previews that piece', () => {
    const preview = resolveTrimPreview(hover({}))!
    expect(preview).toMatchObject({
      featureId: 'sk', entityId: 'h', refusal: null,
      from: { at: [4, 0], by: 'c2' }, to: { at: [6, 0], by: 'c3' },
    })
    expect(preview.piece).toEqual([[4, 0], [6, 0]])
  })

  it('a foot past the last cut previews the end piece with an open end', () => {
    const preview = resolveTrimPreview(hover({ cursor: [9, 0] }))!
    expect(preview).toMatchObject({ from: { at: [8, 0], by: 'c4' }, to: null, refusal: null })
    expect(preview.piece).toEqual([[8, 0], [10, 0]])
  })

  it('a curve nothing cuts previews the whole curve', () => {
    const preview = resolveTrimPreview(hover({ cutsOf: () => [] }))!
    expect(preview).toMatchObject({ from: null, to: null, refusal: null })
    expect(preview.piece).toEqual([[0, 0], [10, 0]])
  })

  it('a circle previews the arc between the cuts around the cursor', () => {
    const cuts: QueriedCut[] = [{ at: [20, 5], by: 'a' }, { at: [20, -5], by: 'b' }]
    const preview = resolveTrimPreview(hover({ hoveredSelectionId: 'entity:sk:c', cursor: [15, 0], cutsOf: () => cuts }))!
    // CCW from the top (90 degrees) through the left side to the bottom.
    expect(preview).toMatchObject({ from: { by: 'a' }, to: { by: 'b' }, refusal: null })
    expect(preview.piece[Math.floor(preview.piece.length / 2)][0]).toBeCloseTo(15, 6)
  })

  it('a move off every entity clears the preview', () => {
    expect(resolveTrimPreview(hover({ hoveredSelectionId: null }))).toBeNull()
    expect(resolveTrimPreview(hover({ hoveredSelectionId: 'entity:other:h' }))).toBeNull()
  })

  it('a failed query is a refusal, not a throw', () => {
    const preview = resolveTrimPreview(hover({ cutsOf: () => ({ reason: 'the cut query failed: boom' }) }))!
    expect(preview.refusal).toBe('the cut query failed: boom')
  })

  it('refuses a piece bounded by a spline\'s own crossing', () => {
    const at = hover({ cutsOf: () => [{ at: [4, 0], by: null }, { at: [6, 0], by: 'c3' }] })
    expect(resolveTrimPreview(at)!.refusal).toMatch(/own crossing cannot be trimmed yet/)
  })

  it('reports the loading reason while the kernel is unavailable', () => {
    const preview = resolveTrimPreview(hover({ cutsOf: () => null }))!
    expect(preview.refusal).toBe(TRIM_KERNEL_LOADING)
    expect(trimClickMutation(preview)).toBeNull()
  })

  it('an ellipse with a cut is refused by name, and with none is removed whole', () => {
    const at = hover({ hoveredSelectionId: 'entity:sk:e', cursor: [45, 0] })
    expect(resolveTrimPreview({ ...at, cutsOf: () => [{ at: [35, 0], by: 'x' }] })!.refusal)
      .toMatch(/an ellipse cannot be trimmed at a cut/)
    const whole = resolveTrimPreview({ ...at, cutsOf: () => [] })!
    expect(whole).toMatchObject({ from: null, to: null, refusal: null })
    expect(whole.piece.length).toBeGreaterThan(10)
  })
})

describe('the still-cursor latch', () => {
  it('holds the aim off after a commit until the cursor moves, through a later re-solve', () => {
    const docA = {}
    const docB = {}
    const cursor: [number, number] = [5, 0]
    let latch = trimAimLatch({ feature: docA, cursor, awaitingMove: false }, docA, cursor)
    expect(latch.awaitingMove).toBe(false)
    // The commit changes the document under the still cursor.
    latch = trimAimLatch(latch, docB, cursor)
    expect(latch.awaitingMove).toBe(true)
    // The solve result lands later: same document, same cursor, still held.
    latch = trimAimLatch(latch, docB, cursor)
    expect(latch.awaitingMove).toBe(true)
    // Any move releases it.
    latch = trimAimLatch(latch, docB, [5.1, 0])
    expect(latch.awaitingMove).toBe(false)
  })
})

describe('the trim tool click', () => {
  it('emits exactly the preview\'s from and to, and stays armed', () => {
    const preview = resolveTrimPreview(hover({}))!
    const ctx = context(preview)
    click(ctx)
    expect(ctx.onMutation).toHaveBeenCalledTimes(1)
    expect(ctx.onMutation).toHaveBeenCalledWith({
      type: 'trim_entity', featureId: 'sk', entityId: 'h', from: preview.from, to: preview.to,
    })
    expect(createTrimTool().category).toBe('selection')
  })

  it('emits nothing without a preview or on a refused one', () => {
    const none = context(null)
    click(none)
    expect(none.onMutation).not.toHaveBeenCalled()
    const refused = context({ featureId: 'sk', entityId: 'h', from: null, to: null, piece: [], refusal: 'no' })
    click(refused)
    expect(refused.onMutation).not.toHaveBeenCalled()
  })
})
