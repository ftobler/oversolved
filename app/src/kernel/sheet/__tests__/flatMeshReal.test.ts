// @vitest-environment node
//
// The flat mesh over the real kernel: the flat triangulation must index the
// FOLDED body's tessellation order (the order occ/tessellation sorts into, which
// is not the canonical order), so a click on a flat triangle resolves to the
// same folded face query a click on the folded body stores. The same file pins
// that a build result carries no flat mesh: the flat body is a lazy request.
//
// The U fixture is used for the pick: its curved bend faces sort after the flat
// ones, so the render order differs from the canonical order on this body.

import { describe, expect, it } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { HandleTable } from '@/kernel/occ/handleTable'
import type { OccShape } from '@/kernel/occ/occTypes'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { solidToEdges, solidToMesh } from '@/kernel/occ/tessellation'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { loadSheetCodes, loadSheetRecognize } from '@/wasm-kernel/loadSheet'
import { setSheetCodesBytes, setSheetRecognizeBytes } from '@/kernel/sheet/sheetCore'
import { recognizeBody } from '@/kernel/sheet/recognizeBody'
import { buildFlatSolid } from '@/kernel/sheet/flatSolid'
import { buildFlatMesh } from '@/kernel/sheet/flatMesh'
import type { RecognizedSheetState } from '@/kernel/sheet/sheetState'
import type { Rigid3, Vec3 } from '@/kernel/sheet/sheetTypes'
import { canonicalFaces } from '@/kernel/occ/partNames'
import { faceCentroid } from '@/kernel/occ/primitives'
import { SHEET_FIXTURES } from '@/kernel/sheet/__fixtures__/sheetParts'
import { bodyOf, buildFixture } from '@/kernel/sheet/__fixtures__/harness'
import { L_DOC, fixedFaceQuery, type Dict } from '@/kernel/sheet/__fixtures__/trackedParts'

const oc = occInstalled() ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
  setSheetRecognizeBytes(loadSheetRecognize())
  setSheetCodesBytes(loadSheetCodes())
}

function trackedState(fixtureName: string): {
  state: RecognizedSheetState
  shape: OccShape
  faceUuids: (string | null)[]
  edgeUuids: (string | null)[]
  faceAncestry: Record<string, string[]>
} {
  const fixture = SHEET_FIXTURES.find(f => f.name === fixtureName)!
  const scope = new DisposeScope()
  // The scope is deliberately not disposed here: the flat build below reads the
  // folded shape's incidence, and the test ends when the process's fixture does.
  const built = buildFixture(oc!, scope, fixture)
  const result = recognizeBody(oc!, scope, bodyOf(built), built.seed)
  if (!result.ok) throw new Error(`${fixtureName} refused: ${JSON.stringify(result.refusal)}`)
  return {
    state: {
      start: 'sm1',
      status: 'tracked',
      seed: { ...built.seed, previous: { panels: [], bends: [] } },
      model: result.model,
      flat: result.flat,
      notes: result.notes,
      roles: result.roles,
      face_uuids: result.face_uuids,
      edge_uuids: result.edge_uuids,
    } as unknown as RecognizedSheetState,
    shape: built.shape,
    faceUuids: built.faceUuids,
    edgeUuids: built.edgeUuids,
    faceAncestry: built.faceAncestry,
  }
}

/** Map a body point through a world-to-flat rigid (`P.to_flat`, `fixed_frame`). */
function toFlat(rigid: Rigid3, p: Vec3): Vec3 {
  const r = rigid.rot
  const t = rigid.trans
  return [
    r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + t[0],
    r[3] * p[0] + r[4] * p[1] + r[5] * p[2] + t[1],
    r[6] * p[0] + r[7] * p[1] + r[8] * p[2] + t[2],
  ]
}

describe.skipIf(!oc || !solveBytes)('the flat mesh and its folded pick path (real OCC)', () => {
  it('resolves a flat triangle to the folded face query, in the folded render order', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const { state, shape, faceUuids, edgeUuids, faceAncestry } = trackedState('u')
      const handle = table.register(shape, 'test')
      const foldedMesh = solidToMesh(oc!, table, handle, {
        faceUuids, faceAncestry, partId: 'body1', createdBy: 'ex1',
      })
      const foldedEdges = solidToEdges(oc!, table, handle, {
        edgeUuids, partId: 'body1', createdBy: 'ex1',
      })
      const solid = buildFlatSolid(oc!, scope, { sheet: state, foldedShape: shape })
      const flat = buildFlatMesh(oc!, scope, solid, state, {
        face_uuids: foldedMesh.face_uuids,
        edge_uuids: foldedEdges.edge_uuids,
      })

      // A panel A face whose canonical position differs from its render position:
      // the U's curved faces sort after the flat ones, which is what makes the
      // translation necessary rather than a no-op.
      const candidate = state.model.panels
        .flatMap(panel => panel.a_faces)
        .find((uuid): uuid is string => {
          if (uuid === null) return false
          const canon = faceUuids.indexOf(uuid)
          const render = (foldedMesh.face_uuids ?? []).indexOf(uuid)
          return canon >= 0 && render >= 0 && canon !== render
        })
      expect(candidate, 'the U must order a panel A face differently in the two walks').toBeDefined()
      const foldedIndex = (foldedMesh.face_uuids ?? []).indexOf(candidate!)
      expect(foldedIndex).toBeGreaterThanOrEqual(0)

      // The flat face standing for that panel must sit at the panel's unfolded
      // place. This is the non-tautological half: it proves the flat face named
      // by `faceSource` is that panel's body, not just some face whose UUID is
      // in the render list.
      const panelIndex = state.model.panels.findIndex(panel => panel.a_faces.includes(candidate!))
      expect(panelIndex).toBeGreaterThanOrEqual(0)
      const foldedCentroid = faceCentroid(
        oc!, scope, canonicalFaces(oc!, scope, shape)[faceUuids.indexOf(candidate!)],
      )
      const flatAt = solid.faceSource.indexOf(candidate!)
      expect(flatAt).toBeGreaterThanOrEqual(0)
      const flatCentroid = faceCentroid(oc!, scope, canonicalFaces(oc!, scope, solid.shape)[flatAt])
      const unfolded = toFlat(state.model.panels[panelIndex].to_flat, foldedCentroid)
      const inFlat = toFlat(state.flat.fixed_frame, flatCentroid)
      expect(inFlat[0]).toBeCloseTo(unfolded[0], 6)
      expect(inFlat[1]).toBeCloseTo(unfolded[1], 6)

      // The flat triangle that stands for that folded face, and the folded click
      // on the same face resolving through the same folded query list.
      const flatTriangle = flat.triangle_to_face.findIndex(index => index === foldedIndex)
      expect(flatTriangle).toBeGreaterThanOrEqual(0)
      const foldedTriangle = foldedMesh.triangle_to_face.findIndex(index => index === foldedIndex)
      expect(foldedTriangle).toBeGreaterThanOrEqual(0)
      expect(foldedMesh.face_queries?.[foldedIndex]).not.toBe('')
      const foldedQuery = foldedMesh.face_queries?.[foldedMesh.triangle_to_face[foldedTriangle]] ?? ''
      const flatQuery = foldedMesh.face_queries?.[flat.triangle_to_face[flatTriangle]] ?? ''
      expect(flatQuery).toBe(foldedQuery)
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  }, 120_000)

  it('maps every flat outline edge back to a folded edge query', () => {
    const scope = new DisposeScope()
    const table = new HandleTable()
    try {
      const { state, shape, faceUuids, edgeUuids, faceAncestry } = trackedState('u')
      const handle = table.register(shape, 'test')
      const foldedMesh = solidToMesh(oc!, table, handle, {
        faceUuids, faceAncestry, partId: 'body1', createdBy: 'ex1',
      })
      const foldedEdges = solidToEdges(oc!, table, handle, {
        edgeUuids, partId: 'body1', createdBy: 'ex1',
      })
      const solid = buildFlatSolid(oc!, scope, { sheet: state, foldedShape: shape })
      const flat = buildFlatMesh(oc!, scope, solid, state, {
        face_uuids: foldedMesh.face_uuids,
        edge_uuids: foldedEdges.edge_uuids,
      })
      expect(flat.edges).toHaveLength(flat.edge_to_index.length)
      let mapped = 0
      for (const index of flat.edge_to_index) {
        expect(index).toBeGreaterThanOrEqual(-1)
        if (index < 0) continue
        mapped++
        expect(foldedEdges.edge_queries[index]).not.toBe('')
      }
      // Every outline curve of the flat is an A outline or a hole edge, so each
      // names a folded edge; a -1 here would mean a flat edge with no source.
      expect(mapped).toBe(state.flat.outer.length + state.flat.holes.reduce((n, hole) => n + hole.length, 0))
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  }, 120_000)

  it('a build result carries no flat mesh: the flat body is a lazy request', () => {
    const doc = {
      features: [
        ...(L_DOC().features as Dict[]),
        {
          id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
          sheet_metal_start: { fixed_face: fixedFaceQuery(oc!, L_DOC()), k_factor: 0.44 },
        },
      ],
    }
    const harness = new SharedHarness(oc!)
    try {
      const response = harness.run(doc)
      expect(response.sheets).toBeDefined()
      expect(Object.keys(response.sheets ?? {})).toHaveLength(1)
      expect('flat_mesh' in response).toBe(false)
      for (const part of Object.values(response.bodies)) {
        expect('flat' in (part as Record<string, unknown>)).toBe(false)
        expect('flat_mesh' in (part as Record<string, unknown>)).toBe(false)
      }
    } finally {
      harness.table.disposeAll()
    }
  }, 120_000)
})
