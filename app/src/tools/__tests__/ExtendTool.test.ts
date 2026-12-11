// The extend tool's pure half: which end the hover aims at, what a click emits,
// and why it refuses. The extension query is stubbed (the real one is pinned in
// wasm-kernel/__tests__/sketchCuts.test.ts and the mutation test); the viewport
// plays no part in the decision.

import { describe, it, expect, vi } from 'vitest'
import type { Sketch, SketchFeature } from '@/types/cad'
import type { ExtensionHit, CurveEnd } from '@/wasm-kernel/sketchCuts'
import {
  EXTEND_KERNEL_LOADING,
  EXTEND_NO_BOUNDARY,
  createExtendTool,
  extendClickMutation,
  extendEndAt,
  resolveExtendPreview,
  type ExtendHoverInput,
  type ExtendToolContext,
} from '@/tools/ExtendTool'

const feature: SketchFeature = {
  id: 'sk', kind: 'sketch', plane: '@builtin_plane_front',
  entities: [
    { id: 'h', kind: 'line' }, { id: 'c', kind: 'circle' }, { id: 'e', kind: 'ellipse' },
    { id: 'arc', kind: 'arc' }, { id: 's', kind: 'spline' },
    { id: 'wall', kind: 'line' }, { id: 'wall2', kind: 'line' }, { id: 'hline', kind: 'line' },
  ],
  initial: {
    h: [0, 0, 10, 0], c: [20, 0, 5], e: [40, 0, 5, 3, 0],
    arc: [0, 0, 5, 0, 90], s: [80, 0, 84, 4, 78, 4, 82, 0],
    wall: [14, -2, 14, 2], wall2: [-4, -2, -4, 2], hline: [-10, 4, 10, 4],
  },
  constraints: [],
}
const solved: Sketch = {}

const HITS: Record<string, ExtensionHit> = {
  'h:end': { at: [14, 0], by: 'wall', param: 1.4 },
  'h:start': { at: [-4, 0], by: 'wall2', param: -0.4 },
  'arc:end': { at: [-3, 4], by: 'hline', param: 2.214 },
}

const hover = (overrides: Partial<ExtendHoverInput>): ExtendHoverInput => ({
  activeFeatureId: 'sk',
  feature,
  solved,
  hoveredSelectionId: 'entity:sk:h',
  cursor: [8, 0.2],
  available: true,
  hitOf: (entityId, end) => HITS[`${entityId}:${end}`] ?? null,
  ...overrides,
})

function context(preview: ExtendToolContext['extendPreview']): ExtendToolContext {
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
    extendPreview: preview,
  }
}

function click(ctx: ExtendToolContext): void {
  createExtendTool().handlers.onClick!({ clientX: 0, clientY: 0 }, [0, 0], ctx)
}

describe('choosing the end', () => {
  it('a line takes the half the cursor is on, and a cursor past an end takes that end', () => {
    expect(extendEndAt('line', [0, 0, 10, 0], [8, 1])).toBe('end')
    expect(extendEndAt('line', [0, 0, 10, 0], [2, -1])).toBe('start')
    expect(extendEndAt('line', [0, 0, 10, 0], [14, 0])).toBe('end')
    expect(extendEndAt('line', [0, 0, 10, 0], [-4, 0])).toBe('start')
  })

  it('an arc takes the nearer angular end, inside the sweep or in its gap', () => {
    expect(extendEndAt('arc', [0, 0, 5, 0, 90], [4, 1])).toBe('start')
    expect(extendEndAt('arc', [0, 0, 5, 0, 90], [-1, 4])).toBe('end')
    // In the gap past the end, still nearest the end.
    expect(extendEndAt('arc', [0, 0, 5, 0, 90], [-4, -2])).toBe('end')
    // In the gap before the start, nearest the start.
    expect(extendEndAt('arc', [0, 0, 5, 0, 90], [4, -1])).toBe('start')
  })

  it('a kind with no ends has no aim', () => {
    expect(extendEndAt('circle', [0, 0, 5], [5, 0])).toBeNull()
    expect(extendEndAt('point', [0, 0], [0, 0])).toBeNull()
  })
})

describe('the extend preview', () => {
  it('carries the hit for the end under the cursor', () => {
    const preview = resolveExtendPreview(hover({}))!
    expect(preview).toMatchObject({ featureId: 'sk', entityId: 'h', end: 'end', to: [14, 0], by: 'wall', refusal: null })
    expect(preview.ghost[0]).toEqual([10, 0])
    expect(preview.ghost[preview.ghost.length - 1]).toEqual([14, 0])
  })

  it('the start side is a different aim', () => {
    const preview = resolveExtendPreview(hover({ cursor: [2, 0.2] }))!
    expect(preview).toMatchObject({ end: 'start', to: [-4, 0], by: 'wall2' })
  })

  it('an arc ghost follows the carrier past its end', () => {
    const preview = resolveExtendPreview(hover({ hoveredSelectionId: 'entity:sk:arc', cursor: [-1, 4] }))!
    expect(preview).toMatchObject({ entityId: 'arc', end: 'end', to: [-3, 4], refusal: null })
    const [x, y] = preview.ghost[preview.ghost.length - 1]
    expect(x).toBeCloseTo(-3, 9)
    expect(y).toBeCloseTo(4, 9)
    // The ghost starts at the arc's own end (0, 5).
    expect(preview.ghost[0][0]).toBeCloseTo(0, 9)
    expect(preview.ghost[0][1]).toBeCloseTo(5, 9)
  })

  it('no boundary says so and shows nothing', () => {
    const preview = resolveExtendPreview(hover({ hitOf: () => null }))!
    expect(preview).toMatchObject({ to: null, by: null, ghost: [], refusal: EXTEND_NO_BOUNDARY })
  })

  it('reports the kernel still loading and a refused kind by name', () => {
    const loading = resolveExtendPreview(hover({ available: false }))
    expect(loading!.refusal).toBe(EXTEND_KERNEL_LOADING)
    expect(EXTEND_KERNEL_LOADING).toBe('geometry kernel still loading')
    expect(resolveExtendPreview({ ...hover({}), solved: null })).toBeNull()
    const refusedKind = resolveExtendPreview(hover({ hoveredSelectionId: 'entity:sk:e', cursor: [45, 0] }))!
    expect(refusedKind.refusal).toMatch(/an ellipse has no end to extend/)
  })

  it('a query failure is its own reason', () => {
    const preview = resolveExtendPreview(hover({ hitOf: () => ({ reason: 'the extension query failed' }) }))!
    expect(preview.refusal).toBe('the extension query failed')
  })
})

describe('the extend tool click', () => {
  it('emits exactly the preview\'s boundary, and stays armed', () => {
    const preview = resolveExtendPreview(hover({}))!
    const ctx = context(preview)
    click(ctx)
    expect(ctx.onMutation).toHaveBeenCalledTimes(1)
    expect(ctx.onMutation).toHaveBeenCalledWith({
      type: 'extend_entity', featureId: 'sk', entityId: 'h', end: 'end', to: [14, 0], by: 'wall',
    })
    expect(extendClickMutation(preview)).toMatchObject({
      type: 'extend_entity', featureId: 'sk', entityId: 'h', end: 'end', to: [14, 0], by: 'wall',
    })
    expect(createExtendTool().category).toBe('selection')
  })

  it('emits nothing without a hit or on a refused preview', () => {
    const none = context(resolveExtendPreview(hover({ hitOf: () => null })))
    click(none)
    expect(none.onMutation).not.toHaveBeenCalled()
    expect(extendClickMutation(null)).toBeNull()
  })
})

describe('a kind name is the only aim', () => {
  it('every refused kind names itself', () => {
    for (const [kind, params] of [
      ['circle', [20, 0, 5]], ['ellipse', [40, 0, 5, 3, 0]],
      ['spline', [80, 0, 84, 4, 78, 4, 82, 0]], ['point', [0, 0]],
    ] as Array<[string, number[]]>) {
      expect(extendEndAt(kind, params, [0, 0])).toBeNull()
    }
    expect(extendEndAt('line', [0, 0, 10, 0], [5, 0])).toBe<CurveEnd>('end')
  })
})
