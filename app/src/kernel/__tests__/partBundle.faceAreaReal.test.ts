// @vitest-environment node
//
// `toFaceFacts` carries the exact B-rep face area a real OCC render mesh
// publishes, and `scaleBundleToMillimetres` scales those areas by the square
// of the unit factor. The pure `partBundle.test.ts` fixture no longer fakes an
// area; this real-mesh case pins the source of the value.
//
// Skips when the OCC build is absent (npm run occ:install).

import { describe, it, expect } from 'vitest'
import { loadOcc } from '../occ/loadOcc'
import { HandleTable } from '../occ/handleTable'
import { buildCylinder } from '../occ/shapes'
import { solidToMesh } from '../occ/tessellation'
import { toPartBundle, toPartMesh, scaleBundleToMillimetres } from '../partBundle'
import type { PartResult } from '../../types/cad'

const oc = await loadOcc()

describe.skipIf(!oc)('bundle face facts from a real OCC mesh', () => {
  it('toFaceFacts copies the exact render areas and scaling squares them', () => {
    const table = new HandleTable()
    try {
      const handle = buildCylinder(oc!, table, {
        center: [0, 0, 0], axis: [0, 0, 1], radius: 3, height: 10,
      })
      const mesh = solidToMesh(oc!, table, handle, {
        createdBy: 'ex1', partId: 'body_1',
      })
      const part: PartResult = {
        id: 'body_1',
        created_by: 'ex1',
        modified_by: [],
        mesh,
        edges: [],
        edge_queries: [],
      }
      const partMesh = toPartMesh(part)
      expect(partMesh.faces).toHaveLength(mesh.face_data.length)
      const areas = partMesh.faces!.map((face) => face.area!)
      const expected = [Math.PI * 9, Math.PI * 9, 2 * Math.PI * 3 * 10].sort((a, b) => a - b)
      areas.sort((a, b) => a - b)
      areas.forEach((area, i) => expect(area).toBeCloseTo(expected[i], 9))

      const bundle = toPartBundle('doc', 'hash', { body_1: part })
      const scaled = scaleBundleToMillimetres(bundle, 25.4)
      const scaledAreas = scaled.bodies[0].faces!.map((face) => face.area!).sort((a, b) => a - b)
      scaledAreas.forEach((area, i) => {
        expect(area).toBeCloseTo(expected[i] * 25.4 * 25.4, 6)
      })
      table.release(handle)
      table.assertNoLeaks()
    } finally {
      table.disposeAll()
    }
  })
})
