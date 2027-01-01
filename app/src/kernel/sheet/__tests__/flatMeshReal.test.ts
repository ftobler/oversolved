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

import { describe, expect, it, vi } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { HandleTable } from '@/kernel/occ/handleTable'
import type { OccShape } from '@/kernel/occ/occTypes'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { solidToEdges, solidToMesh, renderEdgeRows } from '@/kernel/occ/tessellation'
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
import { canonicalEdges, canonicalFaces } from '@/kernel/occ/partNames'
import { faceCentroid } from '@/kernel/occ/primitives'
import type { EdgeData } from '@/types/cad'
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

function planeNormal(state: RecognizedSheetState): Vec3 {
  const r = state.flat.fixed_frame.rot
  return [r[6], r[7], r[8]]
}

function flatOrigin(state: RecognizedSheetState): Vec3 {
  const r = state.flat.fixed_frame.rot
  const t = state.flat.fixed_frame.trans
  return [
    -(r[0] * t[0] + r[3] * t[1] + r[6] * t[2]),
    -(r[1] * t[0] + r[4] * t[1] + r[7] * t[2]),
    -(r[2] * t[0] + r[5] * t[1] + r[8] * t[2]),
  ]
}

/** The plane offsets of an edge's representative points, relative to the
 *  fixed frame's origin along its normal. */
function edgeDepths(ed: EdgeData, normal: Vec3, origin: Vec3): number[] {
  const points: Vec3[] = ed.kind === 'line'
    ? [ed.start, ed.end]
    : ed.kind === 'spline'
      ? ed.points
      : [ed.center]
  return points.map((p) => {
    const d: Vec3 = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]]
    return d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2]
  })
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
      const gprop = vi.spyOn(oc!.BRepGProp, 'SurfaceProperties_1')
      let flat
      try {
        flat = buildFlatMesh(oc!, scope, solid, state, {
          face_uuids: foldedMesh.face_uuids,
          edge_uuids: foldedEdges.edge_uuids,
        })
        expect(gprop.mock.calls.length, 'the flat mesh never reads a GProp area').toBe(0)
      } finally {
        gprop.mockRestore()
      }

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

  it('draws both skins and the thickness edges, and maps every sourced edge back to its folded edge', () => {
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
      expect(solid.edgeSource).toHaveLength(canonicalEdges(oc!, scope, solid.shape).length)

      const normal = planeNormal(state)
      const origin = flatOrigin(state)
      const t = state.model.thickness
      const depthRanges = flat.edges.map((ed) => {
        const depths = edgeDepths(ed, normal, origin)
        return [Math.min(...depths), Math.max(...depths)] as const
      })
      const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-5
      expect(depthRanges.some(([lo, hi]) => near(lo, 0) && near(hi, 0))).toBe(true)
      expect(depthRanges.some(([lo, hi]) => near(lo, -t) && near(hi, -t))).toBe(true)
      // A thickness edge runs from one skin to the other along the normal.
      const thicknessEdge = flat.edges.some((ed) => {
        if (ed.kind !== 'line') return false
        const depths = edgeDepths(ed, normal, origin)
        return near(Math.min(...depths), -t) && near(Math.max(...depths), 0)
      })
      expect(thicknessEdge).toBe(true)

      // Each flat edge maps through the folded source flatSolid assigned it;
      // an edge with no source draws but is not pickable.
      const rows = renderEdgeRows(oc!, scope, solid.shape)
      expect(rows).toHaveLength(flat.edge_to_index.length)
      const mapped = new Set<number>()
      for (let i = 0; i < rows.length; i++) {
        const source = solid.edgeSource[rows[i].canon] ?? ''
        const expectedIndex = source === '' ? -1 : (foldedEdges.edge_uuids ?? []).indexOf(source)
        if (source !== '') expect(expectedIndex).toBeGreaterThanOrEqual(0)
        expect(flat.edge_to_index[i], `edge ${i}`).toBe(expectedIndex)
        if (expectedIndex < 0) continue
        mapped.add(expectedIndex)
        expect(foldedEdges.edge_queries[expectedIndex]).not.toBe('')
      }
      const outlineCount = state.flat.outer.length + state.flat.holes.reduce((n, hole) => n + hole.length, 0)
      expect(mapped.size).toBeGreaterThanOrEqual(outlineCount * 2)
      // Both skins' outlines map to their own folded edges, not one skin's
      // source reused for the other; side-to-side corners are thickness edges,
      // so the A and B outline totals need not match.
      const roleByUuid = new Map(state.roles.edge_roles.map((row) => [row.edge, row.role]))
      const mappedRoles = [...mapped].map((index) => roleByUuid.get(foldedEdges.edge_uuids?.[index] ?? '') ?? '')
      const outlineA = mappedRoles.filter((role) => role === 'outline_a').length
      const outlineB = mappedRoles.filter((role) => role === 'outline_b').length
      const roleTotal = (role: string): number =>
        state.roles.edge_roles.filter((row) => row.role === role).length
      expect(outlineA).toBeGreaterThan(0)
      expect(outlineB).toBeGreaterThan(0)
      expect(outlineA).toBe(roleTotal('outline_a'))
      expect(outlineB).toBe(roleTotal('outline_b'))
    } finally {
      table.disposeAll()
      scope.dispose()
    }
  }, 120_000)

  for (const name of ['l90', 'u', 'l90Hole', 'coplanarPanels', 'dimple']) {
    it(`${name}: every flat-pattern source curve maps to its folded edge`, () => {
      const scope = new DisposeScope()
      const table = new HandleTable()
      try {
        const { state, shape, faceUuids, edgeUuids, faceAncestry } = trackedState(name)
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
        const mapped = new Set(Array.from(flat.edge_to_index).filter((index) => index >= 0))
        const curves = [
          ...state.flat.outer,
          ...state.flat.holes.flat(),
          ...state.flat.forms.flatMap((form) => form.footprint),
        ]
        for (const curve of curves) {
          if (curve.source_edge === null) continue
          const at = (foldedEdges.edge_uuids ?? []).indexOf(curve.source_edge)
          expect(at, `${name} source ${curve.source_edge}`).toBeGreaterThanOrEqual(0)
          expect(mapped.has(at), `${name} maps source ${curve.source_edge}`).toBe(true)
        }
      } finally {
        table.disposeAll()
        scope.dispose()
      }
    }, 120_000)
  }

  it('a build result carries no flat mesh: the flat body is a lazy request', () => {
    const doc = {
      features: [
        ...(L_DOC().features as Dict[]),
        {
          id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
          sheet_metal_start: { fixed_face: fixedFaceQuery(oc!, L_DOC()) },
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
