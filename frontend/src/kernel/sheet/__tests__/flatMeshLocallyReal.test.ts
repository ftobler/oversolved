// @vitest-environment node
//
// The production flat-mesh entry, end to end through solveLocally: the worker
// path that the request handler calls. It pins the folded render order wiring
// (the pick path's `face_uuids` live inside the mesh) and the cache: a repeat
// is the same object, a K change is a new one.

import { describe, expect, it } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { clearFlatMeshCacheForTest, flatMeshLocally, setSolveLocalsForTest, solveLocally } from '@/kernel/solveLocally'
import { L_DOC, fixedFaceQuery, type Dict } from '@/kernel/sheet/__fixtures__/trackedParts'

const oc = occInstalled() ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}

function trackedDoc(face: string, k: number): Dict {
  return {
    version: 1,
    kind: 'part',
    id: 'flat-mesh-locally',
    features: [
      ...(L_DOC().features as Dict[]),
      {
        id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
        sheet_metal_start: { fixed_face: face, k_factor: k },
      },
    ],
  }
}

describe.skipIf(!oc || !solveBytes)('flatMeshLocally (real kernel through solveLocally)', () => {
  it('maps the flat triangles into the folded render order and caches by build', async () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    setSolveLocalsForTest(async () => oc)
    try {
      const solved = await solveLocally(trackedDoc(face, 0.44))
      expect(solved).not.toBeNull()
      const partId = Object.keys(solved!.sheets ?? {})[0]
      expect(partId).toBeDefined()

      const mesh = await flatMeshLocally(partId)
      expect(mesh.positions.length).toBeGreaterThan(0)
      expect(mesh.indices.length).toBeGreaterThan(0)
      expect(mesh.triangle_to_face.length).toBeGreaterThan(0)
      // At least one triangle stands for a real folded face: the mapping was
      // wired to the render order, not left at -1.
      expect(Array.from(mesh.triangle_to_face).some(index => index >= 0)).toBe(true)
      // Every mapped index names a folded render face.
      const foldedFaces = (solved!.bodies[partId] as {
        mesh?: { face_uuids?: (string | null)[] }
      }).mesh?.face_uuids ?? []
      for (const index of mesh.triangle_to_face) {
        if (index < 0) continue
        expect(foldedFaces[index]).not.toBeUndefined()
      }
      // Outline edges carry folded edge indices too (the L's outer loop).
      expect(mesh.edge_to_index.length).toBeGreaterThan(0)
      expect(Array.from(mesh.edge_to_index).some(index => index >= 0)).toBe(true)

      // A repeat request is the cache's own object.
      expect(await flatMeshLocally(partId)).toBe(mesh)

      // A K change re-recognizes without re-seating the body; the solve drops
      // the worker's flat cache, so the next request builds again (the key's
      // seed/model parts are the unit test's subject).
      const changed = await solveLocally(trackedDoc(face, 0.5), {
        prevState: solved!._build_state,
      })
      expect(changed).not.toBeNull()
      const remeshed = await flatMeshLocally(partId)
      expect(remeshed).not.toBe(mesh)
    } finally {
      setSolveLocalsForTest(null)
      clearFlatMeshCacheForTest()
    }
  }, 120_000)
})
