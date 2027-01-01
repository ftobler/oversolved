import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { buildSketchVertices } from '@/picking/sketchIdBuilders'
import { sketchPointGroups } from '@/utils/geometry/sketchPointGroups'
import type { Sketch, LineSegment } from '@/types/cad'

// Two line segments meeting at a corner are one visible point group, but every
// member keeps its own query id in the pick layer so all of them stay
// addressable. Coordinate grouping does not consult constraints; dropping a
// coincident rows constraint changes nothing while the points still coincide.
const identity = new THREE.Matrix4()

const cornerSketch = (): Sketch => ({
  lineA: { start: [0, 0], end: [2, 0] } as LineSegment,
  lineB: { start: [2, 0], end: [2, 2] } as LineSegment,
})

describe('useSketchIdRegistration point-group registration', () => {
  it('registers every corner member, with the group anchor first', () => {
    const sketch = cornerSketch()
    const vtx = buildSketchVertices('S1', sketch, identity)
    expect(vtx.vertexQueries).toEqual([
      'vertex:S1:lineA:start',
      'vertex:S1:lineA:end',
      'vertex:S1:lineB:start',
      'vertex:S1:lineB:end',
    ])
    const groups = sketchPointGroups('S1', sketch)
    const group = groups.groupOf('vertex:S1:lineB:start')!
    expect(group.anchorId).toBe('vertex:S1:lineA:end')
    expect(group.memberIds).toEqual(['vertex:S1:lineA:end', 'vertex:S1:lineB:start'])
  })

  it('merges by coordinates even with no coincident constraint in the document', () => {
    const vtx = buildSketchVertices('S1', cornerSketch(), identity)
    expect(vtx.vertexQueries).toContain('vertex:S1:lineA:end')
    expect(vtx.vertexQueries).toContain('vertex:S1:lineB:start')
  })

  it('skips a vertex whose 2D coordinate is non-finite', () => {
    // A NaN corner would bucket at the origin in the mark index and answer every
    // click near it, so it must never become a pickable vertex.
    const vtx = buildSketchVertices('S1', {
      lineA: { start: [NaN, 0], end: [2, 0] } as LineSegment,
    }, identity)

    expect(vtx.vertexQueries).toEqual(['vertex:S1:lineA:end'])
    expect(vtx.vertices).toHaveLength(1)
  })
})
