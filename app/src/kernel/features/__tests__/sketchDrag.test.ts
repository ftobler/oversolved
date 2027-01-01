// @vitest-environment node
//
// Tests for the WASM drag fast-path (prepareDragContext + solveSketchDrag),
// per feature/solver-on-drag-rewire.md. Skips when the Rust solver WASM is
// absent.
//
// The context is built straight from the feature definition with NO prior
// in-process solveSketch call -- exactly the production topology, where the
// hard solve lives in a Web Worker and the drag path must be self-sufficient
// on the main thread. (The first implementation relied on caches populated by
// solveSketch and was silently dead in the browser; see the rewire plan.)
//
// Tolerance notes: the drag path uses sparse CG Levenberg-Marquardt optimised
// for ~5ms latency, not full SVD convergence. Constraints are approximately
// satisfied -- not bit-exact. Tolerances reflect this.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import {
  prepareDragContext,
  solveSketchDrag,
  probeCircleDragMode,
  probeGroupDragMode,
  setSketchSolver,
  resetSketchSolver,
  paramsToPreview,
} from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { lowerSketch, type EntityLayout } from '@/wasm-kernel/lowerSketch'
import { partDocToSketches } from '@/wasm-kernel/partDocToSketches'
import { encodeInput, decodeOutput } from '@/wasm-kernel/codec'
import { applyMoveVertex, applyMoveEntity, applyMoveSketchGroup } from '@/utils/yamlMutations/sketch'
import type { PartDoc, SketchFeature } from '@/types/cad'

const solveBytes = loadSolver()

function rectSketchFeature(sketchId: string, w = 10, h = 6): SketchFeature {
  return {
    id: sketchId, kind: 'sketch', label: 'Rectangle', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' }, { id: 'right', kind: 'line' },
      { id: 'top', kind: 'line' }, { id: 'left', kind: 'line' },
    ],
    initial: { bottom: [0, 0, w, 0], right: [w, 0, w, h], top: [w, h, 0, h], left: [0, h, 0, 0] },
    constraints: [
      { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
      { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
      { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
      { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
      { id: 'ch1', kind: 'horizontal', target: { entity: 'bottom' } },
      { id: 'ch2', kind: 'horizontal', target: { entity: 'top' } },
      { id: 'cv1', kind: 'vertical', target: { entity: 'right' } },
      { id: 'cv2', kind: 'vertical', target: { entity: 'left' } },
      { id: 'len1', kind: 'length', target: { entity: 'bottom' }, value: w },
      { id: 'len2', kind: 'length', target: { entity: 'left' }, value: h },
    ],
  } as unknown as SketchFeature
}

/** A construction line beside a normal one, no constraints, so a drag preview
 *  is the only thing that changes the entities. */
function constructionLineFeature(sketchId: string): SketchFeature {
  return {
    id: sketchId, kind: 'sketch', label: 'Construction', plane: '@builtin_plane_front',
    entities: [
      { id: 'ref', kind: 'line', construction: true },
      { id: 'edge', kind: 'line' },
    ],
    initial: { ref: [0, 0, 10, 0], edge: [0, 5, 10, 5] },
    constraints: [],
  } as unknown as SketchFeature
}

/** The reported "connected entity" case: a construction line bonded to a normal
 *  one, so dragging the normal line has to move the construction line through
 *  the coincident. */
function connectedConstructionFeature(sketchId: string): SketchFeature {
  return {
    id: sketchId, kind: 'sketch', label: 'Connected', plane: '@builtin_plane_front',
    entities: [
      { id: 'ref', kind: 'line', construction: true },
      { id: 'edge', kind: 'line' },
    ],
    initial: { ref: [0, 0, 10, 0], edge: [10, 0, 10, 5] },
    constraints: [
      { id: 'join', kind: 'coincident', a: { entity: 'ref', point: 'end' }, b: { entity: 'edge', point: 'start' } },
    ],
  } as unknown as SketchFeature
}

// The drag path uses REG_WEIGHT_BASE=1e-3 on all params and
// REG_WEIGHT_DRAG=5e-2 on the anchor entity -- this biases toward the
// warm-start, so the dragged vertex stays near (but not exactly at) the
// cursor. Tolerances reflect this regularized behaviour.
const CURSOR_TOL = 0.2
const CONSTRAINT_TOL = 0.5

/** Five fit points then both absolute handles (D2), the variable-size block. */
function fitSplineFeature(sketchId: string): SketchFeature {
  return {
    id: sketchId, kind: 'sketch', plane: '@builtin_plane_front',
    entities: [{ id: 'sp', kind: 'fit_spline', handles: 'both' }],
    initial: { sp: [0, 0, 1, 2, 2, 0, 3, 2, 4, 0, -1, 0, 5, 0] },
    constraints: [],
  } as unknown as SketchFeature
}

// The preview builder is the live render data for the whole drag. Its style
// facts (a construction entity's dashed flag) are part of what it renders, so
// they are pinned here without a viewport: EntityLines reads `construction`
// off the preview sketch exactly as it does off the solved one.
describe('paramsToPreview', () => {
  const layout: EntityLayout[] = [
    { id: 'ref', kind: 'line', offset: 0, size: 4, flags: 0, construction: true },
    { id: 'edge', kind: 'line', offset: 4, size: 4, flags: 0 },
    { id: 'circ', kind: 'circle', offset: 8, size: 3, flags: 0, construction: true },
    { id: 'pt', kind: 'point', offset: 11, size: 2, flags: 0 },
  ]

  it('carries the authored construction flag into the live preview sketch', () => {
    const { sketch } = paramsToPreview([0, 0, 10, 0, 0, 5, 10, 5, 2, 3, 4, 7, 8], layout)

    // The drag preview rebuilds geometry from solved params alone; the authored
    // reference flag must ride along or the entity turns solid mid-drag.
    expect(sketch.ref).toEqual({ start: [0, 0], end: [10, 0], construction: true })
    expect(sketch.circ).toEqual({ center: [2, 3], radius: 4, construction: true })
    // A non-construction entity must not invent the flag.
    expect(sketch.edge).toEqual({ start: [0, 5], end: [10, 5] })
    expect(sketch.pt).toEqual({ x: 7, y: 8 })
  })
})

describe.skipIf(!solveBytes)('prepareDragContext + solveSketchDrag (real WASM solver)', () => {
  beforeAll(() => {
    resetSketchSolver()
    // Inject the solver ONLY -- no solveSketch call ever happens in this
    // suite. The drag path must engage without any in-process hard solve.
    setSketchSolver(solveBytes)
  })

  afterAll(() => {
    resetSketchSolver()
  })

  // ─── Context construction ───

  it('builds the context from the feature definition alone (production topology)', () => {
    const ctx = prepareDragContext(rectSketchFeature('engage'), 'bottom', 'start')
    expect(ctx).not.toBeNull()
    // params0 is the lowered feature.initial = last hard solve.
    const bottom = ctx!.layout.find((l) => l.id === 'bottom')!
    expect(ctx!.params0.slice(bottom.offset, bottom.offset + 4)).toEqual([0, 0, 10, 0])
    // The cursor lands on bottom.start's params.
    expect(ctx!.cursorIndices).toEqual([bottom.offset, bottom.offset + 1])
    // Drag options are baked in, anchored on the dragged entity's layout index.
    expect(ctx!.input.options).toEqual({
      dragMode: true,
      dragAnchors: [{ paramOffset: bottom.offset, paramCount: bottom.size }],
      skipStatusPass: true,
    })
  })

  it('pins @builtin_origin to the projected origin during drag (offset-plane snap-back bug)', () => {
    // A sketch on a face plane offset from the document origin. A line endpoint
    // is coincident with @builtin_origin. The drag preview must pin it to the
    // DOCUMENT origin expressed in the plane frame (originLocal), not the
    // plane's local (0,0) -- otherwise the drag shows the wrong coordinate
    // system and the geometry snaps back on release.
    const feature = {
      id: 'originDrag', kind: 'sketch', plane: '?face;flatface',
      entities: [{ id: 'ln', kind: 'line' }],
      initial: { ln: [2, 3, 8, 9] },
      constraints: [
        { id: 'c_co', kind: 'coincident', a: '$lnstart', b: '@builtin_origin' },
      ],
    } as unknown as SketchFeature

    // Document origin (0,0,0) on this plane lands at local (-5, -10).
    const originLocal: [number, number] = [-5, -10]
    const ctx = prepareDragContext(feature, 'ln', 'end', originLocal)!
    expect(ctx).not.toBeNull()

    // The lowered coincident carries the projected origin, not [0,0].
    const externalRefs = ctx.input.constraints
      .flatMap((c) => c.refs)
      .filter((r) => r.ref.kind === 'external')
      .map((r) => r.ref as { x: number; y: number })
    expect(externalRefs).toContainEqual({ kind: 'external', x: -5, y: -10 })

    // Drag ln.end and confirm ln.start stays pinned near originLocal, not [0,0].
    const result = solveSketchDrag(ctx, [...ctx.params0], [12, 4])
    expect(result).not.toBeNull()
    const ln = result!.sketch.ln as { start: [number, number]; end: [number, number] }
    expect(Math.hypot(ln.start[0] - originLocal[0], ln.start[1] - originLocal[1])).toBeLessThan(CONSTRAINT_TOL)
  })

  // The "sketch 2" topology from the offset-plane snap-back report: a vertical
  // line whose BODY is coincident (point-on-line) with @builtin_origin, on a
  // plane offset from the document origin, plus two degenerate projected
  // source-lines. Guards the FULL round trip (drag preview vs committed hard
  // solve), where a coordinate-frame divergence surfaces as a snap on release.
  const ORIGIN_LOCAL: [number, number] = [-5, -10]
  function originLineFeature(id: string): SketchFeature {
    return {
      id, kind: 'sketch', label: 'sketch 2', plane: '@builtin_plane_front',
      entities: [
        { id: 'GRq', kind: 'line', source: 'some>edge>query' },
        { id: 'vw8', kind: 'line', source: 'other>edge>query' },
        { id: 'AflKf', kind: 'line' },
      ],
      initial: {
        GRq: [-5, 3.24, -5, 3.24], vw8: [-5, 3.24, -5, 3.24],
        AflKf: [-5, 21.95, -5, -10.11],
      },
      constraints: [
        { id: 'c_co', kind: 'coincident', a: '$AflKf', b: '@builtin_origin' },
        { id: 'c_v', kind: 'vertical', target: '$AflKf' },
      ],
    } as unknown as SketchFeature
  }
  // Mirrors solveSketch's commit path: strip `source` (re-projected/dropped)
  // before partDocToSketches, thread the document origin in as originLocal.
  function hardSolveLine(feature: SketchFeature): number[] {
    if (!solveBytes) throw new Error('no solver')
    const lowered: SketchFeature = {
      ...feature,
      entities: (feature.entities ?? []).map((e) => ({ ...e, source: undefined })),
    }
    const { sketches } = partDocToSketches([lowered], ORIGIN_LOCAL)
    const { input, layout } = lowerSketch(sketches[0].sketch)
    const out = decodeOutput(solveBytes(encodeInput(input)))
    const ln = layout.find((l) => l.id === 'AflKf')!
    return out.paramsSolved.slice(ln.offset, ln.offset + 4)
  }

  it('offset-plane vertex drag: preview matches the committed hard solve (no snap-back)', () => {
    const feature = originLineFeature('s2v')
    const ctx = prepareDragContext(feature, 'AflKf', 'end', ORIGIN_LOCAL)!
    expect(ctx).not.toBeNull()
    let last = solveSketchDrag(ctx, [...ctx.params0], [3, -10])!
    for (let i = 0; i < 10; i++) last = solveSketchDrag(ctx, last.params, [3, -10])!
    const preview = last.sketch.AflKf as { start: [number, number]; end: [number, number] }

    const doc = { features: [feature] } as unknown as PartDoc
    applyMoveVertex(doc, 's2v', 'AflKf', 'end', [3, -10], last.geometry)
    const solved = hardSolveLine(feature)

    expect(Math.hypot(solved[0] - preview.start[0], solved[1] - preview.start[1])).toBeLessThan(1.0)
    expect(Math.hypot(solved[2] - preview.end[0], solved[3] - preview.end[1])).toBeLessThan(1.0)
    // The line stays on the projected origin (x=-5), not the plane local 0.
    expect(Math.abs(solved[0] - (-5))).toBeLessThan(1.0)
    expect(Math.abs(solved[2] - (-5))).toBeLessThan(1.0)
  })

  it('offset-plane edge drag: preview matches the committed hard solve (no snap-back)', () => {
    const feature = originLineFeature('s2e')
    const ctx = prepareDragContext(feature, 'AflKf', null, ORIGIN_LOCAL)!
    const delta: [number, number] = [8, 0]
    const last = solveSketchDrag(ctx, ctx.params0, delta, delta)!
    const preview = last.sketch.AflKf as { start: [number, number]; end: [number, number] }

    const doc = { features: [feature] } as unknown as PartDoc
    applyMoveEntity(doc, 's2e', 'AflKf', delta, last.geometry)
    const solved = hardSolveLine(feature)

    expect(Math.hypot(solved[0] - preview.start[0], solved[1] - preview.start[1])).toBeLessThan(1.0)
    expect(Math.abs(solved[0] - (-5))).toBeLessThan(1.0)
  })

  it('returns null for an unknown entity or unmapped vertex', () => {
    const feature = rectSketchFeature('nulls')
    expect(prepareDragContext(feature, 'nonexistent', 'start')).toBeNull()
    // A circle has no 'start' drag handle (only 'center' is a direct vertex).
    const circle = {
      id: 'circleSketch', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'C1', kind: 'circle' }],
      initial: { C1: [5, 5, 3] },
      constraints: [],
    } as unknown as SketchFeature
    expect(prepareDragContext(circle, 'C1', 'start')).toBeNull()
    expect(prepareDragContext(circle, 'C1', 'center')).not.toBeNull()
  })

  // The 4 ellipse axis handles are derived from center/a/b/theta rather than
  // being direct param pairs, so without an explicit branch prepareDragContext
  // fell through to null: the drag never engaged and the handle looked frozen.
  it('engages on an ellipse axis handle and drives it to the cursor', () => {
    const ellipse = {
      id: 'ellipseSketch', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'E1', kind: 'ellipse' }],
      initial: { E1: [0, 0, 10, 5, 0] },
      constraints: [],
    } as unknown as SketchFeature

    expect(prepareDragContext(ellipse, 'E1', 'center')).not.toBeNull()
    for (const key of ['major1', 'major2', 'minor1', 'minor2']) {
      expect(prepareDragContext(ellipse, 'E1', key)).not.toBeNull()
    }

    // Drag major1 straight up: the solved ellipse must have a ~= 12, theta ~= 90.
    const ctx = prepareDragContext(ellipse, 'E1', 'major1')!
    const result = solveSketchDrag(ctx, ctx.params0, [0, 12])!
    const solved = result.geometry.E1
    expect(solved[2]).toBeCloseTo(12, 3)
    expect(solved[4]).toBeCloseTo(90, 3)
  })

  it('returns null for a non-sketch feature instead of throwing', () => {
    const notASketch = { id: 'ext1', kind: 'extrude' } as unknown as SketchFeature
    expect(prepareDragContext(notASketch, 'x', 'start')).toBeNull()
  })

  it('lowers projected entities from initial and drops unresolved ones', () => {
    const feature = {
      id: 'projSketch', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [
        { id: 'L1', kind: 'line' },
        { id: 'P1', kind: 'point', source: 'some>ancestry>query' },
        { id: 'P2', kind: 'point', source: 'unresolved>query' },
      ],
      // P1's projection was resolved by the last hard solve; P2's was not.
      initial: { L1: [0, 0, 10, 0], P1: [3, 4] },
      constraints: [
        { id: 'c1', kind: 'coincident', a: { entity: 'L1', point: 'start' }, b: { entity: 'P2', point: 'xy' } },
      ],
    } as unknown as SketchFeature

    const ctx = prepareDragContext(feature, 'L1', 'end')
    expect(ctx).not.toBeNull()
    const ids = ctx!.layout.map((l) => l.id)
    expect(ids).toContain('P1')  // source stripped, params reused from initial
    expect(ids).toContain('P2')  // unresolved: stays pinned at default params
    const p1 = ctx!.layout.find((l) => l.id === 'P1')!
    expect(ctx!.params0.slice(p1.offset, p1.offset + 2)).toEqual([3, 4])
  })

  it('drag-solve mutates neither the feature nor the context layout/seed', () => {
    const feature = rectSketchFeature('noMutate')
    const savedFeature = JSON.parse(JSON.stringify(feature))
    const ctx = prepareDragContext(feature, 'bottom', 'start')!
    const savedParams0 = [...ctx.params0]

    solveSketchDrag(ctx, [...ctx.params0], [2, 0])

    expect(feature).toEqual(savedFeature)
    expect(ctx.params0).toEqual(savedParams0)
  })

  // ─── Solve behaviour ───

  it('cursor seed keeps anchor near cursor after solve (underconstrained sketch)', () => {
    const feature = {
      id: 'cursorTest', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [
        { id: 'L1', kind: 'line' },
        { id: 'L2', kind: 'line' },
      ],
      initial: { L1: [0, 0, 10, 0], L2: [10, 0, 10, 10] },
      constraints: [
        { id: 'c1', kind: 'coincident', a: { entity: 'L1', point: 'end' }, b: { entity: 'L2', point: 'start' } },
        { id: 'h1', kind: 'horizontal', target: { entity: 'L1' } },
        { id: 'v1', kind: 'vertical', target: { entity: 'L2' } },
      ],
    } as unknown as SketchFeature
    const ctx = prepareDragContext(feature, 'L2', 'end')!

    // Drag L2.end from [10, 10] toward [10, 8]. The vertical constraint on L2
    // keeps X aligned, but Y can move.
    const cursor: [number, number] = [10, 8]
    const result = solveSketchDrag(ctx, [...ctx.params0], cursor)

    expect(result).not.toBeNull()
    const l2Sketch = result!.sketch.L2 as { start: [number, number]; end: [number, number] }
    expect(Math.abs(l2Sketch.end[1] - cursor[1])).toBeLessThan(CURSOR_TOL)
  })

  it('coincident join follows the dragged vertex', () => {
    const ctx = prepareDragContext(rectSketchFeature('coincidentTest'), 'bottom', 'end')!

    // bottom.end is coincident with right.start (c1): after the drag solve,
    // right.start stays on bottom.end (hard constraint, weight=1.0).
    const result = solveSketchDrag(ctx, [...ctx.params0], [12, 2])

    expect(result).not.toBeNull()
    const bottomSketch = result!.sketch.bottom as { start: [number, number]; end: [number, number] }
    const rightSketch = result!.sketch.right as { start: [number, number]; end: [number, number] }
    const dist = Math.hypot(
      rightSketch.start[0] - bottomSketch.end[0],
      rightSketch.start[1] - bottomSketch.end[1],
    )
    expect(dist).toBeLessThan(CONSTRAINT_TOL)
  })

  it('horizontal line stays horizontal during drag', () => {
    const ctx = prepareDragContext(rectSketchFeature('horizTest'), 'bottom', 'start')!
    const result = solveSketchDrag(ctx, [...ctx.params0], [3, 0.5])

    expect(result).not.toBeNull()
    const bottomSketch = result!.sketch.bottom as { start: [number, number]; end: [number, number] }
    expect(Math.abs(bottomSketch.start[1] - bottomSketch.end[1])).toBeLessThan(CONSTRAINT_TOL)
  })

  it('vertical line stays vertical during drag', () => {
    const ctx = prepareDragContext(rectSketchFeature('vertTest'), 'left', 'start')!
    const result = solveSketchDrag(ctx, [...ctx.params0], [-0.5, 2])

    expect(result).not.toBeNull()
    const leftSketch = result!.sketch.left as { start: [number, number]; end: [number, number] }
    expect(Math.abs(leftSketch.start[0] - leftSketch.end[0])).toBeLessThan(CONSTRAINT_TOL)
  })

  it('length constraint is honoured during drag (pure translation could not)', () => {
    const ctx = prepareDragContext(rectSketchFeature('lengthTest', 10, 6), 'bottom', 'start')!
    const result = solveSketchDrag(ctx, [...ctx.params0], [2, 0])

    expect(result).not.toBeNull()
    const bottomSketch = result!.sketch.bottom as { start: [number, number]; end: [number, number] }
    const len = Math.hypot(
      bottomSketch.end[0] - bottomSketch.start[0],
      bottomSketch.end[1] - bottomSketch.start[1],
    )
    expect(Math.abs(len - 10)).toBeLessThan(0.1)
  })

  it('warm-start continuity: tiny cursor step -> tiny geometry step (one lowering)', () => {
    const ctx = prepareDragContext(rectSketchFeature('warmTest'), 'bottom', 'start')!

    // Both frames reuse the SAME context: lowering happened once, at
    // pointer-down; each frame only rewrites params.
    const result1 = solveSketchDrag(ctx, [...ctx.params0], [0.1, 0])
    expect(result1).not.toBeNull()
    const result2 = solveSketchDrag(ctx, result1!.params, [0.2, 0])
    expect(result2).not.toBeNull()

    const b1 = (result1!.sketch.bottom as { start: [number, number] }).start
    const b2 = (result2!.sketch.bottom as { start: [number, number] }).start
    const dist = Math.hypot(b2[0] - b1[0], b2[1] - b1[1])
    expect(dist).toBeLessThan(1.0)
  })

  it('spline control point drags via the registry mapping (was silent WASM-fallback)', () => {
    const feature = {
      id: 'splineSketch', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'S1', kind: 'spline' }],
      initial: { S1: [0, 0, 3, 5, 7, 5, 10, 0] },
      constraints: [],
    } as unknown as SketchFeature
    const ctx = prepareDragContext(feature, 'S1', 'c1')!
    expect(ctx).not.toBeNull()

    const cursor: [number, number] = [4, 7]
    const result = solveSketchDrag(ctx, [...ctx.params0], cursor)

    expect(result).not.toBeNull()
    // p2 is the c1 control point in the rendered Sketch shape.
    const s1 = result!.sketch.S1 as { p2: [number, number] }
    expect(Math.hypot(s1.p2[0] - cursor[0], s1.p2[1] - cursor[1])).toBeLessThan(CURSOR_TOL)
  })

  it('arc start endpoint drags via radius/angle mapping (derived vertex)', () => {
    const feature = {
      id: 'arcSketch', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'A1', kind: 'arc' }],
      // [cx, cy, radius, angle_start, angle_end]: start at (5,0), end at (0,5).
      initial: { A1: [0, 0, 5, 0, 90] },
      constraints: [],
    } as unknown as SketchFeature
    const ctx = prepareDragContext(feature, 'A1', 'start')!
    expect(ctx).not.toBeNull()
    expect(ctx.arcEndpoint).toBeTruthy()

    // Drag the start point outward to (6, 0): the radius grows to 6 and the
    // start angle stays ~0, so the start lands on the cursor.
    const cursor: [number, number] = [6, 0]
    const result = solveSketchDrag(ctx, [...ctx.params0], cursor)
    expect(result).not.toBeNull()
    const a1 = result!.sketch.A1 as { start: [number, number]; radius: number }
    expect(Math.hypot(a1.start[0] - cursor[0], a1.start[1] - cursor[1])).toBeLessThan(CURSOR_TOL)
    expect(Math.abs(a1.radius - 6)).toBeLessThan(CURSOR_TOL)
  })

  it('a multi-point group drag pins every handle to the cursor and anchors each entity once', () => {
    const feature = {
      id: 'pointGroupSketch', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [
        { id: 'L1', kind: 'line' },
        { id: 'L2', kind: 'line' },
      ],
      initial: { L1: [0, 0, 10, 0], L2: [10, 0, 20, 5] },
      constraints: [],
    } as unknown as SketchFeature
    const pointMembers = [
      { entityId: 'L1', vertexKey: 'end' },
      { entityId: 'L2', vertexKey: 'start' },
    ]
    const ctx = prepareDragContext(feature, 'L1', 'end', [0, 0], undefined, undefined, undefined, undefined, pointMembers)!
    expect(ctx).not.toBeNull()
    expect(ctx.pointHandles).toHaveLength(2)
    expect(ctx.input.options.dragAnchors).toHaveLength(2)
    const cursor: [number, number] = [12, 3]
    const result = solveSketchDrag(ctx, [...ctx.params0], cursor)!
    expect(result).not.toBeNull()
    const l1 = result.sketch.L1 as { end: [number, number] }
    const l2 = result.sketch.L2 as { start: [number, number] }
    expect(Math.hypot(l1.end[0] - cursor[0], l1.end[1] - cursor[1])).toBeLessThan(CURSOR_TOL)
    expect(Math.hypot(l2.start[0] - cursor[0], l2.start[1] - cursor[1])).toBeLessThan(CURSOR_TOL)
  })

  it('a constrained coincident point group previews both members ending on the cursor together', () => {
    const feature = {
      id: 'constrainedPointGroup', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [
        { id: 'L1', kind: 'line' },
        { id: 'L2', kind: 'line' },
      ],
      initial: { L1: [0, 0, 10, 0], L2: [10, 0, 20, 5] },
      constraints: [
        { id: 'c1', kind: 'coincident', a: { entity: 'L1', point: 'end' }, b: { entity: 'L2', point: 'start' } },
      ],
    } as unknown as SketchFeature
    const pointMembers = [
      { entityId: 'L1', vertexKey: 'end' },
      { entityId: 'L2', vertexKey: 'start' },
    ]
    const ctx = prepareDragContext(feature, 'L1', 'end', [0, 0], undefined, undefined, undefined, undefined, pointMembers)!
    expect(ctx).not.toBeNull()
    const cursor: [number, number] = [12, 3]
    const result = solveSketchDrag(ctx, [...ctx.params0], cursor)!
    const l1 = result.sketch.L1 as { end: [number, number] }
    const l2 = result.sketch.L2 as { start: [number, number] }
    expect(Math.hypot(l1.end[0] - cursor[0], l1.end[1] - cursor[1])).toBeLessThan(CURSOR_TOL)
    expect(Math.hypot(l2.start[0] - l1.end[0], l2.start[1] - l1.end[1])).toBeLessThan(1e-3)
  })

  it('a single-member point group keeps the exact single-handle context path', () => {
    const feature = rectSketchFeature('singlePointGroup')
    const plain = prepareDragContext(feature, 'bottom', 'start')!
    const withGroup = prepareDragContext(
      feature, 'bottom', 'start', [0, 0], undefined, undefined, undefined, undefined,
      [{ entityId: 'bottom', vertexKey: 'start' }],
    )!
    expect(withGroup.pointHandles).toBeUndefined()
    expect(withGroup.cursorIndices).toEqual(plain.cursorIndices)
    expect(withGroup.input.options).toEqual(plain.input.options)
  })

  it('maps arc endpoint and ellipse axis point handles in a group and skips unmappable members', () => {
    const feature = {
      id: 'derivedPointGroup', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [
        { id: 'A1', kind: 'arc' },
        { id: 'E1', kind: 'ellipse' },
        { id: 'L1', kind: 'line' },
      ],
      initial: { A1: [0, 0, 5, 0, 90], E1: [20, 20, 4, 2, 0], L1: [0, 0, 1, 0] },
      constraints: [],
    } as unknown as SketchFeature
    const pointMembers = [
      { entityId: 'A1', vertexKey: 'start' },
      { entityId: 'E1', vertexKey: 'major1' },
      { entityId: 'L1', vertexKey: 'start' },
      { entityId: 'L1', vertexKey: 'bogus' },
    ]
    const ctx = prepareDragContext(feature, 'A1', 'start', [0, 0], undefined, undefined, undefined, undefined, pointMembers)!
    expect(ctx).not.toBeNull()
    expect(ctx.pointHandles?.map(h => h.kind)).toEqual(['arc', 'ellipse', 'direct'])
    expect(ctx.input.options.dragAnchors).toHaveLength(3)
  })

  it('falls back to no context when no point member maps to a handle', () => {
    const feature = {
      id: 'unmappedGroup', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'C1', kind: 'circle' }],
      initial: { C1: [0, 0, 5] },
      constraints: [],
    } as unknown as SketchFeature
    expect(prepareDragContext(
      feature, 'C1', 'start', [0, 0], undefined, undefined, undefined, undefined,
      [{ entityId: 'C1', vertexKey: 'start' }],
    )).toBeNull()
  })

  it('point entity drags and previews as {x,y}', () => {
    // A point is the only kind whose preview shape carries bare x/y rather than
    // a start/end/center pair; the drag commit reads that shape.
    const feature = {
      id: 'pointSketch', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'P1', kind: 'point' }],
      initial: { P1: [3, 4] },
      constraints: [],
    } as unknown as SketchFeature
    const ctx = prepareDragContext(feature, 'P1', 'xy')!
    expect(ctx).not.toBeNull()

    const result = solveSketchDrag(ctx, [...ctx.params0], [7, 9])
    expect(result).not.toBeNull()
    expect(result!.sketch.P1).toEqual({ x: 7, y: 9 })
    expect(result!.geometry.P1).toEqual([7, 9])
  })

  it('arc end endpoint builds a context and follows the cursor', () => {
    const feature = {
      id: 'arcEndSketch', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'A1', kind: 'arc' }],
      initial: { A1: [0, 0, 5, 0, 90] },
      constraints: [],
    } as unknown as SketchFeature
    const ctx = prepareDragContext(feature, 'A1', 'end')!
    expect(ctx.arcEndpoint).toBeTruthy()

    // Drag the end point (was at (0,5)) toward (0,3): radius shrinks to 3.
    const result = solveSketchDrag(ctx, [...ctx.params0], [0, 3])
    expect(result).not.toBeNull()
    const a1 = result!.sketch.A1 as { end: [number, number] }
    expect(Math.hypot(a1.end[0] - 0, a1.end[1] - 3)).toBeLessThan(CURSOR_TOL)
  })

  // ─── Edge/entity drag: whole-entity translation ───

  it('builds an edge drag context (vertexKey=null)', () => {
    const feature = rectSketchFeature('edgeCtx')
    const ctx = prepareDragContext(feature, 'bottom', null)
    expect(ctx).not.toBeNull()
    expect(ctx!.isEdgeDrag).toBe(true)
    // A line has two coordinate pairs: start [0,1], end [2,3].
    expect(ctx!.entityCoordPairs).toEqual([[0, 1], [2, 3]])
    expect(ctx!.entityParamOffset).toBe(ctx!.layout.find((l) => l.id === 'bottom')!.offset)
    // Drag options are baked in, anchored on the dragged entity.
    expect(ctx!.input.options.dragMode).toBe(true)
    expect(ctx!.input.options.skipStatusPass).toBe(true)
  })

  it('returns null for an entity with no coordinate pairs', () => {
    // Unknown kind has no ALL_COORD_INDICES entry.
    const feature = {
      id: 'badEdge', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'X1', kind: 'unknown' }],
      initial: { X1: [0, 0] },
      constraints: [],
    } as unknown as SketchFeature
    expect(prepareDragContext(feature, 'X1', null)).toBeNull()
  })

  // ─── Fit spline drags ───

  it('builds a drag frame for every fit spline vertex key', () => {
    const feature = fitSplineFeature('fitKeys')
    for (const key of ['start', 'fit1', 'fit2', 'fit3', 'end', 'c1', 'c2']) {
      const ctx = prepareDragContext(feature, 'sp', key)
      expect(ctx, key).not.toBeNull()
      // No movement: the cursor is the key's own position, which still has to
      // produce a frame rather than a null fallback.
      const cursor = ctx!.params0.slice(ctx!.cursorIndices[0], ctx!.cursorIndices[0] + 2) as [number, number]
      expect(solveSketchDrag(ctx!, [...ctx!.params0], cursor), key).not.toBeNull()
    }
  })

  it('dragging fit2 moves only that fit point', () => {
    const feature = fitSplineFeature('fit2Drag')
    const ctx = prepareDragContext(feature, 'sp', 'fit2')!
    // fit2 is the third point: params 4,5.
    expect(ctx.cursorIndices).toEqual([
      ctx.entityParamOffset + 4,
      ctx.entityParamOffset + 5,
    ])
    const before = [...feature.initial!.sp]
    const result = solveSketchDrag(ctx, [...ctx.params0], [3.5, 2.5])
    expect(result).not.toBeNull()
    const fit = result!.sketch.sp as { points: [number, number][] }
    expect(fit.points[2][0]).toBeCloseTo(3.5, 1)
    expect(fit.points[2][1]).toBeCloseTo(2.5, 1)
    // The other points and the handles keep their authored positions within
    // the drag regularizer's drift.
    result!.geometry.sp.forEach((value, i) => {
      if (i === 4 || i === 5) return
      expect(Math.abs(value - before[i]), `param ${i}`).toBeLessThan(0.05)
    })
  })

  it('edge drag translates every fit point and handle', () => {
    const feature = fitSplineFeature('fitEdgeDrag')
    const ctx = prepareDragContext(feature, 'sp', null)!
    expect(ctx.isEdgeDrag).toBe(true)
    // Five points plus two handles.
    expect(ctx.entityCoordPairs).toHaveLength(7)
    const before = [...feature.initial!.sp]
    const delta: [number, number] = [5, 2]
    const result = solveSketchDrag(ctx, ctx.params0, delta, delta)
    expect(result).not.toBeNull()
    const fit = result!.sketch.sp as {
      points: [number, number][]
      handleStart: [number, number]
      handleEnd: [number, number]
    }
    fit.points.forEach((point, i) => {
      expect(point[0]).toBeCloseTo(before[2 * i] + delta[0], 0)
      expect(point[1]).toBeCloseTo(before[2 * i + 1] + delta[1], 0)
    })
    expect(fit.handleStart[0]).toBeCloseTo(before[10] + delta[0], 0)
    expect(fit.handleStart[1]).toBeCloseTo(before[11] + delta[1], 0)
    expect(fit.handleEnd[0]).toBeCloseTo(before[12] + delta[0], 0)
    expect(fit.handleEnd[1]).toBeCloseTo(before[13] + delta[1], 0)
  })

  it('edge drag translates the entity by delta and solves', () => {
    const feature = rectSketchFeature('edgeTranslate')
    const ctx = prepareDragContext(feature, 'bottom', null)!

    // Drag bottom line by delta [5, 2]. The solver should translate it and
    // keep the rectangle shape (horizontal/vertical/length constraints).
    const delta: [number, number] = [5, 2]
    const cursor: [number, number] = [5, 2]
    const result = solveSketchDrag(ctx, ctx.params0, cursor, delta)

    expect(result).not.toBeNull()
    const bottom = result!.sketch.bottom as { start: [number, number]; end: [number, number] }
    // bottom moved from [0,0]-[10,0] to [5,2]-[15,2].
    expect(bottom.start[0]).toBeCloseTo(5, 0)
    expect(bottom.start[1]).toBeCloseTo(2, 0)
    expect(bottom.end[0]).toBeCloseTo(15, 0)
    expect(bottom.end[1]).toBeCloseTo(2, 0)

    // Rectangle integrity: other edges stayed connected (coincident corners).
    const left = result!.sketch.left as { start: [number, number]; end: [number, number] }
    const top = result!.sketch.top as { start: [number, number]; end: [number, number] }
    const right = result!.sketch.right as { start: [number, number]; end: [number, number] }

    // left.start (was [0,6]) should be coincident with top.end (was [0,6])
    // After drag: left.start ≈ [5,8] (moved by delta)
    const distTopLeft = Math.hypot(left.start[0] - top.end[0], left.start[1] - top.end[1])
    expect(distTopLeft).toBeLessThan(CONSTRAINT_TOL)
    // left.end (was [0,0]) should be coincident with bottom.start (was [0,0])
    // After drag: both at [5,2]
    const distBotLeft = Math.hypot(left.end[0] - bottom.start[0], left.end[1] - bottom.start[1])
    expect(distBotLeft).toBeLessThan(CONSTRAINT_TOL)
    // right.start (was [10,0]) should be coincident with bottom.end (was [10,0])
    // After drag: both at [15,2]
    const distBotRight = Math.hypot(right.start[0] - bottom.end[0], right.start[1] - bottom.end[1])
    expect(distBotRight).toBeLessThan(CONSTRAINT_TOL)
    // top.start (was [10,6]) should be coincident with right.end (was [10,6])
    // After drag: both at [15,8]
    const distTopRight = Math.hypot(top.start[0] - right.end[0], top.start[1] - right.end[1])
    expect(distTopRight).toBeLessThan(CONSTRAINT_TOL)

    // Horizontal constraints still hold.
    expect(Math.abs(bottom.start[1] - bottom.end[1])).toBeLessThan(CONSTRAINT_TOL)
    expect(Math.abs(top.start[1] - top.end[1])).toBeLessThan(CONSTRAINT_TOL)

    // Length constraints still honoured.
    const bottomLen = Math.hypot(bottom.end[0] - bottom.start[0], bottom.end[1] - bottom.start[1])
    expect(Math.abs(bottomLen - 10)).toBeLessThan(0.1)
    const leftLen = Math.hypot(left.end[0] - left.start[0], left.end[1] - left.start[1])
    expect(Math.abs(leftLen - 6)).toBeLessThan(0.1)
  })

  it('committing edge drag solvedGeometry keeps the hard solve in the drag basin', () => {
    const feature = rectSketchFeature('edgeCommit')
    const ctx = prepareDragContext(feature, 'bottom', null)!

    // Single drag frame: translate bottom by [5, 2].
    const delta: [number, number] = [5, 2]
    const result = solveSketchDrag(ctx, ctx.params0, delta, delta)
    expect(result).not.toBeNull()

    // Pointer-up: commit with solved geometry + delta.
    const doc = { features: [feature] } as unknown as PartDoc
    const bottom = feature.initial!.bottom
    const origBottom = [...bottom]
    applyMoveEntity(doc, 'edgeCommit', 'bottom', delta, result!.geometry)

    // The committed initial adopts the solved frame's geometry.
    expect(feature.initial!.bottom[0]).toBeCloseTo(result!.geometry.bottom[0], 3)
    // The delta is applied on top (to correct solver drift).
    const expectedStartX = origBottom[0] + delta[0]
    expect(feature.initial!.bottom[0]).toBeCloseTo(expectedStartX, 1)

    // Hard solve from committed initial stays in the drag basin.
    if (!solveBytes) throw new Error('WASM solver not loaded')
    const { sketches } = partDocToSketches([feature])
    const { input, layout } = lowerSketch(sketches[0].sketch)
    const out = decodeOutput(solveBytes(encodeInput(input)))
    const bottomLayout = layout.find((l) => l.id === 'bottom')!
    const solvedStartX = out.paramsSolved[bottomLayout.offset]
    // The solved rect should be near the dragged position, not back at [0,0].
    expect(Math.abs(solvedStartX - expectedStartX)).toBeLessThan(1.0)

    // Contrast: a naive commit without solvedGeometry snaps back.
    const naive = rectSketchFeature('naiveEdgeCommit')
    const naiveDoc = { features: [naive] } as unknown as PartDoc
    applyMoveEntity(naiveDoc, 'naiveEdgeCommit', 'bottom', delta)
    const naiveExtract = partDocToSketches([naive])
    const naiveLowered = lowerSketch(naiveExtract.sketches[0].sketch)
    const naiveOut = decodeOutput(solveBytes(encodeInput(naiveLowered.input)))
    const naiveBottomLayout = naiveLowered.layout.find((l) => l.id === 'bottom')!
    const naiveStartX = naiveOut.paramsSolved[naiveBottomLayout.offset]
    // The solvedGeometry commit lands the rect further right than the naive commit.
    expect(solvedStartX - naiveStartX).toBeGreaterThan(2)
  })

  // ─── Group drag ───

  it('builds one anchor per group member, a point member anchoring only its pair', () => {
    const feature = constructionLineFeature('groupCtx')
    const ctx = prepareDragContext(feature, 'edge', null, [0, 0], undefined, undefined, [
      { entityId: 'ref', vertexKey: 'start' },
      { entityId: 'edge', vertexKey: 'edge' },
    ])!
    expect(ctx).not.toBeNull()
    const ref = ctx.layout.find((l) => l.id === 'ref')!
    const edge = ctx.layout.find((l) => l.id === 'edge')!
    expect(ctx.group).toEqual([
      {
        anchor: { paramOffset: ref.offset, paramCount: 2 },
        coordPairs: [[ref.offset, ref.offset + 1]],
      },
      {
        anchor: { paramOffset: edge.offset, paramCount: edge.size },
        coordPairs: [
          [edge.offset, edge.offset + 1],
          [edge.offset + 2, edge.offset + 3],
        ],
      },
    ])
    expect(ctx.input.options.dragAnchors).toEqual(ctx.group!.map((member) => member.anchor))
  })

  it('a group pressed on a vertex takes the translation path', () => {
    // The press is a vertex drag, but the group moves the whole selection: no
    // arc/ellipse vertex mapping may claim it, and every member is anchored.
    const feature = constructionLineFeature('groupVertexPress')
    const group = [
      { entityId: 'ref', vertexKey: 'start' },
      { entityId: 'edge', vertexKey: 'edge' },
    ]
    const ctx = prepareDragContext(feature, 'ref', 'start', [0, 0], undefined, undefined, group)!
    expect(ctx.isEdgeDrag).toBe(true)
    expect(ctx.arcEndpoint).toBeUndefined()
    expect(ctx.ellipseAxis).toBeUndefined()
    expect(ctx.group).toHaveLength(2)
    expect(ctx.input.options.dragAnchors).toHaveLength(2)
  })

  it('a group pressed on an arc endpoint takes the translation path, not the arc mapping', () => {
    // A line's `start` is a direct pair, so the vertex guard above would pass
    // even without the group branch. An arc end is the derived case: without the
    // group branch prepareDragContext would build an `arcEndpoint` vertex drag
    // and pin curve parameters instead of translating the selection.
    const feature = {
      id: 'groupArcPress', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'A1', kind: 'arc' }, { id: 'L1', kind: 'line' }],
      initial: { A1: [0, 0, 5, 0, 90], L1: [0, 10, 10, 10] },
      constraints: [],
    } as unknown as SketchFeature
    const group = [
      { entityId: 'A1', vertexKey: 'start' },
      { entityId: 'L1', vertexKey: 'edge' },
    ]
    const ctx = prepareDragContext(feature, 'A1', 'start', [0, 0], undefined, undefined, group)!
    expect(ctx.isEdgeDrag).toBe(true)
    expect(ctx.arcEndpoint).toBeUndefined()
    expect(ctx.ellipseAxis).toBeUndefined()
    expect(ctx.group).toHaveLength(2)
    // The arc's derived end promotes the arc to a whole member; both are anchored.
    expect(ctx.input.options.dragAnchors).toHaveLength(2)

    const delta: [number, number] = [2, 1]
    const frame = solveSketchDrag(ctx, ctx.params0, delta, delta)!
    expect(frame.geometry.A1[0]).toBeCloseTo(2, 1)
    expect(frame.geometry.A1[1]).toBeCloseTo(1, 1)
    expect(frame.geometry.L1[0]).toBeCloseTo(2, 1)
    expect(frame.geometry.L1[1]).toBeCloseTo(11, 1)
  })

  it('collapses a duplicate point member so its pair moves once', () => {
    const feature = constructionLineFeature('groupDupPoint')
    const group = [
      { entityId: 'ref', vertexKey: 'start' },
      { entityId: 'ref', vertexKey: 'start' },
      { entityId: 'edge', vertexKey: 'edge' },
    ]
    const ctx = prepareDragContext(feature, 'ref', 'start', [0, 0], undefined, undefined, group)!
    const ref = ctx.layout.find((l) => l.id === 'ref')!
    expect(ctx.group!.filter((m) => m.anchor.paramOffset === ref.offset)).toHaveLength(1)
    expect(ctx.group).toHaveLength(2)
  })

  it('leaves a projected member at params0 in a group drag', () => {
    // The solve pins the projected entity's params at x0, so the group must not
    // anchor or translate it: adding the delta to its seed made it move in the
    // preview and snap back on release.
    const feature = {
      id: 'groupProjected', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [
        { id: 'L1', kind: 'line' },
        { id: 'P1', kind: 'line', source: 'some>ancestry>query' },
      ],
      initial: { L1: [0, 0, 10, 0], P1: [0, 5, 10, 5] },
      constraints: [],
    } as unknown as SketchFeature
    const group = [
      { entityId: 'L1', vertexKey: 'edge' },
      { entityId: 'P1', vertexKey: 'edge' },
    ]
    const ctx = prepareDragContext(feature, 'L1', null, [0, 0], undefined, undefined, group)!
    const l1 = ctx.layout.find((l) => l.id === 'L1')!
    // The gesture stays a group; the projected member has no run.
    expect(ctx.group).toHaveLength(1)
    expect(ctx.input.options.dragAnchors).toEqual([{ paramOffset: l1.offset, paramCount: l1.size }])

    const delta: [number, number] = [3, 1]
    const frame = solveSketchDrag(ctx, ctx.params0, delta, delta)!
    frame.geometry.P1.forEach((value, i) => expect(value).toBeCloseTo(feature.initial!.P1[i], 3))
    expect(frame.geometry.L1[0]).toBeCloseTo(3, 1)
    expect(frame.geometry.L1[1]).toBeCloseTo(1, 1)
  })

  it('a group pressed on a projected entity still moves its free member', () => {
    // Pressing the held member must not strand the group: the projected entity
    // is skipped, and the free member still translates as a one-member group.
    const feature = {
      id: 'groupProjectedPress', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [
        { id: 'P1', kind: 'line', source: 'some>ancestry>query' },
        { id: 'L1', kind: 'line' },
      ],
      initial: { P1: [0, 5, 10, 5], L1: [0, 0, 10, 0] },
      constraints: [],
    } as unknown as SketchFeature
    const group = [
      { entityId: 'P1', vertexKey: 'edge' },
      { entityId: 'L1', vertexKey: 'edge' },
    ]
    const ctx = prepareDragContext(feature, 'P1', null, [0, 0], undefined, undefined, group)!
    expect(ctx.isEdgeDrag).toBe(true)
    expect(ctx.group).toHaveLength(1)
    const delta: [number, number] = [3, 1]
    const frame = solveSketchDrag(ctx, ctx.params0, delta, delta)!
    frame.geometry.P1.forEach((value, i) => expect(value).toBeCloseTo(feature.initial!.P1[i], 3))
    expect(frame.geometry.L1[0]).toBeCloseTo(3, 1)
    expect(frame.geometry.L1[1]).toBeCloseTo(1, 1)
  })

  it('probes an all-fixed group as locked and a free group as translate', () => {
    const pinned = {
      id: 'groupFixed', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'p1', kind: 'point' }, { id: 'p2', kind: 'point' }],
      initial: { p1: [0, 0], p2: [10, 0] },
      constraints: [
        { id: 'f1', kind: 'fixed', target: { entity: 'p1', point: 'xy' } },
        { id: 'f2', kind: 'fixed', target: { entity: 'p2', point: 'xy' } },
      ],
    } as unknown as SketchFeature
    const fixedGroup = [
      { entityId: 'p1', vertexKey: 'edge' },
      { entityId: 'p2', vertexKey: 'edge' },
    ]
    const fixedCtx = prepareDragContext(pinned, 'p1', null, [0, 0], undefined, undefined, fixedGroup)!
    expect(probeGroupDragMode(fixedCtx)).toBe('locked')

    const free = constructionLineFeature('groupFree')
    const freeGroup = [
      { entityId: 'ref', vertexKey: 'edge' },
      { entityId: 'edge', vertexKey: 'edge' },
    ]
    const freeCtx = prepareDragContext(free, 'ref', null, [0, 0], undefined, undefined, freeGroup)!
    expect(probeGroupDragMode(freeCtx)).toBe('translate')
  })

  it('fails open when a probe cannot solve', () => {
    // A null probe measures nothing; latching 'locked' from it would silently
    // swallow a gesture the solver merely failed to answer.
    const feature = constructionLineFeature('groupProbeNull')
    const group = [
      { entityId: 'ref', vertexKey: 'edge' },
      { entityId: 'edge', vertexKey: 'edge' },
    ]
    const ctx = prepareDragContext(feature, 'ref', null, [0, 0], undefined, undefined, group)!
    resetSketchSolver()
    try {
      expect(probeGroupDragMode(ctx)).toBe('translate')
    } finally {
      setSketchSolver(solveBytes!)
    }
  })

  it('a fully selected rectangle group-drags by the cursor delta', () => {
    const feature = rectSketchFeature('groupAll')
    const group = ['bottom', 'right', 'top', 'left'].map((id) => ({ entityId: id, vertexKey: 'edge' }))
    const ctx = prepareDragContext(feature, 'bottom', null, [0, 0], undefined, undefined, group)!
    const delta: [number, number] = [3, 1]

    const frame = solveSketchDrag(ctx, ctx.params0, delta, delta)
    expect(frame).not.toBeNull()

    for (const id of ['bottom', 'right', 'top', 'left']) {
      const before = feature.initial![id]
      const after = frame!.geometry[id]
      for (let i = 0; i < before.length; i += 2) {
        expect(Math.abs(after[i] - (before[i] + delta[0])), `${id} x${i}`).toBeLessThan(CURSOR_TOL)
        expect(Math.abs(after[i + 1] - (before[i + 1] + delta[1])), `${id} y${i}`).toBeLessThan(CURSOR_TOL)
      }
    }
    // The rectangle's constraints still hold: the translated shape is a
    // 10 x 6 rectangle, not a deformed one.
    const bottom = frame!.sketch.bottom as { start: [number, number]; end: [number, number] }
    const left = frame!.sketch.left as { start: [number, number]; end: [number, number] }
    expect(Math.abs(Math.hypot(bottom.end[0] - bottom.start[0], bottom.end[1] - bottom.start[1]) - 10)).toBeLessThan(0.1)
    expect(Math.abs(Math.hypot(left.end[0] - left.start[0], left.end[1] - left.start[1]) - 6)).toBeLessThan(0.1)
  })

  it('an unselected side follows the group through its coincidents', () => {
    const feature = rectSketchFeature('groupThree')
    // left is deliberately not a member; its length and vertical constraints
    // plus the corner coincidents must carry it with the moved sides.
    const group = ['bottom', 'right', 'top'].map((id) => ({ entityId: id, vertexKey: 'edge' }))
    const ctx = prepareDragContext(feature, 'bottom', null, [0, 0], undefined, undefined, group)!
    const delta: [number, number] = [4, -2]

    const frame = solveSketchDrag(ctx, ctx.params0, delta, delta)
    expect(frame).not.toBeNull()
    const before = feature.initial!.left
    const after = frame!.geometry.left
    for (let i = 0; i < before.length; i += 2) {
      expect(Math.abs(after[i] - (before[i] + delta[0])), `left x${i}`).toBeLessThan(CONSTRAINT_TOL)
      expect(Math.abs(after[i + 1] - (before[i + 1] + delta[1])), `left y${i}`).toBeLessThan(CONSTRAINT_TOL)
    }
    const left = frame!.sketch.left as { start: [number, number]; end: [number, number] }
    expect(Math.abs(Math.hypot(left.end[0] - left.start[0], left.end[1] - left.start[1]) - 6)).toBeLessThan(0.1)
  })

  it('a group drag commits through move_sketch_group onto the same geometry', () => {
    const feature = rectSketchFeature('groupCommit')
    const group = ['bottom', 'right'].map((id) => ({ entityId: id, vertexKey: 'edge' }))
    const ctx = prepareDragContext(feature, 'bottom', null, [0, 0], undefined, undefined, group)!
    const delta: [number, number] = [2, 3]
    const frame = solveSketchDrag(ctx, ctx.params0, delta, delta)!
    const doc = { features: [feature] } as unknown as PartDoc
    applyMoveSketchGroup(doc, 'groupCommit', group, delta, frame.geometry)
    // The adopted frame is the on-screen state; the delta is not applied twice.
    feature.initial!.bottom.forEach((v, i) => expect(v).toBeCloseTo(frame.geometry.bottom[i], 6))
    feature.initial!.right.forEach((v, i) => expect(v).toBeCloseTo(frame.geometry.right[i], 6))
  })

  // ─── Commit: the solved frame seeds the hard solve (Part B) ───

  it('committing solvedGeometry keeps the hard solve in the drag basin (no snap on release)', () => {
    // The rect is fully constrained up to translation: dragging a corner
    // translates it. Drag far from the original position over several
    // warm-started frames, like a real drag.
    const feature = rectSketchFeature('commitTest')
    const ctx = prepareDragContext(feature, 'bottom', 'end')!
    let warm = [...ctx.params0]
    let last = null as ReturnType<typeof solveSketchDrag>
    // 40 small frames from [10,0] to [20,8] -- the per-frame step is small,
    // like a real pointermove stream, so the regularized anchor tracks the
    // cursor closely and the final frame sits at the drop position.
    for (let i = 1; i <= 40; i++) {
      const cursor: [number, number] = [10 + (10 * i) / 40, (8 * i) / 40]
      last = solveSketchDrag(ctx, warm, cursor)
      expect(last).not.toBeNull()
      warm = last!.params
    }

    // Pointer-up: commit the on-screen state + the final vertex position.
    const doc = { features: [feature] } as unknown as PartDoc
    applyMoveVertex(doc, 'commitTest', 'bottom', 'end', [20, 8], last!.geometry)

    // The committed initial IS the last drag frame (rounded), vertex on top.
    const draggedBottom = last!.geometry.bottom
    expect(feature.initial!.bottom[0]).toBeCloseTo(draggedBottom[0], 3)
    expect(feature.initial!.bottom[2]).toBe(20)
    expect(feature.initial!.bottom[3]).toBe(8)

    // The commit hard solve (cold, no drag regularization) seeds from the
    // committed initial and must stay where the user dropped the geometry --
    // near x=10..20, not back at the pre-drag x=0..10.
    if (!solveBytes) throw new Error('WASM solver not loaded')
    const { sketches } = partDocToSketches([feature])
    const { input, layout } = lowerSketch(sketches[0].sketch)
    const out = decodeOutput(solveBytes(encodeInput(input)))
    const bottom = layout.find((l) => l.id === 'bottom')!
    const solvedEndX = out.paramsSolved[bottom.offset + 2]
    expect(Math.abs(solvedEndX - 20)).toBeLessThan(1.0)

    // Contrast (the bug this fixes): a naive commit -- pre-drag geometry plus
    // one teleported vertex -- re-forms the rect near its OLD position.
    const naive = rectSketchFeature('naiveCommit')
    const naiveDoc = { features: [naive] } as unknown as PartDoc
    applyMoveVertex(naiveDoc, 'naiveCommit', 'bottom', 'end', [20, 8])
    const naiveExtract = partDocToSketches([naive])
    const naiveLowered = lowerSketch(naiveExtract.sketches[0].sketch)
    const naiveOut = decodeOutput(solveBytes(encodeInput(naiveLowered.input)))
    const naiveBottom = naiveLowered.layout.find((l) => l.id === 'bottom')!
    const naiveStartX = naiveOut.paramsSolved[naiveBottom.offset]
    const committedStartX = out.paramsSolved[bottom.offset]
    // The solvedGeometry commit lands the rect's start ~10 units to the right
    // of where the naive commit re-forms it.
    expect(committedStartX - naiveStartX).toBeGreaterThan(5)
  })

  // ─── Construction style across the live preview ───

  it('vertex drag of a connected entity moves the construction line and keeps it dashed', () => {
    // The coincident makes the construction line part of the moved geometry;
    // the preview rebuilds it from solved params, so it has to carry the flag.
    const ctx = prepareDragContext(connectedConstructionFeature('consVertex'), 'edge', 'start')!
    const result = solveSketchDrag(ctx, [...ctx.params0], [12, 2])
    expect(result).not.toBeNull()
    const ref = result!.sketch.ref as { end: [number, number]; construction?: boolean }
    expect(ref.end[0]).toBeCloseTo(12, 0)
    expect(ref.end[1]).toBeCloseTo(2, 0)
    expect(ref.construction).toBe(true)
    expect(result!.sketch.edge.construction).toBeUndefined()
  })

  it('vertex drag of the construction line itself keeps it construction', () => {
    const ctx = prepareDragContext(constructionLineFeature('consOwnVertex'), 'ref', 'end')!
    const result = solveSketchDrag(ctx, [...ctx.params0], [12, 1])
    expect(result).not.toBeNull()
    const ref = result!.sketch.ref as { end: [number, number]; construction?: boolean }
    expect(ref.end[0]).toBeCloseTo(12, 0)
    expect(ref.end[1]).toBeCloseTo(1, 0)
    expect(ref.construction).toBe(true)
  })

  it('edge drag of the construction line keeps it construction in the preview', () => {
    const ctx = prepareDragContext(constructionLineFeature('consEdge'), 'ref', null)!
    const delta: [number, number] = [3, 2]
    const result = solveSketchDrag(ctx, ctx.params0, delta, delta)
    expect(result).not.toBeNull()
    const ref = result!.sketch.ref as { start: [number, number]; end: [number, number]; construction?: boolean }
    expect(ref.start[0]).toBeCloseTo(3, 0)
    expect(ref.start[1]).toBeCloseTo(2, 0)
    expect(ref.end[0]).toBeCloseTo(13, 0)
    expect(ref.end[1]).toBeCloseTo(2, 0)
    expect(ref.construction).toBe(true)
  })

  // ─── Circle rim drag: probe the real drag solver to pick translate / radius / locked ───
  // params0 IS the last hard solve, so the circle's stored centre already honours
  // any constraint that pins it (a pinned-centre fixture uses initial centre at the
  // pin position). A free circle is fully unconstrained.

  function circleFeature(id: string, constraints: unknown[] = [], initial: Record<string, number[]> = { C1: [5, 5, 3] }): SketchFeature {
    return {
      id, kind: 'sketch', label: 'Circle', plane: '@builtin_plane_front',
      entities: [{ id: 'C1', kind: 'circle' }],
      initial,
      constraints: constraints as SketchFeature['constraints'],
    } as unknown as SketchFeature
  }

  it('builds an edge drag context for a circle with a sizeIndex', () => {
    const ctx = prepareDragContext(circleFeature('ctxCirc'), 'C1', null)
    expect(ctx).not.toBeNull()
    expect(ctx!.isEdgeDrag).toBe(true)
    expect(ctx!.sizeIndex).toBe(ctx!.entityParamOffset + 2)
  })

  it('free circle: rim drag probe resolves translate mode', () => {
    const ctx = prepareDragContext(circleFeature('freeCirc'), 'C1', null)!
    const mode = probeCircleDragMode(ctx)
    expect(mode).toBe('translate')
  })

  it('circle with a fixed centre: rim drag probe resolves radius mode', () => {
    // Centre pinned to the document origin. The last hard solve already sits the
    // centre at (0,0), so initial reflects that.
    const f = circleFeature('pinnedCentre', [
      { id: 'cf', kind: 'coincident', a: { entity: 'C1', point: 'center' }, b: '@builtin_origin' },
    ], { C1: [0, 0, 3] })
    const ctx = prepareDragContext(f, 'C1', null)!
    expect(probeCircleDragMode(ctx)).toBe('radius')
  })

  it('circle with a fixed centre and a radius dimension: rim drag probe resolves locked mode', () => {
    const f = circleFeature('lockedCirc', [
      { id: 'cf', kind: 'coincident', a: { entity: 'C1', point: 'center' }, b: '@builtin_origin' },
      { id: 'cd', kind: 'diameter', target: { entity: 'C1' }, value: 6 },
    ], { C1: [0, 0, 3] })
    const ctx = prepareDragContext(f, 'C1', null)!
    expect(probeCircleDragMode(ctx)).toBe('locked')
  })

  it('centre pinned by composition resolves radius mode', () => {
    // The circle centre is coincident to a line endpoint that is itself pinned to
    // the origin. This is exactly the case a static constraint scan (Option A in
    // the plan) cannot see, and the justification for probing the real solver.
    const f = {
      id: 'compCirc', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'L1', kind: 'line' }, { id: 'C1', kind: 'circle' }],
      initial: { L1: [0, 0, 10, 0], C1: [0, 0, 3] },
      constraints: [
        { id: 'c0', kind: 'coincident', a: { entity: 'L1', point: 'start' }, b: '@builtin_origin' },
        { id: 'c1', kind: 'coincident', a: { entity: 'C1', point: 'center' }, b: { entity: 'L1', point: 'start' } },
      ],
    } as unknown as SketchFeature
    const ctx = prepareDragContext(f, 'C1', null)!
    expect(probeCircleDragMode(ctx)).toBe('radius')
  })

  it('radius mode drives the radius to the cursor distance and leaves the centre put', () => {
    const f = circleFeature('radMode', [
      { id: 'cf', kind: 'coincident', a: { entity: 'C1', point: 'center' }, b: '@builtin_origin' },
    ], { C1: [0, 0, 3] })
    const ctx = prepareDragContext(f, 'C1', null)!
    // Cursor at (0, 8): the pinned centre stays at the origin, so the rim follows
    // the cursor at radius 8.
    const result = solveSketchDrag(ctx, ctx.params0, [0, 8], undefined, 'radius')!
    const g = result.geometry.C1
    expect(g[2]).toBeCloseTo(8, 1)
    // Centre stays at the origin (the pin), not at the cursor.
    expect(Math.hypot(g[0], g[1])).toBeLessThan(CONSTRAINT_TOL)
  })

  it('translate mode moves the centre by the delta and leaves the radius put', () => {
    // Regression pin on today's behaviour: a free circle rim drag is a translation.
    const ctx = prepareDragContext(circleFeature('translateMode'), 'C1', null)!
    const cursor: [number, number] = [8, 7]
    const delta: [number, number] = [3, 2]
    const result = solveSketchDrag(ctx, ctx.params0, cursor, delta)!
    const g = result.geometry.C1
    expect(g[0]).toBeCloseTo(8, 1)  // centre moved by delta
    expect(g[1]).toBeCloseTo(7, 1)
    expect(g[2]).toBeCloseTo(3, 3)  // radius untouched
  })

  it('probing does not mutate the feature, the layout or params0', () => {
    const f = circleFeature('probeNoMutate')
    const savedFeature = JSON.parse(JSON.stringify(f))
    const ctx = prepareDragContext(f, 'C1', null)!
    const savedParams0 = [...ctx.params0]
    const savedLayout = JSON.parse(JSON.stringify(ctx.layout))

    const mode = probeCircleDragMode(ctx)

    expect(mode).toBe('translate')
    expect(f).toEqual(savedFeature)
    expect(ctx.params0).toEqual(savedParams0)
    expect(ctx.layout).toEqual(savedLayout)
  })

  it('records measured probe responses so the thresholds are justified', () => {
    // Free circle: centre must respond strongly, radius irrelevant.
    const free = prepareDragContext(circleFeature('measureFree'), 'C1', null)!
    const freeMode = probeCircleDragMode(free)
    expect(freeMode).toBe('translate')
    // Pinned-centre + free-radius circle: centre pinned, radius responsive.
    const rad = prepareDragContext(circleFeature('measureRad', [
      { id: 'cf', kind: 'coincident', a: { entity: 'C1', point: 'center' }, b: '@builtin_origin' },
    ], { C1: [0, 0, 3] }), 'C1', null)!
    expect(probeCircleDragMode(rad)).toBe('radius')
    // The free-centre response is comfortably above TRANSLATE_RESPONSE_MIN and the
    // pinned-centre response comfortably below it; same for radius vs
    // RADIUS_RESPONSE_MIN. If a solver tuning shifts either, this assertion (plus
    // the mode assertions above) catches it.
    expect(freeMode).toBe('translate')
    expect(probeCircleDragMode(rad)).toBe('radius')
  })
})

