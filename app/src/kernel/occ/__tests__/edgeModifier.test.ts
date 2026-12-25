// Unit test for the L16 merge-collision refusal in edgeModifier.extractNames.
//
// Two old NAMED faces that both Modified() to the same new face (a blend
// absorbing a sliver) must not silently drop one UUID: the second write would
// overwrite the first, and which one survives would be topology order, not
// construction order. The fix drops both and lets nameFacesFromNeighbours mint
// a name from the surviving neighbourhood; a third face that also modifies to
// the same output must not re-claim the cancelled key.
//
// extractNames is driven with a fake OCC module and a maker double whose
// Modified() returns the same face for every input, so no OCC module is
// needed.

import { describe, it, expect } from 'vitest'
import { DisposeScope, drainList } from '../disposeScope'
import { extractNames, applyChamferWithDiff, type ChamferKind, type NewNames, type OldNames } from '../edgeModifier'
import { emptyBrepDiff } from '../../types3d'
import { mintFaceUuid, mintPieceUuid, filletFacePath } from '../../constructionName'
import { SubShapeIndexMap } from '../primitives'
import { SubShapeMap } from '../subshapeIdentity'
import type { OccModule, OccShape, OccSubShape, OccEdgeModifierMaker } from '../occTypes'

type Vec3 = [number, number, number]

const pnt = (v: Vec3) => ({
  X: () => v[0],
  Y: () => v[1],
  Z: () => v[2],
  delete: () => {},
})

// A face double carrying the geometry faceCentroid/faceNormal read, plus the
// topological identity builtGh needs (identity IsSame: each face is its own
// built-solid twin). A constant HashCode forces every face into one
// SubShapeIndexMap bucket, which the IsSame confirm then splits apart.
function makeFace(centroid: Vec3, normal: Vec3, area = 4): OccShape {
  const face = {
    centroid,
    normal,
    area,
    IsSame: (other: unknown): boolean => other === face,
    HashCode: () => 1,
    Orientation_1: () => ({ value: 0 }),  // FORWARD
    delete: () => {},
  }
  return face as unknown as OccShape
}

// A straight-edge double: edgeToGeom reads the curve adaptor's type and its
// two endpoint values, so a line needs nothing but start/end and identity.
function makeLineEdge(start: Vec3, end: Vec3): OccShape {
  const edge = {
    start,
    end,
    IsSame: (other: unknown): boolean => other === edge,
    HashCode: () => 1,
    delete: () => {},
  }
  return edge as unknown as OccShape
}

// A TopTools_ListOfShape double. drainList reads Size once, then First_1 +
// RemoveFirst per element, so the head must advance under RemoveFirst.
function makeList(items: OccShape[]): {
  Size: () => number
  First_1: () => OccShape
  RemoveFirst: () => void
  delete: () => void
} {
  let i = 0
  return {
    Size: () => items.length - i,
    First_1: () => items[i],
    RemoveFirst: () => {
      i++
    },
    delete: () => {},
  }
}

// The minimal OCC surface extractNames touches: shape explorer, face casts,
// centroid props and surface-normal props. New shapes hold `faces`; faces hold
// `edges` (empty here: the merged face is left unnamed, so no edge geometry is
// ever read).
function makeOcc(): OccModule {
  const E = {
    TopAbs_VERTEX: { value: 0 },
    TopAbs_EDGE: { value: 1 },
    TopAbs_FACE: { value: 3 },
    TopAbs_SHAPE: { value: 8 },
  }
  return {
    TopAbs_ShapeEnum: E,
    TopAbs_Orientation: { TopAbs_FORWARD: { value: 0 }, TopAbs_REVERSED: { value: 1 } },
    TopoDS: {
      Face_1: (s: OccShape) => s,
      Edge_1: (s: OccShape) => s,
    },
    BRepTools: { OuterWire: (face: OccShape) => face },
    TopExp_Explorer_2: function (shape: OccShape, kind: object) {
      const holder = shape as unknown as { faces?: OccShape[]; edges?: OccShape[] }
      const items = kind === E.TopAbs_FACE ? holder.faces ?? [] : holder.edges ?? []
      let i = 0
      return {
        More: () => i < items.length,
        Next: () => {
          i++
        },
        Current: () => items[i],
        delete: () => {},
      }
    },
    GProp_GProps_1: function () {
      return {
        centroid: [0, 0, 0] as Vec3,
        area: 1,
        CentreOfMass: function () {
          return pnt(this.centroid)
        },
        Mass: function () {
          return this.area
        },
        delete: () => {},
      }
    },
    BRepGProp: {
      SurfaceProperties_1: (face: OccShape, props: { centroid: Vec3; area: number }) => {
        const f = face as unknown as { centroid: Vec3; area?: number }
        props.centroid = f.centroid
        props.area = f.area ?? 1
      },
    },
    GeomAbs_CurveType: { GeomAbs_Line: { value: 0 }, GeomAbs_Circle: { value: 1 } },
    BRepAdaptor_Curve_2: function (edge: OccShape) {
      const e = edge as unknown as { start: Vec3; end: Vec3 }
      return {
        GetType: () => ({ value: 0 }),  // GeomAbs_Line
        FirstParameter: () => 0,
        LastParameter: () => 1,
        Value: (u: number) => pnt(u < 0.5 ? e.start : e.end),
        delete: () => {},
      }
    },
    BRepAdaptor_Surface_2: function (face: OccShape) {
      return {
        face,
        FirstUParameter: () => 0,
        LastUParameter: () => 1,
        FirstVParameter: () => 0,
        LastVParameter: () => 1,
        delete: () => {},
      }
    },
    BRepLProp_SLProps_1: function (adaptor: { face: OccShape }) {
      return {
        IsNormalDefined: () => true,
        Normal: () => pnt((adaptor.face as unknown as { normal: Vec3 }).normal),
        delete: () => {},
      }
    },
  } as unknown as OccModule
}

// A maker double: every named old face reports Modified() to the single merged
// output, the blend-absorbs-a-sliver shape the L16 fix is about.
function makeMaker(merged: OccShape): OccEdgeModifierMaker {
  return {
    IsDeleted: () => false,
    Modified: () => ({
      Size: () => 1,
      First_1: () => merged,
      RemoveFirst: () => {},
      delete: () => {},
    }),
    Generated: () => ({ Size: () => 0, delete: () => {} }),
    Add_2: () => {},
    Add_3: () => {},
    AddDA: () => {},
    Build: () => {},
    IsDone: () => true,
    Shape: () => merged,
    delete: () => {},
  } as unknown as OccEdgeModifierMaker
}

// Name `uuids[i]` on old face i, then run the name transfer into a new shape
// that holds only `newFace`.
function run(oldFaces: OccShape[], newFace: OccShape, uuids: string[], maker = makeMaker(newFace)): NewNames {
  const oc = makeOcc()
  const scope = new DisposeScope()
  const old: OldNames = {
    createdBy: 'fillet1',
    faceNames: new SubShapeMap(),
    edgeNames: new SubShapeMap(),
    faceAncestry: {},
    edgeAncestry: {},
    capAncestry: {},
  }
  oldFaces.forEach((f, i) => {
    old.faceNames.set(f as OccSubShape, uuids[i])
    old.faceAncestry[uuids[i]] = ['extrude1']
  })
  // Mirror applyEdgeModifier's shared Modified() drain: one drain per old face,
  // keyed through a SubShapeIndexMap.
  const oldFaceIdx = new SubShapeIndexMap()
  oldFaces.forEach((f, i) => oldFaceIdx.set(f as OccSubShape, i))
  const oldFaceModified = new Map<number, OccShape[]>()
  for (const f of oldFaces) {
    oldFaceModified.set(oldFaceIdx.get(f as OccSubShape), drainList(scope, maker.Modified(f)))
  }
  return extractNames(
    oc,
    scope,
    maker,
    { faces: [newFace] } as unknown as OccShape,
    [],
    old,
    oldFaces,
    [newFace],
    oldFaceIdx,
    oldFaceModified,
  )
}

describe('extractNames face-merge collision', () => {
  it('assigns the name when one face modifies to one output', () => {
    const merged = makeFace([0, 0, 0], [0, 0, 1])
    const res = run([makeFace([-1, -1, 0], [0, 0, 1])], merged, ['uuid_A'])
    expect(res.faceNames.get(merged as OccSubShape)).toBe('uuid_A')
    expect(res.faceAncestry['uuid_A']).toEqual(['extrude1'])
  })

  it('drops both names when two named faces merge into one', () => {
    const merged = makeFace([0, 0, 0], [0, 0, 1])
    const res = run(
      [makeFace([-1, -1, 0], [0, 0, 1]), makeFace([1, 1, 0], [0, 0, 1])],
      merged,
      ['uuid_A', 'uuid_B'],
    )
    expect(res.faceNames.size).toBe(0)
    expect(Object.keys(res.faceAncestry)).toHaveLength(0)
  })

  it('lets no third face re-claim a key the collision already cancelled', () => {
    const merged = makeFace([0, 0, 0], [0, 0, 1])
    const res = run(
      [
        makeFace([-1, -1, 0], [0, 0, 1]),
        makeFace([1, 1, 0], [0, 0, 1]),
        makeFace([0, 2, 0], [0, 0, 1]),
      ],
      merged,
      ['uuid_A', 'uuid_B', 'uuid_C'],
    )
    expect(res.faceNames.get(merged as OccSubShape)).toBeUndefined()
    expect(res.faceAncestry['uuid_C']).toBeUndefined()
    expect(res.faceNames.size).toBe(0)
  })

  it('keeps a named face when the IsDeleted probe throws', () => {
    // A throwing history probe is not evidence of deletion: treating the throw
    // as "deleted" would silently drop the face's construction UUID and evict
    // every pick stored against it.
    const merged = makeFace([0, 0, 0], [0, 0, 1])
    const maker = makeMaker(merged)
    ;(maker as unknown as { IsDeleted: () => boolean }).IsDeleted = () => {
      throw new Error('history unavailable')
    }
    const res = run([makeFace([-1, -1, 0], [0, 0, 1])], merged, ['uuid_A'], maker)
    expect(res.faceNames.get(merged as OccSubShape)).toBe('uuid_A')
    expect(res.faceAncestry['uuid_A']).toEqual(['extrude1'])
  })
})

// Build an OldNames map keyed on the faces/edges the caller names, and run the
// name transfer. `newShapeFaces` are the faces the built solid exposes;
// `newFaces` is the same set as extractNames receives it. The maker's
// Modified() is drained once per old face, mirroring applyEdgeModifier.
function runExtract(opts: {
  oc: OccModule
  maker: OccEdgeModifierMaker
  oldFaces: OccShape[]
  oldFaceNames: [OccShape, string][]
  newShapeFaces: OccShape[]
  newFaces: OccShape[]
  modifiedEdges?: OccShape[]
  oldEdgeNames?: [OccShape, string][]
}): NewNames {
  const scope = new DisposeScope()
  try {
    const mapOf = (pairs: [OccShape, string][]): SubShapeMap<string> => {
      const m = new SubShapeMap<string>()
      for (const [s, uuid] of pairs) m.set(s as OccSubShape, uuid)
      return m
    }
    const old: OldNames = {
      createdBy: 'fillet1',
      faceNames: mapOf(opts.oldFaceNames),
      edgeNames: mapOf(opts.oldEdgeNames ?? []),
      faceAncestry: {},
      edgeAncestry: {},
      capAncestry: {},
    }
    for (const [, uuid] of opts.oldFaceNames) old.faceAncestry[uuid] = ['extrude1']
    for (const [, uuid] of opts.oldEdgeNames ?? []) old.edgeAncestry[uuid] = ['extrude1']
    const oldFaceIdx = new SubShapeIndexMap()
    opts.oldFaces.forEach((f, i) => oldFaceIdx.set(f as OccSubShape, i))
    const oldFaceModified = new Map<number, OccShape[]>()
    for (const f of opts.oldFaces) {
      oldFaceModified.set(oldFaceIdx.get(f as OccSubShape), drainList(scope, opts.maker.Modified(f)))
    }
    return extractNames(
      opts.oc,
      scope,
      opts.maker,
      { faces: opts.newShapeFaces } as unknown as OccShape,
      opts.modifiedEdges ?? [],
      old,
      opts.oldFaces,
      opts.newFaces,
      oldFaceIdx,
      oldFaceModified,
    )
  } finally {
    scope.dispose()
  }
}

describe('extractNames split children / orphan image / generated failure', () => {
  it('mints one ordered child UUID per split sibling when a named face splits', () => {
    // A named face whose Modified() returns two children has to hand each child
    // a distinct, position-ordered UUID: a shared one would collide, and the
    // ancestral fallback would drop the face picks entirely.
    const oc = makeOcc()
    const parent = makeFace([0, 0, 0], [0, 0, 1], 4)
    const childA = makeFace([-1, 0, 0], [0, 0, 1])
    const childB = makeFace([1, 0, 0], [0, 0, 1])
    const maker = {
      ...makeMaker(childA),
      Modified: () => makeList([childA, childB]),
    } as unknown as OccEdgeModifierMaker
    const res = runExtract({
      oc,
      maker,
      oldFaces: [parent],
      oldFaceNames: [[parent, 'uuid_P']],
      newShapeFaces: [childA, childB],
      newFaces: [childA, childB],
    })
    // Nothing surrounds these two, so only their place tells them apart; which
    // place lands on which child is siblingKeys' contract, tested there.
    const expected = [mintPieceUuid('uuid_P', '|2|x0/2'), mintPieceUuid('uuid_P', '|2|x1/2')]
    expect(new Set(res.faceNames.values())).toEqual(new Set(expected))
    for (const uuid of expected) expect(res.faceAncestry[uuid]).toEqual(['extrude1'])
  })

  it('keys a Modified() image with no built-solid twin as itself, keeping the name', () => {
    // BRepFilletAPI can hand back a Modified() image the built solid does not
    // expose (an orientation/identity mismatch). The image itself must still
    // carry the UUID rather than the transfer silently dropping the face.
    const oc = makeOcc()
    const oldF = makeFace([-1, -1, 0], [0, 0, 1])
    const twin = makeFace([5, 5, 0], [0, 0, 1])
    const orphan = makeFace([9, 9, 0], [0, 0, 1])
    const res = runExtract({
      oc,
      maker: makeMaker(orphan),
      oldFaces: [oldF],
      oldFaceNames: [[oldF, 'uuid_A']],
      newShapeFaces: [twin],
      newFaces: [twin],
    })
    expect(res.faceNames.get(orphan as OccSubShape)).toBe('uuid_A')
    expect(res.faceAncestry['uuid_A']).toEqual(['extrude1'])
  })

  it('treats a throwing Generated() as no fillet faces instead of failing the transfer', () => {
    // A flaky history query on one edge must not abort the whole name transfer:
    // the face names already assigned have to survive, and no fillet UUID is
    // minted from the failed edge.
    const oc = makeOcc()
    const oldF = makeFace([-1, -1, 0], [0, 0, 1])
    const twin = makeFace([5, 5, 0], [0, 0, 1])
    const edge = makeLineEdge([0, 0, 0], [1, 0, 0])
    const maker = {
      ...makeMaker(twin),
      Generated: () => {
        throw new Error('history unavailable')
      },
    } as unknown as OccEdgeModifierMaker
    const res = runExtract({
      oc,
      maker,
      oldFaces: [oldF],
      oldFaceNames: [[oldF, 'uuid_A']],
      newShapeFaces: [twin],
      newFaces: [twin],
      modifiedEdges: [edge],
      oldEdgeNames: [[edge, 'edge_A']],
    })
    expect(res.faceNames.get(twin as OccSubShape)).toBe('uuid_A')
    expect(res.faceNames.size).toBe(1)
    expect(res.faceAncestry[mintFaceUuid(filletFacePath('fillet1', 'edge_A'))]).toBeUndefined()
  })
})

// The guard/error-classification paths of applyEdgeModifier, driven through the
// public applyChamferWithDiff wrapper with a fake OCC module and maker. No
// geometry is built: each case pins which `reason` a refusal reports, since the
// caller surfaces that string to the user and keys its partial-status handling
// on it.
type EdgeFake = OccShape & { IsSame(other: unknown): boolean }

function makeEdgeFake(): EdgeFake {
  const edge = { IsSame: (o: unknown): boolean => o === edge, delete: () => {} }
  return edge as unknown as EdgeFake
}

interface EdgeOccOptions {
  shapeIsNull?: boolean
  shapeEdges?: EdgeFake[]
  shapeFaces?: EdgeFake[]
  makeMakerThrows?: boolean
  addThrowsFor?: EdgeFake
  buildThrows?: boolean
  // Build refuses whenever any of these edges is in the maker's set. Models the
  // cast-bearing repro: the whole set fails, a single edge fails alone, and the
  // rest build together.
  buildFailsFor?: EdgeFake[]
  isDone?: boolean
  valid?: boolean | ((shape: OccShape) => boolean)
  analyzerThrows?: boolean
  isDeletedThrows?: boolean
  modifiedThrows?: boolean
  // Shape the fake ShapeFix returns; a healed shape with different topology.
  healed?: OccShape
  // The volume every GProp read reports (default 1): a collapsed build reads ~0.
  volume?: number
  // The maker's output topology (default: empty) and its Generated() history.
  builtFaces?: EdgeFake[]
  builtEdges?: EdgeFake[]
  generated?: Map<OccShape, OccShape[]>
}

// A fake face bounded by `edges`, for the explorer to walk. Exploring a face for
// faces yields the face itself, as it does in OCC.
function makeFaceFake(edges: EdgeFake[]): EdgeFake {
  const face: { IsSame(o: unknown): boolean; edges: EdgeFake[]; faces: unknown[]; delete(): void } =
    { IsSame: (o) => o === face, edges, faces: [], delete: () => {} }
  face.faces.push(face)
  return face as unknown as EdgeFake
}

// A fake TopTools_ListOfShape over `items`, as drainList consumes it.
function fakeList(items: OccShape[]) {
  const rest = [...items]
  return { Size: () => rest.length, First_1: () => rest[0], RemoveFirst: () => { rest.shift() }, delete: () => {} }
}

function makeEdgeOcc(opts: EdgeOccOptions = {}): { oc: OccModule; shape: OccShape } {
  const E = {
    TopAbs_VERTEX: { value: 0 },
    TopAbs_EDGE: { value: 1 },
    TopAbs_FACE: { value: 3 },
    TopAbs_SOLID: { value: 2 },
    TopAbs_SHAPE: { value: 8 },
  }
  const built = { faces: opts.builtFaces ?? [], edges: opts.builtEdges ?? [], delete: () => {} } as unknown as OccShape
  const makeMaker = (): OccEdgeModifierMaker => {
    const added: OccShape[] = []
    const maker = {
      Add_2: (_d: number, edge: OccShape): void => {
        if (edge === opts.addThrowsFor) throw new Error('addEdge rejected this edge')
        added.push(edge)
      },
      Add_3: (_d1: number, _d2: number, edge: OccShape): void => {
        added.push(edge)
      },
      AddDA: (_d: number, _a: number, edge: OccShape): void => {
        added.push(edge)
      },
      Build: (): void => {
        if (opts.buildThrows) throw new Error('build failed')
        if (opts.buildFailsFor?.some((bad) => added.some((e) => (e as OccSubShape).IsSame(bad as OccSubShape)))) {
          throw new Error('build failed for this edge set')
        }
      },
      IsDone: (): boolean => opts.isDone ?? true,
      Shape: (): OccShape => built,
      IsDeleted: (): boolean => {
        if (opts.isDeletedThrows) throw new Error('history probe failed')
        return false
      },
      Modified: () => {
        if (opts.modifiedThrows) throw new Error('history unavailable')
        return { Size: () => 0, delete: () => {} }
      },
      Generated: (s: OccShape) => fakeList(opts.generated?.get(s) ?? []),
      delete: () => {},
    }
    return maker as unknown as OccEdgeModifierMaker
  }
  const shape = {
    IsNull: (): boolean => opts.shapeIsNull ?? false,
    faces: opts.shapeFaces ?? [],
    edges: opts.shapeEdges ?? [],
    delete: () => {},
  } as unknown as OccShape
  const oc = {
    TopAbs_ShapeEnum: E,
    TopAbs_Orientation: { TopAbs_FORWARD: { value: 0 }, TopAbs_REVERSED: { value: 1 } },
    TopoDS: {
      Face_1: (s: OccShape) => s,
      Edge_1: (s: OccShape) => s,
      Vertex_1: (s: OccShape) => s,
    },
    TopExp_Explorer_2: function (s: OccShape, kind: object) {
      const holder = s as unknown as { faces?: OccShape[]; edges?: OccShape[] }
      const items = kind === E.TopAbs_FACE ? holder.faces ?? [] : kind === E.TopAbs_EDGE ? holder.edges ?? [] : []
      let i = 0
      return {
        More: () => i < items.length,
        Next: () => {
          i++
        },
        Current: () => items[i],
        delete: () => {},
      }
    },
    BRepFilletAPI_MakeChamfer: function () {
      if (opts.makeMakerThrows) throw new Error('maker unavailable')
      return makeMaker()
    },
    BRepCheck_Analyzer: function (analyzed: OccShape) {
      if (opts.analyzerThrows) throw new Error('analyzer unavailable')
      const v = typeof opts.valid === 'function' ? opts.valid(analyzed) : opts.valid ?? true
      return { IsValid_2: () => v, delete: () => {} }
    },
    ShapeFix_Shape_2: function () {
      return { Perform: (): void => {}, Shape: (): OccShape => opts.healed ?? built, delete: () => {} }
    },
    Message_ProgressRange_1: function () {
      return { delete: () => {} }
    },
    GProp_GProps_1: function () {
      return { mass: opts.volume ?? 1, Mass: function () { return this.mass }, delete: () => {} }
    },
    BRepGProp: {
      VolumeProperties_1: (): void => {},
    },
  } as unknown as OccModule
  return { oc, shape }
}

function runChamfer(
  oc: OccModule,
  shape: OccShape,
  edges: EdgeFake[],
  kind: ChamferKind = 'distance',
): ReturnType<typeof applyChamferWithDiff> {
  return applyChamferWithDiff(oc, new DisposeScope(), shape, { kind, distance: 1, angleDeg: 45 }, edges)
}

describe('applyEdgeModifier guard / error classification', () => {
  it('refuses a null shape before building anything', () => {
    const { oc } = makeEdgeOcc()
    const shape = { IsNull: () => true } as unknown as OccShape
    const res = runChamfer(oc, shape, [makeEdgeFake()])
    expect(res.success).toBe(false)
    expect(res.reason).toBe('null_shape')
    // The old shape is handed back unchanged; the caller must not release it.
    expect(res.shape).toBe(shape)
  })

  it('reports maker_failed when the OCC builder cannot be constructed', () => {
    const { oc, shape } = makeEdgeOcc({ makeMakerThrows: true })
    const res = runChamfer(oc, shape, [makeEdgeFake()])
    expect(res.success).toBe(false)
    expect(res.reason).toBe('maker_failed')
  })

  it('reports no_edges_applied when no picked edge belongs to the shape', () => {
    const { oc, shape } = makeEdgeOcc()
    const res = runChamfer(oc, shape, [makeEdgeFake()])
    expect(res.success).toBe(false)
    expect(res.reason).toBe('no_edges_applied')
  })

  it('reports build_not_done when the maker finishes without a shape', () => {
    const edge = makeEdgeFake()
    const { oc, shape } = makeEdgeOcc({ shapeEdges: [edge], isDone: false })
    const res = runChamfer(oc, shape, [edge])
    expect(res.success).toBe(false)
    expect(res.reason).toBe('build_not_done')
  })

  it('reports build_failed when the maker throws during Build', () => {
    const edge = makeEdgeFake()
    const { oc, shape } = makeEdgeOcc({ shapeEdges: [edge], buildThrows: true })
    const res = runChamfer(oc, shape, [edge])
    expect(res.success).toBe(false)
    expect(res.reason).toBe('build_failed')
  })

  it('retries the set without an edge whose own blend refuses and flags it by index', () => {
    // The multi-edge case: the full set Build throws, the bad edge alone also
    // throws, and the other two build together. The fallback must apply the
    // good pair in one operation (so naming and diff still come from a single
    // maker) and report the bad edge as skipped.
    const bad = makeEdgeFake()
    const good1 = makeEdgeFake()
    const good2 = makeEdgeFake()
    const { oc, shape } = makeEdgeOcc({
      shapeEdges: [bad, good1, good2],
      buildFailsFor: [bad],
    })
    const res = runChamfer(oc, shape, [bad, good1, good2])
    expect(res.success).toBe(true)
    expect(res.reason).toBeNull()
    expect(res.skippedEdgeIndices).toEqual([0])
  })

  it('still reports failure when every edge refuses alone', () => {
    const a = makeEdgeFake()
    const b = makeEdgeFake()
    const { oc, shape } = makeEdgeOcc({ shapeEdges: [a, b], buildFailsFor: [a, b] })
    const res = runChamfer(oc, shape, [a, b])
    expect(res.success).toBe(false)
    expect(res.reason).toBe('build_failed')
  })

  it('refuses an invalid result that ShapeFix cannot trust', () => {
    const edge = makeEdgeFake()
    // valid=false makes healShape return null, so the corruption is refused
    // rather than returned as a body. The fake ShapeFix/volume path is skipped
    // because healShape returns before it.
    const { oc, shape } = makeEdgeOcc({ shapeEdges: [edge], valid: false })
    const res = runChamfer(oc, shape, [edge])
    expect(res.success).toBe(false)
    expect(res.reason).toContain('invalid geometry')
  })

  it('applies the valid edges and reports the skipped one by index', () => {
    // Edge 0 is rejected by the maker, edge 1 applies. The result must stay
    // successful but flag index 0 so the UI can warn on that pick.
    const bad = makeEdgeFake()
    const good = makeEdgeFake()
    const { oc, shape } = makeEdgeOcc({ shapeEdges: [bad, good], addThrowsFor: bad })
    const res = runChamfer(oc, shape, [bad, good])
    expect(res.success).toBe(true)
    expect(res.reason).toBeNull()
    expect(res.skippedEdgeIndices).toEqual([0])
  })

  it('refuses an angle_distance chamfer whose edge belongs to no face', () => {
    const edge = makeEdgeFake()
    const { oc, shape } = makeEdgeOcc({ shapeEdges: [edge] })
    const res = runChamfer(oc, shape, [edge], 'angle_distance')
    expect(res.success).toBe(false)
    expect(res.reason).toBe('no_edges_applied')
  })

  it('reads a throwing validity analyzer as invalid and refuses the result', () => {
    // A validator that cannot run is not a vote of confidence: the result must
    // be refused rather than registered as a body on the strength of the throw.
    const edge = makeEdgeFake()
    const { oc, shape } = makeEdgeOcc({ shapeEdges: [edge], analyzerThrows: true })
    const res = runChamfer(oc, shape, [edge])
    expect(res.success).toBe(false)
    expect(res.reason).toContain('invalid geometry')
  })

  it('classifies the diff through a throwing IsDeleted probe instead of failing', () => {
    // edgeModifierDiff's classify treats a throwing IsDeleted as "not deleted";
    // the chamfer still succeeds with a (possibly empty) diff rather than
    // aborting the whole feature on a flaky history query.
    const edge = makeEdgeFake()
    const { oc, shape } = makeEdgeOcc({ shapeEdges: [edge], isDeletedThrows: true })
    const res = runChamfer(oc, shape, [edge])
    expect(res.success).toBe(true)
    expect(res.reason).toBeNull()
  })

  it('falls back to an empty diff when the history walk throws', () => {
    // A throwing Modified() in the edge classifier must not lose the successful
    // shape: the diff degrades to empty, which is the "no lineage" answer the
    // caller already handles, rather than failing the feature.
    const edge = makeEdgeFake()
    const { oc, shape } = makeEdgeOcc({ shapeEdges: [edge], modifiedThrows: true })
    const res = runChamfer(oc, shape, [edge])
    expect(res.success).toBe(true)
    expect(res.reason).toBeNull()
    expect(res.diff).toEqual(emptyBrepDiff())
  })

  it('refuses a heal that changes the face count rather than projecting a curve', () => {
    // ShapeFix is a projector, not a rebuilder. A heal that invents or drops a
    // face is the corrupt case wearing a repair, so it must be refused even
    // though the healed shape validates and keeps its volume.
    const edge = makeEdgeFake()
    const healedFace = { IsSame: (o: unknown) => o === healedFace, HashCode: () => 1, delete: () => {} }
    const healed = { faces: [healedFace], edges: [], delete: () => {} } as unknown as OccShape
    const { oc, shape } = makeEdgeOcc({
      shapeEdges: [edge],
      healed,
      valid: (analyzed) => analyzed === healed,
    })
    const res = runChamfer(oc, shape, [edge])
    expect(res.success).toBe(false)
    expect(res.reason).toContain('invalid geometry')
  })

  it('refuses to heal a result that holds no material', () => {
    // The robustness fuzz seed 398: a shell whose walls meet comes back invalid
    // at ~0 volume, and ShapeFix makes it valid while keeping every count and
    // that same ~0 volume. Volume preservation is no guard when there is no
    // volume to preserve, so an empty result must be refused, not repaired.
    const edge = makeEdgeFake()
    const healed = { faces: [], edges: [], delete: () => {} } as unknown as OccShape
    const { oc, shape } = makeEdgeOcc({
      shapeEdges: [edge],
      healed,
      valid: (analyzed) => analyzed === healed,
      volume: -2.3e-13,
    })
    const res = runChamfer(oc, shape, [edge])
    expect(res.success).toBe(false)
    expect(res.reason).toContain('invalid geometry')
  })
})

describe('edgeModifierDiff: what the modifier made', () => {
  // BRepFillet misreports far sub-shapes. A far face it rebuilt without any
  // Modified() history matches nothing in the preimage pool, yet the modifier did
  // not make it: only Generated() faces are new. Crediting the far face would also
  // credit every edge around it, evicting the ancestry stored picks resolve by.
  it('keeps an unmatched face the maker did not generate, and its edges, inherited', () => {
    const picked = makeEdgeFake()
    const blendEdge = makeEdgeFake()
    const farEdge = makeEdgeFake()
    const blend = makeFaceFake([blendEdge])
    const far = makeFaceFake([farEdge])
    const { oc, shape } = makeEdgeOcc({
      shapeEdges: [picked],
      builtFaces: [blend, far],
      builtEdges: [blendEdge, farEdge],
      generated: new Map([[picked as OccShape, [blend as OccShape]]]),
    })
    const res = runChamfer(oc, shape, [picked])
    expect(res.success).toBe(true)
    expect(res.diff?.new_faces).toEqual([blend])
    expect(res.diff?.inherited_faces).toEqual([far])
    expect(res.diff?.new_edges).toEqual([blendEdge])
    expect(res.diff?.inherited_edges).toEqual([farEdge])
  })
})
