// The edge-on proof the seam and tangent relabels share, on plain face facts:
// a plane counts when the view direction lies in it, a cylinder along its
// silhouette generators only, and an edge that projects to a point never does.

import { describe, expect, it } from 'vitest'
import { edgeOnSilhouette } from '../silhouetteGeometry'
import type { FaceFact } from '../../occ/faceFacts'
import type { EdgeData } from '../../../types/cad'
import type { ViewFrame } from '../types'

const TOP: ViewFrame = { origin: [0, 0, 0], dir: [0, -1, 0], x_dir: [1, 0, 0] }
const RIGHT: ViewFrame = { origin: [0, 0, 0], dir: [-1, 0, 0], x_dir: [0, 0, -1] }
const FRONT: ViewFrame = { origin: [0, 0, 0], dir: [0, 0, -1], x_dir: [1, 0, 0] }

// The lip's tangent join: the wall x = 5 meets the top round (axis Z through
// (0, 10)) along the line x = 5, y = 10, z 0..20.
const JOIN: EdgeData = { kind: 'line', start: [5, 10, 0], end: [5, 10, 20] }

function fact(partial: Partial<FaceFact> & Pick<FaceFact, 'surfaceType'>): FaceFact {
  return {
    centroid: [0, 0, 0],
    normal: null,
    surfaceFrame: null,
    cylinderAxis: null,
    geomType: 0,
    ...partial,
  }
}

const WALL = fact({ surfaceType: 'flatface', normal: [1, 0, 0] })
const ROUND = fact({ surfaceType: 'cylinderface', surfaceFrame: { origin: [0, 10, 0], axis: [0, 0, 1], radius: 5 } })

describe('edgeOnSilhouette', () => {
  it('a plane seen edge-on proves the join is outline', () => {
    expect(edgeOnSilhouette(JOIN, WALL, TOP)).toBe(true)
  })

  it('a plane seen face-on does not', () => {
    expect(edgeOnSilhouette(JOIN, WALL, RIGHT)).toBe(false)
  })

  it('a cylinder is edge-on along its silhouette generator only', () => {
    expect(edgeOnSilhouette(JOIN, ROUND, TOP)).toBe(true)
    expect(edgeOnSilhouette(JOIN, ROUND, RIGHT)).toBe(false)
  })

  it('an edge that projects to a point is never outline', () => {
    expect(edgeOnSilhouette(JOIN, WALL, FRONT)).toBe(false)
    expect(edgeOnSilhouette(JOIN, ROUND, FRONT)).toBe(false)
  })

  it('a freeform face or a plane without a normal proves nothing', () => {
    expect(edgeOnSilhouette(JOIN, fact({ surfaceType: 'face', normal: [1, 0, 0] }), TOP)).toBe(false)
    expect(edgeOnSilhouette(JOIN, fact({ surfaceType: 'flatface' }), TOP)).toBe(false)
  })
})
