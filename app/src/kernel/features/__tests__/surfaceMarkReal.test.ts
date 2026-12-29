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
import type { MarkSiteData, SketchData, ThreadDisplayData } from '@/types/cad'
import { collectMarkSites, markSitesAfter } from '../../markSites'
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
        surfaceMark([inner], { type: 'thread', nominal: 6, pitch: 1 }),
        surfaceMark([outer], { type: 'thread', nominal: 10, pitch: 1.5 }, {}, 'sm2'),
      ],
    })
    const [innerSite] = sitesOf(h, result, 'sm1')
    const [outerSite] = sitesOf(h, result, 'sm2')
    expect(innerSite).toMatchObject({ external: false, mark: { type: 'thread', nominal: 6, pitch: 1 } })
    expect(innerSite.radius).toBeCloseTo(2.5, 9)
    expect(innerSite.length).toBeCloseTo(20, 9)
    expect(outerSite).toMatchObject({ external: true, mark: { type: 'thread', nominal: 10, pitch: 1.5 } })
    expect(outerSite.radius).toBeCloseTo(5, 9)
    expect(reportOf(h, result, 'sm1').faces[0]).toMatchObject({
      external: false, diameter: 5, proposed: { nominal: 6, pitch: 1 },
    })
    expect(reportOf(h, result, 'sm2').faces[0]).toMatchObject({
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
    const bodyIds = h.res(base, 'imp').body_ids as string[]
    const skin = facesOf(h, base, bodyIds[0], 'cylinderface')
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
})
