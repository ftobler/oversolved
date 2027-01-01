// @vitest-environment node
//
// The pick table an instance pattern's targets form reads: a sketch entity takes
// its point from its kind and the sketch plane normal, a body face its centroid
// and outward normal (a bore its free-end axis), a circular edge its centre and
// its planar neighbour's normal, a straight edge and a vertex a point with no
// normal, and a datum plane its origin and normal. A whole sketch is refused.
//
// The body faces are resolved against a repository assembled from the solved
// render payload, the same shape the builder registers.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { initGlobalRepo, parseAncestry, parseConstructionUuidId, type Repository } from '../../query'
import type { OccModule } from '../../occ/occTypes'
import type { BuildResponse } from '../../builder'
import type { PartSolid } from '../../types3d'
import { resolvePickTarget, type PickTargetContext } from '../shared/pickTarget'
import { partPointSites } from '../shared/partPointSites'
import type { PartResult } from '@/types/cad'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

const FRONT = '@builtin_plane_front'
const S30 = Math.sin(Math.PI / 6)
const C30 = Math.cos(Math.PI / 6)

function rectSketch(id: string, w: number, h: number): Dict {
  const points: [number, number][] = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]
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
  })
  return { id, kind: 'sketch', plane: FRONT, entities, initial, constraints }
}

const topPlane = (z: number): Dict => ({
  id: 'plTop', kind: 'plane', definition: { mode: 'offset', plane: FRONT, offset: z },
})

function pointSketch(id: string, x: number, y: number): Dict {
  return { id, kind: 'sketch', plane: '@plTop', entities: [{ id: 'p1', kind: 'point' }], initial: { p1: [x, y] }, constraints: [] }
}

/** The sketch-entity table's fixture: one row per entity kind on a plane tilted
 *  30 degrees about X, so a row that used the world plane would be caught. */
const SKETCH_ENTITIES: Dict[] = [
  { id: 'pt', kind: 'point' },
  { id: 'ln', kind: 'line' },
  { id: 'ci', kind: 'circle' },
  { id: 'ar', kind: 'arc' },
  { id: 'el', kind: 'ellipse' },
  { id: 'sp', kind: 'spline' },
  { id: 'fs', kind: 'fit_spline', handles: 'both' },
  { id: 'cp', kind: 'point', construction: true },
  { id: 'cl', kind: 'line', construction: true },
]

const SKETCH_INITIAL: Record<string, number[]> = {
  pt: [2, 3],
  ln: [0, 0, 4, 0],
  ci: [1, 1, 5],
  ar: [2, 1, 3, 0, 90],
  el: [3, 2, 4, 2, 0],
  sp: [0, 0, 1, 2, 3, 2, 4, 0],
  // Four fit points, then the start and end handles.
  fs: [0, 0, 2, 2, 4, 2, 6, 0, 1, 1, 5, 1],
  cp: [7, 7],
  cl: [0, 10, 4, 10],
}

const TILTED = {
  origin: [0, 0, 0],
  x_axis: [1, 0, 0],
  y_axis: [0, C30, S30],
  normal: [0, -S30, C30],
}

function lift(x: number, y: number): [number, number, number] {
  return [x, y * C30, y * S30]
}

describe.skipIf(!oc || !solveBytes)('the instance pattern pick table', () => {
  const h = new SharedHarness(oc!)
  const occ = oc as OccModule

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  // The one body a plate with a blind hole leaves (or the plain plate itself,
  // the clean rectangle the outline rule accepts).
  function buildPlate(style: 'simple' | 'countersink' | 'plain' = 'simple'): { r: BuildResponse; body: PartSolid; repo: Repository } {
    const hole: Dict = {
      sketch: '@skHole', diameter: 6, depth_mode: 'blind', depth: 5, direction: 'reverse',
      target: '@body_exPlate',
      ...(style === 'countersink' ? { style: 'countersink', cb_diameter: 10, cs_angle: 90 } : {}),
    }
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('skPlate', 40, 40),
        { id: 'exPlate', kind: 'extrude', extrude: { sketch: '@skPlate', distance: 10, operation: 'new' } },
        ...(style === 'plain'
          ? []
          : [topPlane(10), pointSketch('skHole', 0, 0), { id: 'h1', kind: 'hole', hole }]),
      ],
    })
    expect(h.res(r, style === 'plain' ? 'exPlate' : 'h1').status).toBe('ok')
    const part = (r._build_state!.checkpoints[style === 'plain' ? 'exPlate' : 'h1'].body_store_snapshot as Record<string, PartSolid>).body_exPlate
    const repo = initGlobalRepo()
    const payload = h.part(r, 'body_exPlate') as {
      mesh?: { face_data?: Dict[]; face_queries?: string[] }
      edges?: Dict[]
      edge_queries?: string[]
      vertices?: number[][]
      vertex_queries?: string[]
    }
    // Register each element under its own construction uuid, the tier a real
    // pick query resolves through; the ancestry tokens alone would let every
    // face of the body match every other face's query.
    const uuidOf = (query: string): string | null => {
      const [ids] = parseAncestry(query)
      for (const id of ids) {
        const uuid = parseConstructionUuidId(id)
        if (uuid !== null) return uuid
      }
      return null
    }
    payload.mesh?.face_data?.forEach((data, i) => {
      const query = payload.mesh?.face_queries?.[i]
      if (!query) return
      const [ids] = parseAncestry(query)
      repo.registerAncestor(ids, {
        type: data.surface_type,
        body_id: 'body_exPlate',
        face_index: i,
        centroid: data.centroid,
        normal: data.normal,
        // The fields a real builder payload carries: the analytic frame for a
        // curved face (its axis point and radius) and the bare axis direction.
        ...(data.surface_frame ? { surface_frame: data.surface_frame } : {}),
        ...(data.axis ? { axis: data.axis } : {}),
      }, uuidOf(query))
    })
    payload.edges?.forEach((edge, i) => {
      const query = payload.edge_queries?.[i]
      if (!query) return
      const [ids] = parseAncestry(query)
      repo.registerAncestor(ids, {
        type: edge.kind === 'line' ? 'straightedge' : 'edge',
        body_id: 'body_exPlate',
        edge_index: i,
        ...edge,
      }, uuidOf(query))
    })
    payload.vertices?.forEach((origin, i) => {
      const query = payload.vertex_queries?.[i]
      if (!query) return
      const [ids] = parseAncestry(query)
      repo.registerAncestor(ids, { type: 'vertex', body_id: 'body_exPlate', vertex_index: i, origin }, uuidOf(query))
    })
    repo.register('_pt_skT', TILTED)
    return { r, body: part, repo }
  }

  function context(repo: Repository, part: PartSolid): PickTargetContext {
    return {
      oc: occ,
      scope: new DisposeScope(),
      table: h.table,
      globalRepo: repo,
      partStore: { body_exPlate: part },
      featuresById: {
        skT: { id: 'skT', kind: 'sketch', plane: FRONT, entities: SKETCH_ENTITIES, initial: SKETCH_INITIAL, constraints: [] },
      },
    }
  }

  function targets(r: BuildResponse): {
    faces: (Dict & { query: string })[]
    edges: (Dict & { query: string })[]
    vertices: { origin: number[]; query: string }[]
  } {
    const payload = h.part(r, 'body_exPlate') as {
      mesh?: { face_data?: Dict[]; face_queries?: string[] }
      edges?: Dict[]
      edge_queries?: string[]
      vertices?: number[][]
      vertex_queries?: string[]
    }
    return {
      faces: (payload.mesh?.face_data ?? []).map((data, i) => ({ ...data, query: payload.mesh?.face_queries?.[i] ?? '' })),
      edges: (payload.edges ?? []).map((edge, i) => ({ ...edge, query: payload.edge_queries?.[i] ?? '' })),
      vertices: (payload.vertices ?? []).map((origin, i) => ({ origin, query: payload.vertex_queries?.[i] ?? '' })),
    }
  }

  it('resolves a clean rectangle face to its diagonal crossing and outward normal', () => {
    const { r, body, repo } = buildPlate('plain')
    const top = targets(r).faces.find((face) =>
      face.surface_type === 'flatface' && (face.normal as number[])[2] > 0.99 && (face.centroid as number[])[2] > 9)!
    const ctx = context(repo, body)
    try {
      const target = resolvePickTarget(ctx, top.query)!
      // The 40 x 40 top face crosses at (0, 0, 10), exact.
      expect(target.point).toEqual([0, 0, 10])
      expect(target.normal![2]).toBeCloseTo(1, 6)
    } finally {
      ctx.scope.dispose()
    }
  })

  it('refuses a face whose outline is a rectangle with a hole in it', () => {
    const { r, body, repo } = buildPlate()
    const top = targets(r).faces.find((face) =>
      face.surface_type === 'flatface' && (face.normal as number[])[2] > 0.99 && (face.centroid as number[])[2] > 9)!
    const ctx = context(repo, body)
    try {
      expect(() => resolvePickTarget(ctx, top.query)).toThrow(/is a face, not a point/)
    } finally {
      ctx.scope.dispose()
    }
  })

  it('resolves a bore face to the axis point at its mouth', () => {
    const { r, body, repo } = buildPlate()
    const bore = targets(r).faces.find((face) => face.surface_type === 'cylinderface')!
    const ctx = context(repo, body)
    try {
      const target = resolvePickTarget(ctx, bore.query)!
      expect(target.normal![2]).toBeCloseTo(1, 6)
      expect(target.point[2]).toBeCloseTo(10, 6)
    } finally {
      ctx.scope.dispose()
    }
  })

  it('resolves the countersink cone to its wide end', () => {
    const { r, body, repo } = buildPlate('countersink')
    const cone = targets(r).faces.find((face) => face.surface_type === 'coneface')!
    const ctx = context(repo, body)
    try {
      const target = resolvePickTarget(ctx, cone.query)!
      expect(target.normal![2]).toBeCloseTo(1, 6)
      expect(target.point[2]).toBeCloseTo(10, 6)
    } finally {
      ctx.scope.dispose()
    }
  })

  it('resolves the mouth circle edge to the face normal of the plate top', () => {
    const { r, body, repo } = buildPlate()
    const mouth = targets(r).edges.find((edge) =>
      edge.kind === 'circle' && Math.abs((edge.center as number[])[2] - 10) < 1e-6 && Math.abs((edge.radius as number) - 3) < 1e-6)!
    const ctx = context(repo, body)
    try {
      const target = resolvePickTarget(ctx, mouth.query)!
      expect(target.point[2]).toBeCloseTo(10, 6)
      expect(target.normal![2]).toBeCloseTo(1, 6)
    } finally {
      ctx.scope.dispose()
    }
  })

  it('resolves a straight edge and a vertex with no normal', () => {
    const { r, body, repo } = buildPlate()
    const straight = targets(r).edges.find((edge) =>
      edge.kind === 'line' && (edge.start as number[])[2] === (edge.end as number[])[2])!
    const vertex = targets(r).vertices[0]
    const ctx = context(repo, body)
    try {
      const edgeTarget = resolvePickTarget(ctx, straight.query)!
      expect(edgeTarget.normal).toBeNull()
      expect(edgeTarget.point[2]).toBeCloseTo((straight.start as number[])[2], 6)
      const vertexTarget = resolvePickTarget(ctx, vertex.query)!
      expect(vertexTarget.normal).toBeNull()
      expect(vertexTarget.point).toEqual(vertex.origin)
    } finally {
      ctx.scope.dispose()
    }
  })

  it('refuses a datum plane as not a point', () => {
    const { body, repo } = buildPlate()
    const ctx = context(repo, body)
    try {
      expect(() => resolvePickTarget(ctx, '@builtin_plane_front')).toThrow(/is a plane, not a point/)
    } finally {
      ctx.scope.dispose()
    }
  })

  it('resolves the explicit origin point with no normal', () => {
    const { body, repo } = buildPlate()
    const ctx = context(repo, body)
    try {
      const target = resolvePickTarget(ctx, '@builtin_origin')!
      expect(target.point).toEqual([0, 0, 0])
      expect(target.normal).toBeNull()
    } finally {
      ctx.scope.dispose()
    }
  })

  it('refuses a spline edge and a body ref as not points', () => {
    const { body, repo } = buildPlate()
    const ctx = context(repo, body)
    const splineQuery = '?e;@u|spline-edge:edge'
    try {
      repo.registerAncestor(['@u|spline-edge'], {
        type: 'edge', body_id: 'body_exPlate', created_by: 'exPlate',
        edge_index: 0, kind: 'spline',
      }, 'spline-edge')
      expect(() => resolvePickTarget(ctx, splineQuery)).toThrow(/is an edge, not a point/)
      expect(() => resolvePickTarget(ctx, '@body_exPlate')).toThrow(/is a part, not a point/)
    } finally {
      ctx.scope.dispose()
    }
  })

  it('resolves every allowed sketch vertex sub on the tilted sketch plane', () => {
    const { body, repo } = buildPlate()
    const ctx = context(repo, body)
    try {
      const expected: [string, [number, number, number], string][] = [
        ['pt/xy', lift(2, 3), 'pt:xy'],
        ['ln/start', lift(0, 0), 'ln:start'],
        ['ln/end', lift(4, 0), 'ln:end'],
        ['ci/center', lift(1, 1), 'ci:center'],
        ['ar/start', lift(5, 1), 'ar:start'],
        ['ar/end', lift(2, 4), 'ar:end'],
        ['ar/center', lift(2, 1), 'ar:center'],
        ['el/center', lift(3, 2), 'el:center'],
        ['sp/start', lift(0, 0), 'sp:start'],
        ['sp/end', lift(4, 0), 'sp:end'],
        ['fs/start', lift(0, 0), 'fs:start'],
        ['fs/end', lift(6, 0), 'fs:end'],
        // A vertex on a construction curve is allowed.
        ['cl/start', lift(0, 10), 'cl:start'],
        ['cl/end', lift(4, 10), 'cl:end'],
      ]
      for (const [ref, point, key] of expected) {
        const target = resolvePickTarget(ctx, `@skT/${ref}`)!
        expect(target.key).toBe(key)
        expect(target.identity).toBe(
          ref === 'pt/xy' ? 'skT:pt' : `skT:${key}`,
        )
        expect(target.point[0]).toBeCloseTo(point[0], 6)
        expect(target.point[1]).toBeCloseTo(point[1], 6)
        expect(target.point[2]).toBeCloseTo(point[2], 6)
        expect(target.normal![0]).toBeCloseTo(TILTED.normal[0], 6)
        expect(target.normal![1]).toBeCloseTo(TILTED.normal[1], 6)
        expect(target.normal![2]).toBeCloseTo(TILTED.normal[2], 6)
      }
      // The old two-part spelling of a point entity resolves as its xy point
      // and shares the whole-sketch point identity.
      const legacy = resolvePickTarget(ctx, '@skT/pt')!
      expect(legacy.point).toEqual(resolvePickTarget(ctx, '@skT/pt/xy')!.point)
      expect(legacy.key).toBe('pt:xy')
      expect(legacy.identity).toBe('skT:pt')
      expect(() => resolvePickTarget(ctx, '@skT/ln')).toThrow(/is not a point/)
    } finally {
      ctx.scope.dispose()
    }
  })

  it('refuses a construction point vertex and an unsupported vertex sub by name', () => {
    const { body, repo } = buildPlate()
    const ctx = context(repo, body)
    try {
      expect(() => resolvePickTarget(ctx, '@skT/cp/xy')).toThrow(/construction geometry/)
      expect(() => resolvePickTarget(ctx, '@skT/ln/center')).toThrow(/has no such vertex/)
      expect(() => resolvePickTarget(ctx, 'entity:skT:ci')).toThrow(/is not a point/)
    } finally {
      ctx.scope.dispose()
    }
  })

  it('refuses a whole sketch as one point pick, naming the sketch', () => {
    // The pattern's target list expands a sketch row before the table sees it;
    // the reference pick has no such expansion, so the table still says a whole
    // sketch names no single point.
    const { body, repo } = buildPlate()
    const ctx = context(repo, body)
    try {
      expect(() => resolvePickTarget(ctx, '@skT')).toThrow(/is a whole sketch.*pick one of its points/)
      expect(() => resolvePickTarget(ctx, 'skT')).toThrow(/is a whole sketch.*pick one of its points/)
    } finally {
      ctx.scope.dispose()
    }
  })

  it('enumerates body point sites whose points match resolvePickTarget', () => {
    for (const style of ['plain', 'simple', 'countersink'] as const) {
      const { r, body, repo } = buildPlate(style)
      const payload = h.part(r, 'body_exPlate') as unknown as Record<string, unknown>
      const partResult = { ...payload, id: 'body_exPlate' } as unknown as PartResult
      const sites = partPointSites(partResult)
      const kinds = new Set(sites.map(site => site.kind))
      expect(kinds.has('vertex'), style).toBe(true)
      expect(kinds.has('edge'), style).toBe(true)
      expect(kinds.has('face'), style).toBe(true)
      if (style !== 'plain') {
        const bore = sites.find(site =>
          site.ref.includes('cylinderface') || site.ref.includes('coneface'))
        expect(bore, style).toBeDefined()
      }
      const ctx = context(repo, body)
      try {
        for (const site of sites) {
          const target = resolvePickTarget(ctx, site.ref)!
          expect(target, `${style}: ${site.ref}`).not.toBeNull()
          expect(target.point[0], `${style}: ${site.ref}`).toBeCloseTo(site.point[0], 5)
          expect(target.point[1], `${style}: ${site.ref}`).toBeCloseTo(site.point[1], 5)
          expect(target.point[2], `${style}: ${site.ref}`).toBeCloseTo(site.point[2], 5)
        }
      } finally {
        ctx.scope.dispose()
      }
    }
  })
})
