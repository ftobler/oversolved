// Unit tests for the `mid_plane` plane mode: two plane refs build the plane
// halfway between them. A parallel pair is the slab's middle, an angled pair is
// the bisector through the intersection line, and the frame comes from the two
// analytic planes only (no centroid or world-origin default). Pure frame math,
// so no OCC here.

import { describe, it, expect } from 'vitest'
import { initGlobalRepo, type Repository } from '../../query'
import { solvePlane } from '../plane'
import type { PartSolid } from '../../types3d'

type Dict = Record<string, unknown>

function run(repo: Repository, feature: Dict, partStore: Record<string, PartSolid> = {}) {
  return solvePlane(null, null, null, feature, repo, partStore)
}

function planeFeature(id: string, definition: Dict): Dict {
  return { id, kind: 'plane', definition }
}

function close(a: number[], b: number[]) {
  expect(a.length).toBe(b.length)
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9))
}

function dot(a: number[], b: number[]) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

const S22 = Math.sin(Math.PI / 8)
const C22 = Math.cos(Math.PI / 8)
const S45 = Math.SQRT1_2

/** Two plane features solve in order, so the second can name the first. */
function twoPlanes(first: Dict, second: Dict): Repository {
  const repo = initGlobalRepo()
  run(repo, first)
  run(repo, second)
  return repo
}

describe('solvePlane mid_plane', () => {
  it('puts a parallel pair halfway along the first plane normal', () => {
    const repo = twoPlanes(
      planeFeature('plA', { mode: 'offset', plane: '@builtin_plane_front', offset: 40 }),
      planeFeature('plB', { mode: 'offset', plane: '@builtin_plane_front', offset: 0 }),
    )
    const res = run(repo, planeFeature('plMid', {
      mode: 'mid_plane', plane: '@plB', plane2: '@plA',
    }))
    expect(res.status).toBe('ok')
    close(res.plane.origin, [0, 0, 20])
    close(res.plane.normal, [0, 0, 1])
    // Parallel means A's axes, not a derived pair.
    close(res.plane.x_axis, [1, 0, 0])
    close(res.plane.y_axis, [0, 1, 0])
  })

  it('takes the frame from the first ref when the order is reversed', () => {
    const repo = twoPlanes(
      // The first ref carries its own in-plane turn, so "A's axes" is visible.
      planeFeature('plA', {
        mode: 'offset', plane: '@builtin_plane_front', offset: 40, rotation: 90,
      }),
      planeFeature('plB', { mode: 'offset', plane: '@builtin_plane_front', offset: 0 }),
    )
    const res = run(repo, planeFeature('plMid', {
      mode: 'mid_plane', plane: '@plA', plane2: '@plB',
    }))
    close(res.plane.origin, [0, 0, 20])
    close(res.plane.normal, [0, 0, 1])
    close(res.plane.x_axis, [0, 1, 0])
    close(res.plane.y_axis, [-1, 0, 0])
  })

  it('still halves the gap when the second normal faces the other way', () => {
    // A datum flipped by a 180 degree turn: the far face of a slab, whose
    // outward normal points back at A.
    const repo = twoPlanes(
      planeFeature('plFront', { mode: 'offset', plane: '@builtin_plane_front', offset: 0 }),
      planeFeature('plFlip', {
        mode: 'origin_rotation', origin: [0, 0, 40], rotation_axis: 'y', rotation_angle: 180,
      }),
    )
    const res = run(repo, planeFeature('plMid', {
      mode: 'mid_plane', plane: '@plFront', plane2: '@plFlip',
    }))
    close(res.plane.origin, [0, 0, 20])
    // The result keeps A's direction, so the flipped B cannot turn it around.
    close(res.plane.normal, [0, 0, 1])
    close(res.plane.x_axis, [1, 0, 0])
  })

  it('gives the first plane for two coincident refs', () => {
    const repo = twoPlanes(
      planeFeature('plFront', { mode: 'offset', plane: '@builtin_plane_front', offset: 0 }),
      // Same sheet, turned in plane: only A's axes may survive.
      planeFeature('plTurned', {
        mode: 'origin_rotation', origin: [0, 0, 0], rotation_axis: 'z', rotation_angle: 90,
      }),
    )
    const res = run(repo, planeFeature('plMid', {
      mode: 'mid_plane', plane: '@plFront', plane2: '@plTurned',
    }))
    close(res.plane.origin, [0, 0, 0])
    close(res.plane.normal, [0, 0, 1])
    close(res.plane.x_axis, [1, 0, 0])
    close(res.plane.y_axis, [0, 1, 0])
  })

  it('gives the same plane for the same reference in both fields', () => {
    const res = run(initGlobalRepo(), planeFeature('plMid', {
      mode: 'mid_plane', plane: '@builtin_plane_top', plane2: '@builtin_plane_top',
    }))
    close(res.plane.origin, [0, 0, 0])
    close(res.plane.normal, [0, 1, 0])
    close(res.plane.x_axis, [1, 0, 0])
    close(res.plane.y_axis, [0, 0, -1])
  })

  it('builds the 45 degree bisector of Front and Right on the intersection line', () => {
    const res = run(initGlobalRepo(), planeFeature('plMid', {
      mode: 'mid_plane', plane: '@builtin_plane_front', plane2: '@builtin_plane_right',
    }))
    close(res.plane.normal, [S45, 0, S45])
    // Both parent planes hold the origin, and so does the intersection line,
    // which makes it the closest point to A's origin.
    close(res.plane.origin, [0, 0, 0])
    // x runs along the intersection line (the world Y axis here) and the frame
    // is right-handed.
    close(res.plane.x_axis, [0, 1, 0])
    close(res.plane.y_axis, [-S45, 0, S45])
    expect(dot(res.plane.normal, res.plane.x_axis)).toBeCloseTo(0, 12)
    expect(dot(res.plane.normal, res.plane.origin)).toBeCloseTo(0, 12)
  })

  it('flips an obtuse second normal onto the acute bisector', () => {
    // Front's +Z against a sheet turned 135 degrees about Y: the raw normals are
    // 135 degrees apart, so the raw sum would give the wrong side of the pair.
    const repo = twoPlanes(
      planeFeature('plFront', { mode: 'offset', plane: '@builtin_plane_front', offset: 0 }),
      planeFeature('plTurned', {
        mode: 'origin_rotation', origin: [0, 0, 0], rotation_axis: 'y', rotation_angle: 135,
      }),
    )
    const res = run(repo, planeFeature('plMid', {
      mode: 'mid_plane', plane: '@plFront', plane2: '@plTurned',
    }))
    // The acute bisector: 22.5 degrees off Front's +Z, towards the turned sheet.
    close(res.plane.normal, [-S22, 0, C22])
    close(res.plane.origin, [0, 0, 0])
    expect(dot(res.plane.normal, res.plane.x_axis)).toBeCloseTo(0, 12)
    expect(dot(res.plane.normal, res.plane.y_axis)).toBeCloseTo(0, 12)
  })

  it('keeps the closest point on the intersection line to the first origin', () => {
    // Two offset planes that still cross: A is Front at z=10, B is Right moved
    // out to x=6. Their line is x=6, z=10, so the closest point to A's origin
    // [0,0,10] along that line is [6, 0, 10].
    const repo = twoPlanes(
      planeFeature('plA', { mode: 'offset', plane: '@builtin_plane_front', offset: 10 }),
      planeFeature('plB', { mode: 'offset', plane: '@builtin_plane_right', offset: 6 }),
    )
    const res = run(repo, planeFeature('plMid', {
      mode: 'mid_plane', plane: '@plA', plane2: '@plB',
    }))
    close(res.plane.origin, [6, 0, 10])
    // The bisector's normal is equidistant from both parents.
    close(res.plane.normal, [S45, 0, S45])
    expect(dot(res.plane.normal, res.plane.x_axis)).toBeCloseTo(0, 12)
  })

  it('applies the in-plane rotation on top of the two-plane frame', () => {
    const repo = twoPlanes(
      planeFeature('plA', { mode: 'offset', plane: '@builtin_plane_front', offset: 40 }),
      planeFeature('plB', { mode: 'offset', plane: '@builtin_plane_front', offset: 0 }),
    )
    const res = run(repo, planeFeature('plMid', {
      mode: 'mid_plane', plane: '@plA', plane2: '@plB', rotation: 90,
    }))
    close(res.plane.origin, [0, 0, 20])
    close(res.plane.normal, [0, 0, 1])
    close(res.plane.x_axis, [0, 1, 0])
    close(res.plane.y_axis, [-1, 0, 0])
  })

  it('refuses a missing second ref by its field name', () => {
    expect(() => run(initGlobalRepo(), planeFeature('plMid', {
      mode: 'mid_plane', plane: '@builtin_plane_front',
    }))).toThrow(/plane2/)
  })

  it('refuses a missing first ref by its field name', () => {
    expect(() => run(initGlobalRepo(), planeFeature('plMid', {
      mode: 'mid_plane', plane2: '@builtin_plane_front',
    }))).toThrow(/mid_plane needs a first plane reference in plane\b/)
  })

  it('refuses an unknown ref with the field name that holds it', () => {
    expect(() => run(initGlobalRepo(), planeFeature('plMid', {
      mode: 'mid_plane', plane: '@builtin_plane_front', plane2: '@nope',
    }))).toThrow(/plane2: plane not found: "@nope"/)
  })

  it('registers the solved frame under the feature id', () => {
    const repo = initGlobalRepo()
    run(repo, planeFeature('plMid', {
      mode: 'mid_plane', plane: '@builtin_plane_front', plane2: '@builtin_plane_top',
    }))
    const reg = repo.elements.get('plMid') as Dict
    expect(reg).toBeTruthy()
    expect(reg.type).toBe('plane')
    close(reg.origin as number[], [0, 0, 0])
  })
})
