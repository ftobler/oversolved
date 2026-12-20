// The ID-layer payloads the assembly scene registers. The invariant that matters
// is the positional join: a pick lands on a triangle or a segment, and the query
// it names must be the entity `entityAnchors` indexed anchors under.

import { describe, it, expect } from 'vitest'
import type { PartResult, PartInstance, Transform3D } from '@/types/cad'
import type { MeshPayload } from '@/kernel/solveAssembly'
import { assemblyEntityKey } from '@/utils/anchorCandidates'
import { buildAnchorTable, type AnchorTable } from '@/utils/anchorGizmos'
import { buildPickParts, offsetPickParts, pickEdgesForRegistration, pickVerticesForRegistration } from '@/utils/assemblyPick'
import { getAssemblyPartGroups } from '@/utils/assemblyRender'
import {
  composeTransforms, IDENTITY_TRANSFORM, makeTransform, quatFromAxisAngle, rotateVector, type Vec3,
} from '@/utils/transform3d'
import { poseAnchorTable } from '@/kernel/anchorPose'
import type { EdgeCurve } from '@/kernel/partBundle'

const PART = 'h1'

const LINE: EdgeCurve = {
  id: 'e0', kind: 'line', point: [5, 0, 0],
  endpoints: [[0, 0, 0], [10, 0, 0]],
}

const CIRCLE: EdgeCurve = {
  id: 'e1', kind: 'circle', point: [0, 0, 0], axis: [0, 0, 1], radius: 2,
  x_axis: [1, 0, 0], angle_start: 0, angle_end: Math.PI * 2,
  endpoints: [[2, 0, 0], [2, 0, 0]],
}

/** Two triangles: face 0 gets the first, face 1 the second. */
function makeMesh(overrides?: Partial<MeshPayload>): MeshPayload {
  return {
    vertices: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 0]),
    indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
    faceIdsPerTriangle: new Uint32Array([0, 1]),
    edges: [LINE],
    entityAnchors: {
      faces: [['a_f0'], []],
      edges: [['a_e0']],
      vertices: [['a_v0'], ['a_v1']],
    },
    ...overrides,
  }
}

const ANCHORS: AnchorTable = buildAnchorTable({
  [PART]: {
    a_f0: { kind: 'plane', point: [3, 3, 0], axis: [0, 0, 1] },
    a_e0: { kind: 'line', point: [5, 0, 0], axis: [1, 0, 0] },
    a_v0: { kind: 'point', point: [0, 0, 0], axis: [0, 0, 1] },
    a_v1: { kind: 'point', point: [10, 0, 0], axis: [0, 0, 1] },
  },
})

function build(mesh: MeshPayload, anchors: AnchorTable = ANCHORS) {
  return buildPickParts({ [PART]: [mesh] }, anchors)[0]
}

describe('buildPickBodies', () => {
  it('names one body per mesh, keyed the way the render list keys it', () => {
    const parts = buildPickParts({ [PART]: [makeMesh(), makeMesh()] }, ANCHORS)
    expect(parts.map(b => b.partKey)).toEqual([`${PART}:body_0`, `${PART}:body_1`])
    // The offsetter keys each body's pose by its instance handle, not the bodyKey.
    expect(parts.map(b => b.handle)).toEqual([PART, PART])
  })

  it('expands the index into a non-indexed triangle soup the face layer wants', () => {
    const { faces } = build(makeMesh())
    expect(faces!.positions.length).toBe(2 * 9)
    // Triangle 0 is vertices 0,1,2 of the indexed mesh.
    expect([...faces!.positions.slice(0, 9)]).toEqual([0, 0, 0, 10, 0, 0, 0, 10, 0])
  })

  it('gives every face a pick id, matable or not, so an anchor-less hit can resolve to nothing', () => {
    const { faces } = build(makeMesh())
    expect(faces!.faceQueries).toEqual([
      assemblyEntityKey(PART, 0, 'face', 0),
      assemblyEntityKey(PART, 0, 'face', 1),  // no anchor, still pickable
    ])
    expect([...faces!.triangleToFace]).toEqual([0, 1])
  })

  it('counts a face that owns no triangles, so it keeps its entity slot', () => {
    const mesh = makeMesh({
      faceIdsPerTriangle: new Uint32Array([0, 0]),
      entityAnchors: { faces: [['a_f0'], [], []], edges: [], vertices: [] },
    })
    expect(build(mesh).faces!.faceQueries).toHaveLength(3)
  })

  it('joins each sampled segment back to the curve that produced it', () => {
    const { edges } = build(makeMesh({ edges: [LINE, CIRCLE] }))
    expect(edges!.edgeQueries).toEqual([
      assemblyEntityKey(PART, 0, 'edge', 0),
      assemblyEntityKey(PART, 0, 'edge', 1),
    ])
    // A line is one segment; the full circle takes the default resolution.
    expect(edges!.segmentToEdge[0]).toBe(0)
    expect(edges!.segmentToEdge.filter(i => i === 0)).toHaveLength(1)
    expect(edges!.segmentToEdge.filter(i => i === 1)).toHaveLength(64)
    expect(edges!.segmentPositions.length).toBe(edges!.segmentToEdge.length * 6)
  })

  it('takes vertex positions from the anchor table, already in the solved pose', () => {
    const { vertices } = build(makeMesh())
    expect(vertices!.vertices).toEqual([[0, 0, 0], [10, 0, 0]])
    expect(vertices!.vertexQueries).toEqual([
      assemblyEntityKey(PART, 0, 'vertex', 0),
      assemblyEntityKey(PART, 0, 'vertex', 1),
    ])
  })

  it('bakes vertex slots at the solved pose so the offset buffer lands on the drawn orb', () => {
    // Part-local anchors, a solved pose, and a settling offset on top of it:
    // the pick geometry is baked once at the solved pose (pickGeometryPose)
    // and offset onto the drawn pose with the rest of the ID buffer, where it
    // must meet the orb the viewport poses straight at the drawn pose.
    const local = { [PART]: { a_v0: { kind: 'point' as const, point: [1, 0, 0] as Vec3, axis: [0, 0, 1] as Vec3 } } }
    const solved = makeTransform([0, 0, 4], quatFromAxisAngle([0, 0, 1], Math.PI / 2))
    const drawn = composeTransforms(makeTransform([5, 0, 0], quatFromAxisAngle([1, 0, 0], Math.PI / 3)), solved)
    const mesh = makeMesh({ entityAnchors: { faces: [[], []], edges: [[]], vertices: [['a_v0']] } })
    const baked = buildPickParts({ [PART]: [mesh] }, poseAnchorTable(local, { [PART]: solved }))
    const slot = (part: typeof baked[number]) => part.vertices!.vertices[0]
    const bakedSlot = slot(baked[0])
    const solvedAnchor = poseAnchorTable(local, { [PART]: solved })[PART].a_v0.point
    for (let i = 0; i < 3; i++) expect(bakedSlot[i]).toBeCloseTo(solvedAnchor[i], 6)
    const offset = offsetPickParts(baked, { [PART]: solved }, { [PART]: drawn })
    const drawnOrb = poseAnchorTable(local, { [PART]: drawn })[PART].a_v0.point
    for (let i = 0; i < 3; i++) expect(slot(offset[0])[i]).toBeCloseTo(drawnOrb[i], 6)
  })

  it('skips a vertex with no anchor, keeping the surviving vertices on their own slots', () => {
    const mesh = makeMesh({
      entityAnchors: { faces: [], edges: [], vertices: [[], ['a_v1']] },
    })
    const { vertices } = build(mesh)
    expect(vertices!.vertices).toEqual([[10, 0, 0]])
    expect(vertices!.vertexQueries).toEqual([assemblyEntityKey(PART, 0, 'vertex', 1)])
    // The slot is recorded, which is what a hidden-index filter reads.
    expect(vertices!.slotIndices).toEqual([1])
  })

  it('carries the bundle hidden lists onto the pick body', () => {
    const part = build(makeMesh({ hiddenEdges: [0], hiddenVertices: [1] }))
    expect(part.hiddenEdges).toEqual([0])
    expect(part.hiddenVertices).toEqual([1])
    // The payloads themselves stay whole: the selection overlay draws from them.
    expect(part.edges!.segmentToEdge).toEqual(new Uint32Array([0]))
    expect(part.vertices!.vertices).toHaveLength(2)
  })

  it('offers no edge or vertex layer for a bundle cached before the entity index existed', () => {
    const part = build(makeMesh({ edges: [], entityAnchors: undefined }))
    expect(part.edges).toBeNull()
    expect(part.vertices).toBeNull()
    // Faces survive: their count comes from the triangle map, not the index.
    expect(part.faces!.faceQueries).toHaveLength(2)
  })

  it('builds a triangle-perimeter boundary loop for a face with one triangle', () => {
    const { faceBoundaries } = build(makeMesh())
    // Triangle 0 (verts 0,1,2): all 3 edges are unshared within face 0, so all 3 survive.
    expect(faceBoundaries!.get(0)!.length).toBe(3 * 6)
    expect(faceBoundaries!.get(1)!.length).toBe(3 * 6)
  })

  it('drops the shared interior edge when two triangles tessellate one face', () => {
    const mesh = makeMesh({ faceIdsPerTriangle: new Uint32Array([0, 0]) })
    const { faceBoundaries } = build(mesh)
    // Triangles (0,1,2) and (1,3,2) share edge (1,2): that edge appears twice
    // within face 0 and is interior, not boundary, so only the 4 outer edges
    // of the resulting quad remain.
    expect(faceBoundaries!.get(0)!.length).toBe(4 * 6)
    expect(faceBoundaries!.has(1)).toBe(false)
  })

  // A lateral cylinder strip whose seam column is duplicated, like OCC's.
  function cylinderStripPayload(): MeshPayload {
    const columns = 4
    const vertices = new Float32Array((columns + 1) * 2 * 3)
    for (const [zRow, z] of [0, 1].entries()) {
      for (let i = 0; i <= columns; i++) {
        const angle = ((i === columns ? 0 : i) / columns) * 2 * Math.PI
        const at = (zRow * (columns + 1) + i) * 3
        vertices[at] = Math.cos(angle)
        vertices[at + 1] = Math.sin(angle)
        vertices[at + 2] = z
      }
    }
    const at = (zRow: number, column: number) => zRow * (columns + 1) + column
    const indices = new Uint32Array(columns * 2 * 3)
    for (let i = 0; i < columns; i++) {
      const a = at(0, i), b = at(0, i + 1), c = at(1, i), d = at(1, i + 1)
      indices.set([a, b, c, b, d, c], i * 6)
    }
    return {
      vertices,
      indices,
      faceIdsPerTriangle: new Uint32Array(columns * 2),
      edges: [],
    }
  }

  it('welds the seam of a cylinder lateral face, leaving only its two rims', () => {
    // The assembly outline runs the same builder as the part editor, over the
    // solved MeshPayload shim: a seam must stay as invisible here as it is there.
    const boundary = build(cylinderStripPayload()).faceBoundaries!.get(0)!
    expect(boundary.length).toBe(2 * 4 * 6)
    for (let i = 0; i < boundary.length; i += 6) {
      expect(Math.abs(boundary[i + 2] - boundary[i + 5])).toBeLessThan(1e-6)
    }
  })

  it('offers no face boundaries for an empty mesh', () => {
    const part = build({
      vertices: new Float32Array(0),
      indices: new Uint32Array(0),
      faceIdsPerTriangle: new Uint32Array(0),
      edges: [],
    })
    expect(part.faceBoundaries).toBeNull()
  })

  it('offers no layers at all for an empty mesh', () => {
    const part = build({
      vertices: new Float32Array(0),
      indices: new Uint32Array(0),
      faceIdsPerTriangle: new Uint32Array(0),
      edges: [],
    })
    expect(part.faces).toBeNull()
    expect(part.edges).toBeNull()
    expect(part.vertices).toBeNull()
  })
})

// The ID buffer is registered from a solve-time snapshot; the parts are drawn at
// the settling pose. The offset keeps those two descriptions of "where the
// geometry is" in step through a commit, so a click in the window lands on the
// entity under the cursor instead of its pre-drag twin.
describe('picking payloads with hidden seams', () => {
  // LINE is curve 0 and CIRCLE curve 1. Hiding curve 0 must drop only its
  // segment and leave the circle's 64 segments naming entity 1.
  it('pickEdgesForRegistration drops a hidden edge\'s segments and keeps later ownership', () => {
    const part = build(makeMesh({ edges: [LINE, CIRCLE], hiddenEdges: [0] }))
    const reg = pickEdgesForRegistration(part.edges, part.hiddenEdges)!
    expect(reg.segmentToEdge).toHaveLength(64)
    expect(new Set(reg.segmentToEdge)).toEqual(new Set([1]))
    expect(reg.edgeQueries).toEqual(part.edges!.edgeQueries)
    expect(reg.segmentPositions.length).toBe(reg.segmentToEdge.length * 6)
  })

  it('pickEdgesForRegistration refuses an all-hidden edge payload', () => {
    const part = build(makeMesh({ edges: [LINE], hiddenEdges: [0] }))
    expect(pickEdgesForRegistration(part.edges, part.hiddenEdges)).toBeNull()
  })

  it('pickVerticesForRegistration filters slots, not compacted positions', () => {
    // Slot 0 has no anchor, slot 1 is the hidden seam vertex, slot 2 survives.
    const part = build(makeMesh({
      entityAnchors: { faces: [], edges: [], vertices: [[], ['a_v1'], ['a_v0']] },
      hiddenVertices: [1],
    }))
    expect(part.vertices!.slotIndices).toEqual([1, 2])
    const reg = pickVerticesForRegistration(part.vertices, part.hiddenVertices)!
    expect(reg.vertexQueries).toEqual([assemblyEntityKey(PART, 0, 'vertex', 2)])
    expect(reg.vertices).toEqual([[0, 0, 0]])
  })

  it('leaves a payload untouched when nothing is hidden', () => {
    const part = build(makeMesh())
    expect(pickEdgesForRegistration(part.edges, undefined)).toBe(part.edges)
    expect(pickVerticesForRegistration(part.vertices, [])).toBe(part.vertices)
  })
})

describe('offsetPickBodies', () => {
  function renderPart(handle: string): PartResult {
    return {
      id: `${handle}:body_0`,
      created_by: handle,
      modified_by: [],
      mesh: {
        vertices: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
        faces: new Uint32Array([0, 1, 2]),
      },
    }
  }

  function part(handle: string): PartInstance {
    return { handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM } }
  }

  it('translates every layer of the pick body onto the drawn pose', () => {
    const pick = build(makeMesh())
    const drawn = { [PART]: { ...IDENTITY_TRANSFORM, tx: 3 } }
    const [moved] = offsetPickParts([pick], { [PART]: IDENTITY_TRANSFORM }, drawn)

    // Faces: the first triangle's first vertex sits at the part origin.
    expect([...moved.faces!.positions.slice(0, 3)]).toEqual([3, 0, 0])
    // Edges: the line segment from x=0 to x=10.
    expect([...moved.edges!.segmentPositions.slice(0, 6)]).toEqual([3, 0, 0, 13, 0, 0])
    // Vertices: the two anchor points already carried into the solved pose.
    expect(moved.vertices!.vertices).toEqual([[3, 0, 0], [13, 0, 0]])
    // Face boundaries: triangle 0's perimeter.
    expect([...moved.faceBoundaries!.get(0)!.slice(0, 3)]).toEqual([3, 0, 0])
  })

  it('places a pick vertex at the same world point the render group draws', () => {
    const pick = build(makeMesh())
    const offset: Transform3D = { ...IDENTITY_TRANSFORM, tx: 3, ty: -2 }
    const [moved] = offsetPickParts([pick], { [PART]: IDENTITY_TRANSFORM }, { [PART]: offset })

    const group = getAssemblyPartGroups(
      { [`${PART}:body_0`]: renderPart(PART) },
      [part(PART)],
      null,
      new Set(),
      { [PART]: offset },
    )[0]
    const groupOffset = makeTransform(group.position, group.quaternion)
    const [rx, ry, rz] = rotateVector(
      [groupOffset.qx, groupOffset.qy, groupOffset.qz, groupOffset.qw],
      [0, 0, 0],
    )
    expect(moved.faces!.positions[0]).toBeCloseTo(rx + groupOffset.tx, 9)
    expect(moved.faces!.positions[1]).toBeCloseTo(ry + groupOffset.ty, 9)
    expect(moved.faces!.positions[2]).toBeCloseTo(rz + groupOffset.tz, 9)
  })

  it('returns an identity-offset body by reference (no churn)', () => {
    const pick = build(makeMesh())
    const same = offsetPickParts([pick], { [PART]: IDENTITY_TRANSFORM }, { [PART]: IDENTITY_TRANSFORM })
    expect(same[0]).toBe(pick)
  })

  // A composed identity can come back a hair off exact (a quaternion product
  // that should cancel). The pick buffer must recognize that as "at rest" and
  // return the body by reference, not churn a fresh soup every settle tick.
  it('treats a negligible quaternion perturbation as at rest', () => {
    const pick = build(makeMesh())
    const same = offsetPickParts(
      [pick],
      { [PART]: IDENTITY_TRANSFORM },
      { [PART]: { ...IDENTITY_TRANSFORM, qx: 1e-7 } },
    )
    expect(same[0]).toBe(pick)
  })

  it('still offsets a rotation above the tolerance', () => {
    const pick = build(makeMesh())
    const moved = offsetPickParts(
      [pick],
      { [PART]: IDENTITY_TRANSFORM },
      { [PART]: { ...IDENTITY_TRANSFORM, qx: 1e-2 } },
    )
    expect(moved[0]).not.toBe(pick)
  })

  it('leaves a body with no baked pose alone', () => {
    const pick = build(makeMesh())
    const same = offsetPickParts([pick], {}, { [PART]: { ...IDENTITY_TRANSFORM, tx: 3 } })
    expect(same[0]).toBe(pick)
  })
})
