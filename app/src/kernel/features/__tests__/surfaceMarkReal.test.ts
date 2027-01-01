// @vitest-environment node
//
// The surface mark leaf through the production builder (real OCC + Rust solver):
// it declares a cosmetic thread on picked cylinder faces, reports the analytic
// wall (centre, axis, radius, extent, external side, face UUIDs and mark),
// proposes the size of the face, warns without changing geometry when the size
// does not fit, and follows the face through later features. A full-length mark
// re-reads a chamfered face.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect } from 'vitest'
import type { BuildResponse } from '../../builder'
import { DisposeScope } from '../../occ/disposeScope'
import { volumeOf } from '../../occ/booleans'
import { makeCylinder } from '../../occ/primitives'
import { stepShapeToBytes } from '../../occ/stepIo'
import type { OccShape } from '../../occ/occTypes'
import type { PartSolid } from '../../types3d'
import type { SharedHarness } from '../../occ/sharedHarness'
import type { DerivedSourceLookup } from '../../derivedSourceTypes'
import type { MarkSiteData, Mesh3D, SketchData, ThreadDisplayData } from '@/types/cad'
import { collectMarkSites, markedFaces, markSitesAfter } from '../../markSites'
import { wallRangeNote } from '../surfaceMark'
import { oc, solveBytes, extrudeTestHarness } from '../extrudeRealSupport'

type Dict = Record<string, unknown>

const MM_PER_INCH = 25.4

/** A fully constrained centered circle on `plane`. */
function circleSketch(id: string, plane: string, r: number): Dict {
  return {
    id, kind: 'sketch', label: id, plane,
    entities: [{ id: 'c1', kind: 'circle' }],
    initial: { c1: [0, 0, r] },
    constraints: [
      { id: 'co1', kind: 'coincident', a: `$${id}c1center`, b: '@builtin_origin' },
      { id: 'd1', kind: 'diameter', target: `$${id}c1`, value: r * 2 },
    ],
  }
}

/** A cylinder of radius `r` along +Y from y=0 to y=h, optionally with a through
 *  bore of radius `bore` cut out of it. */
function cylinderDoc(r: number, h: number, bore?: number): Dict {
  const features: Dict[] = [
    circleSketch('skc', '@builtin_plane_top', r),
    { id: 'ex1', kind: 'extrude', label: 'Shaft', extrude: { sketch: '@skc', distance: h, direction: 'normal', operation: 'new' } },
  ]
  if (bore !== undefined) {
    features.push(circleSketch('skb', '@builtin_plane_top', bore))
    features.push({
      id: 'cut1', kind: 'extrude', label: 'Bore',
      extrude: { sketch: '@skb', direction: 'normal', operation: 'cut', termination: 'through_all' },
    })
  }
  return { features }
}

function surfaceMark(faces: string[], mark: Dict, extra: Dict = {}, id = 'sm1'): Dict {
  return { id, kind: 'surface_mark', surface_mark: { faces, mark, ...extra } }
}

/** A closed pinned polygon on the front plane, fully constrained for a revolve. */
function pinnedPoly(id: string, points: [number, number][]): Dict {
  const name = (i: number) => `l${i}`
  return {
    id, kind: 'sketch', label: id, plane: '@builtin_plane_front',
    entities: points.map((_, i) => ({ id: name(i), kind: 'line' })),
    initial: Object.fromEntries(points.map((a, i) => {
      const b = points[(i + 1) % points.length]
      return [name(i), [a[0], a[1], b[0], b[1]]]
    })),
    constraints: points.map((_, i) => ({ id: `f${i}`, kind: 'fixed', target: { entity: name(i) } })),
  }
}

function axisSketch(id = 'skax'): Dict {
  return {
    id, kind: 'sketch', label: 'Axis', plane: '@builtin_plane_front',
    entities: [{ id: 'ax', kind: 'line' }],
    initial: { ax: [0, -1, 0, 26] },
    constraints: [{ id: 'fix', kind: 'fixed', target: { entity: 'ax' } }],
  }
}

interface FaceQuery {
  face: { surface_type?: string; surface_frame?: { radius?: number } }
  query: string
}

function facesOf(h: SharedHarness, result: BuildResponse, partId: string, kind: string): string[] {
  const mesh = h.part(result, partId).mesh as {
    face_data: FaceQuery['face'][]
    face_queries: string[]
  }
  return mesh.face_data
    .map((face, index) => ({ face, query: mesh.face_queries[index] }))
    .filter(({ face }) => face.surface_type === kind)
    .sort((a, b) => (a.face.surface_frame?.radius ?? 0) - (b.face.surface_frame?.radius ?? 0))
    .map(({ query }) => query)
}

function sitesOf(h: SharedHarness, result: BuildResponse, featureId: string): MarkSiteData[] {
  const thread = h.res(result, featureId).thread as ThreadDisplayData | undefined
  return thread?.sites ?? []
}

function reportOf(h: SharedHarness, result: BuildResponse, featureId: string): {
  faces: Array<{ external: boolean; diameter: number; proposed: unknown }>
} {
  return (h.res(result, featureId) as {
    surface_mark?: { faces: Array<{ external: boolean; diameter: number; proposed: unknown }> }
  }).surface_mark ?? { faces: [] }
}

function partVolume(
  h: SharedHarness,
  result: BuildResponse,
  featureId: string,
  partId: string,
): number {
  const snapshot = result._build_state!.checkpoints[featureId].body_store_snapshot as Record<string, PartSolid>
  const part = snapshot[partId]
  const scope = new DisposeScope()
  try {
    return volumeOf(oc!, scope, h.table.get<OccShape>(part.shape!))
  } finally {
    scope.dispose()
  }
}

function resultsOf(result: BuildResponse): Record<string, SketchData> {
  return result.result as Record<string, SketchData>
}

describe('the wall range of a surface mark', () => {
  // A shaft is the diameter over its outside; the warning still names the tap
  // drill and nominal in the document's unit.
  it('judges a shaft and a bore in millimetres and inches', () => {
    expect(wallRangeNote({ nominal: 10, pitch: 1.5 }, 10, true, 'mm')).toBeNull()
    expect(wallRangeNote({ nominal: 10, pitch: 1.5 }, 8.5, true, 'mm')).toBeNull()
    expect(wallRangeNote({ nominal: 10, pitch: 1.5 }, 8.4, true, 'mm'))
      .toBe('surface mark: the shaft is narrower than the tap drill of M10x1.5, which is 8.5')
    expect(wallRangeNote({ nominal: 10, pitch: 1.5 }, 10.1, true, 'mm'))
      .toBe('surface mark: the shaft is wider than M10x1.5; its tap drill is 8.5')
    expect(wallRangeNote({ nominal: 6, pitch: 1 }, 5, false, 'mm')).toBeNull()
    expect(wallRangeNote({ nominal: 6, pitch: 1 }, 4.9, false, 'mm'))
      .toBe('surface mark: the bore is narrower than the tap drill of M6x1, which is 5')
    expect(wallRangeNote({ nominal: 6, pitch: 1 }, 6.1, false, 'mm'))
      .toBe('surface mark: the bore is wider than M6x1; its tap drill is 5')
    expect(wallRangeNote({ nominal: 6, pitch: 1 }, 5 / MM_PER_INCH, false, 'inch')).toBeNull()
    expect(wallRangeNote({ nominal: 6, pitch: 1 }, 7 / MM_PER_INCH, false, 'inch'))
      .toBe('surface mark: the bore is wider than M6x1; its tap drill is 0.19685')
  })
})

describe.skipIf(!oc || !solveBytes)('surface mark (real OCC + Rust solver)', { timeout: 60_000 }, () => {
  const h = extrudeTestHarness()

  // A plain shaft (r=5, h=20) and its outer skin query.
  function shaftBase(): { result: BuildResponse; skin: string } {
    const result = h.run(cylinderDoc(5, 20))
    const skin = facesOf(h, result, 'body_ex1', 'cylinderface')
    expect(skin).toHaveLength(1)
    return { result, skin: skin[0] }
  }

  it('marks a shaft external, proposes its size, and changes no geometry', () => {
    const { result: base, skin } = shaftBase()
    const basePart = h.part(base, 'body_ex1')
    const marked = h.run({
      features: [
        ...(cylinderDoc(5, 20).features as Dict[]),
        surfaceMark([skin], { type: 'thread', nominal: 10, pitch: 1.5 }),
      ],
    })
    expect(h.res(marked, 'sm1').status).toBe('ok')
    const [site] = sitesOf(h, marked, 'sm1')
    expect(site).toMatchObject({
      external: true,
      mark: { type: 'thread', nominal: 10, pitch: 1.5 },
      full_length: true,
    })
    expect(site.radius).toBeCloseTo(5, 9)
    expect(site.length).toBeCloseTo(20, 9)
    expect(site.center[0]).toBeCloseTo(0, 9)
    expect(site.center[2]).toBeCloseTo(0, 9)
    // The run spans the whole face along its axis whichever way OCC oriented it.
    const end = site.center.map((c, i) => c + site.axis[i] * site.length)
    expect(Math.min(site.center[1], end[1])).toBeCloseTo(0, 9)
    expect(Math.max(site.center[1], end[1])).toBeCloseTo(20, 9)
    expect(site.wall_uuids.length).toBeGreaterThan(0)
    expect(reportOf(h, marked, 'sm1').faces[0]).toMatchObject({
      external: true, diameter: 10, proposed: { nominal: 10, pitch: 1.5 },
    })
    // Marking changes no body: same volume, mesh, edges and modifier history.
    const markedPart = h.part(marked, 'body_ex1')
    expect(markedPart.mesh).toEqual(basePart.mesh)
    expect(markedPart.edges).toEqual(basePart.edges)
    expect(markedPart.modified_by).toEqual(basePart.modified_by)
    expect(markedPart.mesh_rev).toBe(basePart.mesh_rev)
    expect(partVolume(h, marked, 'sm1', 'body_ex1')).toBeCloseTo(partVolume(h, base, 'ex1', 'body_ex1'), 9)
  })

  it('marks an extruded bore internal and a mixed feature accepts both faces', () => {
    const doc = cylinderDoc(5, 20, 2.5)
    const base = h.run(doc)
    const cylinders = facesOf(h, base, 'body_ex1', 'cylinderface')
    expect(cylinders).toHaveLength(2)
    const [inner, outer] = cylinders
    const result = h.run({
      features: [
        ...(doc.features as Dict[]),
        surfaceMark([inner, outer], { type: 'thread', nominal: 6, pitch: 1 }),
      ],
    })
    const [innerSite, outerSite] = sitesOf(h, result, 'sm1')
    expect(innerSite).toMatchObject({ external: false, mark: { type: 'thread', nominal: 6, pitch: 1 } })
    expect(innerSite.radius).toBeCloseTo(2.5, 9)
    expect(innerSite.length).toBeCloseTo(20, 9)
    expect(outerSite).toMatchObject({ external: true, mark: { type: 'thread', nominal: 6, pitch: 1 } })
    expect(outerSite.radius).toBeCloseTo(5, 9)
    expect(reportOf(h, result, 'sm1').faces[0]).toMatchObject({
      external: false, diameter: 5, proposed: { nominal: 6, pitch: 1 },
    })
    expect(reportOf(h, result, 'sm1').faces[1]).toMatchObject({
      external: true, diameter: 10, proposed: { nominal: 10, pitch: 1.5 },
    })
  })

  it('marks a half cylinder as a shaft too', () => {
    // Split the shaft through its axis and keep one side: the cylindrical face
    // is still a cylinder and still has material inside it.
    const doc = cylinderDoc(5, 20)
    const base = h.run(doc)
    const skin = facesOf(h, base, 'body_ex1', 'cylinderface')[0]
    const result = h.run({
      features: [
        ...(doc.features as Dict[]),
        { id: 'pl1', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_front', offset: 0 } },
        { id: 'sp1', kind: 'split', split: { bodies: ['@ex1'], plane: '@pl1', keep: 'above' } },
        surfaceMark([skin], { type: 'thread', nominal: 10, pitch: 1.5 }),
      ],
    })
    expect(h.res(result, 'sp1').status, String(h.res(result, 'sp1').exception)).toBe('ok')
    expect(h.res(result, 'sm1').status, String(h.res(result, 'sm1').exception)).toBe('ok')
    const [site] = sitesOf(h, result, 'sm1')
    expect(site.external).toBe(true)
    expect(site.radius).toBeCloseTo(5, 9)
  })

  it('marks an imported STEP cylinder as a shaft', () => {
    const scope = new DisposeScope()
    let bytes: Uint8Array
    try {
      const shape = makeCylinder(oc!, scope, [0, 0, 0], [0, 1, 0], 5, 20)
      bytes = stepShapeToBytes(oc!, scope, shape)
    } finally {
      scope.dispose()
    }
    const base = h.run(
      { features: [{ id: 'imp', kind: 'import_step', file_id: 'imp' }] },
      { files: new Map([['imp', bytes]]) },
    )
    expect(h.res(base, 'imp').status, String(h.res(base, 'imp').exception)).toBe('ok')
    const partIds = h.res(base, 'imp').body_ids as string[]
    const skin = facesOf(h, base, partIds[0], 'cylinderface')
    expect(skin).toHaveLength(1)
    const result = h.run(
      {
        features: [
          { id: 'imp', kind: 'import_step', file_id: 'imp' },
          surfaceMark([skin[0]], { type: 'thread', nominal: 10, pitch: 1.5 }),
        ],
      },
      { files: new Map([['imp', bytes]]) },
    )
    expect(h.res(result, 'sm1').status, String(h.res(result, 'sm1').exception)).toBe('ok')
    const [site] = sitesOf(h, result, 'sm1')
    expect(site.external).toBe(true)
    expect(site.radius).toBeCloseTo(5, 9)
    expect(site.length).toBeCloseTo(20, 9)
  })

  it('runs from either end and refuses a flat face with a reason', () => {
    const { skin, result: base } = shaftBase()
    const flats = facesOf(h, base, 'body_ex1', 'flatface')
    expect(flats.length).toBeGreaterThan(0)
    const short = (reverse: boolean): BuildResponse => h.run({
      features: [
        ...(cylinderDoc(5, 20).features as Dict[]),
        surfaceMark([skin], { type: 'thread', nominal: 10, pitch: 1.5 }, { full_length: false, length: 5, reverse }),
      ],
    })
    const fromStart = sitesOf(h, short(false), 'sm1')[0]
    const fromEnd = sitesOf(h, short(true), 'sm1')[0]
    expect(fromStart.length).toBeCloseTo(5, 9)
    expect(fromEnd.length).toBeCloseTo(5, 9)
    expect(fromStart.full_length).toBeUndefined()
    // The two runs start at opposite ends along opposite axes.
    expect(fromStart.center[1] + fromEnd.center[1]).toBeCloseTo(20, 9)
    expect(fromStart.axis[1] + fromEnd.axis[1]).toBeCloseTo(0, 9)
    expect(Math.abs(fromStart.axis[1])).toBeCloseTo(1, 9)
    expect(fromStart.center[1]).toBeGreaterThan(fromEnd.center[1])
    const refused = h.run({
      features: [
        ...(cylinderDoc(5, 20).features as Dict[]),
        surfaceMark([flats[0]], { type: 'thread', nominal: 10, pitch: 1.5 }),
      ],
    })
    expect(h.res(refused, 'sm1').status).toBe('exception')
    expect(String(h.res(refused, 'sm1').exception)).toContain('flat face')
    expect(String(h.res(refused, 'sm1').exception)).toContain('cylinder')
  })

  it('refuses a conical face with a reason', () => {
    // Extrude a circle with a taper so its lateral face is a cone.
    const doc = {
      features: [
        circleSketch('skc', '@builtin_plane_top', 5),
        { id: 'ex1', kind: 'extrude', label: 'Cone', extrude: { sketch: '@skc', distance: 10, direction: 'normal', operation: 'new', taper: 10 } },
      ],
    }
    const base = h.run(doc)
    expect(h.res(base, 'ex1').status, String(h.res(base, 'ex1').exception)).toBe('ok')
    const cones = facesOf(h, base, 'body_ex1', 'coneface')
    expect(cones.length).toBeGreaterThan(0)
    const result = h.run({
      features: [
        ...(doc.features as Dict[]),
        surfaceMark([cones[0]], { type: 'thread', nominal: 10, pitch: 1.5 }),
      ],
    })
    expect(h.res(result, 'sm1').status).toBe('exception')
    expect(String(h.res(result, 'sm1').exception)).toContain('cone face')
  })

  it('follows a full-length mark after a later chamfer shortens the face', () => {
    const { skin, result: base } = shaftBase()
    const part = h.part(base, 'body_ex1') as {
      edges: Array<{ kind: string; center?: number[] }>
      edge_queries: string[]
    }
    const topRim = part.edge_queries[part.edges.findIndex(
      (edge) => edge.kind === 'circle' && (edge.center?.[1] ?? 0) > 19,
    )]
    expect(topRim).toBeDefined()
    const doc = {
      features: [
        ...(cylinderDoc(5, 20).features as Dict[]),
        surfaceMark([skin], { type: 'thread', nominal: 10, pitch: 1.5 }),
        { id: 'ch1', kind: 'chamfer', chamfer: { edges: [topRim], distance: 1 } },
      ],
    }
    const result = h.run(doc)
    expect(h.res(result, 'ch1').status, String(h.res(result, 'ch1').exception)).toBe('ok')
    const settled = markSitesAfter(
      (doc.features as Array<{ id: string }>).map(({ id }) => ({ id })),
      resultsOf(result),
    )
    expect(settled).toHaveLength(1)
    expect(settled[0].length).toBeCloseTo(19, 6)
    const end = settled[0].center.map((c, i) => c + settled[0].axis[i] * settled[0].length)
    expect(Math.min(settled[0].center[1], end[1])).toBeCloseTo(0, 6)
    expect(Math.max(settled[0].center[1], end[1])).toBeCloseTo(19, 6)
  })

  it('warns at both diameter limits for shaft and bore and never writes the diameter', () => {
    const { skin } = shaftBase()
    const shaftDoc = (nominal: number, pitch: number): Dict => ({
      features: [
        ...(cylinderDoc(5, 20).features as Dict[]),
        surfaceMark([skin], { type: 'thread', nominal, pitch }),
      ],
    })
    expect(h.res(h.run(shaftDoc(10, 1.5)), 'sm1').solver_warning).toBeUndefined()
    const wide = h.run(shaftDoc(8, 1.25))
    expect(String(h.res(wide, 'sm1').solver_warning)).toContain('shaft')
    expect(String(h.res(wide, 'sm1').solver_warning)).toContain('wider')
    const narrow = h.run(shaftDoc(12, 1.75))
    expect(String(h.res(narrow, 'sm1').solver_warning)).toContain('shaft')
    expect(String(h.res(narrow, 'sm1').solver_warning)).toContain('narrower')

    const doc = cylinderDoc(5, 20, 2.5)
    const baseBore = h.run(doc)
    const inner = facesOf(h, baseBore, 'body_ex1', 'cylinderface')[0]
    const boreDoc = (nominal: number, pitch: number): Dict => ({
      features: [
        ...(doc.features as Dict[]),
        surfaceMark([inner], { type: 'thread', nominal, pitch }),
      ],
    })
    expect(h.res(h.run(boreDoc(6, 1)), 'sm1').solver_warning).toBeUndefined()
    const narrowBore = h.run(boreDoc(7, 1))
    expect(String(h.res(narrowBore, 'sm1').solver_warning)).toContain('bore')
    expect(String(h.res(narrowBore, 'sm1').solver_warning)).toContain('narrower')
    const wideBore = h.run(boreDoc(4, 0.7))
    expect(String(h.res(wideBore, 'sm1').solver_warning)).toContain('bore')
    expect(String(h.res(wideBore, 'sm1').solver_warning)).toContain('wider')
    expect(JSON.stringify((boreDoc(6, 1).features as Dict[]).at(-1))).not.toContain('diameter')
  })

  it('accepts free sizes and refuses a non-positive pitch or one not below the nominal', () => {
    const { skin } = shaftBase()
    for (const mark of [
      { type: 'thread', nominal: 7, pitch: 1 },
      { type: 'thread', nominal: 10, pitch: 0.75 },
      { type: 'thread', nominal: 7, pitch: 1, name: 'G 1/4' },
    ]) {
      const result = h.run({
        features: [
          ...(cylinderDoc(5, 20).features as Dict[]),
          surfaceMark([skin], mark),
        ],
      })
      expect(h.res(result, 'sm1').status).toBe('ok')
      expect(sitesOf(h, result, 'sm1')[0].mark).toEqual(mark)
    }
    for (const mark of [
      { type: 'thread', nominal: 10, pitch: 0 },
      { type: 'thread', nominal: 10, pitch: 10 },
      { type: 'thread', nominal: 10, pitch: 11 },
    ]) {
      const result = h.run({
        features: [
          ...(cylinderDoc(5, 20).features as Dict[]),
          surfaceMark([skin], mark),
        ],
      })
      expect(h.res(result, 'sm1').status).toBe('exception')
    }
  })

  it('converts the pitch and length in an inch document', () => {
    const r = 5 / MM_PER_INCH
    const hgt = 20 / MM_PER_INCH
    const base = h.run(cylinderDoc(r, hgt), { lengthUnit: 'inch' })
    const skin = facesOf(h, base, 'body_ex1', 'cylinderface')[0]
    const result = h.run({
      features: [
        ...(cylinderDoc(r, hgt).features as Dict[]),
        surfaceMark([skin], { type: 'thread', nominal: 10, pitch: 1.5 }),
      ],
    }, { lengthUnit: 'inch' })
    expect(h.res(result, 'sm1').status, String(h.res(result, 'sm1').exception)).toBe('ok')
    const [site] = sitesOf(h, result, 'sm1')
    expect(site.radius).toBeCloseTo(r, 9)
    expect(site.length).toBeCloseTo(hgt, 9)
    expect(reportOf(h, result, 'sm1').faces[0]).toMatchObject({
      external: true, diameter: 10, proposed: { nominal: 10, pitch: 1.5 },
    })
    const shades = collectMarkSites(
      [{ id: 'sm1', kind: 'surface_mark' }],
      resultsOf(result),
      'inch',
    )
    expect(shades).not.toBeNull()
    const shade = [...shades!.values()][0]
    expect(shade.pitch).toBeCloseTo(1.5 / MM_PER_INCH, 9)
    expect(shade.length).toBeCloseTo(hgt, 9)
    expect(shade.wall).toBeCloseTo(r, 9)
    expect(shade.minor).toBeCloseTo(8.5 / MM_PER_INCH / 2, 9)
    expect(shade.major).toBeCloseTo(10 / MM_PER_INCH / 2, 9)
    expect(shade.name).toBe('M10x1.5')
  })

  it('replaces a tapped hole\'s thread and deleting the mark brings it back', () => {
    const doc = cylinderDoc(5, 20)
    // A point sketch at the bottom face's centre for a hole that threads its
    // bore up the shaft.
    const holeFeatures = (): Dict[] => [
      ...(doc.features as Dict[]),
      {
        id: 'skh', kind: 'sketch', label: 'Hole sketch', plane: '@builtin_plane_top',
        entities: [{ id: 'p1', kind: 'point' }], initial: { p1: [0, 0] }, constraints: [],
      },
      {
        id: 'ho1', kind: 'hole',
        hole: {
          sketch: '@skh', diameter: 5, depth_mode: 'through_all', direction: 'normal',
          target: '@body_ex1', thread: { nominal: 6, pitch: 1 },
        },
      },
    ]
    const holeResult = h.run({ features: holeFeatures() })
    expect(h.res(holeResult, 'ho1').status, String(h.res(holeResult, 'ho1').exception)).toBe('ok')
    const boreWall = sitesOf(h, holeResult, 'ho1')[0].wall_uuids[0]
    expect(boreWall).toBeDefined()
    // The bore's face query from the body identifies the wall to the surface mark.
    const boreQuery = facesOf(h, holeResult, 'body_ex1', 'cylinderface')
      .find((query) => query.includes(boreWall))
    expect(boreQuery).toBeDefined()

    const marked = h.run({
      features: [
        ...holeFeatures(),
        surfaceMark([boreQuery!], { type: 'thread', nominal: 8, pitch: 1.25 }),
      ],
    })
    expect(h.res(marked, 'sm1').status, String(h.res(marked, 'sm1').exception)).toBe('ok')
    const after = markSitesAfter(
      ['ex1', 'cut1', 'skh', 'ho1', 'sm1'].map((id) => ({ id })),
      resultsOf(marked),
    )
    const onBore = after.filter((site) => site.wall_uuids.includes(boreWall))
    expect(onBore).toHaveLength(1)
    expect(onBore[0].mark).toEqual({ type: 'thread', nominal: 8, pitch: 1.25 })

    const without = markSitesAfter(
      ['ex1', 'cut1', 'skh', 'ho1'].map((id) => ({ id })),
      resultsOf(holeResult),
    )
    const restored = without.filter((site) => site.wall_uuids.includes(boreWall))
    expect(restored).toHaveLength(1)
    expect(restored[0].mark).toEqual({ type: 'thread', nominal: 6, pitch: 1 })
  })

  it('marks the shank of a filleted and chamfered revolved screw, proposing its diameter', () => {
    // Head radius 6 from y 0..5, shank radius 2.5 from y 5..25: the user's
    // turned screw, with a fillet at the head seat and a chamfer at the tip.
    const profile = pinnedPoly('skp', [[0, 0], [6, 0], [6, 5], [2.5, 5], [2.5, 25], [0, 25]])
    const make = (extra: Dict[] = []): Dict => ({
      features: [
        axisSketch(), profile,
        { id: 'rv1', kind: 'revolve', revolve: { sketch: '@skp', angle: 360, axis: '@skax/ax', operation: 'new' } },
        ...extra,
      ],
    })
    const base = h.run(make())
    expect(h.res(base, 'rv1').status, String(h.res(base, 'rv1').exception)).toBe('ok')
    const part = h.part(base, 'body_rv1') as {
      edges: Array<{ kind: string; center?: number[]; radius?: number }>
      edge_queries: string[]
    }
    const edgeAt = (y: number, radius: number): string => {
      const index = part.edges.findIndex((edge) =>
        edge.kind === 'circle' && Math.abs((edge.center?.[1] ?? -1) - y) < 1e-6 &&
        Math.abs((edge.radius ?? -1) - radius) < 1e-6)
      expect(index, `circle edge at y=${y}, r=${radius}`).toBeGreaterThanOrEqual(0)
      return part.edge_queries[index]
    }
    const finishedFeatures: Dict[] = [
      { id: 'fi1', kind: 'fillet', fillet: { edges: [edgeAt(5, 2.5)], radius: 1 } },
      { id: 'ch1', kind: 'chamfer', chamfer: { edges: [edgeAt(25, 2.5)], distance: 1 } },
    ]
    const finished = h.run(make(finishedFeatures))
    expect(h.res(finished, 'fi1').status, String(h.res(finished, 'fi1').exception)).toBe('ok')
    expect(h.res(finished, 'ch1').status, String(h.res(finished, 'ch1').exception)).toBe('ok')
    const cylinders = facesOf(h, finished, 'body_rv1', 'cylinderface')
    expect(cylinders).toHaveLength(2)
    const shank = cylinders[0]
    const marked = h.run(make([
      ...finishedFeatures,
      surfaceMark([shank], { type: 'thread', nominal: 5, pitch: 0.8 }),
    ]))
    expect(h.res(marked, 'sm1').status, String(h.res(marked, 'sm1').exception)).toBe('ok')
    const [site] = sitesOf(h, marked, 'sm1')
    expect(site).toMatchObject({
      external: true,
      mark: { type: 'thread', nominal: 5, pitch: 0.8 },
    })
    expect(site.radius).toBeCloseTo(2.5, 9)
    // The fillet and chamfer shorten the shank from 20 to 18.
    expect(site.length).toBeCloseTo(18, 6)
    expect(reportOf(h, marked, 'sm1').faces[0]).toMatchObject({
      external: true,
      diameter: 5,
      proposed: { nominal: 5, pitch: 0.8 },
    })
    const finishedPart = h.part(finished, 'body_rv1')
    const markedPart = h.part(marked, 'body_rv1')
    expect(markedPart.mesh).toEqual(finishedPart.mesh)
    expect(markedPart.edges).toEqual(finishedPart.edges)
    expect(markedPart.modified_by).toEqual(finishedPart.modified_by)
    expect(partVolume(h, marked, 'sm1', 'body_rv1'))
      .toBeCloseTo(partVolume(h, finished, 'ch1', 'body_rv1'), 9)
  })

  it('carries a shaft mark through mirror, pattern, move and derive', () => {
    const base = cylinderDoc(5, 20)
    const { skin } = shaftBase()
    const mark = { type: 'thread', nominal: 10, pitch: 1.5 }
    const markFeature = surfaceMark([skin], mark)
    const faceUuids = (result: BuildResponse, fid: string): Set<string> => {
      const store = result._build_state!.checkpoints[fid].body_store_snapshot as Record<string, PartSolid>
      return new Set(Object.values(store).
        flatMap(part => part.face_uuids ?? []).
        filter((uuid): uuid is string => uuid !== null))
    }

    const plane = { id: 'pl1', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_right', offset: 10 } }
    const mirrored = h.run({
      features: [
        ...(base.features as Dict[]), plane, markFeature,
        { id: 'mi1', kind: 'mirror', mirror: { body: '@body_ex1', plane: '@pl1', keep_original: true, merge: false } },
      ],
    })
    expect(h.res(mirrored, 'mi1').status, String(h.res(mirrored, 'mi1').exception)).toBe('ok')
    const [mirrorSite] = sitesOf(h, mirrored, 'mi1')
    expect(mirrorSite).toMatchObject({ external: true, mark, radius: 5, length: 20 })
    expect(mirrorSite.center[0]).toBeCloseTo(20, 6)
    expect(Math.abs(mirrorSite.axis[1])).toBeCloseTo(1, 6)
    for (const uuid of mirrorSite.wall_uuids) expect(faceUuids(mirrored, 'mi1').has(uuid)).toBe(true)

    const patterned = h.run({
      features: [
        ...(base.features as Dict[]), markFeature,
        {
          id: 'lp1', kind: 'linear_pattern',
          linear_pattern: { subject: 'body', source_body: '@body_ex1', operation: 'new', count: 2, pitch: 10, direction: [1, 0, 0] },
        },
      ],
    })
    expect(h.res(patterned, 'lp1').status, String(h.res(patterned, 'lp1').exception)).toBe('ok')
    const [patternSite] = sitesOf(h, patterned, 'lp1')
    expect(patternSite).toMatchObject({ external: true, mark, radius: 5, length: 20 })
    expect(patternSite.center[0]).toBeCloseTo(10, 6)
    for (const uuid of patternSite.wall_uuids) expect(faceUuids(patterned, 'lp1').has(uuid)).toBe(true)

    const moved = h.run({
      features: [
        ...(base.features as Dict[]), markFeature,
        { id: 'tr1', kind: 'transform', transform: { bodies: ['@body_ex1'], operation: 'replace', translation: [10, 0, 0] } },
      ],
    })
    expect(h.res(moved, 'tr1').status, String(h.res(moved, 'tr1').exception)).toBe('ok')
    const [moveSite] = sitesOf(h, moved, 'tr1')
    expect(moveSite).toMatchObject({ external: true, mark, radius: 5, length: 20 })
    expect(moveSite.center[0]).toBeCloseTo(10, 6)
    for (const uuid of moveSite.wall_uuids) expect(faceUuids(moved, 'tr1').has(uuid)).toBe(true)

    const sourceSpec = {
      ...base,
      features: [...(base.features as Dict[]), markFeature],
    }
    const sourceHarness = extrudeTestHarness()
    const sourceBuilt = sourceHarness.run(sourceSpec)
    const sourceStore = sourceBuilt._build_state!.checkpoints.sm1.body_store_snapshot as Record<string, PartSolid>
    const sourceMarks = markSitesAfter(
      [{ id: 'ex1' }, { id: 'sm1' }],
      resultsOf(sourceBuilt),
    )
    const lookup: DerivedSourceLookup = {
      get: (id) => id === 'src' ? {
        docId: 'src', key: 'shaft-mark', name: 'Shaft', lengthUnit: 'mm',
        solids: sourceStore, table: sourceHarness.table, marks: sourceMarks,
      } : undefined,
    }
    const derived = h.run({
      features: [{ id: 'dv1', kind: 'derive_part', derive_part: { source: 'src', operation: 'new', targets: [] } }],
    }, { derivedSources: lookup })
    expect(h.res(derived, 'dv1').status, String(h.res(derived, 'dv1').exception)).toBe('ok')
    const [deriveSite] = sitesOf(h, derived, 'dv1')
    expect(deriveSite).toMatchObject({ external: true, mark, radius: 5, length: 20 })
    for (const uuid of deriveSite.wall_uuids) expect(faceUuids(derived, 'dv1').has(uuid)).toBe(true)
  })

  it('keeps thread names and shades free sizes and UNC marks on real geometry', () => {
    const { skin } = shaftBase()
    const build = (mark: Dict): BuildResponse => h.run({
      features: [...(cylinderDoc(5, 20).features as Dict[]), surfaceMark([skin], mark)],
    })
    for (const { mark, name, minor, major, pitch } of [
      { mark: { type: 'thread', nominal: 7, pitch: 1 }, name: 'M7x1', minor: 3, major: 3.5, pitch: 1 },
      { mark: { type: 'thread', nominal: 10, pitch: 0.75 }, name: 'M10x0.75', minor: 4.625, major: 5, pitch: 0.75 },
      { mark: { type: 'thread', nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' }, name: '1/4-20 UNC', minor: 5.1054 / 2, major: 6.35 / 2, pitch: 1.27 },
      { mark: { type: 'thread', nominal: 7, pitch: 1, name: 'G 1/4' }, name: 'G 1/4', minor: 3, major: 3.5, pitch: 1 },
    ]) {
      const result = build(mark)
      expect(h.res(result, 'sm1').status, String(h.res(result, 'sm1').exception)).toBe('ok')
      expect(sitesOf(h, result, 'sm1')[0].mark).toEqual(mark)
      const sites = collectMarkSites([{ id: 'sm1', kind: 'surface_mark' }], resultsOf(result), 'mm')
      expect(sites).not.toBeNull()
      const shade = [...sites!.values()][0]
      expect(shade.name).toBe(name)
      expect(shade.minor).toBeCloseTo(minor, 6)
      expect(shade.major).toBeCloseTo(major, 6)
      expect(shade.pitch).toBeCloseTo(pitch, 9)
      const mesh = h.part(result, 'body_ex1').mesh as Mesh3D
      expect(markedFaces(mesh, sites)!.some((site) => site !== null)).toBe(true)
    }
  })

  it('marks a knurl for every pattern, names it, refuses pitch zero and changes no geometry', () => {
    const { result: base, skin } = shaftBase()
    const basePart = h.part(base, 'body_ex1')
    for (const [pattern, din] of [
      ['straight', 'RAA'],
      ['diagonal_left', 'RBL'],
      ['diagonal_right', 'RBR'],
      ['diamond', 'RGE'],
    ] as const) {
      const mark = { type: 'knurl', pattern, pitch: 0.8 }
      const result = h.run({
        features: [
          ...(cylinderDoc(5, 20).features as Dict[]),
          surfaceMark([skin], mark),
        ],
      })
      expect(h.res(result, 'sm1').status, String(h.res(result, 'sm1').exception)).toBe('ok')
      const [site] = sitesOf(h, result, 'sm1')
      expect(site).toMatchObject({ external: true, mark, radius: 5, length: 20 })
      expect(reportOf(h, result, 'sm1').faces[0]).toMatchObject({ external: true, diameter: 10 })
      expect(reportOf(h, result, 'sm1').faces[0].proposed).toBeUndefined()
      expect(h.res(result, 'sm1').solver_warning).toBeUndefined()
      const shade = [...collectMarkSites([{ id: 'sm1', kind: 'surface_mark' }], resultsOf(result), 'mm')!.values()][0]
      expect(shade.name).toBe(`DIN 82 ${din} 0.8`)
      expect(shade.minor).toBeCloseTo(shade.wall, 9)
      expect(shade.major).toBeCloseTo(shade.wall, 9)
      const markedPart = h.part(result, 'body_ex1')
      expect(markedPart.mesh).toEqual(basePart.mesh)
      expect(markedPart.modified_by).toEqual(basePart.modified_by)
      expect(partVolume(h, result, 'sm1', 'body_ex1'))
        .toBeCloseTo(partVolume(h, base, 'ex1', 'body_ex1'), 9)
    }
    const named = h.run({
      features: [
        ...(cylinderDoc(5, 20).features as Dict[]),
        surfaceMark([skin], { type: 'knurl', pattern: 'diamond', pitch: 0.8, name: 'Cross knurl 32 TPI' }),
      ],
    })
    expect(h.res(named, 'sm1').status).toBe('ok')
    const namedShade = [...collectMarkSites([{ id: 'sm1' }], resultsOf(named), 'mm')!.values()][0]
    expect(namedShade.name).toBe('Cross knurl 32 TPI')
    for (const mark of [
      { type: 'knurl', pattern: 'diamond', pitch: 0 },
      { type: 'knurl', pattern: 'diamond', pitch: -1 },
      { type: 'knurl', pattern: 'bogus', pitch: 0.8 },
      { type: 'knurl', pattern: 'diamond', pitch: 0.8, nominal: 6 },
    ]) {
      const result = h.run({
        features: [
          ...(cylinderDoc(5, 20).features as Dict[]),
          surfaceMark([skin], mark),
        ],
      })
      expect(h.res(result, 'sm1').status, JSON.stringify(mark)).toBe('exception')
    }
  })

  it('keeps one mark per face when a knurl replaces a thread and the other way round', () => {
    const { skin } = shaftBase()
    const features = (marks: Dict[]): Dict[] => [...(cylinderDoc(5, 20).features as Dict[]), ...marks]
    const knurl = surfaceMark([skin], { type: 'knurl', pattern: 'diamond', pitch: 0.8 }, {}, 'sm1')
    const thread = surfaceMark([skin], { type: 'thread', nominal: 10, pitch: 1.5 }, {}, 'sm2')
    const knurlThenThread = h.run({ features: features([knurl, thread]) })
    expect(h.res(knurlThenThread, 'sm2').status).toBe('ok')
    const threadWins = markSitesAfter([{ id: 'ex1' }, { id: 'sm1' }, { id: 'sm2' }], resultsOf(knurlThenThread))
    expect(threadWins).toHaveLength(1)
    expect(threadWins[0].mark).toEqual({ type: 'thread', nominal: 10, pitch: 1.5 })
    const threadOnly = markSitesAfter([{ id: 'ex1' }, { id: 'sm1' }], resultsOf(knurlThenThread))
    expect(threadOnly).toHaveLength(1)
    expect(threadOnly[0].mark).toEqual({ type: 'knurl', pattern: 'diamond', pitch: 0.8 })

    const threadThenKnurl = h.run({
      features: features([
        surfaceMark([skin], { type: 'thread', nominal: 10, pitch: 1.5 }, {}, 'sm1'),
        surfaceMark([skin], { type: 'knurl', pattern: 'diamond', pitch: 0.8 }, {}, 'sm2'),
      ]),
    })
    expect(h.res(threadThenKnurl, 'sm2').status).toBe('ok')
    const knurlWins = markSitesAfter([{ id: 'ex1' }, { id: 'sm1' }, { id: 'sm2' }], resultsOf(threadThenKnurl))
    expect(knurlWins).toHaveLength(1)
    expect(knurlWins[0].mark).toEqual({ type: 'knurl', pattern: 'diamond', pitch: 0.8 })
    const restored = markSitesAfter([{ id: 'ex1' }, { id: 'sm1' }], resultsOf(threadThenKnurl))
    expect(restored).toHaveLength(1)
    expect(restored[0].mark).toEqual({ type: 'thread', nominal: 10, pitch: 1.5 })
  })

  it('carries a knurl mark through mirror, pattern, move and derive', () => {
    const base = cylinderDoc(5, 20)
    const { skin } = shaftBase()
    const mark = { type: 'knurl', pattern: 'diamond', pitch: 0.8 }
    const markFeature = surfaceMark([skin], mark)
    const plane = { id: 'pl1', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_right', offset: 10 } }
    const mirrored = h.run({
      features: [
        ...(base.features as Dict[]), plane, markFeature,
        { id: 'mi1', kind: 'mirror', mirror: { body: '@body_ex1', plane: '@pl1', keep_original: true, merge: false } },
      ],
    })
    expect(h.res(mirrored, 'mi1').status, String(h.res(mirrored, 'mi1').exception)).toBe('ok')
    expect(sitesOf(h, mirrored, 'mi1')[0]).toMatchObject({ external: true, mark, radius: 5, length: 20 })
    const copied = h.run({
      features: [
        ...(base.features as Dict[]), markFeature,
        { id: 'tr1', kind: 'transform', transform: { bodies: ['@body_ex1'], operation: 'new', translation: [20, 0, 0] } },
      ],
    })
    expect(h.res(copied, 'tr1').status, String(h.res(copied, 'tr1').exception)).toBe('ok')
    expect(sitesOf(h, copied, 'tr1')[0]).toMatchObject({ external: true, mark, radius: 5, length: 20 })
    const sourceSpec = { ...base, features: [...(base.features as Dict[]), markFeature] }
    const sourceHarness = extrudeTestHarness()
    const sourceBuilt = sourceHarness.run(sourceSpec)
    const sourceStore = sourceBuilt._build_state!.checkpoints.sm1.body_store_snapshot as Record<string, PartSolid>
    const sourceMarks = markSitesAfter([{ id: 'ex1' }, { id: 'sm1' }], resultsOf(sourceBuilt))
    const lookup: DerivedSourceLookup = {
      get: (id) => id === 'src' ? {
        docId: 'src', key: 'knurl', name: 'Shaft', lengthUnit: 'mm',
        solids: sourceStore, table: sourceHarness.table, marks: sourceMarks,
      } : undefined,
    }
    const derived = h.run({
      features: [{ id: 'dv1', kind: 'derive_part', derive_part: { source: 'src', operation: 'new', targets: [] } }],
    }, { derivedSources: lookup })
    expect(h.res(derived, 'dv1').status, String(h.res(derived, 'dv1').exception)).toBe('ok')
    expect(sitesOf(h, derived, 'dv1')[0]).toMatchObject({ external: true, mark, radius: 5, length: 20 })
  })

  it('keeps a named thread on the Hole tool too', () => {
    const result = h.run({
      features: [
        ...(cylinderDoc(5, 20).features as Dict[]),
        {
          id: 'skh', kind: 'sketch', label: 'Hole sketch', plane: '@builtin_plane_top',
          entities: [{ id: 'p1', kind: 'point' }], initial: { p1: [0, 0] }, constraints: [],
        },
        {
          id: 'ho1', kind: 'hole',
          hole: {
            sketch: '@skh', diameter: 5, depth_mode: 'through_all', direction: 'normal',
            target: '@body_ex1', thread: { nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' },
          },
        },
      ],
    })
    expect(h.res(result, 'ho1').status, String(h.res(result, 'ho1').exception)).toBe('ok')
    const [site] = sitesOf(h, result, 'ho1')
    expect(site.mark).toEqual({ type: 'thread', nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' })
    const sites = collectMarkSites([{ id: 'ho1', kind: 'hole' }], resultsOf(result), 'mm')
    expect([...sites!.values()][0].name).toBe('1/4-20 UNC')
  })
})
