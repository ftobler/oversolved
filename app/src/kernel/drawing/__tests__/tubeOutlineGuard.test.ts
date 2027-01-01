// A torus face fact missing the surface frame or the tube radius must not throw
// out of the projection; its seam keeps the ordinary HLR handling.

import { describe, expect, it } from 'vitest'
import { tubeOutline } from '../tubeOutline'
import type { BodySourceTable } from '../sourceTables'
import type { FaceFact } from '../../occ/faceFacts'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { DisposeScope } from '../../occ/disposeScope'
import type { HlrRaw } from '../../occ/hlr'
import type { EdgeDataCircleArc } from '../../../types/cad'
import type { ViewFrame } from '../types'

const FRONT: ViewFrame = { origin: [0, 0, 0], dir: [0, 0, -1], x_dir: [1, 0, 0] }

const RAW: HlrRaw = {
  algo: 'exact',
  segClass: new Uint8Array(),
  segShape: new Int32Array(),
  segSourceKind: new Uint8Array(),
  segSource: new Int32Array(),
  segCurve: new Uint8Array(),
  segParamStart: Int32Array.from([0]),
  params: new Float64Array(),
  ms: 0,
}

const SEAM: EdgeDataCircleArc = {
  kind: 'circle',
  center: [0, 0, 0],
  radius: 7,
  axis: [0, 0, 1],
  x_axis: [1, 0, 0],
  angle_start: 0,
  angle_end: 2 * Math.PI,
}

function tableWith(fact: FaceFact): BodySourceTable {
  return {
    bodyId: 'body_ex1',
    bodyIndex: 0,
    instancePath: null,
    edgeByCanon: Int32Array.from([0]),
    faceByCanon: Int32Array.from([0]),
    edges: [SEAM],
    edgeQueries: ['?e'],
    hiddenEdges: new Set(),
    vertices: [],
    vertexQueries: [],
    hiddenVertices: new Set(),
    faceQueries: ['?f'],
    faceFacts: [fact],
    seamFaces: new Map(),
    edgeFaces: [[0]],
  }
}

function torusFact(surfaceFrame: FaceFact['surfaceFrame']): FaceFact {
  return {
    surfaceType: 'torusface',
    centroid: [0, 0, 0],
    normal: null,
    surfaceFrame,
    cylinderAxis: null,
    geomType: 0,
  }
}

describe('tube outline fact guards', () => {
  it('skips a torus seam whose fact has no surface frame', () => {
    const table = tableWith(torusFact(null))
    expect(tubeOutline({} as OccModule, {} as DisposeScope, [table], [] as OccShape[], RAW, FRONT))
      .toEqual([[]])
  })

  it('skips a torus seam whose fact has no minor radius', () => {
    const table = tableWith(torusFact({ axis: [0, 0, 1], origin: [0, 0, 0], radius: 5 }))
    expect(tubeOutline({} as OccModule, {} as DisposeScope, [table], [] as OccShape[], RAW, FRONT))
      .toEqual([[]])
  })

  it('skips a torus seam whose fact has no major radius', () => {
    const table = tableWith(torusFact({ axis: [0, 0, 1], origin: [0, 0, 0], minor_radius: 2 }))
    expect(tubeOutline({} as OccModule, {} as DisposeScope, [table], [] as OccShape[], RAW, FRONT))
      .toEqual([[]])
  })
})
