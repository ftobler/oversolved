import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import type { Sketch, LineSegment, PointEntity } from '@/types/cad'
import { sketchPointGroups } from '@/utils/geometry/sketchPointGroups'
import { buildSketchVertices } from '@/picking/sketchIdBuilders'
import { IdPipeline } from '@/picking/IdPipeline'

// The local 2D point-group partition and the registry's world-space mark index
// must agree for a sketch on a rotated and offset plane: both use the shared
// tolerance and cell math, and registration order is the group entry order.
const plane = new THREE.Matrix4()
  .makeRotationFromEuler(new THREE.Euler(0.4, -0.7, 0.2))
  .setPosition(12, 8, -4)

const sketch: Sketch = {
  L1: { start: [0, 0], end: [4, 0] } as LineSegment,
  L2: { start: [4, 0], end: [4, 3] } as LineSegment,
  P1: { x: 4, y: 0 } as PointEntity,
  L3: { start: [10, 10], end: [14, 10] } as LineSegment,
  P2: { x: 10, y: 10 } as PointEntity,
}

describe('sketch point group parity with the registry mark index', () => {
  it('partitions the same members from local 2D groups and world coincidentMarkIds', () => {
    const local = sketchPointGroups('S1', sketch)
    const vtx = buildSketchVertices('S1', sketch, plane)
    const p = new IdPipeline({ width: 16, height: 16 })
    try {
      p.sketchVertexLayer.registerPart({
        partKey: 'S1',
        vertices: vtx.vertices,
        vertexQueries: vtx.vertexQueries,
      })
      const byEntity = new Map<string, string>()
      for (const q of vtx.vertexQueries) {
        const id = p.registry.lookupKey('sketchVertex', q)
        expect(id).toBeDefined()
        byEntity.set(q, q)
      }
      for (const group of local.groups) {
        const anchorId = p.registry.lookupKey('sketchVertex', group.anchorId)!
        const registryMembers = p.registry.coincidentMarkIds(anchorId)
          .map(id => p.registry.lookup(id)!.entityKey)
        expect(registryMembers).toEqual(group.memberIds)
        for (const memberId of group.memberIds) {
          const id = p.registry.lookupKey('sketchVertex', memberId)!
          const fromMember = p.registry.coincidentMarkIds(id)
            .map(entry => p.registry.lookup(entry)!.entityKey)
          expect(fromMember).toEqual(group.memberIds)
        }
      }
      // Every registered sketch vertex appears in exactly one local group.
      expect(byEntity.size).toBe(local.groups.flatMap(g => g.memberIds).length)
    } finally {
      p.dispose()
    }
  })
})
