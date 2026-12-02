// @vitest-environment node
//
// Rips (spine, "Rips and overlap"; plan sheet-metal-rips): a closed bend loop
// cannot unfold, so Convert removes the bend zone a picked bend face names,
// leaving a gap between the freed walls. These tests drive the real start leaf
// inside the real sheet transaction: the refusal a closed loop gets without
// rips and the pickable targets it suggests, the box flattened after ripping
// its four vertical bends, the square relief's recorded kind, the gap field
// refusals, the tube opened by one rip, the partial rip's rollback and hint,
// the edge refusal, and the construction-path naming that makes a rip's faces
// stable.

import { describe, it, expect } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { HandleTable } from '@/kernel/occ/handleTable'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { setSheetCodesBytes, setSheetRecognizeBytes } from '@/kernel/sheet/sheetCore'
import { loadSheetCodes, loadSheetRecognize } from '@/wasm-kernel/loadSheet'
import { Repository } from '@/kernel/query'
import { constructionUuidToken, makeAncestryQuery } from '@/kernel/query'
import { refusalHintOf } from '@/kernel/errors'
import { canonicalEdges, canonicalFaces } from '@/kernel/occ/partNames'
import { buildIncidence } from '@/kernel/occ/incidence'
import { faceCentroid } from '@/kernel/occ/primitives'
import { volumeOf } from '@/kernel/occ/booleans'
import type { PartSolid } from '@/kernel/types3d'
import type { OccModule, OccShape } from '@/kernel/occ/occTypes'
import { solveSheetMetalStart } from '@/kernel/features/sheetMetalStart'
import { solveLeafWithSheets } from '@/kernel/sheet/sheetTransaction'
import { recognizeBody } from '@/kernel/sheet/recognizeBody'
import { makeFaceIndexCache } from '@/kernel/features/shared/faceResolution'
import { resolveFacesByQuery } from '@/kernel/features/shared/faceResolution'
import { faceSurfaceType } from '@/kernel/occ/primitives'
import { mintFaceUuid, sheetFacePath } from '@/kernel/constructionName'
import { faceNear, syntheticNames, traySolid } from '@/kernel/sheet/__fixtures__/profiles'
import { ringSolid } from '@/kernel/sheet/__fixtures__/sheetParts'
import type { SheetState } from '@/kernel/sheet/sheetState'

const oc = occInstalled() ? await loadOcc() : null
if (oc) {
  loadSolver()
  setSheetRecognizeBytes(loadSheetRecognize())
  setSheetCodesBytes(loadSheetCodes())
}

type Dict = Record<string, unknown>

interface Rig {
  table: HandleTable
  store: Record<string, PartSolid>
  part: PartSolid
  shape: OccShape
  feature: Dict
  scope: DisposeScope
  queryAt: (index: number) => string
  edgeQueryAt: (index: number) => string
}

/** One body, its synthetic construction names and a Convert feature. */
function rig(build: (oc: OccModule, scope: DisposeScope) => OccShape): Rig {
  const scope = new DisposeScope()
  const shape = build(oc!, scope)
  const names = syntheticNames(oc!, scope, shape)
  const table = new HandleTable()
  const part: PartSolid = {
    id: 'body_sm1',
    created_by: 'sm1',
    modified_by: ['sm1'],
    shape: table.register(shape, 'sm1'),
    sketch_id: '',
    brep_diff: null,
    profile_queries: [],
    face_uuids: names.face_uuids,
    edge_uuids: names.edge_uuids,
    face_ancestry: names.face_ancestry,
    edge_ancestry: {},
    face_cap_ancestry: {},
    face_owner: {},
    edge_owner: {},
  }
  const store = { body_sm1: part }
  const feature: Dict = {
    id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
    sheet_metal_start: { fixed_face: '', k_factor: 0.5 },
  }
  const queryAt = (index: number): string => {
    const uuid = names.face_uuids[index]
    if (uuid === null || uuid === undefined) throw new Error('fixture face has no name')
    return makeAncestryQuery([constructionUuidToken(uuid)])
  }
  const edgeQueryAt = (index: number): string => {
    const uuid = names.edge_uuids[index]
    if (uuid === null || uuid === undefined) throw new Error('fixture edge has no name')
    return makeAncestryQuery([constructionUuidToken(uuid)])
  }
  return { table, store, part, shape, feature, scope, queryAt, edgeQueryAt }
}

function params(rig: Rig, targets: string[] = [], gap = 0.2, relief: 'round' | 'square' = 'round'): Dict {
  const start = rig.feature.sheet_metal_start as Dict
  return {
    ...start,
    ...(targets.length > 0 && { rips: { targets, gap, relief } }),
  }
}

/** Run the leaf inside the transaction, the production path minus the builder. */
function convert(rig: Rig, field: Dict): { result: Dict; error: unknown } {
  const ctx = {
    oc: oc!,
    scope: rig.scope,
    table: rig.table,
    store: rig.store,
    featureId: 'sm1',
    kind: 'sheet_metal_start',
    params: field,
    featuresById: { sm1: rig.feature },
  }
  const feature = { ...rig.feature, sheet_metal_start: field }
  try {
    const result = solveLeafWithSheets(ctx, () =>
      solveSheetMetalStart(oc!, rig.scope, rig.table, feature, new Repository(), rig.store, { sm1: feature }),
    )
    return { result: result as Dict, error: null }
  } catch (e) {
    return { result: {}, error: e }
  }
}

function sheetOf(rig: Rig): SheetState {
  const sheet = rig.store.body_sm1.sheet
  if (sheet === undefined) throw new Error('the body was not tracked')
  return sheet
}

/** The four corner outer bend faces of a tray, by the centroid of the vertical
 *  fillet: the box corner each one bends. */
function trayCornerFaces(oc2: OccModule, scope: DisposeScope, shape: OccShape): string[] {
  const faces = canonicalFaces(oc2, scope, shape)
  const wanted: [number, number, number][] = [
    [1.8, 1.8, 17.5], [1.8, 38.2, 17.5], [38.2, 1.8, 17.5], [38.2, 38.2, 17.5],
  ]
  return wanted.map((point) => {
    let best = -1
    let bestDistance = Number.POSITIVE_INFINITY
    faces.forEach((face, i) => {
      const c = faceCentroid(oc2, scope, face)
      const d = Math.hypot(c[0] - point[0], c[1] - point[1], c[2] - point[2])
      if (d < bestDistance) {
        bestDistance = d
        best = i
      }
    })
    return String(best)
  })
}

const tray = (side = 40) => (oc2: OccModule, scope: DisposeScope) =>
  traySolid(oc2, scope, side, 30, 2, 3)

/** The first edge shared by a flat panel and a bend cylinder: the panel-bend
 *  seam a closed loop's edge rip would cut. */
function tangentEdgeIndex(oc2: OccModule, scope: DisposeScope, shape: OccShape): number {
  const inc = buildIncidence(oc2, scope, shape)
  for (const [i, edge] of canonicalEdges(oc2, scope, shape).entries()) {
    const types = ((inc.facesOfEdge.get(edge as never) ?? []) as OccShape[])
      .map((face) => faceSurfaceType(oc2, scope, face))
    if (types.includes('flatface') && types.includes('cylinderface')) return i
  }
  throw new Error('the fixture has no panel-bend edge')
}

describe.skipIf(!oc)('sheet metal rips (real OCC + WASM)', () => {
  it('a closed box refuses ClosedLoop and suggests four rip faces that resolve', () => {
    const r = rig(tray())
    try {
      // A fixed face is needed for the seed; the refusal is the walk's.
      const fixed = faceNear(oc!, r.scope, r.shape, [20, 20, 0])
      ;(r.feature.sheet_metal_start as Dict).fixed_face = r.queryAt(fixed)
      const { error } = convert(r, params(r))
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toContain('close a loop')
      const hint = refusalHintOf((error as { hint?: unknown }).hint)
      expect(hint).toBeDefined()
      expect(hint!.faces).toHaveLength(4)
      expect(hint!.queries).toHaveLength(4)
      // Every suggested query resolves to exactly one bend face of this body, so
      // the chips and the MCP hint are paste-ready as rip targets.
      const faceIndex = makeFaceIndexCache(oc!, r.scope, r.table)(r.part)
      for (const query of hint!.queries) {
        const face = resolveFacesByQuery(oc!, r.scope, r.table, r.part, faceIndex, [query]).get(query)
        expect(face, query).not.toBeNull()
        expect(faceSurfaceType(oc!, r.scope, face as OccShape)).toBe('cylinderface')
      }
      // A refusal leaves the store untouched (K3).
      expect(r.store.body_sm1.sheet).toBeUndefined()
    } finally {
      r.scope.dispose()
    }
  }, 120_000)

  it('rips the four vertical bends and flattens the box to a cross', () => {
    const r = rig(tray())
    try {
      const fixed = faceNear(oc!, r.scope, r.shape, [20, 20, 0])
      const cornerIndices = trayCornerFaces(oc!, r.scope, r.shape).map(Number)
      ;(r.feature.sheet_metal_start as Dict).fixed_face = r.queryAt(fixed)
      const { result, error } = convert(r, params(r, cornerIndices.map(r.queryAt)))
      expect(error).toBeNull()
      const sheet = sheetOf(r)
      const model = sheet.model!
      expect(model.panels).toHaveLength(5)
      expect(model.bends).toHaveLength(4)
      expect(model.rips).toHaveLength(4)
      // The start's cut faces ride the sheet state, so the flat view and the
      // DXF can mark each rip without re-deriving the construction paths.
      expect(sheet.rip_faces).toHaveLength(4)
      expect(sheet.rip_faces?.[0].wall.length ?? 0).toBeGreaterThan(0)
      // A rip is found by its wall face UUIDs: the target edge/face is gone, so
      // those are the only names left.
      for (const rip of model.rips) {
        expect(rip.wall_faces.length).toBeGreaterThan(0)
      }
      const seedIds = new Set(sheet.seed.rips.flatMap((rip) => rip.wall_faces))
      for (const rip of model.rips) {
        expect(rip.wall_faces.some((uuid) => uuid !== null && seedIds.has(uuid))).toBe(true)
        expect(rip.gap).toBeCloseTo(0.2, 9)
        expect(rip.corner).toMatchObject({ kind: 'round', d: 5 })
      }
      // A later re-recognition in the tracked span (a re-seat with the stored
      // seed) still reports every rip from the seed's wall faces.
      const again = recognizeBody(oc!, r.scope, {
        solid: {
          face_uuids: r.part.face_uuids ?? [],
          edge_uuids: r.part.edge_uuids ?? [],
          face_ancestry: r.part.face_ancestry ?? {},
          imported: false,
        },
        shape: r.table.get<OccShape>(r.part.shape!),
      }, sheet.seed)
      expect(again.ok).toBe(true)
      if (again.ok) {
        expect(again.model.rips).toHaveLength(4)
        expect(again.model.rips.every((rip) => rip.wall_faces.length > 0)).toBe(true)
      }
      // The flat is a cross: the base plus a wall strip in each direction.
      const [lo, hi] = sheet.flat!.bbox
      expect(hi[0] - lo[0]).toBeGreaterThan(80)
      expect(hi[1] - lo[1]).toBeGreaterThan(80)
      expect(sheet.flat!.area).toBeGreaterThan(40 * 40)
      expect(sheet.flat!.min_web).toBeGreaterThan(0)
      // The K = 0.5 oracle: the flat of the ripped body weighs what the body
      // does, measured straight from the cut solid.
      const shape = r.table.get<OccShape>(r.part.shape!)
      const volume = Math.abs(volumeOf(oc!, r.scope, shape))
      expect(sheet.flat!.area * model.thickness).toBeCloseTo(volume, 6)
      expect(result.status).toBe('ok')
    } finally {
      r.scope.dispose()
    }
  }, 120_000)

  it('opens a rectangular tube with one rip and flattens it to a strip', () => {
    // The suggestion comes from one build; the rip runs on a fresh one, because
    // a refused conversion leaves the store as it was but the body handle's
    // claims are the transaction's to settle.
    const suggestion = rig((oc2, scope) => ringSolid(oc2, scope, 40, 3, 2, 30))
    let query = ''
    try {
      const fixed = faceNear(oc!, suggestion.scope, suggestion.shape, [20, 0, 15])
      ;(suggestion.feature.sheet_metal_start as Dict).fixed_face = suggestion.queryAt(fixed)
      const refused = convert(suggestion, params(suggestion))
      expect(refused.error).not.toBeNull()
      const hint = refusalHintOf((refused.error as { hint?: unknown }).hint)
      expect(hint?.queries.length ?? 0).toBeGreaterThan(0)
      query = hint!.queries[0]
    } finally {
      suggestion.scope.dispose()
    }
    const r = rig((oc2, scope) => ringSolid(oc2, scope, 40, 3, 2, 30))
    try {
      const fixed = faceNear(oc!, r.scope, r.shape, [20, 0, 15])
      ;(r.feature.sheet_metal_start as Dict).fixed_face = r.queryAt(fixed)
      const { error } = convert(r, params(r, [query]))
      expect(error).toBeNull()
      const sheet = sheetOf(r)
      expect(sheet.model!.panels).toHaveLength(4)
      // Ripping one corner bend removes it; the ring is now a chain.
      expect(sheet.model!.bends).toHaveLength(3)
      expect(sheet.model!.rips).toHaveLength(1)
      expect(sheet.flat!.min_web).toBeGreaterThan(0)
      const shape = r.table.get<OccShape>(r.part.shape!)
      expect(sheet.flat!.area * sheet.model!.thickness).toBeCloseTo(
        Math.abs(volumeOf(oc!, r.scope, shape)), 6,
      )
    } finally {
      r.scope.dispose()
    }
  }, 120_000)

  it('records a square relief on the rip', () => {
    const r = rig(tray())
    try {
      const fixed = faceNear(oc!, r.scope, r.shape, [20, 20, 0])
      ;(r.feature.sheet_metal_start as Dict).fixed_face = r.queryAt(fixed)
      const cornerIndices = trayCornerFaces(oc!, r.scope, r.shape).map(Number)
      const targets = cornerIndices.map(r.queryAt)
      const { error, result } = convert(r, params(r, targets, 0.2, 'square'))
      expect(error).toBeNull()
      const sheet = sheetOf(r)
      expect(sheet.model!.panels).toHaveLength(5)
      expect(sheet.flat!.min_web).toBeGreaterThan(0)
      expect(sheet.model!.rips).toHaveLength(4)
      expect(sheet.model!.rips[0].corner).toMatchObject({ kind: 'square', w: 5 })
      expect(sheet.seed.rips[0].relief.kind).toBe('square')
      // The wall faces are named and survive the cut, so the rip is findable
      // afterwards by its own construction names.
      const ripFaces = (result as { rip_faces?: { wall: string[]; relief: string[] }[] }).rip_faces
      expect(ripFaces?.[0].wall.length ?? 0).toBeGreaterThan(0)
      const present = new Set(r.part.face_uuids ?? [])
      for (const uuid of ripFaces![0].wall) expect(present.has(uuid), uuid).toBe(true)
      // The pie clears the corner, so a bend-face rip has no separate relief
      // face to name; the square choice is recorded on the rip, not cut.
      expect(ripFaces?.[0].relief).toEqual([])
      expect(sheet.rip_faces?.[0].wall).toEqual(ripFaces?.[0].wall)
    } finally {
      r.scope.dispose()
    }
  }, 120_000)

  it('names every rip wall by its construction path', () => {
    const r = rig(tray())
    try {
      const fixed = faceNear(oc!, r.scope, r.shape, [20, 20, 0])
      const cornerIndices = trayCornerFaces(oc!, r.scope, r.shape).map(Number)
      const targetUuids = cornerIndices.map((index) => r.part.face_uuids?.[index] ?? '')
      ;(r.feature.sheet_metal_start as Dict).fixed_face = r.queryAt(fixed)
      const { error } = convert(r, params(r, cornerIndices.map(r.queryAt)))
      expect(error).toBeNull()
      const sheet = sheetOf(r)
      const uuids = sheet.model!.rips.flatMap((rip) => rip.wall_faces.filter((u): u is string => u !== null))
      expect(uuids.length).toBeGreaterThan(0)
      // The identity is the construction path, never the geometry: each wall is
      // mintFaceUuid(sheetFacePath(start, 'rip_wall', '<target uuid>|a|b')).
      const expected = new Set<string>()
      for (const uuid of targetUuids) {
        for (const side of ['a', 'b']) {
          expected.add(mintFaceUuid(sheetFacePath('sm1', 'rip_wall', `${uuid}|${side}`)))
        }
      }
      for (const uuid of uuids) expect(expected.has(uuid), uuid).toBe(true)
    } finally {
      r.scope.dispose()
    }
  }, 120_000)

  it('refuses a gap below tolerance and one wider than the flange', () => {
    const r = rig(tray())
    try {
      const fixed = faceNear(oc!, r.scope, r.shape, [20, 20, 0])
      ;(r.feature.sheet_metal_start as Dict).fixed_face = r.queryAt(fixed)
      const bare = convert(r, params(r))
      const hint = refusalHintOf((bare.error as { hint?: unknown }).hint)!
      const target = hint.queries[0]
      const tiny = convert(r, params(r, [target], 1e-9))
      expect(String((tiny.error as Error).message)).toContain('tolerance')
      const wide = convert(r, params(r, [target], 50))
      expect(String((wide.error as Error).message)).toContain('wider than')
      expect(r.store.body_sm1.sheet).toBeUndefined()
    } finally {
      r.scope.dispose()
    }
  }, 120_000)

  it('a partial rip still closes the loop, rolls back and hints the rest', () => {
    const r = rig(tray())
    try {
      const fixed = faceNear(oc!, r.scope, r.shape, [20, 20, 0])
      ;(r.feature.sheet_metal_start as Dict).fixed_face = r.queryAt(fixed)
      const before = {
        shape: r.store.body_sm1.shape,
        faces: [...(r.store.body_sm1.face_uuids ?? [])],
      }
      const cornerIndices = trayCornerFaces(oc!, r.scope, r.shape).map(Number)
      const { error } = convert(r, params(r, cornerIndices.slice(0, 2).map(r.queryAt)))
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toContain('close a loop')
      // The remaining bends are still suggested, so the next click opens the
      // loop; the walk must name the bend on the far-panel path too.
      const hint = refusalHintOf((error as { hint?: unknown }).hint)
      expect(hint?.queries.length ?? 0).toBeGreaterThan(0)
      // The cut is a store change; a refused recognition restores the body.
      expect(r.store.body_sm1.sheet).toBeUndefined()
      expect(r.store.body_sm1.shape).toBe(before.shape)
      expect(r.store.body_sm1.face_uuids).toEqual(before.faces)
    } finally {
      r.scope.dispose()
    }
  }, 120_000)

  it('refuses an edge rip along a bend by name', () => {
    const r = rig(tray())
    try {
      const fixed = faceNear(oc!, r.scope, r.shape, [20, 20, 0])
      ;(r.feature.sheet_metal_start as Dict).fixed_face = r.queryAt(fixed)
      const edge = tangentEdgeIndex(oc!, r.scope, r.shape)
      const { error } = convert(r, params(r, [r.edgeQueryAt(edge)]))
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toContain('edge rips arrive with edge flanges')
      expect(r.store.body_sm1.sheet).toBeUndefined()
    } finally {
      r.scope.dispose()
    }
  }, 120_000)
})
