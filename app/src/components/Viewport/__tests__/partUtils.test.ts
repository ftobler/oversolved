import { describe, it, expect } from 'vitest'
import {
  getPartsToRender, getGhostPartsToRender, getPreviewParts, computeEffectiveVisibleParts,
  sketchForRender, snapSketchesFor,
} from '@/components/Viewport/partUtils'
import type { Feature, PartResult, PartStyleEntry, Sketch, SketchFeature, SketchData, DimLinearRender } from '@/types/cad'
import type { PartRenderItem } from '@/utils/partRender'
import { PART_SNAP_FEAT_PREFIX } from '@/utils/geometry/partSnapProjection'

describe('sketchForRender', () => {
  it('derives no tile for a row the solve dropped, which has its own red one', () => {
    // The dropped row is the only constraint, so the solve publishes no
    // `constraints` at all and the derived ones stand in.
    const only: SketchFeature = {
      id: 'sk', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'l1', kind: 'line' }, { id: 'c1', kind: 'circle' }],
      initial: { l1: [0, 0, 10, 0], c1: [13, 4, 2] },
      constraints: [{ id: 'd1', kind: 'line_distance', a: '$l1end', b: '$c1', value: 5 }],
    }
    const dropped = [{ id: 'd1', kind: 'line_distance', reason: 'needs a line' }]
    expect(sketchForRender({ dropped_constraints: dropped } as unknown as SketchData, only).constraints).toEqual({})
    expect(Object.keys(sketchForRender(undefined, only).constraints)).toEqual(['d1'])
  })

  const feature: SketchFeature = {
    id: 'S1',
    kind: 'sketch',
    entities: [{ id: 'lineA', kind: 'line' }],
    initial: { lineA: [0, 0, 2, 0] },
  }

  it('prefers the solved sketch and its constraints', () => {
    const solved = { lineA: { start: [0, 0], end: [3, 0] } }
    const constraints = { c1: { render: { kind: 'unknown' }, residual: 0 } }
    const result = sketchForRender({ solved, constraints } as unknown as SketchData, feature)
    expect(result.sketch).toBe(solved)
    expect(result.constraints).toBe(constraints)
  })

  it('falls back to the authored initial geometry before the first solve', () => {
    const result = sketchForRender(undefined, feature)
    expect(result.sketch.lineA).toMatchObject({ start: [0, 0], end: [2, 0] })
  })

  it('uses the variable scope for a pre-solve expression label', () => {
    const expression: SketchFeature = {
      id: 'S1',
      kind: 'sketch',
      entities: [{ id: 'lineA', kind: 'line' }],
      initial: { lineA: [0, 0, 2, 0] },
      constraints: [{ id: 'd', kind: 'length', target: '$lineA', value: 'width/2' }],
    }
    const result = sketchForRender(undefined, expression, { width: 40 })
    const render = result.constraints.d.render as DimLinearRender
    expect(render.kind).toBe('dim_linear')
    expect(render.value).toBe(20)
  })

  it('still yields constraints when the solve supplied none', () => {
    const result = sketchForRender({ solved: {} } as SketchData, feature)
    expect(result.constraints).toEqual({})
  })

  it('derives an origin dimension on the pre-solve fallback with the solve origin', () => {
    // Reachable branch: sketch.ts omits `constraints` when every render is
    // unknown, so the viewport falls back here with the solved sketch and the
    // solve's originLocal. Before the origin was threaded, this dimension drew
    // the generic unrenderable tile.
    const faceFeature: SketchFeature = {
      id: 'S1',
      kind: 'sketch',
      entities: [{ id: 'PT', kind: 'point' }],
      initial: { PT: [7, 1] },
      constraints: [
        { id: 'dx', kind: 'point_distance_x', a: '@builtin_origin', b: '$PTxy' },
      ],
    }
    const result = sketchForRender(
      { solved: { PT: { x: 7, y: 1 } }, originLocal: [5, -2] } as unknown as SketchData,
      faceFeature,
    )
    const render = result.constraints.dx.render as DimLinearRender
    expect(render.kind).toBe('dim_linear')
    expect(render.p1[0]).toBe(5)
  })

  it('derives the origin dimension from the remembered frame in the pruned window', () => {
    // The solve result is gone (the optimistic prune); the frame's originLocal
    // keeps the authored fallback's @builtin_origin at the same document point.
    const faceFeature: SketchFeature = {
      id: 'S1',
      kind: 'sketch',
      entities: [{ id: 'PT', kind: 'point' }],
      initial: { PT: [7, 1] },
      constraints: [
        { id: 'dx', kind: 'point_distance_x', a: '@builtin_origin', b: '$PTxy' },
      ],
    }
    const result = sketchForRender(undefined, faceFeature, {}, [5, -2])
    const render = result.constraints.dx.render as DimLinearRender
    expect(render.kind).toBe('dim_linear')
    expect(render.p1[0]).toBe(5)
  })
})

describe('snapSketchesFor', () => {
  const planeTransform = { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [0, 0, 0] } as SketchData['plane_transform']
  const sketchFeature: Feature = { id: 'S1', kind: 'sketch', plane: '@builtin_plane_front' }
  const other: Record<string, Sketch> = {
    S0: { lineA: { start: [0, 0], end: [1, 0] } as Sketch[string] },
  }

  function item(over: Partial<PartRenderItem> = {}): PartRenderItem {
    return {
      key: 'body_e1',
      featureId: 'e1',
      partId: 'body_e1',
      mesh: { vertices: new Float32Array(), faces: new Uint32Array() },
      edges: [],
      vertices: [[1, 2, 3]],
      visible: true,
      ...over,
    }
  }

  it('returns the plain other-sketch set with no active feature', () => {
    expect(snapSketchesFor(other, undefined, undefined, undefined, [item()])).toBe(other)
  })

  it('projects the drawn bodies onto the solved plane', () => {
    const result = snapSketchesFor(other, 'S1', { plane_transform: planeTransform } as SketchData, sketchFeature, [item()])
    expect(result.S0).toBe(other.S0)
    // Identity rotation, origin at 0: the body vertex lands where it is in 3D.
    expect(result[`${PART_SNAP_FEAT_PREFIX}body_e1`]).toMatchObject({ bv0: { x: 1, y: 2 } })
  })

  it('projects onto the solved builtin plane frame', () => {
    const result = snapSketchesFor(
      other, 'S1', { plane_transform: planeTransform } as SketchData, sketchFeature, [item()],
    )
    expect(Object.keys(result)).toContain(`${PART_SNAP_FEAT_PREFIX}body_e1`)
  })

  it('projects nothing when the active feature names no plane', () => {
    // An absent plane leaves the sketch unplaced and undrawn, so there is no
    // frame to project body snap candidates onto.
    const noPlane: Feature = { id: 'S1', kind: 'sketch' }
    expect(snapSketchesFor(other, 'S1', undefined, noPlane, [item()])).toBe(other)
  })

  it('projects onto the solved face frame', () => {
    const face = {
      rotation: [1, 0, 0, 0, 0, -1, 0, 1, 0],
      origin: [0, 0, 5],
    }
    const faceSketch: Feature = { id: 'S1', kind: 'sketch', plane: '?1;@sketch0abc:flatface' }
    const result = snapSketchesFor(
      other, 'S1', { plane_transform: face } as SketchData, faceSketch, [item()],
    )
    expect(Object.keys(result)).toContain(`${PART_SNAP_FEAT_PREFIX}body_e1`)
    // Local x is world x, local y is world -z: the vertex (1,2,3) minus the
    // frame origin (0,0,5) maps to (1, 2).
    expect(result[`${PART_SNAP_FEAT_PREFIX}body_e1`]).toMatchObject({ bv0: { x: 1, y: 2 } })
  })

  it('projects nothing while editing a sketch with no solve result', () => {
    const faceSketch: Feature = { id: 'S1', kind: 'sketch', plane: '?1;@sketch0abc:flatface' }
    expect(snapSketchesFor(other, 'S1', undefined, faceSketch, [item()])).toBe(other)
  })

  it('skips hidden bodies, so hidden geometry offers no snap target', () => {
    const result = snapSketchesFor(other, 'S1', { plane_transform: planeTransform } as SketchData, sketchFeature, [item({ visible: false })])
    expect(result).toBe(other)
  })

  it('is inert with no drawn body', () => {
    expect(snapSketchesFor(other, 'S1', { plane_transform: planeTransform } as SketchData, sketchFeature, [])).toBe(other)
  })
})

describe('getBodiesToRender', () => {
  const features: Feature[] = [
    { id: 'sk1', kind: 'sketch' },
    { id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
  ]

  const parts: Record<string, PartResult> = {
    body_ex1: {
      id: 'body_ex1',
      created_by: 'ex1',
      modified_by: [],
      mesh: {
        vertices: [],
        faces: [],
        face_data: [],
        face_queries: [],
      },
    } as unknown as PartResult,
  }

  it('renders all bodies when visibleBodies is undefined', () => {
    const items = getPartsToRender(parts, features, undefined, undefined)
    expect(items).toHaveLength(1)
    expect(items[0].featureId).toBe('ex1')
  })

  it('marks bodies not in visibleBodies set as invisible', () => {
    const visible = new Set<string>()
    const items = getPartsToRender(parts, features, undefined, visible)
    expect(items).toHaveLength(1)
    expect(items[0].visible).toBe(false)
  })

  it('marks bodies in visibleBodies set as visible', () => {
    const visible = new Set(['body_ex1'])
    const items = getPartsToRender(parts, features, undefined, visible)
    expect(items).toHaveLength(1)
    expect(items[0].visible).toBe(true)
  })

  it('keeps a body whose creating feature carries a stale visible flag', () => {
    // A flag left on a body producer by the withdrawn every-kind eye is inert:
    // the body axis in part_style is the only thing that hides a body.
    const flagged: Feature[] = [
      { id: 'sk1', kind: 'sketch' },
      { id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 }, visible: false },
    ]
    const items = getPartsToRender(parts, flagged, undefined, undefined)
    expect(items[0].visible).toBe(true)
  })

  it('filters by rollbackPosition', () => {
    const items = getPartsToRender(parts, features, 1, new Set(['body_ex1']))
    expect(items).toHaveLength(0)
  })

  it('skips a body that carries no mesh', () => {
    const noMesh: Record<string, PartResult> = {
      body_empty: { id: 'body_empty', created_by: 'ex1', modified_by: [] } as unknown as PartResult,
    }
    expect(getPartsToRender(noMesh, features, undefined, undefined)).toEqual([])
  })

  it('returns [] when the bodies record is undefined', () => {
    expect(getPartsToRender(undefined, features, undefined, undefined)).toEqual([])
  })

  it('keeps rendering when created_by does not match any feature', () => {
    const orphanParts: Record<string, PartResult> = {
      body_orphan: {
        id: 'body_orphan',
        created_by: 'missing_feature',
        modified_by: [],
        mesh: { vertices: [], faces: [], face_data: [], face_queries: [] },
      } as unknown as PartResult,
    }
    const items = getPartsToRender(orphanParts, features, undefined, undefined)
    expect(items).toHaveLength(1)
    expect(items[0].featureId).toBe('missing_feature')
  })

  it('falls back featureId to bodyId when created_by is missing', () => {
    const noCreatorParts: Record<string, PartResult> = {
      body_no_creator: {
        id: 'body_no_creator',
        modified_by: [],
        mesh: { vertices: [], faces: [], face_data: [], face_queries: [] },
      } as unknown as PartResult,
    }
    const items = getPartsToRender(noCreatorParts, features, undefined, undefined)
    expect(items).toHaveLength(1)
    expect(items[0].featureId).toBe('body_no_creator')
  })

  it('handles assembly bodies with mesh data (no edges/vertices)', () => {
    const assemblyParts: Record<string, PartResult> = {
      'body_handle1_0': {
        id: 'body_handle1_0',
        created_by: 'handle1',
        modified_by: [],
        mesh: { vertices: new Float32Array(9), indices: new Uint32Array(3), triangle_to_face: new Uint32Array(1) },
      } as unknown as PartResult,
      'body_handle2_0': {
        id: 'body_handle2_0',
        created_by: 'handle2',
        modified_by: [],
        mesh: { vertices: new Float32Array(9), indices: new Uint32Array(3), triangle_to_face: new Uint32Array(1) },
      } as unknown as PartResult,
    }
    const items = getPartsToRender(assemblyParts, undefined, undefined, undefined)
    expect(items).toHaveLength(2)
    expect(items[0].featureId).toBe('handle1')
    expect(items[0].edges).toEqual([])
    expect(items[0].vertices).toBeUndefined()
    expect(items[1].featureId).toBe('handle2')
  })

  it('handles assembly bodies with visibleBodies filter', () => {
    const assemblyParts: Record<string, PartResult> = {
      'body_a_0': {
        id: 'body_a_0',
        created_by: 'a',
        modified_by: [],
        mesh: { vertices: new Float32Array(9), indices: new Uint32Array(3) },
      } as unknown as PartResult,
      'body_b_0': {
        id: 'body_b_0',
        created_by: 'b',
        modified_by: [],
        mesh: { vertices: new Float32Array(9), indices: new Uint32Array(3) },
      } as unknown as PartResult,
    }
    const visible = new Set(['body_a_0'])
    const items = getPartsToRender(assemblyParts, undefined, undefined, visible)
    expect(items).toHaveLength(2)
    expect(items[0].visible).toBe(true)
    expect(items[1].visible).toBe(false)
  })
})

describe('getGhostBodiesToRender', () => {
  const features: Feature[] = [
    { id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
    { id: 'ex2', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
    { id: 'db1', kind: 'delete_body', delete_body: { bodies: [] } },
  ]
  const ghostPart = (id: string, createdBy: string): PartResult =>
    ({ id, created_by: createdBy, modified_by: [], mesh: { vertices: [], faces: [], face_data: [], face_queries: [] } } as unknown as PartResult)

  const pickParts: Record<string, PartResult> = {
    body_ex1: ghostPart('body_ex1', 'ex1'),
    body_ex2: ghostPart('body_ex2', 'ex2'),
  }
  const hidden = (...ids: string[]): Record<string, PartStyleEntry> =>
    Object.fromEntries(ids.map(id => [id, { visible: false } as PartStyleEntry]))

  it('marks the ghost of a body the edited feature deleted, without hiding it', () => {
    // Still visible: hiding it dropped the body out of the id buffer, so the
    // add_delete_body_ref toggle could never be fired a second time.
    const preview = { body_ex1: pickParts.body_ex1 }
    const items = getGhostPartsToRender(pickParts, preview, features, {})
    expect(items.map(i => [i.partId, i.visible, !!i.doomed]))
      .toEqual([['body_ex1', true, false], ['body_ex2', true, true]])
  })

  it('marks every ghost when the edited feature deletes all bodies', () => {
    // Regression: the preview holds no body at all, so nothing derived from it
    // can name what left -- the removal has to be its own flag.
    const items = getGhostPartsToRender(pickParts, {}, features, {})
    expect(items.map(i => [i.visible, !!i.doomed])).toEqual([[true, true], [true, true]])
  })

  it('keeps ghosts of bodies the edit leaves alone unmarked', () => {
    const items = getGhostPartsToRender(pickParts, pickParts, features, {})
    expect(items.map(i => i.visible)).toEqual([true, true])
    expect(items.some(i => i.doomed)).toBe(false)
  })

  it('keeps a user-hidden body hidden even though the edit keeps it', () => {
    const items = getGhostPartsToRender(pickParts, pickParts, features, hidden('body_ex2'))
    expect(items.map(i => i.visible)).toEqual([true, false])
  })

  it('does not resurrect a user-hidden body that the edit also removes', () => {
    // visible and doomed are orthogonal: the mark says what the edit
    // does, the visibility says what the user asked for, and the user wins.
    const preview = { body_ex1: pickParts.body_ex1 }
    const items = getGhostPartsToRender(pickParts, preview, features, hidden('body_ex1', 'body_ex2'))
    expect(items.map(i => [i.partId, i.visible, !!i.doomed]))
      .toEqual([['body_ex1', false, false], ['body_ex2', false, true]])
  })

  it('reads visibility from partStyle, not from a set derived from the preview', () => {
    // The regression this guards: visibleBodies is computed over the PREVIEW
    // bodies, so a removed body is missing from it for the same reason a
    // user-hidden body is. Feeding the ghost layer that set made every removal
    // invisible again, which is the bug this feature exists to fix.
    const preview = { body_ex1: pickParts.body_ex1 }
    const derived = computeEffectiveVisibleParts(preview, {})
    expect(derived?.has('body_ex2')).toBe(false)  // the trap
    const items = getGhostPartsToRender(pickParts, preview, features, {})
    expect(items.find(i => i.partId === 'body_ex2')?.visible).toBe(true)
  })

  it('ignores rollbackPosition so every prior body stays pickable', () => {
    const items = getGhostPartsToRender(pickParts, pickParts, features, undefined)
    expect(items).toHaveLength(2)
  })

  it('draws a ghost whose creating feature carries a stale visible flag', () => {
    // The creator's `visible: false` is inert, so the body stays a pick target.
    const flagged = features.map(f => f.id === 'ex1' ? { ...f, visible: false } : f)
    const items = getGhostPartsToRender(pickParts, pickParts, flagged, {})
    expect(items.map(i => [i.partId, i.visible]))
      .toEqual([['body_ex1', true], ['body_ex2', true]])
  })
})

describe('getPreviewBodies', () => {
  const features: Feature[] = [
    { id: 'sk1', kind: 'sketch' },
    { id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
  ]
  const previewParts: Record<string, PartResult> = {
    body_ex1: {
      id: 'body_ex1',
      created_by: 'ex1',
      modified_by: [],
      mesh: { vertices: [], faces: [], face_data: [], face_queries: [] },
    } as unknown as PartResult,
  }

  it('draws the preview body of a feature carrying a stale visible flag', () => {
    // A legacy hidden flag on a solid is inert; the body axis alone hides.
    const flagged = features.map(f => f.id === 'ex1' ? { ...f, visible: false } : f)
    const items = getPreviewParts(previewParts, flagged, 2, undefined)
    expect(items.map(i => i.visible)).toEqual([true])
  })

  it('hides the preview body through the body axis', () => {
    const items = getPreviewParts(previewParts, features, 2, new Set())
    expect(items.map(i => i.visible)).toEqual([false])
  })
})

describe('computeEffectiveVisibleBodies', () => {
  const twoPartResult = (id: string, createdBy: string): PartResult =>
    ({ id, created_by: createdBy, modified_by: [], mesh: { vertices: [], faces: [] } } as unknown as PartResult)

  const parts: Record<string, PartResult> = {
    body_a: twoPartResult('body_a', 'feat_a'),
    body_b: twoPartResult('body_b', 'feat_b'),
  }

  const partStyle = (overrides: Record<string, Partial<PartStyleEntry>>): Record<string, PartStyleEntry> => {
    const out: Record<string, PartStyleEntry> = {}
    for (const [id, override] of Object.entries(overrides)) {
      out[id] = { ...override }
    }
    return out
  }

  it('returns undefined when no bodies (nothing to filter)', () => {
    expect(computeEffectiveVisibleParts(undefined, {})).toBeUndefined()
  })

  it('includes all bodies when features are visible and no overrides', () => {
    const result = computeEffectiveVisibleParts(parts, {})
    expect(result?.has('body_a')).toBe(true)
    expect(result?.has('body_b')).toBe(true)
  })

  it('excludes one body when it is explicitly hidden', () => {
    const result = computeEffectiveVisibleParts(parts, partStyle({ body_a: { visible: false } }))
    expect(result?.has('body_a')).toBe(false)
    expect(result?.has('body_b')).toBe(true)
  })

  it('returns empty set (not undefined) when all bodies are explicitly hidden', () => {
    const result = computeEffectiveVisibleParts(parts, partStyle({ body_a: { visible: false }, body_b: { visible: false } }))
    expect(result).toBeInstanceOf(Set)
    expect(result?.size).toBe(0)
  })

  it('keeps body visibility independent from feature visibility', () => {
    const result = computeEffectiveVisibleParts(parts, partStyle({ body_a: { visible: true } }))
    expect(result?.has('body_a')).toBe(true)
    expect(result?.has('body_b')).toBe(true)
  })

  it('hides only one body when multiple bodies share one creator feature', () => {
    const arrayParts: Record<string, PartResult> = {
      body_UAM7nPd8Trb1gGJ7Wefu6uUc: twoPartResult('body_UAM7nPd8Trb1gGJ7Wefu6uUc', 'UAM7nPd8Trb1gGJ7Wefu6uUc'),
      body_UAM7nPd8Trb1gGJ7Wefu6uUc_1: twoPartResult('body_UAM7nPd8Trb1gGJ7Wefu6uUc_1', 'UAM7nPd8Trb1gGJ7Wefu6uUc'),
      body_UAM7nPd8Trb1gGJ7Wefu6uUc_2: twoPartResult('body_UAM7nPd8Trb1gGJ7Wefu6uUc_2', 'UAM7nPd8Trb1gGJ7Wefu6uUc'),
      body_UAM7nPd8Trb1gGJ7Wefu6uUc_3: twoPartResult('body_UAM7nPd8Trb1gGJ7Wefu6uUc_3', 'UAM7nPd8Trb1gGJ7Wefu6uUc'),
    }

    const result = computeEffectiveVisibleParts(
      arrayParts,
      partStyle({ body_UAM7nPd8Trb1gGJ7Wefu6uUc_1: { visible: false } }),
    )

    expect(result?.has('body_UAM7nPd8Trb1gGJ7Wefu6uUc')).toBe(true)
    expect(result?.has('body_UAM7nPd8Trb1gGJ7Wefu6uUc_1')).toBe(false)
    expect(result?.has('body_UAM7nPd8Trb1gGJ7Wefu6uUc_2')).toBe(true)
    expect(result?.has('body_UAM7nPd8Trb1gGJ7Wefu6uUc_3')).toBe(true)
  })

  it('treats missing visible', () => {
    const result = computeEffectiveVisibleParts(parts, partStyle({ body_a: { name: 'test' } }))
    expect(result?.has('body_a')).toBe(true)
  })
})
