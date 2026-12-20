// @vitest-environment node
//
// End leaves sheet mode: `bent` keeps the folded body, `flat` installs the flat
// solid as the part's real shape, and either way the body carries no sheet
// state. A former pick still resolves where the flat result carries the folded
// face or edge identity; a later Convert starts from scratch.

import { beforeEach, describe, it, expect } from 'vitest'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { loadSheetCodes, loadSheetRecognize } from '@/wasm-kernel/loadSheet'
import { setSheetCodesBytes, setSheetRecognizeBytes } from '@/kernel/sheet/sheetCore'
import { buildFlatSolid } from '@/kernel/sheet/flatSolid'
import { canonicalEdges, canonicalFaces } from '@/kernel/occ/partNames'
import { buildIncidence } from '@/kernel/occ/incidence'
import { faceSurfaceType, shapeBndBox } from '@/kernel/occ/primitives'
import { volumeOfDefault } from '@/kernel/occ/volume'
import { SubShapeMap } from '@/kernel/occ/subshapeIdentity'
import { toPartBundle } from '@/kernel/partBundle'
import { setOccLoader } from '@/kernel/solveLocally'
import { constructionUuidToken, makeAncestryQuery } from '@/kernel/query'
import { exportFlatDxfHeadless, measureHeadless } from '@/drive/headlessOps'
import { sheetViewOf } from '@/utils/sheetView'
import { targetsForFlatMeshes } from '@/hooks/useFlatMeshes'
import type { OccShape } from '@/kernel/occ/occTypes'
import type { PartResult, SheetView } from '@/types/cad'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import {
  L_DOC, PLATE_DOC, fixedFaceQuery, flatFaceQuery, lastStore, type Dict,
} from '@/kernel/sheet/__fixtures__/trackedParts'
import { stripPartDoc, withRightPlaneHole } from '@/kernel/sheet/__fixtures__/partDocs'

const installed = occInstalled()
const oc = installed ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
  setSheetRecognizeBytes(loadSheetRecognize())
  setSheetCodesBytes(loadSheetCodes())
  setOccLoader(loadOcc)
}
const ready = oc !== null && solveBytes !== null

function startFeature(
  face: string,
  id = 'sm1',
  extra: Dict = {},
  view?: SheetView,
): Dict {
  return {
    id, kind: 'sheet_metal_start', label: 'Convert',
    ...(view !== undefined && { sheet_view: view }),
    sheet_metal_start: { fixed_face: face, k_factor: 0.44, ...extra },
  }
}

function endFeature(result: 'bent' | 'flat', id = 'end1', start = '@sm1'): Dict {
  return { id, kind: 'sheet_metal_end', label: 'End', sheet_metal_end: { start, result } }
}

function docWith(
  base: Dict,
  inner: readonly Dict[],
): Dict {
  return { ...base, features: [...(base.features as Dict[]), ...inner] }
}

function sheetsOf(response: Parameters<typeof lastStore>[0]): Record<string, SheetResult> {
  return (response as { sheets?: Record<string, SheetResult> }).sheets ?? {}
}

describe.skipIf(!ready)('End sheet metal', () => {
  beforeEach(() => {
    setOccLoader(loadOcc)
  })

  it('bent keeps the folded body, drops the sheet and refuses a flat request', async () => {
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const before = new SharedHarness(oc!)
    const base = docWith(PLATE_DOC(), [startFeature(face)])
    const first = before.run(base)
    const folded = lastStore(first).body_ex1
    const scope = new DisposeScope()
    let foldedVolume: number
    let foldedBox: number[]
    try {
      const shape = before.table.get<OccShape>(folded.shape!)
      foldedVolume = volumeOfDefault(oc!, scope, shape)
      foldedBox = shapeBndBox(oc!, scope, shape).min.concat(shapeBndBox(oc!, scope, shape).max)
    } finally {
      scope.dispose()
    }

    const after = before.run(docWith(PLATE_DOC(), [startFeature(face), endFeature('bent')]), {
      prevState: first._build_state,
    })
    expect(before.res(after, 'end1').status).toBe('ok')
    const part = lastStore(after).body_ex1
    expect(part.sheet).toBeUndefined()
    expect(after.sheets?.body_ex1).toBeUndefined()
    expect(sheetsOf(after)).toEqual({})

    const scope2 = new DisposeScope()
    try {
      const shape = before.table.get<OccShape>(part.shape!)
      expect(volumeOfDefault(oc!, scope2, shape)).toBeCloseTo(foldedVolume, 6)
      expect(shapeBndBox(oc!, scope2, shape).min.concat(shapeBndBox(oc!, scope2, shape).max))
        .toEqual(foldedBox)
      expect(canonicalFaces(oc!, scope2, shape)).toHaveLength(canonicalFaces(
        oc!, scope2, before.table.get<OccShape>(folded.shape!),
      ).length)
    } finally {
      scope2.dispose()
    }
    expect(part.face_uuids).toEqual(folded.face_uuids)

    const bundle = toPartBundle(
      'doc', 'hash', after.bodies as unknown as Record<string, PartResult>, undefined, after.sheets,
    )
    expect(bundle.bodies[0].sheet).toBeUndefined()

    const doc = { version: 1, kind: 'part', features: (docWith(PLATE_DOC(), [
      startFeature(face), endFeature('bent'),
    ])).features }
    await expect(exportFlatDxfHeadless(doc as never, { bodyId: 'body_ex1', partName: 'Plate' }))
      .rejects.toThrow(/not a sheet/)
    await expect(exportFlatDxfHeadless(doc as never, { face, partName: 'Plate' }))
      .rejects.toThrow(/not a sheet metal part/)
    await expect(measureHeadless(doc as never, { flat: { face } }))
      .rejects.toThrow(/not a sheet metal part/)
  }, 240_000)

  it('flat installs a planar solid equal to the flat view and keeps folded picks resolving', () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const h = new SharedHarness(oc!)
    const before = h.run(docWith(L_DOC(), [startFeature(face)]))
    const foldedPart = lastStore(before).body_ex1
    const state = foldedPart.sheet
    if (state === undefined) throw new Error('Convert did not track the sheet')

    const refScope = new DisposeScope()
    let refVolume: number
    let refMin: number[]
    let refMax: number[]
    let refFaces: number
    try {
      const foldedShape = h.table.get<OccShape>(foldedPart.shape!)
      const flat = buildFlatSolid(oc!, refScope, { sheet: state, foldedShape })
      refVolume = volumeOfDefault(oc!, refScope, flat.shape)
      const box = shapeBndBox(oc!, refScope, flat.shape)
      refMin = box.min
      refMax = box.max
      refFaces = canonicalFaces(oc!, refScope, flat.shape).length
    } finally {
      refScope.dispose()
    }

    const after = h.run(docWith(L_DOC(), [startFeature(face), endFeature('flat')]), {
      prevState: before._build_state,
    })
    expect(h.res(after, 'end1').status).toBe('ok')
    const part = lastStore(after).body_ex1
    expect(part.sheet).toBeUndefined()
    expect(after.sheets?.body_ex1).toBeUndefined()

    const check = new DisposeScope()
    let flatShape: OccShape
    let foldedEdgeUuid: string
    let panelQuery: string
    try {
      flatShape = h.table.get<OccShape>(part.shape!)
      expect(volumeOfDefault(oc!, check, flatShape)).toBeCloseTo(refVolume, 6)
      const box = shapeBndBox(oc!, check, flatShape)
      for (let i = 0; i < 3; i++) {
        expect(box.min[i]).toBeCloseTo(refMin[i], 6)
        expect(box.max[i]).toBeCloseTo(refMax[i], 6)
      }
      const faces = canonicalFaces(oc!, check, flatShape)
      expect(faces).toHaveLength(refFaces)
      for (const face of faces) expect(faceSurfaceType(oc!, check, face)).toBe('flatface')

      const faceUuids = part.face_uuids ?? []
      expect(faceUuids).toHaveLength(faces.length)
      expect(faceUuids.every((uuid) => uuid !== null)).toBe(true)
      expect(new Set(faceUuids).size).toBe(faceUuids.length)
      const edges = canonicalEdges(oc!, check, flatShape)
      const edgeUuids = part.edge_uuids ?? []
      expect(edgeUuids).toHaveLength(edges.length)
      expect(edgeUuids.every((uuid) => uuid !== null)).toBe(true)
      expect(new Set(edgeUuids).size).toBe(edgeUuids.length)

      // Find the folded edge where a bend strip meets a thickness side face:
      // it must keep its construction UUID on the flat body.
      const foldedShape = h.table.get<OccShape>(foldedPart.shape!)
      const foldedFaces = canonicalFaces(oc!, check, foldedShape)
      const foldedEdges = canonicalEdges(oc!, check, foldedShape)
      const faceIndex = new SubShapeMap<number>()
      foldedFaces.forEach((f, i) => faceIndex.set(f, i))
      const incidence = buildIncidence(oc!, check, foldedShape)
      const bend = state.model.bends[0]
      if (bend === undefined) throw new Error('the L fixture has no bend')
      const bendUuid = bend.outer_faces.find((uuid): uuid is string => uuid !== null)
        ?? bend.inner_faces.find((uuid): uuid is string => uuid !== null)
      const sides = new Set(state.roles.face_roles
        .filter((row) => row.role === 'side' && row.face !== null)
        .map((row) => row.face as string))
      let edgeIndex = -1
      foldedEdges.forEach((edge, i) => {
        if (edgeIndex >= 0) return
        const adjacent = (incidence.facesOfEdge.get(edge as never) ?? [])
          .map((f) => state.face_uuids[faceIndex.get(f as never) ?? -1] ?? null)
        if (bendUuid !== undefined && adjacent.includes(bendUuid)
          && adjacent.some((uuid) => uuid !== null && sides.has(uuid))) {
          edgeIndex = i
        }
      })
      expect(edgeIndex).toBeGreaterThanOrEqual(0)
      foldedEdgeUuid = (foldedPart.edge_uuids ?? [])[edgeIndex] as string
      expect(foldedEdgeUuid).toBeTruthy()
      expect(edgeUuids).toContain(foldedEdgeUuid)

      // A panel face query picked before End still resolves on the flat body.
      const panelUuid = state.model.panels[0]?.a_faces.find((u): u is string => u !== null)
      if (panelUuid === undefined) throw new Error('the L fixture has no panel face')
      const mesh = (before.bodies.body_ex1 as {
        mesh?: { face_uuids?: (string | null)[]; face_queries?: string[] }
      }).mesh
      const at = mesh?.face_uuids?.indexOf(panelUuid) ?? -1
      panelQuery = at >= 0 ? mesh?.face_queries?.[at] ?? '' : ''
      expect(panelQuery.startsWith('?')).toBe(true)
    } finally {
      check.dispose()
    }

    const planeH = new SharedHarness(oc!)
    const plane = planeH.run(docWith(L_DOC(), [
      startFeature(face),
      endFeature('flat'),
      { id: 'pl1', kind: 'plane', label: 'On panel', definition: { mode: 'on_face', face: panelQuery } },
    ]))
    expect(planeH.res(plane, 'pl1').status, JSON.stringify(planeH.res(plane, 'pl1'))).toBe('ok')

    const filletH = new SharedHarness(oc!)
    const filleted = filletH.run(docWith(L_DOC(), [
      startFeature(face),
      endFeature('flat'),
      {
        id: 'fil1', kind: 'fillet',
        fillet: { edges: [makeAncestryQuery([constructionUuidToken(foldedEdgeUuid)])], radius: 0.5 },
      },
    ]))
    expect(filletH.res(filleted, 'fil1').status, JSON.stringify(filletH.res(filleted, 'fil1'))).toBe('ok')
    expect(lastStore(filleted).body_ex1.sheet).toBeUndefined()
  }, 240_000)

  it('flat keeps a real hole loop and its face edges on an ended L', () => {
    const base = stripPartDoc([[0, 0], [49, 0], [49, 29]], [0, 3, 0], 2, 40)
    const doc = withRightPlaneHole(base, 16, 20, 3, 100)
    const face = fixedFaceQuery(oc!, doc as Dict)
    const h = new SharedHarness(oc!)
    const before = h.run(docWith(doc as Dict, [startFeature(face)]))
    const foldedPart = lastStore(before).body_ex1
    const state = foldedPart.sheet
    if (state === undefined) throw new Error('Convert did not track the holed sheet')
    expect(state.flat.holes).toHaveLength(1)
    const refScope = new DisposeScope()
    let refVolume: number
    try {
      const foldedShape = h.table.get<OccShape>(foldedPart.shape!)
      const flat = buildFlatSolid(oc!, refScope, { sheet: state, foldedShape })
      refVolume = volumeOfDefault(oc!, refScope, flat.shape)
    } finally {
      refScope.dispose()
    }
    const after = h.run(docWith(doc as Dict, [startFeature(face), endFeature('flat')]), {
      prevState: before._build_state,
    })
    expect(h.res(after, 'end1').status, JSON.stringify(h.res(after, 'end1'))).toBe('ok')
    const part = lastStore(after).body_ex1
    expect(part.sheet).toBeUndefined()
    const scope = new DisposeScope()
    try {
      const shape = h.table.get<OccShape>(part.shape!)
      expect(volumeOfDefault(oc!, scope, shape)).toBeCloseTo(refVolume, 5)
      expect((part.face_uuids ?? []).every((uuid) => uuid !== null)).toBe(true)
      expect(new Set(part.face_uuids ?? []).size).toBe((part.face_uuids ?? []).length)
    } finally {
      scope.dispose()
    }
  }, 240_000)

  it('draws the End result as an ordinary body: no flat swap or annotations after End', () => {
    for (const result of ['bent', 'flat'] as const) {
      const face = fixedFaceQuery(oc!, L_DOC())
      const h = new SharedHarness(oc!)
      const features = [
        ...(L_DOC().features as Dict[]),
        startFeature(face, 'sm1', {}, 'flat'),
        endFeature(result),
      ]
      const afterEnd = h.run({ ...L_DOC(), features })
      expect(afterEnd.sheets?.body_ex1).toBeUndefined()
      const viewsEnd = sheetViewOf(features as never, afterEnd.bodies as never, afterEnd.sheets ?? {})
      expect(viewsEnd).toEqual({ body_ex1: 'folded' })
      expect(targetsForFlatMeshes({
        features: features as never,
        partResults: afterEnd.bodies as never,
        sheets: afterEnd.sheets ?? {},
      })).toEqual([])

      const between = h.run({ ...L_DOC(), features: features.slice(0, features.length - 1) })
      expect(between.sheets?.body_ex1).toBeDefined()
      const viewsMid = sheetViewOf(features as never, between.bodies as never, between.sheets ?? {})
      expect(viewsMid).toEqual({ body_ex1: 'flat' })
      expect(targetsForFlatMeshes({
        features: features as never,
        partResults: between.bodies as never,
        sheets: between.sheets ?? {},
      }).map((target) => target.partId)).toEqual(['body_ex1'])
    }
  }, 240_000)

  it('Convert again after End recognizes fresh with no seed state from the earlier sheet', () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const probe = new SharedHarness(oc!)
    const probeSheet = lastStore(probe.run(docWith(L_DOC(), [startFeature(face)]))).body_ex1.sheet
    const outline = probeSheet?.roles.edge_roles.find(
      (row) => (row.role === 'outline_a' || row.role === 'outline_b') && row.edge !== null,
    )
    if (outline?.edge == null) throw new Error('the L fixture has no outline edge')
    const rips = {
      targets: [makeAncestryQuery([constructionUuidToken(outline.edge)])],
      gap: 0.2,
      relief: 'round',
    }
    const first = new SharedHarness(oc!)
    const firstSheet = lastStore(first.run(docWith(L_DOC(), [
      startFeature(face, 'sm1', { default_radius: 7, rips }),
    ]))).body_ex1.sheet
    expect(firstSheet?.seed.rips.length).toBeGreaterThan(0)

    const h = new SharedHarness(oc!)
    const response = h.run(docWith(L_DOC(), [
      startFeature(face, 'sm1', { default_radius: 7, rips }),
      endFeature('bent'),
      startFeature(face, 'sm2', { k_factor: 0.5 }),
    ]))
    expect(h.res(response, 'end1').status).toBe('ok')
    expect(h.res(response, 'sm2').status, JSON.stringify(h.res(response, 'sm2'))).toBe('ok')
    const sheet = lastStore(response).body_ex1.sheet
    expect(sheet).toBeDefined()
    expect(sheet!.start).toBe('sm2')
    expect(sheet!.seed.k).toBeCloseTo(0.5, 9)
    // The first Convert's radius input, rips and face map did not carry over.
    expect(sheet!.seed.default_radius).toBeNull()
    expect(sheet!.seed.rips).toEqual([])
    expect(sheet!.model.rips).toEqual([])
    expect(sheet!.model.panels).toHaveLength(2)
    expect(sheet!.model.bends).toHaveLength(1)
    expect(sheet!.seed.previous.panels.map((entry) => entry.id))
      .toEqual(sheet!.model.panels.map((panel) => panel.id))
    expect(sheet!.seed.previous.bends.map((entry) => entry.id))
      .toEqual(sheet!.model.bends.map((bend) => bend.id))
    const modelIds = new Set([
      ...sheet!.model.panels.flatMap((panel) => panel.a_faces.filter((id): id is string => id !== null)),
      ...sheet!.model.bends.flatMap((bend) => bend.inner_faces.filter((id): id is string => id !== null)),
    ])
    for (const entry of [...sheet!.seed.previous.panels, ...sheet!.seed.previous.bends]) {
      expect(modelIds.has(entry.id)).toBe(true)
    }
  }, 240_000)

  it('refuses an End with no tracked sheet, a second End and an End before its start', () => {
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const h = new SharedHarness(oc!)
    const none = h.run(docWith(PLATE_DOC(), [endFeature('bent', 'end1', '')]))
    expect(h.res(none, 'end1').status).toBe('exception')
    expect(JSON.stringify(h.res(none, 'end1'))).toMatch(/no sheet is tracked here/i)

    const twice = h.run(docWith(PLATE_DOC(), [
      startFeature(face), endFeature('bent'), endFeature('bent', 'end2'),
    ]))
    expect(h.res(twice, 'end1').status).toBe('ok')
    expect(h.res(twice, 'end2').status).toBe('exception')
    expect(JSON.stringify(h.res(twice, 'end2'))).toMatch(/no sheet from Convert is tracked here/i)

    const before = h.run(docWith(PLATE_DOC(), [endFeature('bent'), startFeature(face)]))
    expect(h.res(before, 'end1').status).toBe('exception')
    expect(h.res(before, 'sm1').status).toBe('ok')
  }, 240_000)
})
