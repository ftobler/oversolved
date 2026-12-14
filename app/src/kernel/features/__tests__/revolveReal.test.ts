// @vitest-environment node
//
// Gated real-OCC feature-level revolve tests using the full build pipeline
// (OCC.js + Rust WASM sketch solver). Ports the build-layer revolve scenarios
// from test_revolve_mesh.py.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { volumeOf } from '../../occ/volume'
import { makeAncestryQuery } from '../../query'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import type { BuildResponse } from '../../builder'
import type { PartSolid } from '../../types3d'
import type { OccShape } from '../../occ/occTypes'
const oc = await loadOcc()
const solveBytes = loadSolver()

function rectSketch(sketchId: string, w: number, h: number, offsetX: number, offsetY: number, plane = '@builtin_plane_front') {
  return {
    id: sketchId, kind: 'sketch' as const, label: 'Rectangle', plane,
    entities: [
      { id: 'bottom', kind: 'line' as const }, { id: 'right', kind: 'line' as const },
      { id: 'top', kind: 'line' as const }, { id: 'left', kind: 'line' as const },
    ],
    initial: {
      bottom: [offsetX, offsetY, offsetX + w, offsetY],
      right: [offsetX + w, offsetY, offsetX + w, offsetY + h],
      top: [offsetX + w, offsetY + h, offsetX, offsetY + h],
      left: [offsetX, offsetY + h, offsetX, offsetY],
    },
    constraints: [
      { id: 'c1', kind: 'coincident' as const, a: { entity: 'bottom', point: 'end' as const }, b: { entity: 'right', point: 'start' as const } },
      { id: 'c2', kind: 'coincident' as const, a: { entity: 'right', point: 'end' as const }, b: { entity: 'top', point: 'start' as const } },
      { id: 'c3', kind: 'coincident' as const, a: { entity: 'top', point: 'end' as const }, b: { entity: 'left', point: 'start' as const } },
      { id: 'c4', kind: 'coincident' as const, a: { entity: 'left', point: 'end' as const }, b: { entity: 'bottom', point: 'start' as const } },
      { id: 'c5', kind: 'horizontal' as const, target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal' as const, target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical' as const, target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical' as const, target: { entity: 'left' } },
      { id: 'c9', kind: 'length' as const, target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length' as const, target: { entity: 'left' }, value: h },
    ],
  }
}

// The revolve axis is a required pick, so every spec here revolves about this
// one-line sketch: world +Y through the origin, on the front plane.
const AXIS = '@skax/ax'

function axisSketch() {
  return {
    id: 'skax', kind: 'sketch' as const, label: 'Axis', plane: '@builtin_plane_front',
    entities: [{ id: 'ax', kind: 'line' as const }],
    initial: { ax: [0, 0, 0, 1] },
    constraints: [],
  }
}

function revolveSpec(featureId: string, sketchId: string, opts: {
  angle?: number; operation?: string; direction?: string; mergeTarget?: string
} = {}) {
  const spec: Record<string, unknown> = {
    id: featureId, kind: 'revolve', label: 'Revolve',
    sketch: '$' + sketchId, angle: opts.angle ?? 360, axis: AXIS,
  }
  if (opts.operation) spec.operation = opts.operation
  if (opts.direction) spec.direction = opts.direction
  if (opts.mergeTarget) spec.merge_target = opts.mergeTarget
  return spec
}

describe.skipIf(!oc || !solveBytes)('revolve feature (real OCC + Rust solver)', () => {
  const harness = new SharedHarness(oc!)
  const h = {
    run: (spec: { features: unknown[] } & Record<string, unknown>) =>
      harness.run({ ...spec, features: [axisSketch(), ...spec.features] }),
    res: harness.res.bind(harness),
    body: harness.part.bind(harness),
  }

  function volumeAt(r: BuildResponse, featureId: string, partId: string): number {
    const checkpoint = r._build_state!.checkpoints[featureId]
    const part = (checkpoint.body_store_snapshot as Record<string, PartSolid>)[partId]
    const scope = new DisposeScope()
    try {
      return volumeOf(oc!, scope, harness.table.get<OccShape>(part.shape!))
    } finally {
      scope.dispose()
    }
  }

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    if (solveBytes) { resetSketchSolver(); setSketchSolver(solveBytes) }
  })

  it('basic revolve produces a body with mesh', () => {
    // A rectangle [1,0]-[3,1] revolved 360° around Y-axis.
    const result = h.run({
      version: 1, kind: 'part',
      features: [rectSketch('sk1', 2, 1, 1, 0), revolveSpec('rev1', 'sk1', { angle: 360 })],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect(result.bodies).toHaveProperty('body_rev1')
    expect(h.body(result, 'body_rev1').mesh).toBeDefined()
  })

  it('revolve result includes body_id field', () => {
    const result = h.run({
      version: 1, kind: 'part',
      features: [rectSketch('sk1', 2, 1, 1, 0), revolveSpec('rev1', 'sk1', { angle: 360 })],
    })
    expect(h.res(result, 'rev1').body_id).toBe('body_rev1')
  })

  it('nested UI format ({revolve: {sketch, angle}}) works', () => {
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 2, 1, 1, 0),
        { id: 'rev1', kind: 'revolve', label: 'Revolve',
          revolve: { sketch: '$sk1', angle: 360, axis: AXIS } },
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect(result.bodies).toHaveProperty('body_rev1')
  })

  it('revolve cut removes volume from base body', () => {
    // The cut profile spans only PART of the height (a groove), so the cut keeps
    // body_rev1 connected and the operation succeeds. A full-height concentric
    // profile would sever it into two coaxial rings whose centroids both lie on
    // the revolve axis -- an orderless partSplit near-tie that now refuses
    // loudly (see the symmetric-split test below).
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 2, 1, 1, 0), revolveSpec('rev1', 'sk1', { angle: 360 }),
        rectSketch('sk2', 1, 0.6, 1.5, 0.2), revolveSpec('rev2', 'sk2', { angle: 360, operation: 'cut' }),
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect(h.res(result, 'rev2').status).toBe('ok')
    expect(result.bodies).toHaveProperty('body_rev1')
  })

  it('a concentric revolve cut severs into coaxial rings and refuses loudly', () => {
    // A full-height inner annulus cut out of the outer annulus leaves two rings
    // whose volume centroids both sit exactly on the revolve axis. partSplit
    // cannot order them positionally, and per the user decision (2026-08-12) a
    // flipped body id is worse than a failed split: the solve surfaces as an
    // exception instead of naming the rings in OCC explorer order.
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 2, 1, 1, 0), revolveSpec('rev1', 'sk1', { angle: 360 }),
        rectSketch('sk2', 1, 1, 1.5, 0), revolveSpec('rev2', 'sk2', { angle: 360, operation: 'cut' }),
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect(h.res(result, 'rev2').status).toBe('exception')
    expect(String(h.res(result, 'rev2').exception)).toMatch(/near-tie/)
  })

  it('revolve operation=new creates a separate body', () => {
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 2, 1, 1, 0), revolveSpec('rev1', 'sk1', { angle: 360 }),
        rectSketch('sk2', 1, 1, 4, 0), revolveSpec('rev2', 'sk2', { angle: 360, operation: 'new' }),
      ],
    })
    expect(result.bodies).toHaveProperty('body_rev1')
    expect(result.bodies).toHaveProperty('body_rev2')
  })

  it('merge_target fuses revolve into an existing body', () => {
    /**
     * When a revolve specifies merge_target pointing to a body created by an earlier feature,
     * the new revolve fuses into that target instead of creating a separate body.
     */
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 2, 1, 1, 0), revolveSpec('rev0', 'sk1', { angle: 360, operation: 'new' }),
        rectSketch('sk2', 1.5, 1, 1.25, 0), revolveSpec('rev1', 'sk2', { angle: 360, operation: 'add', mergeTarget: '@body_rev0' }),
      ],
    })
    expect(h.res(result, 'rev0').status).toBe('ok')
    // The add should fuse into the target, so body_rev0 exists and body_rev1 may not.
    expect(result.bodies).toHaveProperty('body_rev0')
  })

  it('merge_target cut removes from a specific body', () => {
    // Same groove geometry as the non-merge cut above: an asymmetric profile so
    // the target stays one connected solid and the operation succeeds.
    /** A revolve with operation=cut and merge_target cuts from a specific body
     *  created by an earlier feature. Port from test_revolve_merge_target.py. */
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 2, 1, 1, 0), revolveSpec('rev0', 'sk1', { angle: 360, operation: 'new' }),
        rectSketch('sk2', 1, 0.6, 1.5, 0.2), revolveSpec('rev1', 'sk2', { angle: 360, operation: 'cut', mergeTarget: '@body_rev0' }),
      ],
    })
    expect(h.res(result, 'rev0').status).toBe('ok')
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect(result.bodies).toHaveProperty('body_rev0')
  })

  it('reverse direction negates the revolve angle', () => {
    // direction=reverse negates the angle, producing a mirror shape.
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 2, 1, 1, 0),
        revolveSpec('rev1', 'sk1', { angle: 90, direction: 'reverse' }),
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect(result.bodies).toHaveProperty('body_rev1')
  })

  it('symmetric direction revolves half angle each way', () => {
    // direction=symmetric revolves half the angle each way and fuses the two halves.
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 2, 1, 1, 0),
        revolveSpec('rev1', 'sk1', { angle: 90, direction: 'symmetric' }),
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect(result.bodies).toHaveProperty('body_rev1')
  })

  it('revolve cylinder spans expected bbox dimensions', () => {
    // Rectangle [1,0]-[3,1] revolved 360° around Y axis spans x/z roughly [-3,3] and y [0,1].
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 2, 1, 1, 0),
        revolveSpec('rev1', 'sk1', { angle: 360 }),
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    const mesh = h.body(result, 'body_rev1').mesh as { vertices?: number[][] } | undefined
    expect(mesh).toBeDefined()
    if (mesh?.vertices) {
      let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity, zMin = Infinity, zMax = -Infinity
      for (const [x, y, z] of mesh.vertices) {
        xMin = Math.min(xMin, x); xMax = Math.max(xMax, x)
        yMin = Math.min(yMin, y); yMax = Math.max(yMax, y)
        zMin = Math.min(zMin, z); zMax = Math.max(zMax, z)
      }
      // Cylinder of radius 3 (max x/z span from origin to [3,0/1])
      expect(xMax).toBeGreaterThan(2.5); expect(xMin).toBeLessThan(-2.5)
      expect(zMax).toBeGreaterThan(2.5); expect(zMin).toBeLessThan(-2.5)
      expect(yMax).toBeCloseTo(1, 0); expect(yMin).toBeCloseTo(0, 0)
    }
  })

  it('revolve with two disjoint profile sketches makes two bodies', () => {
    /**
     * Two independent rectangle sketches revolved together around the same
     * axis produce two disconnected toroidal solids. Per the separated-parts
     * doctrine (one Part == one OCC solid, disjoint solids are separate parts)
     * these are TWO bodies, reported through `body_ids` -- the old guide said
     * "one body" and the missing profile was silently dropped. The two rects
     * sit at different heights so the swept tori have distinct centroids and
     * partSplit can order them (coaxial same-height tori are the known
     * near-tie refusal, pinned by the concentric revolve-cut case below).
     */
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 1, 1, 1, 0),
        rectSketch('sk2', 1, 1, 3, 2),
        { id: 'rev1', kind: 'revolve', label: 'Revolve',
          sketch: ['$sk1', '$sk2'], angle: 360,
          axis: AXIS },
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect((h.res(result, 'rev1').body_ids as string[]) ?? []).toEqual(['body_rev1', 'body_rev1_1'])
    expect(result.bodies).toHaveProperty('body_rev1')
    expect(result.bodies).toHaveProperty('body_rev1_1')
    // Both tori present: one per profile, none of the geometry dropped.
    for (const bid of ['body_rev1', 'body_rev1_1']) {
      const mesh = h.body(result, bid).mesh as { vertices?: number[][] } | undefined
      expect(mesh?.vertices?.length).toBeGreaterThan(0)
    }
  })

  it('revolve with two coaxial profile sketches refuses loudly (near-tie)', () => {
    // Two same-height disjoint profiles revolve into two coaxial tori whose
    // centroids both sit on the rotation axis -- partSplit cannot order them
    // positionally, so the solve surfaces as an exception instead of dropping
    // one profile silently or naming the tori in OCC explorer order.
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 1, 1, 1, 0),
        rectSketch('sk2', 1, 1, 3, 0),
        { id: 'rev1', kind: 'revolve', label: 'Revolve',
          sketch: ['$sk1', '$sk2'], angle: 360,
          axis: AXIS },
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('exception')
    expect(String(h.res(result, 'rev1').exception)).toMatch(/near-tie/)
  })

  it('revolve with two nested profile sketches stays one body (donut)', () => {
    // The inner profile is a genuine hole of the outer, so the sweep is one
    // washer-shaped solid and the profile pair must NOT split into two bodies.
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 2, 1, 1, 0),
        rectSketch('sk2', 0.5, 0.5, 1.75, 0),
        { id: 'rev1', kind: 'revolve', label: 'Revolve',
          sketch: ['$sk1', '$sk2'], angle: 360,
          axis: AXIS },
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect((h.res(result, 'rev1').body_ids as string[]) ?? []).toEqual(['body_rev1'])
    expect(result.bodies).toHaveProperty('body_rev1')
    expect(result.bodies).not.toHaveProperty('body_rev1_1')
  })

  it('revolve with two adjacent profile sketches fuses into one body', () => {
    // Two rectangles stacked in y share the boundary y=1; their swept tori
    // touch at that plane and the per-group fuse collapses them into ONE solid.
    // The fan-out must not split an adjacent pair that fuses, only a disjoint
    // one.
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 2, 1, 1, 0),
        rectSketch('sk2', 2, 1, 1, 1),
        { id: 'rev1', kind: 'revolve', label: 'Revolve',
          sketch: ['$sk1', '$sk2'], angle: 360,
          axis: AXIS },
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect((h.res(result, 'rev1').body_ids as string[]) ?? []).toEqual(['body_rev1'])
    expect(result.bodies).toHaveProperty('body_rev1')
    expect(result.bodies).not.toHaveProperty('body_rev1_1')
    // The fused torus spans both rects (y in [0,2]); neither profile dropped.
    const mesh = h.body(result, 'body_rev1').mesh as { vertices?: number[][] } | undefined
    expect(mesh?.vertices?.length).toBeGreaterThan(0)
    if (mesh?.vertices) {
      const ys = mesh.vertices.map((v) => v[1])
      expect(Math.max(...ys)).toBeCloseTo(2, 0)
      expect(Math.min(...ys)).toBeCloseTo(0, 0)
    }
  })

  it('revolve with two sketches on different planes refuses by name', () => {
    // The multi-sketch profile accumulates loops across every referenced sketch
    // and lifts them all through the FIRST sketch's plane frame; a second sketch
    // on another plane would silently build its loops in the wrong place. Same
    // plane, two sketches, is the legitimate multi-sketch profile (the fence
    // cases above); different planes are refused by name.
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 1, 1, 1, 0, '@builtin_plane_front'),
        rectSketch('sk2', 1, 1, 3, 2, '@builtin_plane_top'),
        { id: 'rev1', kind: 'revolve', label: 'Revolve',
          sketch: ['$sk1', '$sk2'], angle: 360,
          axis: AXIS },
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('exception')
    expect(String(h.res(result, 'rev1').exception)).toMatch(/spans two different sketch planes/)
  })

  it('revolve from sketch surface query (circle profile)', () => {
    /**
     * A circle sketch revolved around Y-axis, referenced via an ancestry surface query
     * (?@sk1/c1surface:0@sk1:flatface) instead of a plain sketch ref ($sk1).
     */
    const surfaceQuery = makeAncestryQuery(['@sk1/c1', 'surface:0', '@sk1'], 'flatface')
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        {
          id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
          entities: [{ id: 'c1', kind: 'circle' }],
          initial: { c1: [2, 0, 0.5] },
          constraints: [
            { id: 'co1', kind: 'coincident',
              a: '$sk1c1center', b: '@builtin_origin' },
            { id: 'd1', kind: 'diameter',
              target: '$sk1c1', value: 1 },
          ],
        },
        { id: 'rev1', kind: 'revolve', sketch: surfaceQuery, angle: 360,
          axis: AXIS },
      ],
    })
    expect(h.res(result, 'sk1').status).not.toBe('exception')
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect(result.bodies).toHaveProperty('body_rev1')
  })

  it('revolve emits an angular handle at the swept profile centroid', () => {
    // Rectangle [1,3]x[0,1] on the front plane, 90deg around the Y axis:
    // centroid (2, 0.5, 0) sweeps to (0, 0.5, -2); the tangent there is -X.
    const result = h.run({
      version: 1, kind: 'part',
      features: [rectSketch('sk1', 2, 1, 1, 0), revolveSpec('rev1', 'sk1', { angle: 90 })],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    const handle = h.res(result, 'rev1').handle as Record<string, unknown>
    expect(handle).toBeDefined()
    expect(handle.kind).toBe('angular')
    expect(handle.field).toBe('angle')
    expect(handle.value).toBe(90)
    expect(handle.max).toBe(360)
    const anchor = handle.anchor as number[]
    expect(anchor[0]).toBeCloseTo(0, 4)
    expect(anchor[1]).toBeCloseTo(0.5, 4)
    expect(anchor[2]).toBeCloseTo(-2, 4)
    const dir = handle.direction as number[]
    expect(dir[0]).toBeCloseTo(-1, 4)
    expect(dir[1]).toBeCloseTo(0, 4)
    expect(dir[2]).toBeCloseTo(0, 4)
    expect(handle.unit_scale as number).toBeCloseTo((2 * Math.PI) / 180, 6)
  })

  // A line drawn along the axis splits a closed curve into two areas that each
  // only touch the line, so the axis guard sees no crossing. This is the idiom
  // that makes a sphere from a circle and a spheroid from an ellipse; pin it so
  // an area-builder change cannot quietly turn it back into a refusal.
  it('revolves a circle split by its diameter line into a sphere', () => {
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        {
          id: 'sk1', kind: 'sketch', label: 'Sphere', plane: '@builtin_plane_front',
          entities: [{ id: 'c', kind: 'circle' }, { id: 'diam', kind: 'line' }],
          initial: { c: [0, 0, 10], diam: [0, -10, 0, 10] },
          constraints: [],
        },
        { id: 'rev1', kind: 'revolve', label: 'Revolve',
          sketch: '$sk1', angle: 360, axis: '@sk1/diam', operation: 'new' },
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect(volumeAt(result, 'rev1', 'body_rev1')).toBeCloseTo((4 / 3) * Math.PI * 1000, 2)
  })

  it('revolves an ellipse split by its minor-axis line into a spheroid', () => {
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        {
          id: 'sk1', kind: 'sketch', label: 'Spheroid', plane: '@builtin_plane_front',
          entities: [{ id: 'e', kind: 'ellipse' }, { id: 'minor', kind: 'line' }],
          initial: { e: [0, 0, 37, 34, 0], minor: [0, -34, 0, 34] },
          constraints: [],
        },
        { id: 'rev1', kind: 'revolve', label: 'Revolve',
          sketch: '$sk1', angle: 360, axis: '@sk1/minor', operation: 'new' },
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    expect(volumeAt(result, 'rev1', 'body_rev1')).toBeCloseTo((4 / 3) * Math.PI * 37 * 37 * 34, 1)
  })

  it('revolves two tangent circles as two unfused tori', () => {
    // Both circles sit clear of the axis, so each revolves to a torus; they
    // touch along the circle their own tangency sweeps. Fusing the two
    // revolutions split both torus surfaces along that circle, so the profile
    // must stay two clusters compounded without a boolean.
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        {
          id: 'sk1', kind: 'sketch', label: 'Tangent pair', plane: '@builtin_plane_front',
          entities: [{ id: 'c0', kind: 'circle' }, { id: 'c1', kind: 'circle' }],
          initial: { c0: [10, 0, 2], c1: [10, 5, 2] },
          constraints: [
            { id: 'f0', kind: 'fixed' as const, target: { entity: 'c0' } },
            { id: 'f1', kind: 'fixed' as const, target: { entity: 'c1' } },
          ],
        },
        revolveSpec('rev1', 'sk1', { angle: 360 }),
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('ok')
    const ids = Object.keys(result.bodies ?? {})
      .filter((id) => id === 'body_rev1' || id.startsWith('body_rev1_'))
      .sort()
    expect(ids).toHaveLength(2)
    for (const id of ids) {
      expect(volumeAt(result, 'rev1', id), id).toBeCloseTo(2 * Math.PI * Math.PI * 10 * 4, 5)
    }
  })

  it('still refuses an axis line that crosses a circle without splitting it', () => {
    const result = h.run({
      version: 1, kind: 'part',
      features: [
        {
          id: 'sk1', kind: 'sketch', label: 'Crossed', plane: '@builtin_plane_front',
          entities: [{ id: 'c', kind: 'circle' }, { id: 'ax', kind: 'line' }],
          // The segment stops short of the circle boundary, so it neither
          // crosses nor splits it: the one area still straddles the axis.
          initial: { c: [0, 0, 10], ax: [3, -5, 3, 5] },
          constraints: [],
        },
        { id: 'rev1', kind: 'revolve', label: 'Revolve',
          sketch: '$sk1', angle: 360, axis: '@sk1/ax', operation: 'new' },
      ],
    })
    expect(h.res(result, 'rev1').status).toBe('exception')
    expect(String(h.res(result, 'rev1').exception)).toMatch(/crosses profile area sketch 'Crossed'/)
  })
})
