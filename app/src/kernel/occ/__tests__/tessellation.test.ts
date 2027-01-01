import { describe, it, expect } from 'vitest'
import { assembleMesh, compareEdgeSortKeys, edgeRepresentativePoint, type RawFaceGeom } from '../tessellation'
import type { EdgeData } from '@/types/cad'
import type { Vec3 } from '../primitives'

// A planar quad face as two triangles, with per-face 0-based indices.
function quad(centroid: Vec3, normal: Vec3, corners: [Vec3, Vec3, Vec3, Vec3]): RawFaceGeom {
  return {
    vertices: corners,
    triangles: [
      [0, 1, 2],
      [0, 2, 3],
    ],
    centroid,
    normal,
    surfaceType: 'flatface',
    surfaceFrame: null,
  }
}

describe('assembleMesh', () => {
  it('offsets per-face triangle indices into the global vertex list', () => {
    const faces: RawFaceGeom[] = [
      quad([0, 0, -1], [0, 0, -1], [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
      ]),
      quad([0, 0, 1], [0, 0, 1], [
        [0, 0, 2],
        [1, 0, 2],
        [1, 1, 2],
        [0, 1, 2],
      ]),
    ]
    const mesh = assembleMesh(faces)
    expect(mesh.vertices).toHaveLength(8)
    expect(mesh.faces).toHaveLength(4)
    // second face's triangles must reference vertices 4..7, not 0..3
    expect(mesh.faces[2]).toEqual([4, 5, 6])
    expect(mesh.faces[3]).toEqual([4, 6, 7])
  })

  it('builds triangle_to_face aligned with face_data ordering', () => {
    const faces: RawFaceGeom[] = [
      quad([0, 0, 1], [0, 0, 1], [
        [0, 0, 1],
        [1, 0, 1],
        [1, 1, 1],
        [0, 1, 1],
      ]),
      quad([0, 0, 0], [0, 0, -1], [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
        [0, 1, 0],
      ]),
    ]
    const mesh = assembleMesh(faces)
    // sorted by normal: [0,0,-1] before [0,0,1], so the -Z face is index 0
    expect(mesh.face_data[0].normal).toEqual([0, 0, -1])
    expect(mesh.face_data[1].normal).toEqual([0, 0, 1])
    expect(mesh.triangle_to_face).toEqual([0, 0, 1, 1])
  })

  it('sorts flat faces before curved regardless of input order', () => {
    const curved: RawFaceGeom = {
      vertices: [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
      ],
      triangles: [[0, 1, 2]],
      centroid: [0, 0, 0],
      normal: [0, 0, 1],
      surfaceType: 'cylinderface',
      surfaceFrame: { axis: [0, 0, 1], origin: [0, 0, 0] },
    }
    const flat = quad([5, 5, 5], [1, 0, 0], [
      [5, 5, 5],
      [5, 6, 5],
      [5, 6, 6],
      [5, 5, 6],
    ])
    const mesh = assembleMesh([curved, flat])
    expect(mesh.face_data[0].surface_type).toBe('flatface')
    expect(mesh.face_data[1].surface_type).toBe('cylinderface')
  })

  it('carries the supplied exact area verbatim and never sums triangles', () => {
    const corners: [Vec3, Vec3, Vec3, Vec3] = [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
      [0, 2, 0],
    ]
    const exact: RawFaceGeom = {
      ...quad([0, 0, 0], [0, 0, 1], corners),
      area: 4,
      // A deliberately wrong triangle set: one half-quad triangle, so a
      // triangle sum would be 2, not 4.
      triangles: [[0, 1, 2]],
    }
    const mesh = assembleMesh([exact])
    expect(mesh.face_data[0].area).toBe(4)
  })

  it('leaves area undefined when no area was supplied', () => {
    const mesh = assembleMesh([
      quad([0, 0, 0], [0, 0, 1], [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
        [0, 2, 0],
      ]),
    ])
    expect(mesh.face_data[0].area).toBeUndefined()
  })

  // The mesh-free metadata path the builder registers from counts this face, so
  // the render mesh must too or every later face index shifts by one. A sliver
  // still has a real exact area; it is not a zero-area lie.
  it('keeps a face with no triangles in face_data, with its supplied exact area', () => {
    const empty: RawFaceGeom = {
      vertices: [],
      triangles: [],
      centroid: [9, 9, 9],
      normal: [1, 0, 0],
      surfaceType: 'flatface',
      surfaceFrame: null,
      area: 0.125,
    }
    const real = quad([0, 0, 0], [0, 0, 1], [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ])
    const mesh = assembleMesh([empty, real])
    expect(mesh.face_data).toHaveLength(2)
    const slot = mesh.face_data.findIndex((fd) => fd.centroid[0] === 9)
    expect(mesh.face_data[slot].area).toBe(0.125)
    expect(mesh.triangle_to_face).not.toContain(slot)
  })

  it('carries axial_lo/axial_hi into face_data when present and omits them otherwise', () => {
    const curved: RawFaceGeom = {
      vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
      triangles: [[0, 1, 2]],
      centroid: [0, 0, 0],
      normal: [1, 0, 0],
      surfaceType: 'cylinderface',
      surfaceFrame: { axis: [0, 0, 1], origin: [0, 0, 2], radius: 1 },
      axial_lo: 1,
      axial_hi: 5,
    }
    const flat = quad([5, 5, 5], [0, 0, 1], [
      [5, 5, 5], [5, 6, 5], [5, 6, 6], [5, 5, 6],
    ])
    const mesh = assembleMesh([curved, flat])
    const curvedData = mesh.face_data.find(fd => fd.surface_type === 'cylinderface')!
    expect(curvedData).toMatchObject({ axial_lo: 1, axial_hi: 5 })
    const flatData = mesh.face_data.find(fd => fd.surface_type === 'flatface')!
    expect(flatData).not.toHaveProperty('axial_lo')
    expect(flatData).not.toHaveProperty('axial_hi')
  })

  it('carries bounds into face_data when present and omits them otherwise', () => {
    const withBounds: RawFaceGeom = {
      vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
      triangles: [[0, 1, 2]],
      centroid: [0, 0, 0],
      normal: [1, 0, 0],
      surfaceType: 'cylinderface',
      surfaceFrame: { axis: [0, 0, 1], origin: [0, 0, 2], radius: 1 },
      bounds: { min: [-1, -2, -3], max: [4, 5, 6] },
    }
    const withoutBounds = quad([5, 5, 5], [0, 0, 1], [
      [5, 5, 5], [5, 6, 5], [5, 6, 6], [5, 5, 6],
    ])
    const mesh = assembleMesh([withBounds, withoutBounds])
    const curvedData = mesh.face_data.find(fd => fd.surface_type === 'cylinderface')!
    expect(curvedData.bounds).toEqual({ min: [-1, -2, -3], max: [4, 5, 6] })
    const flatData = mesh.face_data.find(fd => fd.surface_type === 'flatface')!
    expect(flatData).not.toHaveProperty('bounds')
  })
})

describe('edgeRepresentativePoint', () => {
  const spline = (midpoint?: Vec3): EdgeData => ({
    kind: 'spline',
    points: [[0, 0, 0], [1, 2, 0], [2, 3, 0], [4, 1, 0]],
    ...(midpoint && { midpoint }),
  })

  it('prefers the published spline midpoint over the polyline middle', () => {
    expect(edgeRepresentativePoint(spline([7, 8, 9]))).toEqual([7, 8, 9])
  })

  it('falls back to the polyline middle for a legacy spline without midpoint', () => {
    expect(edgeRepresentativePoint(spline())).toEqual([2, 3, 0])
  })
})

describe('compareEdgeSortKeys', () => {
  it('orders straight edges (type 0) before curved (type 1)', () => {
    const line = [0, 'line', 5, 5, 5, 9, 9, 9]
    const circle = [1, 'circle', 0, 0, 0, 3]
    expect(compareEdgeSortKeys(line, circle)).toBe(-1)
    expect(compareEdgeSortKeys(circle, line)).toBe(1)
  })

  it('orders curved kinds lexicographically (arc < circle < spline)', () => {
    const arc = [1, 'arc', 0, 0, 0]
    const circle = [1, 'circle', 0, 0, 0]
    const spline = [1, 'spline', 0, 0, 0]
    expect(compareEdgeSortKeys(arc, circle)).toBe(-1)
    expect(compareEdgeSortKeys(circle, spline)).toBe(-1)
  })

  it('breaks ties by the numeric coordinate fields', () => {
    const a = [0, 'line', 1, 0, 0, 0, 0, 0]
    const b = [0, 'line', 2, 0, 0, 0, 0, 0]
    expect(compareEdgeSortKeys(a, b)).toBe(-1)
    expect(compareEdgeSortKeys(b, a)).toBe(1)
    expect(compareEdgeSortKeys(a, a)).toBe(0)
  })

  it('sorts a mixed edge list deterministically', () => {
    const keys = [
      [1, 'circle', 0, 0, 10, 3],
      [0, 'line', 0, 0, 0, 0, 0, 5],
      [1, 'arc', 0, 0, 0, 10, 0, 1.57],
      [0, 'line', 0, 0, 0, 10, 0, 0],
    ]
    const sorted = [...keys].sort(compareEdgeSortKeys)
    expect(sorted.map((k) => k[1])).toEqual(['line', 'line', 'arc', 'circle'])
  })

  it('throws on a NaN numeric component instead of returning a permutation-dependent order', () => {
    const a = [0, 'line', 1, 0, 0, 0, 0, 0]
    const bad = [...a]
    bad[2] = NaN  // a coordinate component
    expect(() => compareEdgeSortKeys(a, bad)).toThrow(/edge sort key component 2 is NaN/)
    expect(() => compareEdgeSortKeys(bad, a)).toThrow(/edge sort key component 2 is NaN/)
  })
})

describe('assembleMesh face indexing', () => {
  // Regression: `triangle_to_face` once numbered faces by sorted position while
  // `face_data` skipped zero-triangle faces, so every face after an empty one
  // pointed at the next face's data. Then `face_data` was renumbered to skip
  // the empty face, which put render indices one below the registered ones.
  // An empty face now keeps its slot, so both numberings are the sorted one.
  const face = (hasTriangles: boolean, z: number): RawFaceGeom => ({
    vertices: hasTriangles ? [[0, 0, z], [1, 0, z], [0, 1, z]] : [],
    triangles: hasTriangles ? [[0, 1, 2]] : [],
    centroid: [0, 0, z],
    normal: [0, 0, 1],
    surfaceType: 'flatface',
    surfaceFrame: null,
  })

  it('keeps triangle_to_face pointing into face_data when a face tessellates to nothing', () => {
    const mesh = assembleMesh([face(true, 0), face(false, 1), face(true, 2)])

    expect(mesh.face_data).toHaveLength(3)
    // The empty face keeps slot 1 and owns no triangle.
    expect(mesh.triangle_to_face).toEqual([0, 2])
    for (const idx of mesh.triangle_to_face) {
      expect(idx).toBeLessThan(mesh.face_data.length)
    }
  })

  it('is unchanged when every face tessellates', () => {
    const mesh = assembleMesh([face(true, 0), face(true, 1), face(true, 2)])
    expect(mesh.face_data).toHaveLength(3)
    expect(mesh.triangle_to_face).toEqual([0, 1, 2])
  })
})
