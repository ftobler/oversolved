// @vitest-environment node
//
// The edge flange through the real kernel: the contract's first native sheet
// feature. Each case builds a plate, converts it, picks an outline edge through
// the same `select` predicate an agent uses, and runs the flange through the
// transaction. The recognizer's model is the authority; the flat is checked
// against closed-form lengths and the K = 0.5 volume identity.

import { describe, it, expect } from 'vitest'
import { applyPortedMutation } from '@/session/partMutationBridge'
import type { PartDoc } from '@/types/cad'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { volumeOfDefault } from '@/kernel/occ/volume'
import { selectByPredicate, type Predicate } from '@/kernel/select'
import { parseAncestry } from '@/kernel/query'
import { mintFaceUuid, sheetFacePath } from '@/kernel/constructionName'
import type { OccShape } from '@/kernel/occ/occTypes'
import type { PartResult } from '@/types/cad'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import type { Vec2 } from '@/kernel/sheet/sheetTypes'
import { applySeedPatch } from '@/kernel/sheet/sheetFeature'
import type { SheetSeed } from '@/kernel/sheet/sheetTypes'
import { lastStore, rectSketch, type Dict } from '@/kernel/sheet/__fixtures__/trackedParts'
import { buildFlatSolid } from '@/kernel/sheet/flatSolid'
import { buildFlatMesh } from '@/kernel/sheet/flatMesh'

const installed = occInstalled()
const oc = installed ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc !== null && solveBytes !== null

/** A 46 x 40 x 2 plate: 46 plus R + t lands at the L fixture's 50. */
function plateDoc(length = 46): Dict {
  const sketch = rectSketch('sk1', length, 40)
  return {
    features: [
      sketch,
      { id: 'ex1', kind: 'extrude', label: 'Plate', sketch: '$sk1', distance: 2, operation: 'new' },
    ],
  }
}

function start(face: string, id = 'sm1', extra: Dict = {}): Dict {
  return {
    id, kind: 'sheet_metal_start', label: 'Convert',
    sheet_metal_start: { fixed_face: face, k_factor: 0.44, ...extra },
  }
}

function flange(id: string, edges: string[], extra: Dict = {}): Dict {
  return {
    id, kind: 'sheet_edge_flange', label: 'Edge flange',
    sheet_edge_flange: {
      edges, length: 30, length_ref: 'outer', angle: 90, direction: 'up', ...extra,
    },
  }
}

/** The plate's largest flat face, from a throwaway build of the base doc. */
function fixedFace(doc: Dict): string {
  const h = new SharedHarness(oc!)
  const response = h.run(doc)
  const mesh = (response.bodies.body_ex1 as {
    mesh?: { face_data?: { surface_type?: string; area?: number }[]; face_queries?: string[] }
  }).mesh
  const data = mesh?.face_data ?? []
  const queries = mesh?.face_queries ?? []
  let best = -1
  let bestArea = -1
  data.forEach((face, i) => {
    if (face.surface_type !== 'flatface') return
    if ((face.area ?? 0) > bestArea) {
      bestArea = face.area ?? 0
      best = i
    }
  })
  h.table.disposeAll()
  if (best < 0 || queries[best] === undefined) throw new Error('the plate has no flat face')
  return queries[best]
}

/** The outward normal of a named flat face, from the render mesh's face data. */
function fixedFaceNormal(doc: Dict, face: string): [number, number, number] {
  const h = new SharedHarness(oc!)
  const response = h.run(doc)
  const mesh = (response.bodies.body_ex1 as {
    mesh?: { face_data?: { normal?: number[] }[]; face_queries?: string[] }
  }).mesh
  h.table.disposeAll()
  const index = mesh?.face_queries?.indexOf(face) ?? -1
  const normal = index >= 0 ? mesh?.face_data?.[index]?.normal : undefined
  if (normal === undefined || normal.length < 3) throw new Error('the fixed face has no normal')
  return [normal[0], normal[1], normal[2]]
}

/** One outline edge query, through the selector an MCP agent uses. The build
 *  that mints it is a throwaway Convert-only run. */
function outlineEdgeQuery(doc: Dict, where: Predicate, role: 'outline_a' | 'outline_b' = 'outline_a'): string {
  const h = new SharedHarness(oc!)
  const response = h.run(doc)
  const parts = response.bodies as unknown as Record<string, PartResult>
  const sheets = response.sheets as unknown as Record<string, SheetResult>
  const selection = selectByPredicate(
    { kind: 'edge', where: { and: [{ sheet: { role, panel: 'fixed' } }, where] } },
    parts,
    sheets,
  )
  h.table.disposeAll()
  if (selection.queries.length === 0) throw new Error('the selector named no outline edge')
  return selection.queries[0]
}

function edgeUuid(query: string): string {
  const [tokens] = parseAncestry(query)
  const token = tokens.find((entry) => entry.startsWith('@u|'))
  if (token === undefined) throw new Error(`the edge query carries no uuid: ${query}`)
  return token.slice(3)
}

function trackedDoc(length: number, extras: readonly Dict[] = [], k = 0.44): Dict {
  const base = plateDoc(length)
  const face = fixedFace(base)
  return {
    features: [
      ...(base.features as Dict[]),
      start(face, 'sm1', { k_factor: k, default_radius: 2 }),
      ...extras,
    ],
  }
}

type TrackedSheetResult = SheetResult & {
  model: NonNullable<SheetResult['model']>
  flat: NonNullable<SheetResult['flat']>
}

function sheetOf(response: { sheets?: Record<string, SheetResult> }): TrackedSheetResult {
  const sheet = response.sheets?.body_ex1
  if (sheet === undefined || sheet.model === null || sheet.flat === null) {
    throw new Error('the body was not recognized as a tracked sheet')
  }
  return sheet as TrackedSheetResult
}

function row(h: SharedHarness, response: Parameters<SharedHarness['res']>[0], id: string): Dict {
  return h.res(response, id)
}

/** A store fingerprint that ignores the shape handle number: two independent
 *  builds of the same document mint different handles, while the transaction's
 *  rollback contract is about every record field and the key set. */
function storeFingerprint(response: { _build_state: never }): string {
  const store = lastStore(response as never)
  // `shape` and `brep_new.shape` are handle numbers; two independent builds
  // mint different ones and the rollback contract is about records, not
  // handle identity.
  return JSON.stringify(store, (key, value) =>
    key === 'shape' && typeof value === 'number' ? 'handle' : value)
}

function flatSpan(flat: NonNullable<SheetResult['flat']>): number {
  const [lo, hi]: [Vec2, Vec2] = flat.bbox
  return Math.max(hi[0] - lo[0], hi[1] - lo[1])
}

/** The flat pattern at K = 0.5 weighs exactly the solid: area x thickness. */
function expectVolumeOracle(doc: Dict): void {
  const h = new SharedHarness(oc!)
  try {
    const response = h.run(doc)
    const sheet = sheetOf(response)
    const part = lastStore(response as never).body_ex1
    if (part === undefined || part.shape === null) throw new Error('the oracle has no body')
    const scope = new DisposeScope()
    try {
      const shape = h.table.get<OccShape>(part.shape)
      const volume = Math.abs(volumeOfDefault(oc!, scope, shape))
      expect(sheet.flat.area * sheet.model.thickness).toBeCloseTo(volume, 5)
    } finally {
      scope.dispose()
    }
  } finally {
    h.table.disposeAll()
  }
}

describe.skipIf(!ready)('the edge flange (real OCC)', () => {
  it('builds the L: one 90 degree bend, outer length 30, flat 76.5239 and the minted bend id', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const h = new SharedHarness(oc!)
    try {
      const response = h.run({ features: [...(convert.features as Dict[]), flange('fl1', [edge])] })
      expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.panels).toHaveLength(2)
      expect(sheet.model.bends).toHaveLength(1)
      const bend = sheet.model.bends[0]
      expect(bend.bend_angle).toBeCloseTo(Math.PI / 2, 6)
      expect(bend.inner_radius).toBeCloseTo(2, 6)
      expect(bend.direction).toBe('up')
      expect(flatSpan(sheet.flat)).toBeCloseTo(76.5239, 3)
      expect(sheet.flat.area).toBeCloseTo(76.5239 * 40, 3)
      const expectedId = mintFaceUuid(sheetFacePath('fl1', 'bend_inner', edgeUuid(edge)))
      expect(bend.id).toBe(expectedId)
      expect(sheet.face_uuids).toContain(expectedId)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('keeps the flat frame normal on the fixed face through two edge flanges', () => {
    const base = plateDoc(46)
    const face = fixedFace(base)
    const fixedNormal = fixedFaceNormal(base, face)
    const convert = { features: [...(base.features as Dict[]), start(face, 'sm1', { default_radius: 2 })] }
    const firstEdge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const secondEdge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'min' } })
    const h = new SharedHarness(oc!)
    const check = (response: Parameters<SharedHarness['res']>[0]): void => {
      const sheet = sheetOf(response)
      const r = sheet.flat.fixed_frame.rot
      const normal = [r[6], r[7], r[8]]
      for (let i = 0; i < 3; i++) expect(normal[i], `normal[${i}]`).toBeCloseTo(fixedNormal[i], 6)
    }
    try {
      check(h.run(convert))
      const first = h.run({
        features: [...(convert.features as Dict[]), flange('fl1', [firstEdge])],
      })
      expect(row(h, first, 'fl1'), JSON.stringify(row(h, first, 'fl1'))).toMatchObject({ status: 'ok' })
      check(first)
      const second = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [firstEdge]),
          flange('fl2', [secondEdge]),
        ],
      })
      expect(row(h, second, 'fl2'), JSON.stringify(row(h, second, 'fl2'))).toMatchObject({ status: 'ok' })
      check(second)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('builds a flange from an outline edge on the B skin, in either direction', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(
      convert, { extreme: { axis: [1, 0, 0], side: 'max' } }, 'outline_b',
    )
    for (const direction of ['up', 'down'] as const) {
      const h = new SharedHarness(oc!)
      try {
        const response = h.run({
          features: [...(convert.features as Dict[]), flange('fl1', [edge], { direction })],
        })
        expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1'))).toMatchObject({ status: 'ok' })
        const sheet = sheetOf(response)
        expect(sheet.model.panels).toHaveLength(2)
        expect(sheet.model.bends).toHaveLength(1)
        expect(sheet.model.bends[0].direction).toBe(direction)
      } finally {
        h.table.disposeAll()
      }
    }
  }, 240_000)

  it('builds a flange when the fixed skin is the top face', () => {
    const base = plateDoc(46)
    const probe = new SharedHarness(oc!)
    const response = probe.run(base)
    const face = selectByPredicate(
      { kind: 'face', where: { extreme: { axis: [0, 0, 1], side: 'max' } } },
      response.bodies as unknown as Record<string, PartResult>,
      response.sheets as unknown as Record<string, SheetResult>,
    ).queries[0]
    probe.table.disposeAll()
    const convert = { features: [...(base.features as Dict[]), start(face, 'sm1', { default_radius: 2 })] }
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const h = new SharedHarness(oc!)
    try {
      const out = h.run({ features: [...(convert.features as Dict[]), flange('fl1', [edge])] })
      expect(row(h, out, 'fl1'), JSON.stringify(row(h, out, 'fl1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(out)
      expect(sheet.model.panels).toHaveLength(2)
      expect(sheet.model.bends).toHaveLength(1)
      expect(sheet.model.bends[0].direction).toBe('up')
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('builds a U on the first flange own outline edge, picked after re-recognition', () => {
    const convert = trackedDoc(46)
    const firstEdge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const firstDoc = { features: [...(convert.features as Dict[]), flange('fl1', [firstEdge])] }
    const h = new SharedHarness(oc!)
    try {
      const first = h.run(firstDoc)
      expect(row(h, first, 'fl1'), JSON.stringify(row(h, first, 'fl1'))).toMatchObject({ status: 'ok' })
      const parts = first.bodies as unknown as Record<string, PartResult>
      const sheets = first.sheets as unknown as Record<string, SheetResult>
      const free = selectByPredicate(
        { kind: 'edge', where: { and: [{ sheet: { role: 'outline_a' } }, { extreme: { axis: [0, 0, 1], side: 'min' } }] } },
        parts, sheets,
      ).queries[0]
      expect(free).toBeDefined()
      const second = h.run({
        features: [...(firstDoc.features as Dict[]), flange('fl2', [free], { direction: 'down' })],
      })
      expect(row(h, second, 'fl2'), JSON.stringify(row(h, second, 'fl2'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(second)
      expect(sheet.model.panels).toHaveLength(3)
      expect(sheet.model.bends).toHaveLength(2)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('follows the length-reference closed forms on both sides of 90 degrees', () => {
    const t = 2
    const r = 2
    const k = 0.44
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const cases: { angle: number; ref: 'outer' | 'inner' | 'tangent'; flat: number }[] = []
    for (const angle of [30, 135]) {
      const half = (angle * Math.PI) / 180 / 2
      const OSSB = (r + t) * Math.tan(half)
      const ISSB = r * Math.tan(half)
      const BA = ((angle * Math.PI) / 180) * (r + k * t)
      for (const ref of ['outer', 'inner', 'tangent'] as const) {
        const L = ref === 'tangent'
          ? 30
          : angle > 90
            ? (ref === 'outer' ? 30 - (r + t) : 30 - r)
            : (ref === 'outer' ? 30 - OSSB : 30 - ISSB)
        cases.push({ angle, ref, flat: 46 + BA + L })
      }
    }
    for (const entry of cases) {
      const h = new SharedHarness(oc!)
      try {
        const doc = {
          features: [
            ...(convert.features as Dict[]),
            flange('fl1', [edge], { angle: entry.angle, length_ref: entry.ref }),
          ],
        }
        const response = h.run(doc)
        expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1'))).toMatchObject({ status: 'ok' })
        const sheet = sheetOf(response)
        expect(sheet.model.bends[0].bend_angle).toBeCloseTo((entry.angle * Math.PI) / 180, 6)
        expect(flatSpan(sheet.flat), `${entry.angle} ${entry.ref}`).toBeCloseTo(entry.flat, 3)
      } finally {
        h.table.disposeAll()
      }
    }
  }, 240_000)

  it('turns direction down: the model reports down and the bend inner face is B', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const h = new SharedHarness(oc!)
    try {
      const response = h.run({
        features: [...(convert.features as Dict[]), flange('fl1', [edge], { direction: 'down' })],
      })
      expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.bends[0].direction).toBe('down')
      const inner = sheet.model.bends[0].inner_faces[0]
      const innerRow = sheet.roles.face_roles.find((entry) => entry.face === inner)
      expect(innerRow?.role).toBe('b_skin')
      // The flat payload still carries the direction, even though the view no
      // longer styles up and down differently.
      const scope = new DisposeScope()
      try {
        const part = lastStore(response as never).body_ex1
        const shape = h.table.get<OccShape>(part.shape!)
        const solid = buildFlatSolid(oc!, scope, { sheet, foldedShape: shape })
        const flat = buildFlatMesh(oc!, scope, solid, sheet, {})
        expect(flat.bendLines.length).toBeGreaterThan(0)
        expect(flat.bendLines.every((line) => line.direction === 'down')).toBe(true)
      } finally {
        scope.dispose()
      }
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('leaves the corner open for two adjacent flanges: no rip and a positive flat web', () => {
    const convert = trackedDoc(46)
    const xEdge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const zEdge = outlineEdgeQuery(convert, { extreme: { axis: [0, 1, 0], side: 'max' } })
    const h = new SharedHarness(oc!)
    try {
      const response = h.run({
        features: [...(convert.features as Dict[]), flange('fl1', [xEdge, zEdge], { length: 20 })],
      })
      expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.panels).toHaveLength(3)
      expect(sheet.model.bends).toHaveLength(2)
      expect(sheet.model.rips).toHaveLength(0)
      expect(sheet.flat.min_web).toBeGreaterThan(0)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('builds a U from two opposite-edge flanges across a re-recognition', () => {
    const convert = trackedDoc(46)
    const near = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const far = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'min' } })
    const h = new SharedHarness(oc!)
    try {
      const response = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [near], { length: 30 }),
          flange('fl2', [far], { length: 30 }),
        ],
      })
      expect(row(h, response, 'fl2'), JSON.stringify(row(h, response, 'fl2'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.panels).toHaveLength(3)
      expect(sheet.model.bends).toHaveLength(2)
      expect(sheet.model.bends.map((bend) => bend.direction)).toEqual(['up', 'up'])
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('refuses a flange on a bend line with the nearest outline edge as a hint', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const withFlange = { features: [...(convert.features as Dict[]), flange('fl1', [edge])] }
    const h = new SharedHarness(oc!)
    try {
      const first = h.run(withFlange)
      const parts = first.bodies as unknown as Record<string, PartResult>
      const sheets = first.sheets as unknown as Record<string, SheetResult>
      const tangent = selectByPredicate(
        { kind: 'edge', where: { sheet: { role: 'tangent' } } }, parts, sheets,
      ).queries[0]
      const before = storeFingerprint(first as never)
      const refused = h.run({ features: [...(withFlange.features as Dict[]), flange('fl2', [tangent])] })
      const result = row(h, refused, 'fl2')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception ?? result.solver_note ?? '')).toContain('bend line')
      const hint = result.hint as { queries?: string[] } | undefined
      expect(hint?.queries?.length).toBeGreaterThan(0)
      expect(hint!.queries![0]).toContain('@u|')
      // The transaction rolled the store back to the same set and records.
      expect(storeFingerprint(refused as never)).toBe(before)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('refuses a flange whose bend hits an existing flange and leaves the store unchanged', () => {
    const convert = trackedDoc(46)
    const near = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const far = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'min' } })
    const withFirst = {
      features: [
        ...(convert.features as Dict[]),
        flange('fl1', [near], { length: 30 }),
      ],
    }
    const h = new SharedHarness(oc!)
    try {
      const first = h.run(withFirst)
      expect(row(h, first, 'fl1'), JSON.stringify(row(h, first, 'fl1'))).toMatchObject({ status: 'ok' })
      const before = storeFingerprint(first as never)
      // The far flange sweeps back over the first one: the recognizer's own
      // geometry checks refuse it, and the transaction restores every record.
      const refused = h.run({
        features: [
          ...(withFirst.features as Dict[]),
          flange('fl2', [far], { length: 100, angle: 170 }),
        ],
      })
      const result = row(h, refused, 'fl2')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception ?? '')).toMatch(/rolled|overlap|thickness|bend|separate region/i)
      expect(storeFingerprint(refused as never)).toBe(before)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('refuses a flange with no radius on either Convert or the spec', () => {
    const base = plateDoc(46)
    const face = fixedFace(base)
    const convert = { features: [...(base.features as Dict[]), start(face, 'sm1')] }
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const h = new SharedHarness(oc!)
    try {
      const response = h.run({ features: [...(convert.features as Dict[]), flange('fl1', [edge])] })
      const result = row(h, response, 'fl1')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception ?? '')).toContain('default bend radius')
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('refuses a flange on an untracked body by name', () => {
    const base = plateDoc(46)
    const h = new SharedHarness(oc!)
    try {
      const response = h.run(base)
      const mesh = (response.bodies.body_ex1 as {
        edges?: { kind?: string; start?: number[]; end?: number[] }[]
        edge_queries?: string[]
      })
      let best = -1
      let bestLength = -1
      ;(mesh.edges ?? []).forEach((edge, i) => {
        if (edge.kind !== 'line' || edge.start === undefined || edge.end === undefined) return
        const length = Math.hypot(
          edge.end[0] - edge.start[0], edge.end[1] - edge.start[1], edge.end[2] - edge.start[2],
        )
        if (length > bestLength) {
          bestLength = length
          best = i
        }
      })
      expect(best).toBeGreaterThanOrEqual(0)
      const query = mesh.edge_queries?.[best]
      expect(query).toBeDefined()
      const refused = h.run({ features: [...(base.features as Dict[]), flange('fl1', [query!])] })
      const result = row(h, refused, 'fl1')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception ?? '')).toContain('convert the body to sheet metal first')
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('applies a per-bend K override through the seed patch, keyed by the minted bend id', () => {
    const convert = trackedDoc(46)
    const xEdge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    // Opposite edges keep the two flanges clear of each other, so the only
    // difference under test is the per-bend K.
    const zEdge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'min' } })
    const h = new SharedHarness(oc!)
    try {
      const response = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [xEdge], { k: 0.2, length: 20 }),
          flange('fl2', [zEdge], { k: 0.5, length: 20 }),
        ],
      })
      expect(row(h, response, 'fl2'), JSON.stringify(row(h, response, 'fl2'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.bends).toHaveLength(2)
      const byId = new Map(sheet.model.bends.map((bend) => [bend.id, bend.k]))
      const id1 = mintFaceUuid(sheetFacePath('fl1', 'bend_inner', edgeUuid(xEdge)))
      const id2 = mintFaceUuid(sheetFacePath('fl2', 'bend_inner', edgeUuid(zEdge)))
      expect(byId.get(id1)).toBeCloseTo(0.2, 9)
      expect(byId.get(id2)).toBeCloseTo(0.5, 9)
      const seed = (lastStore(response as never).body_ex1.sheet)!.seed
      expect(seed.bend_k).toEqual(expect.arrayContaining([
        { bend_id: id1, k: 0.2 },
        { bend_id: id2, k: 0.5 },
      ]))
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('keeps every flange face UUID and the bend id across an upstream dimension change', () => {
    const h = new SharedHarness(oc!)
    try {
      const convert = trackedDoc(46)
      const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
      const first = h.run({ features: [...(convert.features as Dict[]), flange('fl1', [edge])] })
      const firstSheet = sheetOf(first)
      const firstFaces = [...firstSheet.face_uuids]
      const firstBend = firstSheet.model.bends[0].id

      // The same edge query against a plate dimensioned 50 instead of 46: the
      // construction UUID of the sketch entity survives the value change.
      const longer = plateDoc(50)
      const face = fixedFace(longer)
      const second = h.run({
        features: [
          ...(longer.features as Dict[]),
          start(face, 'sm1', { default_radius: 2 }),
          flange('fl1', [edge]),
        ],
      })
      expect(row(h, second, 'fl1'), JSON.stringify(row(h, second, 'fl1'))).toMatchObject({ status: 'ok' })
      const secondSheet = sheetOf(second)
      expect(secondSheet.model.bends[0].id).toBe(firstBend)
      expect([...secondSheet.face_uuids]).toEqual(firstFaces)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('the seed patch only adds: another feature cannot edit an existing bend entry', () => {
    const seed: SheetSeed = {
      fixed_face: 'u_fixed', k: 0.44, thickness: 2, default_radius: 2,
      rips: [], bend_k: [{ bend_id: 'bend_a', k: 0.3 }],
      previous: { panels: [], bends: [] },
    }
    expect(() => applySeedPatch(seed, { bend_k: [{ bend_id: 'bend_a', k: 0.9 }] }, 'Edge flange'))
      .toThrow(/already owns/)
    const next = applySeedPatch(seed, { bend_k: [{ bend_id: 'bend_b', k: 0.5 }] }, 'Edge flange')
    expect(next.bend_k).toEqual([
      { bend_id: 'bend_a', k: 0.3 },
      { bend_id: 'bend_b', k: 0.5 },
    ])
    expect(seed.bend_k).toEqual([{ bend_id: 'bend_a', k: 0.3 }])
  })

  it('the flat volume oracle holds at K = 0.5 for a 90 degree flange', () => {
    const convert = trackedDoc(46, [], 0.5)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    expectVolumeOracle({ features: [...(convert.features as Dict[]), flange('fl1', [edge])] })
  }, 240_000)

  it('the flat volume oracle holds at K = 0.5 for a 135 degree flange', () => {
    const convert = trackedDoc(46, [], 0.5)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    expectVolumeOracle({
      features: [...(convert.features as Dict[]), flange('fl1', [edge], { angle: 135 })],
    })
  }, 240_000)

  it('the flat volume oracle holds at K = 0.5 for a 30 degree flange', () => {
    const convert = trackedDoc(46, [], 0.5)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    expectVolumeOracle({
      features: [...(convert.features as Dict[]), flange('fl1', [edge], { angle: 30 })],
    })
  }, 240_000)

  it('reports the radius the flange actually built with', () => {
    // A Convert default radius is the deduction for an empty flange radius.
    {
      const convert = trackedDoc(46)
      const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
      const h = new SharedHarness(oc!)
      try {
        const response = h.run({
          features: [...(convert.features as Dict[]), flange('fl1', [edge])],
        })
        expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1')))
          .toMatchObject({ status: 'ok' })
        const sheet = sheetOf(response)
        expect(row(h, response, 'fl1').bend_radius).toBeCloseTo(2, 9)
        expect(row(h, response, 'fl1').bend_radius)
          .toBeCloseTo(sheet.model.bends[0].inner_radius, 9)
      } finally {
        h.table.disposeAll()
      }
    }
    // Without a Convert default radius, an earlier bend's radius is the model's
    // deduction and the later empty radius builds with it.
    {
      const base = plateDoc(46)
      const face = fixedFace(base)
      const convert = { features: [...(base.features as Dict[]), start(face, 'sm1')] }
      const near = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
      const far = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'min' } })
      const h = new SharedHarness(oc!)
      try {
        const response = h.run({
          features: [
            ...(convert.features as Dict[]),
            flange('fl1', [near], { radius: 3, length: 20 }),
            flange('fl2', [far], { length: 20 }),
          ],
        })
        expect(row(h, response, 'fl2'), JSON.stringify(row(h, response, 'fl2')))
          .toMatchObject({ status: 'ok' })
        const sheet = sheetOf(response)
        expect(row(h, response, 'fl1').bend_radius).toBeCloseTo(3, 9)
        expect(row(h, response, 'fl2').bend_radius).toBeCloseTo(3, 9)
        for (const bend of sheet.model.bends) expect(bend.inner_radius).toBeCloseTo(3, 9)
      } finally {
        h.table.disposeAll()
      }
    }
    // An authored override is what the flange built with, even though the
    // document's model default radius is still Convert's.
    {
      const convert = trackedDoc(46)
      const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
      const h = new SharedHarness(oc!)
      try {
        const response = h.run({
          features: [...(convert.features as Dict[]), flange('fl1', [edge], { radius: 5 })],
        })
        expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1')))
          .toMatchObject({ status: 'ok' })
        expect(row(h, response, 'fl1').bend_radius).toBeCloseTo(5, 9)
        expect(sheetOf(response).model.bends[0].inner_radius).toBeCloseTo(5, 9)
      } finally {
        h.table.disposeAll()
      }
    }
  }, 240_000)

  it('evaluates flange length and radius expressions to the same body', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const h = new SharedHarness(oc!)
    try {
      const literal = h.run({
        features: [...(convert.features as Dict[]), flange('fl1', [edge], { length: 10, radius: 2 })],
      })
      const expression = h.run({
        features: [...(convert.features as Dict[]), flange('fl1', [edge], { length: '5+5', radius: '1+1' })],
      })
      expect(row(h, expression, 'fl1'), JSON.stringify(row(h, expression, 'fl1')))
        .toMatchObject({ status: 'ok' })
      const a = sheetOf(literal)
      const b = sheetOf(expression)
      expect(b.model.bends[0].inner_radius).toBeCloseTo(a.model.bends[0].inner_radius, 9)
      expect(b.model.bends[0].bend_angle).toBeCloseTo(a.model.bends[0].bend_angle, 9)
      expect(b.flat.area).toBeCloseTo(a.flat.area, 6)
      expect(b.flat.bbox[0][0]).toBeCloseTo(a.flat.bbox[0][0], 9)
      expect(b.flat.bbox[0][1]).toBeCloseTo(a.flat.bbox[0][1], 9)
      expect(b.flat.bbox[1][0]).toBeCloseTo(a.flat.bbox[1][0], 9)
      expect(b.flat.bbox[1][1]).toBeCloseTo(a.flat.bbox[1][1], 9)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('refuses a bad flange expression with the evaluator message', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const h = new SharedHarness(oc!)
    try {
      const response = h.run({
        features: [...(convert.features as Dict[]), flange('fl1', [edge], { radius: '2+*' })],
      })
      const result = row(h, response, 'fl1')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception)).toContain('Cannot evaluate "2+*"')
      expect(String(result.exception)).not.toContain('must be a number')
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('builds with the deduced radius again after the override is cleared', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const doc = {
      version: 1,
      kind: 'part',
      features: [...(convert.features as Dict[]), flange('fl1', [edge], { radius: 3 })],
    } as unknown as PartDoc & Dict
    const h = new SharedHarness(oc!)
    try {
      const overridden = h.run(doc)
      expect(row(h, overridden, 'fl1'), JSON.stringify(row(h, overridden, 'fl1')))
        .toMatchObject({ status: 'ok' })
      expect(sheetOf(overridden).model.bends[0].inner_radius).toBeCloseTo(3, 9)

      applyPortedMutation(doc, {
        type: 'set_sheet_edge_flange_field', featureId: 'fl1', field: 'radius', value: null,
      })
      const cleared = h.run(doc)
      expect(row(h, cleared, 'fl1'), JSON.stringify(row(h, cleared, 'fl1')))
        .toMatchObject({ status: 'ok' })
      expect(row(h, cleared, 'fl1').bend_radius).toBeCloseTo(2, 9)
      expect(sheetOf(cleared).model.bends[0].inner_radius).toBeCloseTo(2, 9)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)
})
