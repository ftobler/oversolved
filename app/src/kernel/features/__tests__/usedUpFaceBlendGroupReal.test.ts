// @vitest-environment node
//
// Two or more blends that together use up the face between them. OCC cannot
// make a face disappear, and each edge alone is short of the face's width, so
// the fallback groups the edges, fits the setbacks to the width and cuts the
// corners one after another. Neighbouring cuts on one cylinder merge into one
// face.
//
// Real kernel, gated like the other Real suites.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { DisposeScope } from '../../occ/disposeScope'
import { volumeOf } from '../../occ/volume'
import { countSolids } from '../../occ/booleans'
import { exploreFaces, isValidShape } from '../../occ/edgeModifier'
import { faceArea, faceSurfaceType } from '../../occ/primitives'
import { partAt } from './enclosureFixture'
import type { OccShape } from '../../occ/occTypes'
import type { EdgeData } from '@/types/cad'

type Dict = Record<string, unknown>
type Point = [number, number]
type Spec = { features: Dict[] }

const oc = await loadOcc()
const solveBytes = loadSolver()

function loopsSketch(id: string, loops: Point[][], plane = '@builtin_plane_front'): Dict {
  const entities: Dict[] = []
  const initial: Record<string, number[]> = {}
  const constraints: Dict[] = []
  loops.forEach((points, l) => points.forEach((p, i) => {
    const next = (i + 1) % points.length
    const line = `l${l}_${i}`
    entities.push({ id: line, kind: 'line' })
    initial[line] = [...p, ...points[next]]
    constraints.push({
      id: `c${l}_${i}`, kind: 'coincident',
      a: { entity: line, point: 'end' }, b: { entity: `l${l}_${next}`, point: 'start' },
    })
  }))
  return { id, kind: 'sketch', plane, entities, initial, constraints }
}

const circleSketch = (id: string, cx: number, cy: number, r: number, plane = '@builtin_plane_front'): Dict => ({
  id, kind: 'sketch', plane, entities: [{ id: 'c', kind: 'circle' }], initial: { c: [cx, cy, r] }, constraints: [],
})

const rect = (x0: number, y0: number, x1: number, y1: number): Point[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

const extruded = (points: Point[], length = 6): Spec => ({ features: [
  loopsSketch('sk1', [points]),
  { id: 'b1', kind: 'extrude', sketch: '$sk1', distance: length, direction: 'normal', operation: 'new' },
] })

const blend = (id: string, kind: 'fillet' | 'chamfer', edges: string[], params: Dict): Dict => ({
  id, kind, [kind]: { edges, ...(kind === 'chamfer' ? { kind: 'distance', angle: 45 } : {}), ...params },
})
const withFeature = (spec: Spec, ...features: Dict[]): Spec => ({ features: [...spec.features, ...features] })

const lineAt = (x: number, y: number) => (e: EdgeData): boolean =>
  e.kind === 'line' && [e.start, e.end].every((p) => Math.abs(p[0] - x) < 1e-6 && Math.abs(p[1] - y) < 1e-6)

const circleAtZ = (z: number, radius: number) => (e: EdgeData): boolean =>
  e.kind === 'circle' && Math.abs(e.center[2] - z) < 1e-6 && Math.abs(e.radius - radius) < 1e-6

const topLineAt = (z: number, y: number) => (e: EdgeData): boolean =>
  e.kind === 'line' &&
  Math.abs(e.start[2] - z) < 1e-6 && Math.abs(e.end[2] - z) < 1e-6 &&
  [e.start, e.end].every((p) => Math.abs(p[1] - y) < 1e-6)

describe.skipIf(!oc || !solveBytes)('a group of blends uses up the face between them (real OCC + Rust solver)', () => {
  const h = new SharedHarness(oc!)
  beforeAll(() => {
    if (solveBytes) { resetSketchSolver(); setSketchSolver(solveBytes) }
  })

  function pick(spec: Spec, where: (e: EdgeData) => boolean): string {
    const part = h.part(h.run(spec), 'body_b1')
    const hits = (part.edges as EdgeData[]).flatMap((e, i) => where(e) ? [(part.edge_queries as string[])[i]] : [])
    expect(hits).toHaveLength(1)
    return hits[0]
  }

  const uprights = (spec: Spec, corners: [number, number][]): string[] =>
    corners.map(([x, y]) => pick(spec, lineAt(x, y)))

  function built(spec: Spec, featureId: string) {
    const result = h.run(spec)
    const res = h.res(result, featureId)
    expect(res.exception).toBeUndefined()
    expect(res.status).toBe('ok')
    const part = partAt(result, featureId, 'body_b1')
    const scope = new DisposeScope()
    try {
      const shape = h.table.get<OccShape>(part.shape!)
      expect(isValidShape(oc!, scope, shape)).toBe(true)
      expect(countSolids(oc!, scope, shape)).toBe(1)
      const faces = exploreFaces(oc!, scope, shape).map((f) => ({
        kind: faceSurfaceType(oc!, scope, f) as string, area: faceArea(oc!, scope, f),
      }))
      const uuids = (part.face_uuids ?? []).filter((u): u is string => u !== null)
      expect(uuids).toHaveLength(faces.length)
      return { result, res, faces, uuids, volume: volumeOf(oc!, scope, shape) }
    } finally {
      scope.dispose()
    }
  }

  function refusal(spec: Spec, featureId: string): string {
    const res = h.res(h.run(spec), featureId)
    expect(res.status).toBe('exception')
    return String(res.exception)
  }

  const SQUARE10 = (): Spec => extruded(rect(-5, -5, 5, 5), 6)
  const RECT20x10 = (): Spec => extruded(rect(-10, -5, 10, 5), 6)

  it('builds the user part: 5 on the two edges of the top side gives a half-round end', () => {
    const spec = extruded(rect(-5, -5, 5, 5), 5)
    const edges = uprights(spec, [[-5, 5], [5, 5]])
    const out = built(withFeature(spec, blend('f1', 'fillet', edges, { radius: 5 })), 'f1')
    expect(out.volume).toBeCloseTo(446.3495, 3)
    expect(out.faces).toHaveLength(6)
    expect(out.res.solver_note).toBe(
      'fillet: edges[0], edges[1] cut to shape because the blend uses up a whole face next to it',
    )
  }, 240_000)

  it('builds the two edges of one side at 5 on a 10 x 10 block', () => {
    const spec = SQUARE10()
    const edges = uprights(spec, [[-5, 5], [5, 5]])
    const out = built(withFeature(spec, blend('f1', 'fillet', edges, { radius: 5 })), 'f1')
    expect(out.volume).toBeCloseTo(535.619, 3)
    expect(out.faces).toHaveLength(6)
  }, 240_000)

  it('builds all four at 5 on 10 x 10 as one cylinder, 471.239 and 3 faces', () => {
    const spec = SQUARE10()
    const edges = uprights(spec, [[-5, -5], [5, -5], [-5, 5], [5, 5]])
    const out = built(withFeature(spec, blend('f1', 'fillet', edges, { radius: 5 })), 'f1')
    expect(out.volume).toBeCloseTo(471.239, 3)
    expect(out.faces).toHaveLength(3)
    expect(out.faces.filter((f) => f.kind === 'cylinderface')).toHaveLength(1)
    expect(out.res.solver_note).toContain('edges[0], edges[1], edges[2], edges[3] cut to shape')
  }, 240_000)

  it('builds all four at 5 on 20 x 10 as a slot, 1071.239 and 6 faces', () => {
    const spec = RECT20x10()
    const edges = uprights(spec, [[-10, -5], [-10, 5], [10, -5], [10, 5]])
    const out = built(withFeature(spec, blend('f1', 'fillet', edges, { radius: 5 })), 'f1')
    expect(out.volume).toBeCloseTo(1071.239, 3)
    expect(out.faces).toHaveLength(6)
    expect(out.faces.filter((f) => f.kind === 'cylinderface')).toHaveLength(2)
    expect(out.res.solver_note).toContain('edges[0], edges[1], edges[2], edges[3] cut to shape')
  }, 240_000)

  it('builds a group and an ordinary pick in one feature', () => {
    const spec = SQUARE10()
    const group = uprights(spec, [[-5, 5], [5, 5]])
    const ordinary = pick(spec, topLineAt(6, -5))
    const edges = [...group, ordinary]
    const out = built(withFeature(spec, blend('f1', 'fillet', edges, { radius: 5 })), 'f1')
    expect(out.res.solver_note).toBe(
      'fillet: edges[0], edges[1] cut to shape because the blend uses up a whole face next to it',
    )
    expect(out.volume).toBeLessThan(535.619)
    expect(out.faces.length).toBeGreaterThan(6)
  }, 240_000)

  it('builds the second fillet on a neighbouring edge after the first', () => {
    const spec = SQUARE10()
    const first = pick(spec, lineAt(-5, 5))
    const afterFirst = withFeature(spec, blend('f1', 'fillet', [first], { radius: 5 }))
    const second = pick(afterFirst, lineAt(5, 5))
    const out = built(withFeature(afterFirst, blend('f2', 'fillet', [second], { radius: 5 })), 'f2')
    expect(out.volume).toBeCloseTo(535.619, 3)
    expect(out.faces).toHaveLength(6)
    expect(out.res.solver_note).toBe(
      'fillet: edges[0] cut to shape because the blend uses up a whole face next to it',
    )
  }, 240_000)

  it('refuses 5.1 with the plain refusal text', () => {
    const spec = SQUARE10()
    const edges = uprights(spec, [[-5, -5], [5, -5], [-5, 5], [5, 5]])
    expect(refusal(withFeature(spec, blend('f1', 'fillet', edges, { radius: 5.1 })), 'f1'))
      .toBe('fillet: body_b1: could not be built with radius 5.1 on the picked edge(s)')
  }, 240_000)

  it('still builds 4.999999 the normal way, with no cut note', () => {
    const spec = SQUARE10()
    const edges = uprights(spec, [[-5, 5], [5, 5]])
    const out = built(withFeature(spec, blend('f1', 'fillet', edges, { radius: 4.999999 })), 'f1')
    expect(out.res.solver_note).toBeUndefined()
    expect(out.volume).toBeCloseTo(535.619, 3)
    expect(out.faces).toHaveLength(8)
  }, 240_000)

  it('gives the same result for three edges together and one by one', () => {
    const corners: [number, number][] = [[-5, 5], [5, 5], [5, -5]]
    const spec = SQUARE10()
    const together = built(
      withFeature(spec, blend('f1', 'fillet', uprights(spec, corners), { radius: 5 })),
      'f1',
    )
    let seq = spec
    corners.forEach((corner, i) => {
      const edge = pick(seq, lineAt(corner[0], corner[1]))
      const id = `f${i + 1}`
      seq = withFeature(seq, blend(id, 'fillet', [edge], { radius: 5 }))
      if (i === corners.length - 1) {
        const out = built(seq, id)
        expect(out.volume).toBeCloseTo(together.volume, 5)
        expect(out.faces.length).toBe(together.faces.length)
      }
    })
    expect(together.volume).toBeCloseTo(503.4295, 3)
    expect(together.faces).toHaveLength(5)
  }, 240_000)

  it('gives the same cylinder for all four together, in pairs and one by one', () => {
    const spec = SQUARE10()
    const all = uprights(spec, [[-5, -5], [5, -5], [-5, 5], [5, 5]])
    const together = built(withFeature(spec, blend('f1', 'fillet', all, { radius: 5 })), 'f1')

    const top = [all[2], all[3]]
    const bottom = [all[0], all[1]]
    const pairs = built(
      withFeature(spec, blend('f1', 'fillet', top, { radius: 5 }), blend('f2', 'fillet', bottom, { radius: 5 })),
      'f2',
    )
    expect(pairs.volume).toBeCloseTo(together.volume, 5)
    expect(pairs.faces.length).toBe(together.faces.length)

    let seq = spec
    let last = ''
    all.forEach((edge, i) => {
      last = `f${i + 1}`
      seq = withFeature(seq, blend(last, 'fillet', [edge], { radius: 5 }))
    })
    const oneByOne = built(seq, last)
    expect(oneByOne.volume).toBeCloseTo(together.volume, 5)
    expect(oneByOne.faces.length).toBe(together.faces.length)
    expect(together.volume).toBeCloseTo(471.239, 3)
    expect(together.faces).toHaveLength(3)
  }, 240_000)

  it('builds a square boss on a plate', () => {
    const spec: Spec = { features: [
      ...extruded(rect(-15, -15, 15, 15), 2).features,
      { id: 'plBoss', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_front', offset: 2 } },
      loopsSketch('sk2', [rect(-5, -5, 5, 5)], '@plBoss'),
      {
        id: 'up', kind: 'extrude', sketch: '$sk2', distance: 5, direction: 'normal',
        operation: 'add', merge_target: 'body_b1',
      },
    ] }
    const edges = uprights(spec, [[-5, -5], [5, -5], [-5, 5], [5, 5]])
    const out = built(withFeature(spec, blend('f1', 'fillet', edges, { radius: 5 })), 'f1')
    expect(out.volume).toBeCloseTo(1800 + 500 - (100 - 25 * Math.PI) * 5, 3)
    expect(out.faces.filter((f) => f.kind === 'cylinderface')).toHaveLength(1)
  }, 240_000)

  it('builds a square post between two plates', () => {
    const spec: Spec = { features: [
      ...extruded(rect(-15, -15, 15, 15), 2).features,
      { id: 'plPost', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_front', offset: 2 } },
      loopsSketch('sk2', [rect(-5, -5, 5, 5)], '@plPost'),
      {
        id: 'up', kind: 'extrude', sketch: '$sk2', distance: 5, direction: 'normal',
        operation: 'add', merge_target: 'body_b1',
      },
      { id: 'plTop', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_front', offset: 7 } },
      loopsSketch('sk3', [rect(-15, -15, 15, 15)], '@plTop'),
      {
        id: 'top', kind: 'extrude', sketch: '$sk3', distance: 2, direction: 'normal',
        operation: 'add', merge_target: 'body_b1',
      },
    ] }
    const edges = uprights(spec, [[-5, -5], [5, -5], [-5, 5], [5, 5]])
    const out = built(withFeature(spec, blend('f1', 'fillet', edges, { radius: 5 })), 'f1')
    expect(out.volume).toBeCloseTo(1800 + 500 + 1800 - (100 - 25 * Math.PI) * 5, 3)
    expect(out.faces.filter((f) => f.kind === 'cylinderface')).toHaveLength(1)
  }, 240_000)

  it('refuses the upright edges of a square hole cleanly', () => {
    const spec: Spec = { features: [
      ...extruded(rect(-10, -10, 10, 10), 6).features,
      loopsSketch('sk2', [rect(-5, -5, 5, 5)]),
      {
        id: 'cut', kind: 'extrude', sketch: '$sk2', distance: 10, direction: 'normal',
        operation: 'cut', merge_target: 'body_b1',
      },
    ] }
    expect(h.res(h.run(spec), 'cut').status).toBe('ok')
    const edges = uprights(spec, [[-5, -5], [5, -5], [-5, 5], [5, 5]])
    expect(refusal(withFeature(spec, blend('f1', 'fillet', edges, { radius: 5 })), 'f1'))
      .toBe('fillet: body_b1: could not be built with radius 5 on the picked edge(s)')
  }, 240_000)

  it('refuses a group whose tool is not all material because of a hole', () => {
    const spec: Spec = { features: [
      ...SQUARE10().features,
      circleSketch('skh', -4, 4, 0.5),
      {
        id: 'hole', kind: 'extrude', sketch: '$skh', distance: 8, direction: 'normal',
        operation: 'cut', merge_target: 'body_b1',
      },
    ] }
    expect(h.res(h.run(spec), 'hole').status).toBe('ok')
    const edges = uprights(spec, [[-5, 5], [5, 5]])
    expect(refusal(withFeature(spec, blend('f1', 'fillet', edges, { radius: 5 })), 'f1'))
      .toBe('fillet: body_b1: could not be built with radius 5 on the picked edge(s)')
  }, 240_000)

  it('turns a hexagonal block at its inner radius into one cylinder', () => {
    const rIn = 5
    const rOut = rIn / Math.cos(Math.PI / 6)
    const corners: Point[] = Array.from({ length: 6 }, (_, i) => {
      const a = (Math.PI / 3) * i
      return [rOut * Math.cos(a), rOut * Math.sin(a)]
    })
    const spec: Spec = { features: [
      loopsSketch('sk1', [corners]),
      { id: 'b1', kind: 'extrude', sketch: '$sk1', distance: 6, direction: 'normal', operation: 'new' },
    ] }
    const edges = corners.map(([x, y]) => pick(spec, lineAt(x, y)))
    const out = built(withFeature(spec, blend('f1', 'fillet', edges, { radius: 5 })), 'f1')
    expect(out.faces).toHaveLength(3)
    expect(out.faces.filter((f) => f.kind === 'cylinderface')).toHaveLength(1)
    expect(out.volume).toBeCloseTo(Math.PI * 25 * 6, 3)
  }, 240_000)

  it('chamfers all four edges at 5 into a square standing on its corner', () => {
    const spec = SQUARE10()
    const edges = uprights(spec, [[-5, -5], [5, -5], [-5, 5], [5, 5]])
    const out = built(withFeature(spec, blend('f1', 'chamfer', edges, { distance: 5 })), 'f1')
    expect(out.volume).toBeCloseTo(300, 3)
    expect(out.faces).toHaveLength(6)
  }, 240_000)

  it('keeps a pick on the round face across 4.9, 5 and back, never on another face', () => {
    const source = SQUARE10()
    const edges = uprights(source, [[-5, -5], [5, -5], [-5, 5], [5, 5]])
    const at = (radius: number): Spec => withFeature(source, blend('f1', 'fillet', edges, { radius }))
    const faceInfo = (radius: number) => {
      const result = h.run(at(radius))
      expect(h.res(result, 'f1').status).toBe('ok')
      const part = h.part(result, 'body_b1')
      const mesh = part.mesh as {
        face_data: Array<{ area: number; surface_type: string }>
        face_uuids: Array<string | null>
      }
      return new Map(mesh.face_data.flatMap((fd, i) => {
        const uuid = mesh.face_uuids[i]
        return uuid ? [[uuid, fd] as const] : []
      }))
    }
    const small = faceInfo(4.9)
    const large = faceInfo(5)
    const roundSmall = [...small.entries()].filter(([, fd]) => fd.surface_type === 'cylinderface')
    const roundLarge = [...large.entries()].filter(([, fd]) => fd.surface_type === 'cylinderface')
    expect(roundSmall).toHaveLength(4)
    expect(roundLarge).toHaveLength(1)
    const mergedUuid = roundLarge[0][0]
    expect(roundSmall.some(([uuid]) => uuid === mergedUuid), 'the merged face keeps a picked blend name').toBe(true)
    expect(roundLarge[0][1].area).toBeCloseTo(2 * Math.PI * 5 * 6, 1)
    for (const [uuid, fd] of small) {
      const after = large.get(uuid)
      if (after === undefined) continue
      if (fd.surface_type === 'cylinderface') {
        expect(uuid).toBe(mergedUuid)
        expect(after.surface_type).toBe('cylinderface')
      } else {
        expect(after.surface_type).not.toBe('cylinderface')
      }
    }
    // Back down: the name of the merged round face belongs to a round face again.
    const back = faceInfo(4.9)
    const backFace = back.get(mergedUuid)
    expect(backFace).toBeDefined()
    expect(backFace!.surface_type).toBe('cylinderface')
    expect(backFace!.area).toBeCloseTo((Math.PI / 2) * 4.9 * 6, 1)
  }, 240_000)

  it('builds the next fillet on the cylinder top rim after the group', () => {
    const spec = SQUARE10()
    const edges = uprights(spec, [[-5, -5], [5, -5], [-5, 5], [5, 5]])
    const cylinderSpec = withFeature(spec, blend('f1', 'fillet', edges, { radius: 5 }))
    const base = built(cylinderSpec, 'f1')
    const rim = pick(cylinderSpec, circleAtZ(6, 5))
    const out = built(withFeature(cylinderSpec, blend('f2', 'fillet', [rim], { radius: 1 })), 'f2')
    expect(out.volume).toBeLessThan(base.volume)
    expect(out.res.solver_note).toBeUndefined()
  }, 240_000)
})
