import { sha256Hex } from '../sha256'
import { describe, it, expect } from 'vitest'
import { PART_STYLE_NOT_LOOK, toEdgeCurve, toPartMesh, toPartBundle, scaleBundleToMillimetres, extractPartAnchors, anchorIdFor, anchorKindHasAxis, anchorByDescriptor, ANCHOR_TIE_EPSILON_SQ, BUNDLE_SCHEMA, BUNDLE_BUILD_ID, BUNDLE_BUILD_FINGERPRINT, buildBundleFingerprint, PART_FRAME_ANCHORS, partFrameAnchorId } from '../partBundle'
import { partSurfaceLook } from '@/components/Geometry3D/constants'
import type { Anchor, AnchorKind, PartBundle } from '../partBundle'
import type { EdgeData, PartResult, PartStyleEntry, FaceData, MateAnchorDescriptor } from '../../types/cad'
import { initGlobalRepo } from '../query'
import { resolvePlaneRef } from '../features/shared/planes'
import { BUILTIN_FEATURE_IDS } from '@/utils/builtins'

/** The anchor ids toPartBundle mints for the part's own frame. */
const FRAME_IDS = new Set(
  Object.keys(PART_FRAME_ANCHORS).map(name => partFrameAnchorId(name)!),
)

/** The anchors a body contributed, i.e. everything that is not the part frame. */
function partAnchorIds(bundle: { anchors: Record<string, Anchor> }): string[] {
  return Object.keys(bundle.anchors).filter(id => !FRAME_IDS.has(id))
}

describe('PART_FRAME_ANCHORS', () => {
  it('names exactly the part document builtins', () => {
    expect(new Set(Object.keys(PART_FRAME_ANCHORS))).toEqual(BUILTIN_FEATURE_IDS)
  })

  it('takes Front, Top and Right axes from resolvePlaneRef', () => {
    // A second hand-typed normal table is how the part frame and the builtin
    // planes would drift apart, so the claim is checked against the real reader.
    const repo = initGlobalRepo()
    for (const name of ['Front', 'Top', 'Right']) {
      expect(PART_FRAME_ANCHORS[name].axis).toEqual(resolvePlaneRef(repo, name, {}, 'part frame').normal)
    }
  })

  it('mints Origin as a plane with an axis, so an axis-reading mate accepts it', () => {
    const origin = PART_FRAME_ANCHORS.Origin
    expect(origin.kind).toBe('plane')
    expect(anchorKindHasAxis(origin.kind)).toBe(true)
    expect(origin.point).toEqual([0, 0, 0])
    expect(origin.axis).toEqual([0, 0, 1])
    expect(origin.created_by).toBe('')
    expect(origin.geom_hash).toBe('part-frame/origin')
  })
})

describe('BUNDLE_BUILD_FINGERPRINT drift guard', () => {
  it('is derived from BUNDLE_SCHEMA and BUNDLE_BUILD_ID, so bumping either changes it', () => {
    // The constant must always be computed from the current inputs, never
    // hand-set, or a developer could pin it to a stale value and defeat the
    // cache-miss invalidation the fingerprint exists to provide.
    expect(BUNDLE_BUILD_FINGERPRINT).toBe(buildBundleFingerprint(BUNDLE_SCHEMA, BUNDLE_BUILD_ID))
    // Bumping either the schema or the geometry build id changes the
    // fingerprint, so a deploy that forgot one of the two still misses.
    expect(buildBundleFingerprint(BUNDLE_SCHEMA + 1, BUNDLE_BUILD_ID)).not.toBe(BUNDLE_BUILD_FINGERPRINT)
    expect(buildBundleFingerprint(BUNDLE_SCHEMA, BUNDLE_BUILD_ID + 1)).not.toBe(BUNDLE_BUILD_FINGERPRINT)
    expect(BUNDLE_BUILD_ID).toBe(9)
  })
})

describe('anchorKindHasAxis', () => {
  // Every face/edge kind's axis is real geometry (a surface frame axis, a
  // plane normal, an edge direction, a circle normal). A sphere's and a vertex's
  // axis are the `[0, 0, 1]` placeholder, and an axis-reading mate on one would
  // weld about a direction the anchor does not have. The expected map is spelled
  // out so a kind silently added to (or dropped from) the predicate fails here.
  const EXPECTED: Record<AnchorKind, boolean> = {
    plane: true,
    cylinder: true,
    cone: true,
    sphere: false,
    torus: true,
    line: true,
    circle: true,
    ellipse: true,
    point: false,
  }
  const allKinds = Object.keys(EXPECTED) as AnchorKind[]

  it('matches the explicit axis map for every kind', () => {
    for (const kind of allKinds) {
      expect(anchorKindHasAxis(kind)).toBe(EXPECTED[kind])
    }
  })

  it('is false for the two placeholder-axis kinds', () => {
    expect(anchorKindHasAxis('sphere')).toBe(false)
    expect(anchorKindHasAxis('point')).toBe(false)
  })
})

describe('toEdgeCurve', () => {
  it('converts a line edge to an EdgeCurve with midpoint + normalized axis + endpoints', () => {
    const ed: EdgeData = {
      kind: 'line',
      start: [0, 0, 0],
      end: [10, 0, 0],
    }
    const curve = toEdgeCurve(ed, '@gde|10,0,5|1,0,0')
    expect(curve.id).toBe('@gde|10,0,5|1,0,0')
    expect(curve.kind).toBe('line')
    expect(curve.point[0]).toBeCloseTo(5)
    expect(curve.point[1]).toBeCloseTo(0)
    expect(curve.point[2]).toBeCloseTo(0)
    expect(curve.axis![0]).toBeCloseTo(1)
    expect(curve.axis![1]).toBeCloseTo(0)
    expect(curve.axis![2]).toBeCloseTo(0)
    expect(curve.radius).toBeUndefined()
    expect(curve.endpoints[0]).toEqual([0, 0, 0])
    expect(curve.endpoints[1]).toEqual([10, 0, 0])
  })

  it('converts a circular arc edge with correct endpoints', () => {
    const ed: EdgeData = {
      kind: 'arc',
      center: [0, 0, 0],
      radius: 5,
      axis: [0, 0, 1],
      x_axis: [1, 0, 0],
      angle_start: 0,
      angle_end: Math.PI / 2,
    }
    const curve = toEdgeCurve(ed, '@gde|arc1')
    expect(curve.kind).toBe('circle')
    expect(curve.point).toEqual([0, 0, 0])
    expect(curve.axis).toEqual([0, 0, 1])
    expect(curve.radius).toBe(5)
    // Start at angle 0: point on +X axis at radius 5
    expect(curve.endpoints[0][0]).toBeCloseTo(5)
    expect(curve.endpoints[0][1]).toBeCloseTo(0)
    expect(curve.endpoints[0][2]).toBeCloseTo(0)
    // End at angle pi/2: point on +Y axis at radius 5
    expect(curve.endpoints[1][0]).toBeCloseTo(0)
    expect(curve.endpoints[1][1]).toBeCloseTo(5)
    expect(curve.endpoints[1][2]).toBeCloseTo(0)
  })

  it('converts a full circle edge with endpoints at the same point', () => {
    const ed: EdgeData = {
      kind: 'circle',
      center: [0, 0, 0],
      radius: 3,
      axis: [0, 1, 0],
      x_axis: [1, 0, 0],
      angle_start: 0,
      angle_end: 2 * Math.PI,
    }
    const curve = toEdgeCurve(ed, '@gde|full_circle')
    expect(curve.kind).toBe('circle')
    expect(curve.point).toEqual([0, 0, 0])
    expect(curve.radius).toBe(3)
    expect(curve.axis).toEqual([0, 1, 0])
    // Full circle endpoints coincide at the same point on the circle
    expect(curve.endpoints[0][0]).toBeCloseTo(curve.endpoints[1][0])
    expect(curve.endpoints[0][1]).toBeCloseTo(curve.endpoints[1][1])
    expect(curve.endpoints[0][2]).toBeCloseTo(curve.endpoints[1][2])
  })

  it('converts an ellipse edge', () => {
    const ed: EdgeData = {
      kind: 'ellipse',
      center: [10, 20, 30],
      a: 4,
      b: 2,
      axis: [0, 0, 1],
      x_axis: [1, 0, 0],
      angle_start: 0,
      angle_end: Math.PI / 2,
    }
    const curve = toEdgeCurve(ed, 'ell1')
    expect(curve.kind).toBe('ellipse')
    expect(curve.point).toEqual([10, 20, 30])
    expect(curve.axis).toEqual([0, 0, 1])
    expect(curve.radius).toBe(4)
    // Start at eccentric angle 0: point at center + (a,0,0)
    expect(curve.endpoints[0][0]).toBeCloseTo(14)
    expect(curve.endpoints[0][1]).toBeCloseTo(20)
    expect(curve.endpoints[0][2]).toBeCloseTo(30)
    // End at eccentric angle pi/2: point at center + (0,b,0)
    expect(curve.endpoints[1][0]).toBeCloseTo(10)
    expect(curve.endpoints[1][1]).toBeCloseTo(22)
    expect(curve.endpoints[1][2]).toBeCloseTo(30)
  })

  it('converts a spline edge, falling back to the polyline middle when midpoint is absent', () => {
    const pts: [number, number, number][] = [
      [0, 0, 0],
      [1, 2, 0],
      [2, 3, 0],
      [4, 1, 0],
    ]
    const ed: EdgeData = {
      kind: 'spline',
      points: pts,
    }
    const curve = toEdgeCurve(ed, 'spline1')
    expect(curve.kind).toBe('b-spline')
    // Midpoint of 4 points -> index 2
    expect(curve.point).toEqual([2, 3, 0])
    expect(curve.axis).toBeUndefined()
    expect(curve.radius).toBeUndefined()
    expect(curve.endpoints[0]).toEqual([0, 0, 0])
    expect(curve.endpoints[1]).toEqual([4, 1, 0])
  })

  it('uses the exact published midpoint of a spline edge, not the polyline middle', () => {
    const ed: EdgeData = {
      kind: 'spline',
      points: [[0, 0, 0], [1, 2, 0], [2, 3, 0], [4, 1, 0]],
      midpoint: [7, 8, 9],
    }
    const curve = toEdgeCurve(ed, 'spline-mid')
    expect(curve.kind).toBe('b-spline')
    expect(curve.point).toEqual([7, 8, 9])
    expect(curve.endpoints).toEqual([[0, 0, 0], [4, 1, 0]])
    expect(curve.points).toHaveLength(4)
  })
})

describe('toPartMesh', () => {
  it('converts a BodyResult with tuple mesh into typed arrays', () => {
    const part: PartResult = {
      id: 'body_1',
      created_by: 'ex1',
      modified_by: [],
      mesh: {
        vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
        faces: [[0, 1, 2]],
        triangle_to_face: [0],
        face_queries: ['@gdf|...'],
      },
      edges: [],
      edge_queries: [],
    }
    const result = toPartMesh(part)
    expect(result.mesh.vertices).toBeInstanceOf(Float32Array)
    expect(result.mesh.indices).toBeInstanceOf(Uint32Array)
    expect(result.mesh.faceIdsPerTriangle).toBeInstanceOf(Uint32Array)
    expect(Array.from(result.mesh.vertices)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0])
    expect(Array.from(result.mesh.indices)).toEqual([0, 1, 2])
    expect(Array.from(result.mesh.faceIdsPerTriangle)).toEqual([0])
    expect(result.edges).toEqual([])
  })

  it('carries the edge end vertices and owns its copy of them', () => {
    const part: PartResult = {
      id: 'body_ev', created_by: 'ex1', modified_by: [],
      mesh: { vertices: [], faces: [] },
      edges: [
        { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] },
        { kind: 'circle', center: [0, 0, 0], radius: 5, axis: [0, 0, 1], x_axis: [1, 0, 0], angle_start: 0, angle_end: 2 * Math.PI },
      ],
      edge_queries: ['?e0', '?e1'],
      edge_vertices: [[0, 1], [2, 2]],
    }
    const result = toPartMesh(part)
    expect(result.edgeVertices).toEqual([[0, 1], [2, 2]])
    part.edge_vertices![0][0] = 9
    expect(result.edgeVertices).toEqual([[0, 1], [2, 2]])
  })

  it('carries the sparse hidden lists and owns its copy of each', () => {
    const part: PartResult = {
      id: 'body_seam',
      created_by: 'cyl1',
      modified_by: [],
      mesh: { vertices: [], faces: [] },
      edges: [
        { kind: 'line', start: [0, 0, 0], end: [0, 0, 10] },
        { kind: 'circle', center: [0, 0, 0], radius: 5, axis: [0, 0, 1], x_axis: [1, 0, 0], angle_start: 0, angle_end: 2 * Math.PI },
      ],
      edge_queries: ['?seam', '?rim'],
      hidden_edges: [0],
      hidden_vertices: [0, 1],
    }
    const result = toPartMesh(part)
    expect(result.hiddenEdges).toEqual([0])
    expect(result.hiddenVertices).toEqual([0, 1])
    // A bundle is transferred to the anchor worker, so it must own its arrays.
    part.hidden_edges!.push(1)
    part.hidden_vertices!.push(2)
    expect(result.hiddenEdges).toEqual([0])
    expect(result.hiddenVertices).toEqual([0, 1])
  })

  it('converts edges from the body into EdgeCurves', () => {    const part: PartResult = {
      id: 'body_2',
      created_by: 'ex2',
      modified_by: [],
      mesh: {
        vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
        faces: [[0, 1, 2]],
      },
      edges: [
        { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] },
        { kind: 'line', start: [10, 0, 0], end: [10, 5, 0] },
      ],
      edge_queries: ['@gde|line1', '@gde|line2'],
    }
    const result = toPartMesh(part)
    expect(result.edges).toHaveLength(2)
    expect(result.edges[0].kind).toBe('line')
    expect(result.edges[0].id).toBe('@gde|line1')
    expect(result.edges[1].kind).toBe('line')
    expect(result.edges[1].id).toBe('@gde|line2')
  })

  // The consumer half of the entity<->query array contract. A BodyResult can
  // still arrive with more edges than queries (a bundle cached before
  // solidToEdges padded, or one from outside this kernel); the positional zip
  // must not put `undefined` into `EdgeCurve.id`, which is typed `string`.
  // Nothing throws on that -- it just yields a bundle of edges whose id nothing
  // matches, which is why it went unnoticed.
  it('never leaves EdgeCurve.id undefined when edge_queries is short', () => {
    const part: PartResult = {
      id: 'body_short',
      created_by: '',
      modified_by: [],
      edges: [
        { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] },
        { kind: 'line', start: [10, 0, 0], end: [10, 5, 0] },
      ],
      edge_queries: [],
    }
    const result = toPartMesh(part)
    expect(result.edges).toHaveLength(2)
    for (const e of result.edges) {
      expect(e.id).toBeDefined()
      expect(typeof e.id).toBe('string')
    }
  })

  it('handles a body with no mesh (produces empty typed arrays)', () => {
    const part: PartResult = {
      id: 'body_3',
      created_by: 'ex3',
      modified_by: [],
      edges: [
        { kind: 'line', start: [0, 0, 0], end: [5, 0, 0] },
      ],
      edge_queries: ['@gde|only_edge'],
    }
    const result = toPartMesh(part)
    expect(result.mesh.vertices).toBeInstanceOf(Float32Array)
    expect(result.mesh.vertices.length).toBe(0)
    expect(result.mesh.indices.length).toBe(0)
    expect(result.mesh.faceIdsPerTriangle.length).toBe(0)
    expect(result.edges).toHaveLength(1)
  })

  it('handles a body with no triangle_to_face (zero-filled faceIdsPerTriangle)', () => {
    const part: PartResult = {
      id: 'body_4',
      created_by: 'ex4',
      modified_by: [],
      mesh: {
        vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
        faces: [[0, 1, 2]],
      },
    }
    const result = toPartMesh(part)
    expect(result.mesh.faceIdsPerTriangle.length).toBe(1)
    expect(result.mesh.faceIdsPerTriangle[0]).toBe(0)
  })

  it('always copies a typed-array mesh to fresh arrays owned by the bundle', () => {
    // A typed mesh handed straight in (a future producer) must not be reused:
    // the bundle feeds bundleTransferables, and transferring an engine-owned
    // buffer would detach the producer's cache. The bundle flattens to its own
    // copy and the input stays intact.
    const engineVerts = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const engineFaces = new Uint32Array([0, 1, 2])
    const part: PartResult = {
      id: 'body_typed',
      created_by: 'ex1',
      modified_by: [],
      mesh: { vertices: engineVerts, faces: engineFaces, triangle_to_face: [0] },
    }
    const result = toPartMesh(part)
    // Buffer identity differs: the bundle owns its arrays.
    expect(result.mesh.vertices.buffer).not.toBe(engineVerts.buffer)
    expect(result.mesh.indices.buffer).not.toBe(engineFaces.buffer)
    expect(Array.from(result.mesh.vertices)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0])
    expect(Array.from(result.mesh.indices)).toEqual([0, 1, 2])
    // The engine's input is untouched and not detached.
    expect(engineVerts.buffer.byteLength).toBeGreaterThan(0)
    expect(engineFaces.buffer.byteLength).toBeGreaterThan(0)
  })
})

describe('toPartBundle', () => {
  it('converts a Record of BodyResults into a PartBundle with anchors', () => {
    const parts: Record<string, PartResult> = {
      body_1: {
        id: 'body_1',
        created_by: 'ex1',
        modified_by: [],
        mesh: { vertices: [[0, 0, 0]], faces: [[0, 0, 0]] },
      },
      body_2: {
        id: 'body_2',
        created_by: 'ex2',
        modified_by: [],
        mesh: { vertices: [[1, 1, 1]], faces: [[0, 0, 0]] },
        edges: [{ kind: 'line', start: [0, 0, 0], end: [1, 1, 1] }],
        edge_queries: ['edge1'],
      },
    }
    const bundle = toPartBundle('doc123', 'h5', parts)
    expect(bundle.doc_id).toBe('doc123')
    expect(bundle.content_hash).toBe('h5')
    expect(bundle.bodies).toHaveLength(2)
    expect(bundle.bodies[1].edges).toHaveLength(1)
    // These mock bodies carry no ancestry-format queries, so no body mints an
    // anchor; the four part-frame anchors are still there on every bundle.
    expect(partAnchorIds(bundle)).toEqual([])
    expect(Object.keys(bundle.anchors)).toHaveLength(4)
  })

  const partWith = (id: string, importColor?: string): PartResult => ({
    id, created_by: 'imp', modified_by: [],
    mesh: { vertices: [[0, 0, 0]], faces: [[0, 0, 0]] },
    ...(importColor !== undefined && { import_color: importColor }),
  })

  it('colours each body from part_style, else from its STEP file, else gives it no look', () => {
    const parts: Record<string, PartResult> = {
      // A user recolour in the part document beats the file colour.
      a: partWith('a', '#808080'),
      b: partWith('b', '#cc3333'),
      c: partWith('c'),
    }
    const style = { a: { name: 'part 1', color: '#123456' }, c: { name: 'part 3', visible: false } }
    const bundle = toPartBundle('doc', 'h', parts, style)
    expect(bundle.bodies.map(b => b.look)).toEqual([{ color: '#123456' }, { color: '#cc3333' }, undefined])
    expect(bundle.bodies[2]).not.toHaveProperty('look')
    expect(toPartBundle('doc', 'h', parts).bodies.map(b => b.look))
      .toEqual([{ color: '#808080' }, { color: '#cc3333' }, undefined])
  })

  it('moved to schema 13 with the whole look, so a schema-12 bundle reads as a miss', () => {
    // bundleCacheGet treats any schema other than BUNDLE_SCHEMA as a miss; a
    // cached schema-12 bundle holds only a colour and a finish, and would keep
    // a metal or glass part plain until its part's rev moved.
    expect(BUNDLE_SCHEMA).toBe(13)
  })

  // Typed as Required, so a property added to PartStyleEntry stops the type
  // check here until it is decided on.
  const FULL_STYLE: Required<PartStyleEntry> = {
    name: 'part 1', visible: true, created_by: 'ex',
    color: '#336699', transparency: 0.25, metalness: 1, roughness: 0.2, transmission: 0.6,
    finish: { kind: 'fdm', up: 'z' },
  }

  it('carries all six look properties of a body, and its own copy of them', () => {
    const style = { a: structuredClone(FULL_STYLE) }
    const look = toPartBundle('doc', 'h', { a: partWith('a', '#808080') }, style).bodies[0].look
    const expected = {
      color: '#336699', transparency: 0.25, metalness: 1, roughness: 0.2, transmission: 0.6,
      finish: { kind: 'fdm', up: 'z' },
    }
    expect(look).toEqual(expected)
    // The bundle owns its copy, so a later document edit cannot mutate it.
    style.a.finish = Object.assign(style.a.finish, { up: 'x' })
    expect(look).toEqual(expected)
  })

  it('puts every style property either in the look or on the list of exceptions', () => {
    const look = toPartBundle('doc', 'h', { a: partWith('a') }, { a: FULL_STYLE }).bodies[0].look!
    expect([...Object.keys(look), ...PART_STYLE_NOT_LOOK].sort()).toEqual(Object.keys(FULL_STYLE).sort())
    expect([...PART_STYLE_NOT_LOOK].sort()).toEqual(['created_by', 'name', 'visible'])
    // The surface rule both viewports share must answer each of them too, or
    // the property would travel the whole path and stop at the material.
    expect(partSurfaceLook(look)).toEqual(look)
  })

  it('adds exactly the four part-frame anchors to a two-body bundle, with stable ids', () => {
    const partWithFace = (uuid: string): PartResult => ({
      id: uuid, created_by: EX_FEATURE, modified_by: [],
      mesh: {
        vertices: [], faces: [],
        face_queries: [makeQuery([`@u|${uuid}`, `@${EX_FEATURE}`], 'flatface')],
        face_data: [{ centroid: [0, 0, 0], normal: [0, 0, 1], area: 1, surface_type: 'flatface' }],
      },
    })
    const parts: Record<string, PartResult> = {
      b1: partWithFace('f:a'),
      b2: partWithFace('f:b'),
    }
    const first = toPartBundle('doc', 'h1', parts)
    const second = toPartBundle('doc', 'h2', parts)

    // Two body anchors plus exactly the four frame anchors.
    expect(Object.keys(first.anchors)).toHaveLength(2 + 4)
    expect(partAnchorIds(first)).toHaveLength(2)

    const expected: Record<string, { point: [number, number, number]; axis: [number, number, number] }> = {
      Origin: { point: [0, 0, 0], axis: [0, 0, 1] },
      Top: { point: [0, 0, 0], axis: [0, 1, 0] },
      Front: { point: [0, 0, 0], axis: [0, 0, 1] },
      Right: { point: [0, 0, 0], axis: [1, 0, 0] },
    }
    for (const [name, want] of Object.entries(expected)) {
      const id = partFrameAnchorId(name)!
      const anchor = first.anchors[id]
      expect(anchor, name).toMatchObject({
        kind: 'plane',
        point: want.point,
        axis: want.axis,
        geom_hash: `part-frame/${name.toLowerCase()}`,
        created_by: '',
      })
      // The id is minted from a fixed token, so two builds of the same body
      // results name the same anchor (a persisted frame ref needs no remap).
      expect(second.anchors).toHaveProperty(id)
      expect(anchor).toEqual(second.anchors[id])
    }
  })

  it('mints the same deterministic anchor id for two builds of the same geometry (no cache needed)', () => {
    // Anchor ids are deterministic from the stable geom_hash + kind, so a
    // persisted mate ref survives any rebuild with no cache at all. The old
    // minter drew a random prefix per build, which made two cold builds of one
    // rev mint DIFFERENT ids and strand every persisted mate ref on a cache
    // wipe.
    const parts: Record<string, PartResult> = {
      b1: {
        id: 'b1', created_by: 'ex1', modified_by: [],
        mesh: {
          vertices: [], faces: [],
          face_queries: [makeQuery([`@u|f:0,0,0|0,0,1`, `@${EX_FEATURE}`], 'flatface')],
          face_data: [{ centroid: [0, 0, 0], normal: [0, 0, 1], area: 1, surface_type: 'flatface' }],
        },
      },
    }
    const bundleA = toPartBundle('doc1', 'h1', parts)
    const bundleB = toPartBundle('doc1', 'h2', parts)
    const idsA = partAnchorIds(bundleA)
    const idsB = partAnchorIds(bundleB)
    expect(idsA).toHaveLength(1)
    expect(idsB).toHaveLength(1)
    // Same geom_hash + kind -> same id, across builds and doc revs.
    expect(idsA).toEqual(idsB)
    // The frame anchors are deterministic too, from their fixed tokens.
    expect([...FRAME_IDS].every(id => bundleA.anchors[id] !== undefined)).toBe(true)
    expect([...FRAME_IDS].every(id => bundleB.anchors[id] !== undefined)).toBe(true)
  })

  it('anchorIdFor is a deterministic hash of geom_hash + kind', () => {
    expect(anchorIdFor('@u|aaa', 'plane')).toBe(anchorIdFor('@u|aaa', 'plane'))
    expect(anchorIdFor('@u|aaa', 'plane')).not.toBe(anchorIdFor('@u|aaa', 'line'))
    expect(anchorIdFor('@u|aaa', 'plane')).not.toBe(anchorIdFor('@u|bbb', 'plane'))
    expect(anchorIdFor('@u|aaa', 'plane')).toMatch(/^a_[0-9a-f]{16}$/)
  })

  it('two elements hashing to one id get distinct ids (tier-1 collision rule)', () => {
    // Same geom_hash + kind in one bundle (two elements carrying one uuid
    // token): the first keeps the bare id, the second gets a disambiguation
    // suffix. Never two elements on one id.
    const parts: Record<string, PartResult> = {
      b1: {
        id: 'b1', created_by: 'ex1', modified_by: [],
        mesh: {
          vertices: [], faces: [],
          face_queries: [
            makeQuery([`@u|f:0,0,0|0,0,1`, `@${EX_FEATURE}`], 'flatface'),
            makeQuery([`@u|f:0,0,0|0,0,1`, `@${EX_FEATURE}`], 'flatface'),
          ],
          face_data: [
            { centroid: [0, 0, 0], normal: [0, 0, 1], area: 1, surface_type: 'flatface' },
            { centroid: [0, 0, 0], normal: [0, 0, 1], area: 1, surface_type: 'flatface' },
          ],
        },
      },
    }
    const bundle = toPartBundle('doc1', 'h1', parts)
    const ids = partAnchorIds(bundle)
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
    const base = anchorIdFor('@u|f:0,0,0|0,0,1', 'plane')
    expect(ids.sort()).toEqual([base, `${base}_2`].sort())
  })
})

describe('scaleBundleToMillimetres', () => {
  // The assembly frame is millimetres, but a part stores its numbers in its own
  // unit. An inch part enters the assembly scaled by 25.4: positions and lengths
  // scale, axes and directions do not.
  function sampleBundle(): PartBundle {
    return {
      doc_id: 'doc', content_hash: 'h', schema: BUNDLE_SCHEMA,
      bodies: [{
        mesh: {
          vertices: new Float32Array([0, 0, 0, 1, 2, 3]),
          indices: new Uint32Array([0, 1, 0]),
          faceIdsPerTriangle: new Uint32Array([0]),
        },
        edges: [{
          id: 'e1', kind: 'circle',
          point: [1, 0, 0], axis: [0, 0, 1], radius: 0.5,
          endpoints: [[1.5, 0, 0], [1.5, 0, 0]],
          x_axis: [1, 0, 0], angle_start: 0, angle_end: Math.PI * 2,
        }],
        entityAnchors: { faces: [['a1']], edges: [], vertices: [] },
      }],
      anchors: {
        a1: { kind: 'plane', point: [1, 2, 3], axis: [0, 0, 1], geom_hash: '@u|f', created_by: 'ex1' },
      },
    }
  }

  it('scales mesh vertices, edge positions and radii, and anchor points', () => {
    const bundle = scaleBundleToMillimetres(sampleBundle(), 25.4)

    const vertices = Array.from(bundle.bodies[0].mesh.vertices)
    // The bundle's mesh arrays are f32.
    ;[0, 0, 0, 25.4, 50.8, 76.2].forEach((value, i) => expect(vertices[i]).toBeCloseTo(value, 5))
    const edge = bundle.bodies[0].edges[0]
    ;[25.4, 0, 0].forEach((value, i) => expect(edge.point[i]).toBeCloseTo(value, 9))
    expect(edge.radius).toBeCloseTo(12.7, 9)
    for (const endpoint of edge.endpoints) {
      ;[38.1, 0, 0].forEach((value, i) => expect(endpoint[i]).toBeCloseTo(value, 9))
    }
    // Directions are unit vectors, not lengths.
    expect(edge.axis).toEqual([0, 0, 1])
    expect(edge.x_axis).toEqual([1, 0, 0])

    ;[25.4, 50.8, 76.2].forEach((value, i) => expect(bundle.anchors.a1.point[i]).toBeCloseTo(value, 9))
    expect(bundle.anchors.a1.axis).toEqual([0, 0, 1])
    expect(bundle.bodies[0].entityAnchors).toEqual({ faces: [['a1']], edges: [], vertices: [] })
  })

  it('leaves a millimetre bundle untouched at factor 1', () => {
    const before = sampleBundle()
    const after = scaleBundleToMillimetres(before, 1)
    expect(after).toBe(before)
    expect(Array.from(after.bodies[0].mesh.vertices)).toEqual([0, 0, 0, 1, 2, 3])
  })
})

// ─── Anchor extraction (Stage 2c) ───

/** Build a query string in the ancestry format that `uuidTokenOfQuery` can parse. */
function makeQuery(ids: string[], typeRestriction: string | null): string {
  const hexLengths = ids.map((id) => id.length.toString(16)).join(',')
  const part = ids.join('')
  return typeRestriction ? `?${hexLengths};${part}:${typeRestriction}` : `?${hexLengths};${part}`
}

const EX_FEATURE = 'ex123'

describe('extractBodyAnchors', () => {
  function mintFactory(): (geomHash: string, kind: AnchorKind) => string {
    let n = 0
    return () => { n++; return `a${n}` }
  }

  // entityAnchors is indexed by ENTITY index -- assemblyPick even reads
  // `entityAnchors.faces.length` as the body's face count. The loops must
  // therefore be bounded by face_data / edges / vertices, never by the parallel
  // query array, which is the one that can come up short.
  it('gives every entity a slot even when the query arrays are short or absent', () => {
    const part: PartResult = {
      id: 'body_short_anchors',
      created_by: '',
      modified_by: [],
      mesh: {
        vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
        faces: [[0, 1, 2]],
        face_data: [
          { centroid: [0, 0, 0], normal: [0, 0, 1], area: 1, surface_type: 'flatface' },
          { centroid: [0, 0, 1], normal: [0, 0, 1], area: 1, surface_type: 'flatface' },
        ],
        face_queries: [],  // N faces, 0 queries
      },
      edges: [
        { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] },
        { kind: 'line', start: [10, 0, 0], end: [10, 5, 0] },
      ],
      // edge_queries / vertex_queries absent entirely
      vertices: [[0, 0, 0], [10, 0, 0], [10, 5, 0]],
    }
    const { entityAnchors } = extractPartAnchors(part, mintFactory())
    expect(entityAnchors.faces).toHaveLength(2)
    expect(entityAnchors.edges).toHaveLength(2)
    expect(entityAnchors.vertices).toHaveLength(3)
    expect(entityAnchors.faces.flat()).toEqual([])
    expect(entityAnchors.edges.flat()).toEqual([])
    expect(entityAnchors.vertices.flat()).toEqual([])
  })

  it('skips entities instead of throwing when the query array runs short', () => {
    // solidToEdges/solidToVertices return every edge and vertex but an EMPTY
    // query array when the body carries no `created_by`, so the positional zip
    // runs off the end. That used to throw out of the descriptor lookup and,
    // since toPartBundle's body loop has no per-body catch, cost EVERY body its
    // anchors -- not just this one.
    const part: PartResult = {
      id: 'b1', created_by: '', modified_by: [],
      mesh: { vertices: [], faces: [], face_queries: [], face_data: [] },
      edges: [{ kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }],
      edge_queries: [],
      vertices: [[0, 0, 0], [1, 0, 0]],
      vertex_queries: [],
    } as unknown as PartResult

    const { anchors, entityAnchors } = extractPartAnchors(part, mintFactory())

    expect(anchors).toEqual({})
    // Each entity still keeps its positional slot, empty, so the join to
    // `edges` / `vertices` by index stays intact.
    expect(entityAnchors.edges).toEqual([[]])
    expect(entityAnchors.vertices).toEqual([[], []])
  })

  it('emits face anchors for flatface, cylinderface, coneface, sphereface, torusface', () => {
    // Curved kinds carry a surface_frame (Stage A) and, for axial kinds, the
    // B-rep axial range; flatface has neither because the normal already IS its
    // axis.
    const types: [string, string, [number, number, number] | null, [number, number] | null][] = [
      ['flatface', 'plane', null, null],
      ['cylinderface', 'cylinder', [1, 0, 0], [1, 5]],
      ['coneface', 'cone', [1, 0, 0], [-2, 4]],
      ['sphereface', 'sphere', [0, 0, 1], null],
      ['torusface', 'torus', [1, 0, 0], [0, 2]],
    ]
    const fqs: string[] = []
    const fds: FaceData[] = []
    for (let i = 0; i < types.length; i++) {
      const [st, , axis, axial] = types[i]
      fqs.push(makeQuery([`@u|f:0,0,${i}|0,0,1`, `@${EX_FEATURE}`], st))
      fds.push({
        centroid: [0, 0, i], normal: [0, 0, 1], area: 1, surface_type: st,
        surface_frame: axis ? { axis, origin: [5, 5, i] } : undefined,
        ...(axial && { axial_lo: axial[0], axial_hi: axial[1] }),
      })
    }
    const part: PartResult = {
      id: 'b1', created_by: EX_FEATURE, modified_by: [],
      // A mesh sits at the cylinder's frame origin, far from the published
      // axial midpoint: the anchor must read axial_lo/axial_hi, never these
      // triangles.
      mesh: {
        vertices: [[5, 5, 1], [5, 6, 1], [6, 5, 1]],
        faces: [[0, 1, 2]],
        triangle_to_face: [1],
        face_queries: fqs,
        face_data: fds,
      },
    }
    const { anchors } = extractPartAnchors(part, mintFactory())
    const vals = Object.values(anchors)
    expect(vals).toHaveLength(5)
    const kinds = vals.map((a) => a.kind).sort()
    expect(kinds).toEqual(['cone', 'cylinder', 'plane', 'sphere', 'torus'])
    for (const a of vals) {
      expect(a.geom_hash.startsWith('@u|f:')).toBe(true)
      expect(a.created_by).toBe(EX_FEATURE)
    }
    // The plane anchor keeps the centroid/normal; the curved anchors take
    // their point/axis from surface_frame and the published midpoint.
    const plane = vals.find((a) => a.kind === 'plane')!
    expect(plane.point).toEqual([0, 0, 0])
    expect(plane.axis).toEqual([0, 0, 1])
    const cylinder = vals.find((a) => a.kind === 'cylinder')!
    expect(cylinder.point).toEqual([8, 5, 1])
    expect(cylinder.axis).toEqual([1, 0, 0])
    const cone = vals.find((a) => a.kind === 'cone')!
    expect(cone.point).toEqual([6, 5, 2])
    const sphere = vals.find((a) => a.kind === 'sphere')!
    expect(sphere.point).toEqual([5, 5, 3])
    expect(sphere.axis).toEqual([0, 0, 1])
    const torus = vals.find((a) => a.kind === 'torus')!
    expect(torus.point).toEqual([6, 5, 4])
  })

  it('emits no anchor for an axial face without axial_lo/axial_hi (no frame-origin fallback)', () => {
    const sts = ['cylinderface', 'coneface', 'torusface']
    const parts: PartResult[] = sts.map((st, i) => ({
      id: `b${i}`, created_by: EX_FEATURE, modified_by: [],
      mesh: {
        vertices: [], faces: [],
        face_queries: [makeQuery([`@u|f:${st}`, `@${EX_FEATURE}`], st)],
        face_data: [{
          centroid: [0, 0, i], normal: [0, 0, 1], area: 1, surface_type: st,
          surface_frame: { axis: [0, 0, 1], origin: [0, 0, 5], radius: 4 },
        }],
      },
    }))
    for (const part of parts) {
      const { anchors, entityAnchors } = extractPartAnchors(part, mintFactory())
      expect(Object.keys(anchors)).toHaveLength(0)
      expect(entityAnchors.faces).toEqual([[]])
    }
    // A half-published range is equally unusable and must not be guessed.
    const half = structuredClone(parts[0])
    half.mesh!.face_data![0].axial_lo = 0
    expect(Object.keys(extractPartAnchors(half, mintFactory()).anchors)).toHaveLength(0)
  })

  it('emits no anchor for a curved face with no surface_frame (fail-safe, not fail-wrong)', () => {
    const fq = makeQuery([`@u|f:0,0,0|0,0,1`, `@${EX_FEATURE}`], 'cylinderface')
    const part: PartResult = {
      id: 'b1', created_by: EX_FEATURE, modified_by: [],
      mesh: {
        vertices: [], faces: [],
        face_queries: [fq],
        face_data: [{ centroid: [0, 0, 0], normal: [0, 0, 1], area: 1, surface_type: 'cylinderface' }],
      },
    }
    const { anchors } = extractPartAnchors(part, mintFactory())
    expect(Object.keys(anchors)).toHaveLength(0)
  })

  it('skips faces with unsupported surface type (bspline)', () => {
    const fq = makeQuery([`@u|f:10,10,5|0,0,1`, `@${EX_FEATURE}`], 'face')
    const part: PartResult = {
      id: 'b1', created_by: EX_FEATURE, modified_by: [],
      mesh: {
        vertices: [], faces: [],
        face_queries: [fq],
        face_data: [{ centroid: [10, 10, 5], normal: [0, 0, 1], area: 1, surface_type: 'face' }],
      },
    }
    const { anchors } = extractPartAnchors(part, mintFactory())
    expect(Object.keys(anchors)).toHaveLength(0)
  })

  it('emits line, circle and ellipse edge anchors, skips spline', () => {
    const part: PartResult = {
      id: 'b1', created_by: EX_FEATURE, modified_by: [],
      edges: [
        { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] },
        { kind: 'circle', center: [0, 0, 0], radius: 5, axis: [0, 0, 1], x_axis: [1, 0, 0], angle_start: 0, angle_end: 6.283185 },
        { kind: 'ellipse', center: [0, 0, 0], a: 4, b: 2, axis: [0, 0, 1], x_axis: [1, 0, 0], angle_start: 0, angle_end: 6.283185 },
        { kind: 'spline', points: [[0, 0, 0], [1, 1, 0], [2, 0, 0]] },
      ],
      edge_queries: [
        makeQuery([`@u|e:line|5,0,0|1,0,0|10`, `@${EX_FEATURE}`], 'straightedge'),
        makeQuery([`@u|e:circle|0,0,0|0,0,1|5`, `@${EX_FEATURE}`], 'edge'),
        makeQuery([`@u|e:ellipse|0,0,0|0,0,1|4`, `@${EX_FEATURE}`], 'edge'),
        makeQuery([`@u|e:spline|1,0,0|0,0,0|0`, `@${EX_FEATURE}`], 'edge'),
      ],
    }
    const { anchors } = extractPartAnchors(part, mintFactory())
    const vals = Object.values(anchors)
    // The full ellipse gives its centre alone: no ends, so no midpoint.
    expect(vals.map(a => a.kind)).toEqual(['line', 'circle', 'ellipse'])
    expect(vals[2].point).toEqual([0, 0, 0])
    expect(vals[2].axis).toEqual([0, 0, 1])
    expect(vals[0].geom_hash.startsWith('@u|e:')).toBe(true)
    expect(vals[1].kind).toBe('circle')
    // line anchor point is the midpoint
    expect(vals[0].point[0]).toBeCloseTo(5)
    expect(vals[0].point[1]).toBeCloseTo(0)
    // circle anchor point is the center
    expect(vals[1].point[0]).toBeCloseTo(0)
    expect(vals[1].point[1]).toBeCloseTo(0)
    // line axis is the direction vector
    expect(vals[0].axis[0]).toBeCloseTo(1)
    expect(vals[0].axis[1]).toBeCloseTo(0)
  })

  it('emits vertex anchors for all vertices', () => {
    const part: PartResult = {
      id: 'b1', created_by: EX_FEATURE, modified_by: [],
      vertices: [[0, 0, 0], [10, 0, 0], [10, 10, 0]],
      vertex_queries: [
        makeQuery([`@u|v:0,0,0`, `@${EX_FEATURE}`], 'vertex'),
        makeQuery([`@u|v:10,0,0`, `@${EX_FEATURE}`], 'vertex'),
        makeQuery([`@u|v:10,10,0`, `@${EX_FEATURE}`], 'vertex'),
      ],
    }
    const { anchors } = extractPartAnchors(part, mintFactory())
    const vals = Object.values(anchors)
    expect(vals).toHaveLength(3)
    for (const a of vals) {
      expect(a.kind).toBe('point')
      expect(a.geom_hash.startsWith('@u|v:')).toBe(true)
      expect(a.axis).toEqual([0, 0, 1])
      expect(a.created_by).toBe(EX_FEATURE)
    }
    // point anchors carry the vertex position
    expect(vals[0].point).toEqual([0, 0, 0])
    expect(vals[1].point).toEqual([10, 0, 0])
    expect(vals[2].point).toEqual([10, 10, 0])
  })

  it('returns empty anchors for a body with no queries', () => {
    const part: PartResult = {
      id: 'b1', created_by: EX_FEATURE, modified_by: [],
      mesh: { vertices: [], faces: [] },
    }
    const { anchors } = extractPartAnchors(part, mintFactory())
    expect(Object.keys(anchors)).toHaveLength(0)
  })

  it('produces unique anchor ids across body types', () => {
    const part: PartResult = {
      id: 'b1', created_by: EX_FEATURE, modified_by: [],
      mesh: {
        vertices: [], faces: [],
        face_queries: [
          makeQuery([`@u|f:0,0,0|0,0,1`, `@${EX_FEATURE}`], 'flatface'),
          makeQuery([`@u|f:1,0,0|1,0,0`, `@${EX_FEATURE}`], 'flatface'),
        ],
        face_data: [
          { centroid: [0, 0, 0], normal: [0, 0, 1], area: 1, surface_type: 'flatface' },
          { centroid: [1, 0, 0], normal: [1, 0, 0], area: 1, surface_type: 'flatface' },
        ],
      },
      edges: [
        { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] },
      ],
      edge_queries: [makeQuery([`@u|e:line|5,0,0|1,0,0|10`, `@${EX_FEATURE}`], 'straightedge')],
      vertices: [[0, 0, 0]],
      vertex_queries: [makeQuery([`@u|v:0,0,0`, `@${EX_FEATURE}`], 'vertex')],
    }
    const { anchors } = extractPartAnchors(part, mintFactory())
    const keys = Object.keys(anchors)
    expect(keys).toHaveLength(4)  // 2 faces + 1 edge + 1 vertex
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('keys each anchor on the @u| construction UUID of its query', () => {
    const part: PartResult = {
      id: 'b1', created_by: EX_FEATURE, modified_by: [],
      mesh: {
        vertices: [], faces: [],
        face_queries: [
          makeQuery(['@u|aaa1112223334445', `@${EX_FEATURE}`], 'flatface'),
        ],
        face_data: [{ centroid: [0, 0, 0], normal: [0, 0, 1], area: 1, surface_type: 'flatface' }],
      },
      edges: [
        { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] },
      ],
      edge_queries: [makeQuery(['@u|bbb1112223334445', `@${EX_FEATURE}`], 'straightedge')],
      vertices: [[0, 0, 0]],
      vertex_queries: [makeQuery(['@u|ccc1112223334445', `@${EX_FEATURE}`], 'vertex')],
    }
    const { anchors } = extractPartAnchors(part, mintFactory())
    expect(Object.keys(anchors)).toHaveLength(3)
    const faceAnchors = Object.values(anchors).filter((a) => a.kind === 'plane')
    expect(faceAnchors[0].geom_hash).toBe('@u|aaa1112223334445')
    const edgeAnchors = Object.values(anchors).filter((a) => a.kind === 'line')
    expect(edgeAnchors[0].geom_hash).toBe('@u|bbb1112223334445')
    const vertexAnchors = Object.values(anchors).filter((a) => a.kind === 'point')
    expect(vertexAnchors[0].geom_hash).toBe('@u|ccc1112223334445')
  })

  it('emits an arc centre anchor then its mid-sweep point anchor, and none for a full circle midpoint', () => {
    const arcQuery = makeQuery([`@u|e:arc`, `@${EX_FEATURE}`], 'edge')
    const circleQuery = makeQuery([`@u|e:circle`, `@${EX_FEATURE}`], 'edge')
    const part: PartResult = {
      id: 'b1', created_by: EX_FEATURE, modified_by: [],
      edges: [
        { kind: 'arc', center: [0, 0, 0], radius: 5, axis: [0, 0, 1], x_axis: [1, 0, 0], angle_start: 0, angle_end: Math.PI / 2 },
        { kind: 'circle', center: [0, 0, 0], radius: 5, axis: [0, 0, 1], x_axis: [1, 0, 0], angle_start: 0, angle_end: Math.PI * 2 },
      ],
      edge_queries: [arcQuery, circleQuery],
    }
    const { anchors, entityAnchors } = extractPartAnchors(part, mintFactory())
    expect(entityAnchors.edges[0]).toHaveLength(2)
    expect(entityAnchors.edges[1]).toHaveLength(1)
    const [centreId, midpointId] = entityAnchors.edges[0]
    expect(anchors[centreId].kind).toBe('circle')
    expect(anchors[midpointId].kind).toBe('point')
    expect(anchors[centreId].geom_hash).toBe('@u|e:arc')
    expect(anchors[midpointId].geom_hash).toBe('@u|e:arc')
    expect(centreId).not.toBe(midpointId)
    // Mid-sweep of 0..90 deg is 45 deg on the circle.
    expect(anchors[midpointId].point[0]).toBeCloseTo(5 * Math.cos(Math.PI / 4), 9)
    expect(anchors[midpointId].point[1]).toBeCloseTo(5 * Math.sin(Math.PI / 4), 9)
    expect(anchors[midpointId].point[2]).toBeCloseTo(0, 9)
    expect(anchors[midpointId].axis).toEqual([0, 0, 1])
    // The full circle keeps only its centre anchor.
    expect(anchors[entityAnchors.edges[1][0]].kind).toBe('circle')
  })

  it('emits an open ellipse centre anchor then the mid-sweep point on the curve', () => {
    const part: PartResult = {
      id: 'b1', created_by: EX_FEATURE, modified_by: [],
      edges: [
        { kind: 'ellipse', center: [1, 2, 3], a: 4, b: 2, axis: [0, 0, 1], x_axis: [1, 0, 0], angle_start: 0, angle_end: Math.PI / 2 },
      ],
      edge_queries: [makeQuery([`@u|e:ellipse`, `@${EX_FEATURE}`], 'edge')],
    }
    const { anchors, entityAnchors } = extractPartAnchors(part, mintFactory())
    expect(entityAnchors.edges[0]).toHaveLength(2)
    const [centre, mid] = entityAnchors.edges[0].map(id => anchors[id])
    expect(centre).toMatchObject({ kind: 'ellipse', point: [1, 2, 3], axis: [0, 0, 1], geom_hash: '@u|e:ellipse' })
    expect(mid).toMatchObject({ kind: 'point', axis: [0, 0, 1], geom_hash: '@u|e:ellipse' })
    expect(mid.point[0]).toBeCloseTo(1 + 4 * Math.SQRT1_2, 9)
    expect(mid.point[1]).toBeCloseTo(2 + 2 * Math.SQRT1_2, 9)
    expect(mid.point[2]).toBeCloseTo(3, 9)
  })

  it('emits no anchor for a primitive whose query carries no @u| uuid', () => {
    const part: PartResult = {
      id: 'b1', created_by: EX_FEATURE, modified_by: [],
      mesh: {
        vertices: [], faces: [],
        face_queries: [makeQuery([`@${EX_FEATURE}`, '@body_b1'], 'flatface')],
        face_data: [{ centroid: [0, 0, 0], normal: [0, 0, 1], area: 1, surface_type: 'flatface' }],
      },
    }
    const { anchors } = extractPartAnchors(part, mintFactory())
    expect(Object.keys(anchors)).toHaveLength(0)
  })
})

// ─── Stage 7: the entity -> anchor join a pick resolves through ───

describe('extractBodyAnchors entity index', () => {
  function mintFactory(): (geomHash: string, kind: AnchorKind) => string {
    let n = 0
    return () => { n++; return `a${n}` }
  }

  // One flat face, one freeform face, one line edge, one spline edge, one vertex.
  function mixedPart(): PartResult {
    return {
      id: 'b1', created_by: EX_FEATURE, modified_by: [],
      mesh: {
        vertices: [], faces: [],
        face_queries: [
          makeQuery(['@u|f_plane', `@${EX_FEATURE}`], 'flatface'),
          makeQuery(['@u|f_freeform', `@${EX_FEATURE}`], 'face'),
        ],
        face_data: [
          { centroid: [0, 0, 0], normal: [0, 0, 1], area: 1, surface_type: 'flatface' },
          { centroid: [1, 1, 1], normal: [0, 0, 1], area: 1, surface_type: 'face' },
        ],
      },
      edges: [
        { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] },
        { kind: 'spline', points: [[0, 0, 0], [1, 1, 0], [2, 0, 0]] },
      ],
      edge_queries: [
        makeQuery(['@u|e_line', `@${EX_FEATURE}`], 'edge'),
        makeQuery(['@u|e_spline', `@${EX_FEATURE}`], 'edge'),
      ],
      vertices: [[0, 0, 0]],
      vertex_queries: [makeQuery(['@u|v_origin', `@${EX_FEATURE}`], 'vertex')],
    }
  }

  it('names every anchor it minted, under the entity that owns it', () => {
    const { anchors, entityAnchors } = extractPartAnchors(mixedPart(), mintFactory())
    const named = [
      ...entityAnchors.faces.flat(), ...entityAnchors.edges.flat(), ...entityAnchors.vertices.flat(),
    ]
    expect(named.sort()).toEqual(Object.keys(anchors).sort())
  })

  it('keeps a slot for every entity, so the positional join to the mesh holds', () => {
    const { entityAnchors } = extractPartAnchors(mixedPart(), mintFactory())
    expect(entityAnchors.faces).toHaveLength(2)
    expect(entityAnchors.edges).toHaveLength(2)
    expect(entityAnchors.vertices).toHaveLength(1)
  })

  it('leaves the unmatable entities empty rather than shifting their neighbours', () => {
    const { entityAnchors } = extractPartAnchors(mixedPart(), mintFactory())
    expect(entityAnchors.faces[0]).toHaveLength(1)   // flatface
    expect(entityAnchors.faces[1]).toEqual([])       // freeform
    expect(entityAnchors.edges[0]).toHaveLength(1)   // line
    expect(entityAnchors.edges[1]).toEqual([])       // spline
  })

  it('resolves each entity to the anchor whose geometry it carries', () => {
    const { anchors, entityAnchors } = extractPartAnchors(mixedPart(), mintFactory())
    expect(anchors[entityAnchors.faces[0][0]].kind).toBe('plane')
    expect(anchors[entityAnchors.edges[0][0]].kind).toBe('line')
    expect(anchors[entityAnchors.vertices[0][0]].kind).toBe('point')
  })

  it('toPartBundle carries the index onto each BodyMesh', () => {
    const bundle = toPartBundle('doc1', 'h3', { b1: mixedPart() })
    expect(bundle.bodies[0].entityAnchors!.faces[0][0]).toBeDefined()
    expect(bundle.anchors[bundle.bodies[0].entityAnchors!.faces[0][0]]).toBeDefined()
  })
})

describe('anchorByDescriptor', () => {
  const anchor = (
    kind: AnchorKind, geom_hash: string, created_by: string, point: [number, number, number],
  ): Anchor => ({ kind, point, axis: [0, 0, 1], geom_hash, created_by })

  const descriptor = (over: Partial<MateAnchorDescriptor>): MateAnchorDescriptor => ({
    geom_hash: '@gdf|old', kind: 'plane', created_by: 'feat1', point: [0, 0, 0],
    ...over,
  })

  // The exported constant is the shared tie guard; pin its value so a change
  // that silently loosens the fail-safe tie rule fails here.
  it('exposes the shared tie epsilon the build-time remap also uses', () => {
    expect(ANCHOR_TIE_EPSILON_SQ).toBe(1e-10)
  })

  it('tier 1: returns the anchor matching geom_hash and kind', () => {
    const anchors = { idA: anchor('plane', '@gdf|a', 'feat1', [0, 0, 0]) }
    expect(anchorByDescriptor(anchors, descriptor({ geom_hash: '@gdf|a' }))).toBe(anchors.idA)
  })

  it('an edge that turns from circle to ellipse keeps its centre anchor, both ways', () => {
    // The literal pins the id circles always had: hash of the token plus 'circle'.
    const id = `a_${sha256Hex('@u|arccircle').slice(0, 16)}`
    expect(anchorIdFor('@u|arc', 'circle')).toBe(id)
    expect(anchorIdFor('@u|arc', 'ellipse')).toBe(id)
    expect(anchorIdFor('@u|arc', 'point')).not.toBe(id)
    for (const [now, stored] of [['circle', 'ellipse'], ['ellipse', 'circle']] as const) {
      const anchors = {
        centre: anchor(now, '@u|arc', 'feat1', [0, 0, 0]),
        midpoint: anchor('point', '@u|arc', 'feat1', [3, 4, 0]),
      }
      const stale = descriptor({ geom_hash: '@u|arc', kind: stored, point: [0, 0, 1] })
      expect(anchorByDescriptor(anchors, stale)).toBe(anchors.centre)
    }
  })

  it('tier 1 is kind-aware: a shared geom_hash keeps an arc centre and midpoint apart', () => {
    const anchors = {
      centre: anchor('circle', '@u|arc', 'feat1', [0, 0, 0]),
      midpoint: anchor('point', '@u|arc', 'feat1', [3, 4, 0]),
    }
    const centreDesc = descriptor({ geom_hash: '@u|arc', kind: 'circle', point: [0, 0, 0] })
    const midpointDesc = descriptor({ geom_hash: '@u|arc', kind: 'point', point: [3, 4, 0] })
    expect(anchorByDescriptor(anchors, centreDesc)).toBe(anchors.centre)
    expect(anchorByDescriptor(anchors, midpointDesc)).toBe(anchors.midpoint)
    // A descriptor naming a kind the bundle does not carry does not fall back
    // to the same geom_hash of another kind (a gone @u| identity refuses).
    const noPoint = { centre: anchors.centre }
    expect(anchorByDescriptor(noPoint, midpointDesc)).toBeUndefined()
  })

  it('tier 2: a moved positional geom_hash re-finds the element by created_by + kind', () => {
    const anchors = {
      moved: anchor('plane', '@gdf|moved', 'feat1', [5, 0, 0]),
      sibling: anchor('line', '@gde|sibling', 'feat1', [5, 0, 0]),
    }
    expect(anchorByDescriptor(anchors, descriptor({ point: [0, 0, 0] }))).toBe(anchors.moved)
  })

  it('tier 2 nearest: picks the closer of two same-kind candidates', () => {
    const anchors = {
      near: anchor('plane', '@gdf|near', 'feat1', [1, 0, 0]),
      far: anchor('plane', '@gdf|far', 'feat1', [10, 0, 0]),
    }
    expect(anchorByDescriptor(anchors, descriptor({ point: [0, 0, 0] }))).toBe(anchors.near)
  })

  it('tie: two equidistant candidates refuse (fail-safe)', () => {
    const anchors = {
      plus: anchor('plane', '@gdf|plus', 'feat1', [1, 0, 0]),
      minus: anchor('plane', '@gdf|minus', 'feat1', [-1, 0, 0]),
    }
    expect(anchorByDescriptor(anchors, descriptor({ point: [0, 0, 0] }))).toBeUndefined()
  })

  it('tie: a separation below the epsilon also refuses', () => {
    const eps = Math.sqrt(ANCHOR_TIE_EPSILON_SQ) / 4
    const anchors = {
      plus: anchor('plane', '@gdf|plus', 'feat1', [eps, 0, 0]),
      minus: anchor('plane', '@gdf|minus', 'feat1', [-eps, 0, 0]),
    }
    expect(anchorByDescriptor(anchors, descriptor({ point: [0, 0, 0] }))).toBeUndefined()
  })

  it('a gone @u| identity refuses rather than rebinding to a same-kind neighbour', () => {
    const anchors = { pos: anchor('plane', '@gdf|0,0,0', 'feat1', [0, 0, 0]) }
    expect(anchorByDescriptor(anchors, descriptor({ geom_hash: '@u|gone-uuid' }))).toBeUndefined()
  })

  it('a changed created_by finds no tier-2 candidate', () => {
    const anchors = { other: anchor('plane', '@gdf|other', 'other-feature', [0, 0, 0]) }
    expect(anchorByDescriptor(anchors, descriptor({}))).toBeUndefined()
  })

  it('kind isolation: a same-created_by candidate of another kind is not a match', () => {
    const anchors = { line: anchor('line', '@gde|line', 'feat1', [0, 0, 0]) }
    expect(anchorByDescriptor(anchors, descriptor({ geom_hash: '@gdf|plane' }))).toBeUndefined()
  })

  it('a tier-1 tie falls through to the tier-2 created_by + kind match', () => {
    // Two anchors share the descriptor's geom_hash + kind but belong to another
    // body, so the tier-1 exact set ties. That must not dead-end: tier 2 scopes
    // back to the descriptor's own body and finds its unique candidate.
    const anchors = {
      otherA: anchor('plane', '@gdf|tie', 'other', [1, 0, 0]),
      otherB: anchor('plane', '@gdf|tie', 'other', [-1, 0, 0]),
      mine: anchor('plane', '@gdf|mine', 'feat1', [5, 0, 0]),
    }
    expect(anchorByDescriptor(anchors, descriptor({ geom_hash: '@gdf|tie' }))).toBe(anchors.mine)
  })
})

describe('bundle face facts (BUNDLE_SCHEMA 6)', () => {
  // A flat top face and a cylindrical wall, with one line and one circle edge
  // forming their boundary walk. The published B-rep range puts the cylinder's
  // extent along Z at 0..10; the mesh vertices deliberately span only 0..8 so a
  // mesh-derived length would read 8.
  function platePart(): PartResult {
    return {
      id: 'body_1',
      created_by: 'ex1',
      modified_by: [],
      mesh: {
        vertices: [
          [0, 0, 0], [10, 0, 0], [0, 10, 0],
          [4, 0, 0], [4, 0, 8], [4, 10, 5],
        ],
        faces: [[0, 1, 2], [3, 4, 5]],
        triangle_to_face: [0, 1],
        face_data: [
          { centroid: [0, 0, 0], normal: [0, 0, 1], surface_type: 'flatface', area: 100 },
          {
            centroid: [4, 0, 5], normal: [1, 0, 0], surface_type: 'cylinderface',
            surface_frame: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 4 },
            axial_lo: 0, axial_hi: 10,
          },
        ] as FaceData[],
        face_queries: ['?f0', '?f1'],
        face_edge_queries: [['?e0'], ['?e1']],
      },
      edges: [
        { kind: 'line', start: [0, 0, 0], end: [10, 0, 0] },
        {
          kind: 'circle', center: [0, 0, 0], radius: 4, axis: [0, 0, 1],
          x_axis: [1, 0, 0], angle_start: 0, angle_end: Math.PI * 2,
        },
      ],
      edge_queries: ['?e0', '?e1'],
    }
  }

  it('copies the surface facts in face order and maps each boundary walk to edge indices', () => {
    const mesh = toPartMesh(platePart())
    expect(mesh.faces).toHaveLength(2)
    expect(mesh.faces![0]).toMatchObject({
      surface_type: 'flatface', centroid: [0, 0, 0], normal: [0, 0, 1], area: 100, face_edges: [0],
    })
    expect(mesh.faces![1]).toMatchObject({
      surface_type: 'cylinderface',
      frame: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 4 },
      face_edges: [1],
      axial_length: 10,
    })
  })

  it('rides on the bundle the anchor worker caches', () => {
    const bundle = toPartBundle('doc', 'hash', { body_1: platePart() })
    expect(bundle.bodies[0].faces).toHaveLength(2)
  })

  it('states axial_length only for a cylinder face carrying axial_lo/axial_hi', () => {
    const part: PartResult = {
      id: 'body_x', created_by: 'ex1', modified_by: [],
      mesh: {
        vertices: [], faces: [],
        face_data: [
          {
            centroid: [0, 0, 0], normal: [0, 0, 1], surface_type: 'cylinderface',
            surface_frame: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 4 },
          },
          {
            centroid: [0, 0, 0], normal: [0, 0, 1], surface_type: 'cylinderface',
            surface_frame: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 4 },
            axial_lo: 2, axial_hi: 9,
          },
          {
            centroid: [0, 0, 0], normal: [0, 0, 1], surface_type: 'coneface',
            surface_frame: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 4, semi_angle: 0.3 },
            axial_lo: 0, axial_hi: 6,
          },
          {
            centroid: [0, 0, 0], normal: [0, 0, 1], surface_type: 'torusface',
            surface_frame: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 10, minor_radius: 3 },
            axial_lo: -3, axial_hi: 3,
          },
        ],
      },
    }
    const faces = toPartMesh(part).faces!
    expect(faces[0].axial_length).toBeUndefined()
    expect(faces[1].axial_length).toBeCloseTo(7, 9)
    expect(faces[2].axial_length).toBeUndefined()
    expect(faces[3].axial_length).toBeUndefined()
  })

  it('states no axial_length for a cylinder face without the B-rep range, never the mesh extent', () => {
    const part: PartResult = {
      id: 'body_x', created_by: 'ex1', modified_by: [],
      mesh: {
        vertices: [[4, 0, 0], [4, 0, 10], [0, 4, 5]],
        faces: [[0, 1, 2]],
        triangle_to_face: [0],
        face_data: [{
          centroid: [4, 0, 5], normal: [1, 0, 0], surface_type: 'cylinderface',
          surface_frame: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 4 },
        }],
        face_queries: ['?wall'],
      },
    }
    const faces = toPartMesh(part).faces!
    expect(faces[0].axial_length).toBeUndefined()
  })

  it('scales positions and lengths by the unit factor and areas by its square', () => {
    const bundle = toPartBundle('doc', 'hash', { body_1: platePart() })
    const scaled = scaleBundleToMillimetres(bundle, 25.4)
    const wall = scaled.bodies[0].faces![1]
    expect(wall.centroid[0]).toBeCloseTo(4 * 25.4, 9)
    expect(wall.frame!.origin).toEqual([0, 0, 0])
    expect(wall.frame!.radius).toBeCloseTo(4 * 25.4, 9)
    expect(wall.axial_length).toBeCloseTo(10 * 25.4, 9)
    expect(scaled.bodies[0].faces![0].area).toBeCloseTo(100 * 25.4 * 25.4, 6)
    // The walk is indices, not geometry: scaling must leave it alone.
    expect(wall.face_edges).toEqual([1])
  })

  it('omits the faces list for a body that carries no face_data', () => {
    const partMesh = toPartMesh({ id: 'b', created_by: 'x', modified_by: [], mesh: { vertices: [], faces: [] } })
    expect(partMesh.faces).toBeUndefined()
  })
})
