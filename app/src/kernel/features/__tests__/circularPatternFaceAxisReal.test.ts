// @vitest-environment node
//
// A circular pattern whose axis is a partially wrapped cylinder face, through
// the real kernel. The report was a gear tooth copied about the rim face's own
// centroid: the copies rode a ring offset from the disc, because the resolver
// read `origin` (the area centroid) instead of the face's analytic axis. The
// fixture is the half-cylinder wall `transformAxisFaceReal.test.ts` already
// pins for the transform: the same shape, now as a pattern axis.
//
// The control pick is the wall's circular edge, whose centre and axis were
// always the true ones, so the two picks must place identical bodies.
//
// Skips when OCC.js or the sketch solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { shapeBndBox, solidCentroid } from '../../occ/primitives'
import { volumeOf } from '../../occ/volume'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { BuildResponse } from '../../builder'
import type { PartSolid } from '../../types3d'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

const RADIUS = 5
const HEIGHT = 3

/** A fully constrained w x h rectangle from a corner on the Front plane. */
function rectSketch(id: string, x0: number, y0: number, w: number, h: number): Dict {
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
  return { id, kind: 'sketch', plane: '@builtin_plane_front', entities, initial, constraints }
}

function circleSketch(id: string, cx: number, cy: number, r: number): Dict {
  return {
    id, kind: 'sketch', plane: '@builtin_plane_front',
    entities: [{ id: 'c1', kind: 'circle' }],
    initial: { c1: [cx, cy, r] },
    constraints: [{ id: 'd1', kind: 'diameter', target: { entity: 'c1' }, value: 2 * r }],
  }
}

const extrude = (id: string, sketch: string, distance: number, operation = 'new'): Dict =>
  ({ id, kind: 'extrude', extrude: { sketch, distance, direction: 'normal', operation } })

/** A disc r5 h3 with the y > 0 half cut away: the wall is a partial cylinder
 *  whose area centroid sits 2r/pi = 3.183 off the axis. */
const halfDisc = (): Dict[] => [
  circleSketch('sk1', 0, 0, RADIUS),
  extrude('ex1', '@sk1', HEIGHT),
  rectSketch('sk2', -RADIUS - 1, 0, 2 * (RADIUS + 1), RADIUS + 1),
  extrude('cut1', '@sk2', HEIGHT + 4, 'cut'),
]

const HALF_VOLUME = Math.PI * RADIUS * RADIUS * HEIGHT / 2
/** A semicircular arc's centroid: the wall face's area centroid, off its axis. */
const WALL_CENTROID_OFF_AXIS = (2 * RADIUS) / Math.PI
/** A half disc's area centroid: the solid's volume centroid, off the axis. */
const HALF_DISC_CENTROID_OFF_AXIS = (4 * RADIUS) / (3 * Math.PI)

describe.skipIf(!oc || !solveBytes)('circular pattern axis from a partial cylinder face (real OCC)', () => {
  const h = new SharedHarness(oc!)
  const occ = oc as OccModule

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  function probe(): { cylinder: string, arc: string, faceIndex: number, centroid: number[] } {
    const r = h.run({ version: 9, kind: 'part', features: halfDisc() })
    const mesh = h.part(r, 'body_ex1').mesh as {
      face_data?: Array<{ surface_type?: string, centroid?: number[] }>,
      face_queries?: string[],
    } | undefined
    const index = (mesh?.face_data ?? []).findIndex((fd) => fd.surface_type === 'cylinderface')
    if (index < 0) throw new Error('the half disc has no cylinder face')
    const cylinder = mesh?.face_queries?.[index] ?? ''
    if (!cylinder.includes(':cylinderface')) throw new Error(`not a cylinder face query: ${cylinder}`)

    const part = h.part(r, 'body_ex1') as {
      edges?: Array<{ kind?: string }>, edge_queries?: string[],
    }
    const arcIndex = (part.edges ?? []).findIndex((edge) => edge.kind === 'arc')
    if (arcIndex < 0) throw new Error('the half disc has no circular edge')
    return {
      cylinder,
      arc: part.edge_queries?.[arcIndex] ?? '',
      faceIndex: index,
      centroid: (mesh?.face_data?.[index]?.centroid ?? [0, 0, 0]),
    }
  }

  function patternDoc(axis: string): Record<string, unknown> {
    return {
      version: 9,
      kind: 'part',
      features: [
        ...halfDisc(),
        {
          id: 'cp1', kind: 'circular_pattern',
          circular_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'new',
            count: 8, angle: 360, equal_spacing: true, axis,
          },
        },
      ],
    }
  }

  function partsOf(r: BuildResponse): PartSolid[] {
    const store = r._build_state!.checkpoints.cp1.body_store_snapshot as Record<string, PartSolid>
    return Object.values(store)
  }

  function overallBox(r: BuildResponse): number[] {
    const scene = new DisposeScope()
    try {
      const boxes = partsOf(r).map((part) => shapeBndBox(occ, scene, h.table.get<OccShape>(part.shape!)))
      return [
        Math.min(...boxes.map((box) => box.min[0])),
        Math.min(...boxes.map((box) => box.min[1])),
        Math.min(...boxes.map((box) => box.min[2])),
        Math.max(...boxes.map((box) => box.max[0])),
        Math.max(...boxes.map((box) => box.max[1])),
        Math.max(...boxes.map((box) => box.max[2])),
      ]
    } finally {
      scene.dispose()
    }
  }

  function centroidDistances(r: BuildResponse): number[] {
    const scene = new DisposeScope()
    try {
      return partsOf(r).map((part) => {
        const c = solidCentroid(occ, scene, h.table.get<OccShape>(part.shape!))
        return Math.hypot(c[0], c[1])
      })
    } finally {
      scene.dispose()
    }
  }

  function totalVolume(r: BuildResponse): number {
    const scene = new DisposeScope()
    try {
      return partsOf(r)
        .map((part) => volumeOf(occ, scene, h.table.get<OccShape>(part.shape!)))
        .reduce((a, b) => a + b, 0)
    } finally {
      scene.dispose()
    }
  }

  it('registers the partial wall frame on the true axis and no centroid origin', () => {
    // The precondition the report missed: the wall's area centroid is off the
    // axis, so only the analytic frame can place a rotation correctly.
    const { cylinder, faceIndex, centroid } = probe()
    expect(Math.hypot(centroid[0], centroid[1])).toBeGreaterThan(0.05)
    expect(centroid[1]).toBeCloseTo(-WALL_CENTROID_OFF_AXIS, 6)

    const r = h.run({ version: 9, kind: 'part', features: halfDisc() })
    const snapshot = r._build_state!.checkpoints.cut1.repo_snapshot as {
      elements: Record<string, Dict>,
    }
    const payload = Object.values(snapshot.elements).find((element) =>
      element.type === 'cylinderface'
      && element.body_id === 'body_ex1'
      && element.face_index === faceIndex)
    expect(payload, `no registered payload matched ${cylinder}`).toBeDefined()
    const frame = payload!.surface_frame as { origin?: number[], axis?: number[] } | undefined
    expect(frame).toBeDefined()
    // The frame origin is on the axis; the residual centroid stays a stated fact.
    const origin = frame!.origin as number[]
    expect(Math.hypot(origin[0], origin[1])).toBeLessThan(1e-9)
    expect(payload!.centroid).toEqual(centroid)
    expect('origin' in payload!).toBe(false)
  }, 240_000)

  it('copies the body about the picked cylinder face axis, symmetric on the axis', () => {
    const { cylinder } = probe()
    const r = h.run(patternDoc(cylinder))
    expect(h.res(r, 'cp1').status, String(h.res(r, 'cp1').exception)).toBe('ok')

    // Eight half discs at 45 degrees cover the full disc: the bound is
    // symmetric about the axis in x and y, and the height is untouched.
    const box = overallBox(r)
    expect(box[0] + box[3]).toBeCloseTo(0, 6)
    expect(box[1] + box[4]).toBeCloseTo(0, 6)
    expect(box[0]).toBeCloseTo(-RADIUS, 6)
    expect(box[1]).toBeCloseTo(-RADIUS, 6)
    expect(box[4]).toBeCloseTo(RADIUS, 6)
    expect(box[2]).toBeCloseTo(0, 6)
    expect(box[5]).toBeCloseTo(HEIGHT, 6)

    // A rotation moves no material and every copy keeps the source's distance
    // from the axis (the half disc's volume centroid, 4r/(3*pi) off it).
    const distances = centroidDistances(r)
    expect(distances).toHaveLength(8)
    for (const distance of distances) expect(distance).toBeCloseTo(HALF_DISC_CENTROID_OFF_AXIS, 6)
    expect(totalVolume(r)).toBeCloseTo(8 * HALF_VOLUME, 4)
  }, 240_000)

  it('places the same bodies from the wall face and from its circular edge', () => {
    const { cylinder, arc } = probe()
    expect(arc).not.toBe('')
    const fromFace = h.run(patternDoc(cylinder))
    const fromEdge = h.run(patternDoc(arc))
    expect(h.res(fromFace, 'cp1').status).toBe('ok')
    expect(h.res(fromEdge, 'cp1').status).toBe('ok')
    const faceBox = overallBox(fromFace)
    const edgeBox = overallBox(fromEdge)
    expect(faceBox).toHaveLength(edgeBox.length)
    for (let i = 0; i < faceBox.length; i++) expect(faceBox[i], `bbox[${i}]`).toBeCloseTo(edgeBox[i], 6)
  }, 240_000)
})
