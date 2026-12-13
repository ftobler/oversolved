// @vitest-environment node
//
// A curved B-rep face as a transform's rotation_axis, through the real kernel.
// The user's case: Angle 10 with the axis picked as a cylindrical face failed
// with the bare "edge reference has no line coordinates" because the transform
// read only a straight edge's endpoints. The shared axis resolver now reads the
// face's own axis, so this reduces the report to a box with a boss and pins the
// composed rotation: the copy lands where the source's centre goes when rotated
// 90 degrees about the boss's axis.
//
// Skips when OCC.js or the sketch solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { shapeBndBox } from '../../occ/primitives'
import { volumeOf } from '../../occ/booleans'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { BuildResponse } from '../../builder'
import type { PartSolid } from '../../types3d'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

/** A fully constrained w x h rectangle from a corner, on a given sketch plane. */
function rectSketch(
  id: string, x0: number, y0: number, w: number, h: number,
  plane = '@builtin_plane_front',
): Dict {
  const points: [number, number][] = [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]]
  const entities = points.map((_, i) => ({ id: `l${i}`, kind: 'line' }))
  const initial: Record<string, number[]> = {}
  const constraints: Dict[] = []
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]
    initial[`l${i}`] = [a[0], a[1], b[0], b[1]]
    constraints.push({
      id: `c${i}`, kind: 'coincident',
      a: { entity: `l${i}`, point: 'end' },
      b: { entity: `l${(i + 1) % points.length}`, point: 'start' },
    })
    constraints.push({ id: `h${i}`, kind: a[1] === b[1] ? 'horizontal' : 'vertical', target: { entity: `l${i}` } })
  })
  constraints.push({ id: 'w', kind: 'length', target: { entity: 'l0' }, value: w })
  constraints.push({ id: 'h', kind: 'length', target: { entity: 'l1' }, value: h })
  return { id, kind: 'sketch', plane, entities, initial, constraints }
}

/** A circle profile; its own underconstraint is not this suite's subject. */
function circleSketch(id: string, cx: number, cy: number, r: number, plane: string): Dict {
  return {
    id, kind: 'sketch', plane,
    entities: [{ id: 'c1', kind: 'circle' }],
    initial: { c1: [cx, cy, r] },
    constraints: [{ id: 'd1', kind: 'diameter', target: { entity: 'c1' }, value: 2 * r }],
  }
}

const extrude = (id: string, sketch: string, distance: number, operation = 'new'): Dict =>
  ({ id, kind: 'extrude', extrude: { sketch, distance, direction: 'normal', operation } })
const planeAt = (id: string, offset: number): Dict =>
  ({ id, kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_front', offset } })

describe.skipIf(!oc || !solveBytes)('transform rotation_axis from a cylinder face (real OCC)', () => {
  const h = new SharedHarness(oc!)
  const occ = oc as OccModule

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  function faceQuery(r: BuildResponse, type: string): string {
    const mesh = h.part(r, 'body_ex1').mesh as { face_data?: Array<{ surface_type?: string }>, face_queries?: string[] } | undefined
    const index = (mesh?.face_data ?? []).findIndex((fd) => fd.surface_type === type)
    if (index < 0) throw new Error(`no ${type} face on the body`)
    return mesh?.face_queries?.[index] ?? ''
  }

  function store(r: BuildResponse): Record<string, PartSolid> {
    return r._build_state!.checkpoints.tr1.body_store_snapshot as Record<string, PartSolid>
  }

  function boxOf(scene: DisposeScope, part: PartSolid): number[] {
    const box = shapeBndBox(occ, scene, h.table.get<OccShape>(part.shape!))
    return [...box.min, ...box.max]
  }

  function expectBoxClose(actual: number[], expected: number[]): void {
    for (let i = 0; i < expected.length; i++) expect(actual[i], `bbox[${i}]`).toBeCloseTo(expected[i], 4)
  }

  function volumeOfPart(scene: DisposeScope, part: PartSolid): number {
    return volumeOf(occ, scene, h.table.get<OccShape>(part.shape!))
  }

  it('rotates a new copy 90 degrees about the picked boss face axis', () => {
    // Plate 40 x 20 x 5 from x 0..40, y -10..10, with a 4 mm boss at (30, 0)
    // standing 10 mm above it, so its cylindrical face's own axis is the
    // vertical line x = 30, y = 0: off the body's centre in both axes.
    const features = [
      rectSketch('sk1', 0, -10, 40, 20),
      extrude('ex1', '@sk1', 5),
      planeAt('pl1', 5),
      circleSketch('sk2', 30, 0, 4, '@pl1'),
      extrude('ex2', '@sk2', 10, 'add'),
    ]
    const probe = h.run({ version: 9, kind: 'part', features })
    const query = faceQuery(probe, 'cylinderface')
    expect(query).toContain(':cylinderface')

    const r = h.run({
      version: 9,
      kind: 'part',
      features: [
        ...features,
        {
          id: 'tr1', kind: 'transform',
          transform: { bodies: ['@body_ex1'], operation: 'new', rotation_angle: 90, rotation_axis: query },
        },
      ],
    })
    const result = h.res(r, 'tr1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(result.body_ids).toEqual(['body_tr1'])

    const scene = new DisposeScope()
    try {
      const parts = store(r)
      const source = parts.body_ex1
      const copy = parts.body_tr1
      expect(source).toBeDefined()
      expect(copy).toBeDefined()
      // The source stands where it was: the plate spans x 0..40, y -10..10.
      expectBoxClose(boxOf(scene, source), [0, -10, 0, 40, 10, 15])
      // A "new" transform cannot change the source's material: plate plus the
      // 10 mm of boss above it.
      expect(volumeOfPart(scene, source)).toBeCloseTo(40 * 20 * 5 + Math.PI * 4 * 4 * 10, 4)
      // A 90 degree turn about the line x = 30, y = 0 carries the body's centre
      // from (20, 0) to (30, 10) or (30, -10), depending on the axis sense. The
      // transform uses the face's raw OCC axis sense (no axisSense pass, like the
      // circular pattern), and this boss face's is -Z, so a positive angle turns
      // one way and a negative angle the other. Pinned so a change is deliberate.
      expectBoxClose(boxOf(scene, copy), [20, -10, 0, 40, 30, 15])
      // A rotation moves no material.
      expect(volumeOfPart(scene, copy)).toBeCloseTo(volumeOfPart(scene, source), 4)
    } finally {
      scene.dispose()
    }
  }, 240_000)

  it('rotates a body at (10, 0) to (0, 10) about the Front plane', () => {
    // Front is world Z through the origin, so a 90 degree turn sends the box
    // centred at (10, 0) to one centred at (0, 10). A measured move, not just a
    // composed transform: the body's bound is the copy's own.
    const features = [
      rectSketch('sk1', 5, -5, 10, 10),
      extrude('ex1', '@sk1', 5),
    ]
    const r = h.run({
      version: 9,
      kind: 'part',
      features: [
        ...features,
        {
          id: 'tr1', kind: 'transform',
          transform: {
            bodies: ['@body_ex1'], operation: 'new', rotation_angle: 90,
            rotation_axis: '@builtin_plane_front',
          },
        },
      ],
    })
    expect(h.res(r, 'tr1').status, String(h.res(r, 'tr1').exception)).toBe('ok')

    const scene = new DisposeScope()
    try {
      const parts = store(r)
      expectBoxClose(boxOf(scene, parts.body_ex1), [5, -5, 0, 15, 5, 5])
      expectBoxClose(boxOf(scene, parts.body_tr1), [-5, 5, 0, 5, 15, 5])
      expect(volumeOfPart(scene, parts.body_tr1)).toBeCloseTo(10 * 10 * 5, 4)
    } finally {
      scene.dispose()
    }
  }, 240_000)

  it('rotates about a datum plane at its own origin, not the world origin', () => {
    // The plane is the Front frame moved to (10, 0, 0), so its axis is the Z line
    // through x = 10, y = 0. A box centred at (20, 0) goes to (10, 10); about the
    // world Z axis it would go to (0, 20), the bound below distinguishes them.
    const features = [
      rectSketch('sk1', 15, -5, 10, 10),
      extrude('ex1', '@sk1', 5),
      { id: 'pl1', kind: 'plane', definition: { mode: 'origin_rotation', origin: [10, 0, 0] } },
    ]
    const r = h.run({
      version: 9,
      kind: 'part',
      features: [
        ...features,
        {
          id: 'tr1', kind: 'transform',
          transform: { bodies: ['@body_ex1'], operation: 'new', rotation_angle: 90, rotation_axis: '@pl1' },
        },
      ],
    })
    expect(h.res(r, 'tr1').status, String(h.res(r, 'tr1').exception)).toBe('ok')

    const scene = new DisposeScope()
    try {
      const parts = store(r)
      expectBoxClose(boxOf(scene, parts.body_ex1), [15, -5, 0, 25, 5, 5])
      expectBoxClose(boxOf(scene, parts.body_tr1), [5, 5, 0, 15, 15, 5])
      expect(volumeOfPart(scene, parts.body_tr1)).toBeCloseTo(10 * 10 * 5, 4)
    } finally {
      scene.dispose()
    }
  }, 240_000)

  it('takes the axis of a partially wrapped cylinder face, not its centroid', () => {
    // A full r=20 cylinder cut along its axis leaves a half-cylinder wall whose
    // area centroid sits 2r/pi = 12.73 mm off the axis. A 180 degree turn about
    // that face sends the body to the other half of the cylinder: the bound is
    // the source's reflected through the axis, x -20..20 staying put and y
    // -20..0 becoming 0..20. A centroid-origin axis would instead land the copy
    // at y -25.46..-5.46, 5.46 mm away, which is what this pins.
    const features = [
      circleSketch('sk1', 0, 0, 20, '@builtin_plane_front'),
      extrude('ex1', '@sk1', 30),
      planeAt('pl1', -5),
      rectSketch('sk2', -25, 0, 50, 40, '@pl1'),
      extrude('ex2', '@sk2', 40, 'cut'),
    ]
    const probe = h.run({ version: 9, kind: 'part', features })
    const query = faceQuery(probe, 'cylinderface')
    expect(query).toContain(':cylinderface')

    const r = h.run({
      version: 9,
      kind: 'part',
      features: [
        ...features,
        {
          id: 'tr1', kind: 'transform',
          transform: { bodies: ['@body_ex1'], operation: 'new', rotation_angle: 180, rotation_axis: query },
        },
      ],
    })
    const result = h.res(r, 'tr1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(result.body_ids).toEqual(['body_tr1'])

    const scene = new DisposeScope()
    try {
      const parts = store(r)
      const source = parts.body_ex1
      const copy = parts.body_tr1
      expect(source).toBeDefined()
      expect(copy).toBeDefined()
      // The cut keeps the y <= 0 half of the cylinder.
      expectBoxClose(boxOf(scene, source), [-20, -20, 0, 20, 0, 30])
      expectBoxClose(boxOf(scene, copy), [-20, 0, 0, 20, 20, 30])
      const halfVolume = Math.PI * 20 * 20 * 30 / 2
      expect(volumeOfPart(scene, source)).toBeCloseTo(halfVolume, 4)
      expect(volumeOfPart(scene, copy)).toBeCloseTo(volumeOfPart(scene, source), 4)
    } finally {
      scene.dispose()
    }
  }, 240_000)
})
