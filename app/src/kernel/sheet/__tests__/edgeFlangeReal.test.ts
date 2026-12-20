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
import { parseAncestry, makeAncestryQuery, constructionUuidToken } from '@/kernel/query'
import { mintFaceUuid, sheetFacePath } from '@/kernel/constructionName'
import type { OccShape } from '@/kernel/occ/occTypes'
import type { PartResult } from '@/types/cad'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import type { FlatLoop, Rigid3, Vec2, Vec3 } from '@/kernel/sheet/sheetTypes'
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
function plateDoc(length = 46, height = 40): Dict {
  const sketch = rectSketch('sk1', length, height)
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

function solidVolume(h: SharedHarness, response: Parameters<SharedHarness['res']>[0]): number {
  const part = lastStore(response as never).body_ex1
  if (part === undefined || part.shape === null) throw new Error('the body has no shape')
  const scope = new DisposeScope()
  try {
    const shape = h.table.get<OccShape>(part.shape)
    return Math.abs(volumeOfDefault(oc!, scope, shape))
  } finally {
    scope.dispose()
  }
}

function partFaceCentroid(
  response: Parameters<SharedHarness['res']>[0],
  uuid: string,
): [number, number, number] {
  const part = (response.bodies as unknown as Record<string, PartResult>).body_ex1
  const index = part?.mesh?.face_uuids?.indexOf(uuid) ?? -1
  const centroid = index >= 0 ? part?.mesh?.face_data?.[index]?.centroid : undefined
  if (centroid === undefined) throw new Error(`face ${uuid} is not in the body mesh`)
  return centroid
}

/** On the 46 x 40 x 2 plate's x = 46 edge, the edge runs along world Y and the
 *  side face points +X. The counter-clockwise outline seen from the A skin has
 *  u = nA x dOut, so its Y sign fixes which endpoint the outline reaches first. */
function plateSideStartY(sheet: TrackedSheetResult): number {
  const normal = sheet.model.panels[sheet.model.fixed_panel].normal
  // u = cross(nA, +X) is along -Y when nA is +Z and +Y when nA is -Z.
  return normal[2] > 0 ? 0 : 40
}

/** A flange's lateral face names for its one picked edge. */
function flangeSideUuids(featureId: string, edge: string): { start: string; end: string } {
  const key = edgeUuid(edge)
  return {
    start: mintFaceUuid(sheetFacePath(featureId, 'flange_side', `${key}|start`)),
    end: mintFaceUuid(sheetFacePath(featureId, 'flange_side', `${key}|end`)),
  }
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

function faceQueryAtZ(doc: Dict, side: 'max' | 'min'): string {
  const h = new SharedHarness(oc!)
  try {
    const response = h.run(doc)
    const parts = response.bodies as unknown as Record<string, PartResult>
    const selection = selectByPredicate(
      { kind: 'face', where: { extreme: { axis: [0, 0, 1], side } } },
      parts,
    )
    if (selection.queries.length === 0) throw new Error('the plate has no face in z')
    return selection.queries[0]
  } finally {
    h.table.disposeAll()
  }
}

function edgeLineSketch(
  id: string,
  plane: string,
  lines: { id: string; coords: [number, number, number, number] }[],
  arcs: { id: string; coords: number[] }[] = [],
): Dict {
  return {
    id,
    kind: 'sketch',
    label: 'Edge line',
    plane,
    entities: [
      ...lines.map((line) => ({ id: line.id, kind: 'line' })),
      ...arcs.map((arc) => ({ id: arc.id, kind: 'arc' })),
    ],
    initial: Object.fromEntries([
      ...lines.map((line) => [line.id, line.coords]),
      ...arcs.map((arc) => [arc.id, arc.coords]),
    ]),
    constraints: [],
  }
}

function flatPoint(rigid: Rigid3, p: Vec3): [number, number] {
  const r = rigid.rot
  const t = rigid.trans
  return [
    r[0] * p[0] + r[1] * p[1] + r[2] * p[2] + t[0],
    r[3] * p[0] + r[4] * p[1] + r[5] * p[2] + t[1],
  ]
}

function flatLoopPoints(loop: FlatLoop): [number, number][] {
  const out: [number, number][] = []
  for (const curve of loop) {
    if (curve.kind === 'line') {
      out.push(curve.a, curve.b)
    } else if (curve.kind === 'arc') {
      for (let i = 0; i <= 8; i++) {
        const t = curve.start_angle + ((curve.end_angle - curve.start_angle) * i) / 8
        out.push([curve.centre[0] + curve.radius * Math.cos(t), curve.centre[1] + curve.radius * Math.sin(t)])
      }
    } else {
      for (const pole of curve.poles) out.push(pole)
    }
  }
  return out
}

/** Every non-fixed panel's span along one flat-mapped outline edge, in the
 *  stable start-to-end direction of the world edge endpoints. */
function flangePanelSpans(sheet: TrackedSheetResult, edgeStart: Vec3, edgeEnd: Vec3): { start: number; end: number }[] {
  const base = sheet.model.panels[sheet.model.fixed_panel]
  const a = flatPoint(base.to_flat, edgeStart)
  const b = flatPoint(base.to_flat, edgeEnd)
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len = Math.hypot(dx, dy)
  const ux = dx / len
  const uy = dy / len
  return sheet.model.panels
    .filter((_, index) => index !== sheet.model.fixed_panel)
    .map((panel) => {
      const pts = panel.loops.flatMap(flatLoopPoints)
      const ts = pts.map((p) => (p[0] - a[0]) * ux + (p[1] - a[1]) * uy)
      return { start: Math.min(...ts), end: Math.max(...ts) }
    })
    .sort((left, right) => left.start - right.start)
}

function sketchFlangeFeatures(
  base: Dict,
  fixedFace: string,
  sketch: Dict,
  flangeId = 'fl1',
  extra: Dict = {},
): Dict {
  return {
    features: [
      ...(base.features as Dict[]),
      start(fixedFace, 'sm1', { default_radius: 2 }),
      sketch,
      flange(flangeId, [`@${sketch.id}/l1`], extra),
    ],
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

  it('gives every bend the one K-factor from Convert', () => {
    const convert = trackedDoc(46, [], 0.3)
    const xEdge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const zEdge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'min' } })
    const h = new SharedHarness(oc!)
    try {
      const response = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [xEdge], { length: 20 }),
          flange('fl2', [zEdge], { length: 20 }),
        ],
      })
      expect(row(h, response, 'fl2'), JSON.stringify(row(h, response, 'fl2'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.bends).toHaveLength(2)
      for (const bend of sheet.model.bends) {
        expect(bend.k).toBeCloseTo(0.3, 9)
        expect(bend.allowance).toBeCloseTo(
          bend.bend_angle * (bend.inner_radius + 0.3 * sheet.model.thickness), 9,
        )
      }
      expect(sheet.model.k_factor).toBeCloseTo(0.3, 9)
      const seed = (lastStore(response as never).body_ex1.sheet)!.seed
      expect(seed.k).toBeCloseTo(0.3, 9)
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

  it('the seed patch only adds: another feature cannot edit an existing rip entry', () => {
    const rip: SheetSeed['rips'][number] = { wall_faces: ['wall_a'], gap: 0.2, relief: { kind: 'none' } }
    const seed: SheetSeed = {
      fixed_face: 'u_fixed', k: 0.44, thickness: 2, default_radius: 2,
      rips: [rip], previous: { panels: [], bends: [] },
    }
    expect(() => applySeedPatch(seed, { rips: [{ ...rip, gap: 0.1 }] }, 'Edge flange'))
      .toThrow(/already owns/)
    const next = applySeedPatch(seed, {
      rips: [{ wall_faces: ['wall_b'], gap: 0.2, relief: { kind: 'none' } }],
    }, 'Edge flange')
    expect(next.rips).toHaveLength(2)
    expect(seed.rips).toHaveLength(1)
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

  it('explicit zero offsets build the same flange as absent offsets', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const build = (extra: Dict) => {
      const h = new SharedHarness(oc!)
      const response = h.run({ features: [...(convert.features as Dict[]), flange('fl1', [edge], extra)] })
      expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1'))).toMatchObject({ status: 'ok' })
      return { h, response }
    }
    const absent = build({})
    const explicit = build({ start_offset: 0, end_offset: 0 })
    try {
      const a = sheetOf(absent.response)
      const b = sheetOf(explicit.response)
      expect(b.model.panels).toHaveLength(2)
      expect(b.model.bends).toHaveLength(1)
      expect(b.flat.area).toBeCloseTo(a.flat.area, 6)
      expect([...b.face_uuids]).toEqual([...a.face_uuids])
      expect([...b.edge_uuids]).toEqual([...a.edge_uuids])
      expect(solidVolume(explicit.h, explicit.response)).toBeCloseTo(solidVolume(absent.h, absent.response), 6)
    } finally {
      absent.h.table.disposeAll()
      explicit.h.table.disposeAll()
    }
  }, 240_000)

  it('trims 5 / 10 mm off a 40 mm edge and places the 25 mm flange 5 mm from the start', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const h = new SharedHarness(oc!)
    try {
      const response = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [edge], { length: 30, start_offset: 5, end_offset: 10 }),
        ],
      })
      const result = row(h, response, 'fl1')
      expect(result, JSON.stringify(result)).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.panels).toHaveLength(2)
      expect(sheet.model.bends).toHaveLength(1)

      const startY = plateSideStartY(sheet)
      const endY = startY === 0 ? 40 : 0
      const dir = startY === 0 ? 1 : -1
      const uuid = flangeSideUuids('fl1', edge)
      expect(sheet.face_uuids).toContain(uuid.start)
      expect(sheet.face_uuids).toContain(uuid.end)
      const startCentroid = partFaceCentroid(response, uuid.start)
      const endCentroid = partFaceCentroid(response, uuid.end)
      expect(startCentroid[1]).toBeCloseTo(startY + dir * 5, 5)
      expect(endCentroid[1]).toBeCloseTo(endY - dir * 10, 5)
      expect(Math.abs(endCentroid[1] - startCentroid[1])).toBeCloseTo(25, 5)

      // The solve result carries the picked edge's start endpoint for the
      // preview marker.
      const starts = result.edge_starts as [number, number, number][]
      expect(starts).toHaveLength(1)
      expect(starts[0][1]).toBeCloseTo(startY, 5)

      // Panel plus the 25 mm wide tab: bend allowance plus the 26 mm flat.
      const BA = (Math.PI / 2) * (2 + 0.44 * 2)
      const expectedArea = 46 * 40 + 25 * (BA + 26)
      expect(sheet.flat.area).toBeCloseTo(expectedArea, 4)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('places the same offsets from an A-skin and a B-skin pick of the same side', () => {
    const convert = trackedDoc(46)
    const edgeA = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } }, 'outline_a')
    const edgeB = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } }, 'outline_b')
    expect(edgeA).not.toBe(edgeB)
    const h = new SharedHarness(oc!)
    try {
      const placements: { start: number; end: number }[] = []
      for (const edge of [edgeA, edgeB]) {
        const response = h.run({
          features: [
            ...(convert.features as Dict[]),
            flange('fl1', [edge], { start_offset: 5, end_offset: 10 }),
          ],
        })
        expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1'))).toMatchObject({ status: 'ok' })
        const sheet = sheetOf(response)
        const uuid = flangeSideUuids('fl1', edge)
        expect(sheet.face_uuids).toContain(uuid.start)
        expect(sheet.face_uuids).toContain(uuid.end)
        placements.push({
          start: partFaceCentroid(response, uuid.start)[1],
          end: partFaceCentroid(response, uuid.end)[1],
        })
      }
      expect(placements[1].start).toBeCloseTo(placements[0].start, 5)
      expect(placements[1].end).toBeCloseTo(placements[0].end, 5)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('keeps the flange side name on the same physical face across a rebuild', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const h = new SharedHarness(oc!)
    try {
      const response = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [edge], { start_offset: 5, end_offset: 10 }),
        ],
      })
      expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      const startY = plateSideStartY(sheet)
      const dir = startY === 0 ? 1 : -1
      const uuid = flangeSideUuids('fl1', edge)
      expect(partFaceCentroid(response, uuid.start)[1]).toBeCloseTo(startY + dir * 5, 5)

      // A rebuild with the same edge query keeps the named face on the same
      // physical side and preserves its UUID.
      const rebuilt = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [edge], { start_offset: 5, end_offset: 10, angle: 90 }),
        ],
      })
      const rebuiltSheet = sheetOf(rebuilt)
      expect(rebuiltSheet.face_uuids).toContain(uuid.start)
      expect(partFaceCentroid(rebuilt, uuid.start)[1]).toBeCloseTo(startY + dir * 5, 5)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('refuses offsets that sum to the edge length or beyond, naming the edge', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    for (const [startOffset, endOffset] of [[25, 20], [20, 20]] as const) {
      const h = new SharedHarness(oc!)
      try {
        const response = h.run({
          features: [
            ...(convert.features as Dict[]),
            flange('fl1', [edge], { start_offset: startOffset, end_offset: endOffset }),
          ],
        })
        const result = row(h, response, 'fl1')
        expect(result.status).not.toBe('ok')
        expect(String(result.exception ?? '')).toContain(
          `the offsets leave no flange on edge 1: 40 mm edge, ${startOffset} + ${endOffset} mm offsets`,
        )
      } finally {
        h.table.disposeAll()
      }
    }
  }, 240_000)

  it('evaluates offset expressions like their numeric values', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const h = new SharedHarness(oc!)
    try {
      const numeric = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [edge], { start_offset: 5, end_offset: 10 }),
        ],
      })
      const expr = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [edge], { start_offset: '2+3', end_offset: '4+6' }),
        ],
      })
      expect(row(h, expr, 'fl1'), JSON.stringify(row(h, expr, 'fl1'))).toMatchObject({ status: 'ok' })
      expect(sheetOf(expr).flat.area).toBeCloseTo(sheetOf(numeric).flat.area, 6)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('splits the picked side outline into stable distinct free pieces and keeps a pick across an offset change', () => {
    const convert = trackedDoc(46)
    const edge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const sideEdges = (response: Parameters<SharedHarness['res']>[0], sheet: TrackedSheetResult) => {
      const part = (response.bodies as unknown as Record<string, PartResult>).body_ex1
      const out: { uuid: string; role: string; y: number; z: number; length: number }[] = []
      ;(part?.edges ?? []).forEach((entry, i) => {
        if (entry.kind !== 'line') return
        const uuid = part?.edge_uuids?.[i] ?? null
        if (uuid === null) return
        const mid = [0, 1, 2].map(axis => (entry.start[axis] + entry.end[axis]) / 2)
        if (Math.abs(mid[0] - 46) > 1e-5) return
        const role = sheet.roles.edge_roles.find(row => row.edge === uuid)?.role ?? 'none'
        const length = Math.hypot(
          entry.end[0] - entry.start[0], entry.end[1] - entry.start[1], entry.end[2] - entry.start[2],
        )
        out.push({ uuid, role, y: mid[1], z: mid[2], length })
      })
      return out
    }
    const h = new SharedHarness(oc!)
    try {
      const first = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [edge], { start_offset: 5, end_offset: 10 }),
        ],
      })
      expect(row(h, first, 'fl1'), JSON.stringify(row(h, first, 'fl1'))).toMatchObject({ status: 'ok' })
      const firstSheet = sheetOf(first)
      const pieces = sideEdges(first, firstSheet)
      // The vertical thickness edges at the side-face ends also fall back to
      // outline_a; keep only the skin outline segments longer than thickness.
      const freeA = pieces
        .filter(piece => piece.role === 'outline_a' && piece.length > firstSheet.model.thickness + 1e-5)
        .sort((a, b) => a.y - b.y)
      const tangent = pieces.filter(piece => piece.role === 'tangent')
      expect(freeA).toHaveLength(2)
      expect(tangent).toHaveLength(1)
      expect(new Set(pieces.map(piece => piece.uuid)).size).toBe(pieces.length)
      expect(freeA.map(piece => piece.length).sort((a, b) => a - b)).toEqual([
        expect.closeTo(5, 5), expect.closeTo(10, 5),
      ])
      expect(tangent[0].length).toBeCloseTo(25, 5)
      const longerFree = freeA.find(piece => Math.abs(piece.length - 10) < 1e-5)
      expect(longerFree).toBeDefined()

      // The same rebuild mints the same UUIDs for the same pieces.
      const rebuilt = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [edge], { start_offset: 5, end_offset: 10 }),
        ],
      })
      const rebuiltFree = sideEdges(rebuilt, sheetOf(rebuilt))
        .filter(piece => piece.role === 'outline_a' && piece.length > sheetOf(rebuilt).model.thickness + 1e-5)
        .map(piece => piece.uuid)
        .sort()
      expect(rebuiltFree).toEqual(freeA.map(piece => piece.uuid).sort())

      // Pick the longer free piece for a second flange, then change fl1's
      // offsets so that free piece changes length.
      const pick = makeAncestryQuery([constructionUuidToken(longerFree!.uuid)], 'straightedge')
      const withSecond = {
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [edge], { start_offset: 5, end_offset: 10 }),
          flange('fl2', [pick], { length: 40, start_offset: 2, direction: 'down' }),
        ],
      }
      const second = h.run(withSecond)
      expect(row(h, second, 'fl2'), JSON.stringify(row(h, second, 'fl2'))).toMatchObject({ status: 'ok' })
      expect(sheetOf(second).model.panels).toHaveLength(3)
      expect(sheetOf(second).model.bends).toHaveLength(2)

      const changed = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [edge], { start_offset: 6, end_offset: 7 }),
          flange('fl2', [pick], { length: 40, start_offset: 2, direction: 'down' }),
        ],
      })
      expect(row(h, changed, 'fl1'), JSON.stringify(row(h, changed, 'fl1'))).toMatchObject({ status: 'ok' })
      expect(row(h, changed, 'fl2'), JSON.stringify(row(h, changed, 'fl2'))).toMatchObject({ status: 'ok' })
      expect(sheetOf(changed).model.panels).toHaveLength(3)
      expect(sheetOf(changed).model.bends).toHaveLength(2)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('builds a 25 mm flange starting 5 mm from the edge start from a sketch line on the A skin', () => {
    const base = plateDoc(40, 20)
    const top = faceQueryAtZ(base, 'max')
    const sketch = edgeLineSketch('sk2', top, [{ id: 'l1', coords: [-15, -10, 10, -10] }])
    const h = new SharedHarness(oc!)
    try {
      const response = h.run(sketchFlangeFeatures(base, top, sketch, 'fl1', { length: 30 }))
      expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.panels).toHaveLength(2)
      expect(sheet.model.bends).toHaveLength(1)
      const expectedId = mintFaceUuid(sheetFacePath('fl1', 'bend_inner', 'sk2/l1'))
      expect(sheet.model.bends[0].id).toBe(expectedId)
      expect(sheet.face_uuids).toContain(expectedId)
      const faceIds = sheet.face_uuids.filter((uuid): uuid is string => uuid !== null)
      expect(new Set(faceIds).size).toBe(faceIds.length)
      expect(faceIds).toContain(mintFaceUuid(sheetFacePath('fl1', 'flange_side', 'sk2/l1|start')))
      expect(faceIds).toContain(mintFaceUuid(sheetFacePath('fl1', 'flange_side', 'sk2/l1|end')))
      const spans = flangePanelSpans(sheet, [0, 0, 2], [40, 0, 2])
      expect(spans).toHaveLength(1)
      expect(spans[0].start).toBeCloseTo(5, 6)
      expect(spans[0].end).toBeCloseTo(30, 6)
      expect(spans[0].end - spans[0].start).toBeCloseTo(25, 6)
      const t = 2
      const r = 2
      const k = 0.44
      const BA = (Math.PI / 2) * (r + k * t)
      const flatLength = 30 - (r + t)
      expect(sheet.flat.area).toBeCloseTo(40 * 20 + 25 * (BA + flatLength), 3)
    } finally {
      h.table.disposeAll()
    }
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

  it('keeps a sketch-line flange names when the line moves and resizes', () => {
    const base = plateDoc(40, 20)
    const top = faceQueryAtZ(base, 'max')
    const firstSketch = edgeLineSketch('sk2', top, [{ id: 'l1', coords: [-15, -10, 10, -10] }])
    const secondSketch = edgeLineSketch('sk2', top, [{ id: 'l1', coords: [-12, -10, 12, -10] }])
    const h = new SharedHarness(oc!)
    try {
      const first = h.run(sketchFlangeFeatures(base, top, firstSketch, 'fl1', { length: 30 }))
      const firstSheet = sheetOf(first)
      const second = h.run(sketchFlangeFeatures(base, top, secondSketch, 'fl1', { length: 30 }))
      expect(row(h, second, 'fl1'), JSON.stringify(row(h, second, 'fl1'))).toMatchObject({ status: 'ok' })
      const secondSheet = sheetOf(second)
      expect(secondSheet.model.bends[0].id).toBe(firstSheet.model.bends[0].id)
      expect([...secondSheet.face_uuids].sort()).toEqual([...firstSheet.face_uuids].sort())
      const spans = flangePanelSpans(secondSheet, [0, 0, 2], [40, 0, 2])
      expect(spans).toHaveLength(1)
      expect(spans[0].start).toBeCloseTo(8, 6)
      expect(spans[0].end).toBeCloseTo(32, 6)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('builds two flanges from two lines on one edge and refuses overlapping lines', () => {
    const base = plateDoc(40, 20)
    const top = faceQueryAtZ(base, 'max')
    const two = edgeLineSketch('sk2', top, [
      { id: 'l1', coords: [-20, -10, -10, -10] },
      { id: 'l2', coords: [0, -10, 10, -10] },
    ])
    const h = new SharedHarness(oc!)
    try {
      const doc = sketchFlangeFeatures(base, top, two, 'fl1')
      const features = (doc.features as Dict[]).map((entry) =>
        entry.kind === 'sheet_edge_flange'
          ? { ...entry, sheet_edge_flange: { ...(entry.sheet_edge_flange as Dict), edges: ['@sk2/l1', '@sk2/l2'] } }
          : entry)
      const response = h.run({ features })
      expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.panels).toHaveLength(3)
      expect(sheet.model.bends).toHaveLength(2)
      const spans = flangePanelSpans(sheet, [0, 0, 2], [40, 0, 2])
      expect(spans).toHaveLength(2)
      expect(spans[0].start).toBeCloseTo(0, 6)
      expect(spans[0].end).toBeCloseTo(10, 6)
      expect(spans[1].start).toBeCloseTo(20, 6)
      expect(spans[1].end).toBeCloseTo(30, 6)
    } finally {
      h.table.disposeAll()
    }

    const overlapping = edgeLineSketch('sk2', top, [
      { id: 'l1', coords: [-20, -10, -10, -10] },
      { id: 'l2', coords: [-15, -10, -5, -10] },
    ])
    const h2 = new SharedHarness(oc!)
    try {
      const doc = sketchFlangeFeatures(base, top, overlapping, 'fl1')
      const features = (doc.features as Dict[]).map((entry) =>
        entry.kind === 'sheet_edge_flange'
          ? { ...entry, sheet_edge_flange: { ...(entry.sheet_edge_flange as Dict), edges: ['@sk2/l1', '@sk2/l2'] } }
          : entry)
      const response = h2.run({ features })
      const result = row(h2, response, 'fl1')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception ?? '')).toContain('line 1 and line 2 overlap on the same edge')
    } finally {
      h2.table.disposeAll()
    }
  }, 240_000)

  it('refuses a line off the outline, a line past the edge end, and an arc by name', () => {
    const base = plateDoc(40, 20)
    const top = faceQueryAtZ(base, 'max')
    const offOutline = edgeLineSketch('sk2', top, [{ id: 'l1', coords: [-15, -5, 10, -5] }])
    const h = new SharedHarness(oc!)
    try {
      const response = h.run(sketchFlangeFeatures(base, top, offOutline))
      const result = row(h, response, 'fl1')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception ?? '')).toContain('the sketch line does not lie on an outline edge of the sheet')
    } finally {
      h.table.disposeAll()
    }

    const pastEnd = edgeLineSketch('sk2', top, [{ id: 'l1', coords: [15, -10, 25, -10] }])
    const h2 = new SharedHarness(oc!)
    try {
      const response = h2.run(sketchFlangeFeatures(base, top, pastEnd))
      const result = row(h2, response, 'fl1')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception ?? '')).toContain('the sketch line runs 5 mm past the end of its edge')
    } finally {
      h2.table.disposeAll()
    }

    const arcSketch = edgeLineSketch('sk2', top, [], [{ id: 'l1', coords: [-10, -10, 5, 0, 90] }])
    const h3 = new SharedHarness(oc!)
    try {
      const response = h3.run(sketchFlangeFeatures(base, top, arcSketch))
      const result = row(h3, response, 'fl1')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception ?? '')).toContain('a flange runs along a straight line')
    } finally {
      h3.table.disposeAll()
    }
  }, 240_000)

  it('trims a sketch-line flange by its offsets from the line ends', () => {
    const base = plateDoc(40, 20)
    const top = faceQueryAtZ(base, 'max')
    const sketch = edgeLineSketch('sk2', top, [{ id: 'l1', coords: [-15, -10, 10, -10] }])
    const h = new SharedHarness(oc!)
    try {
      const response = h.run(sketchFlangeFeatures(base, top, sketch, 'fl1', {
        length: 30, start_offset: 2, end_offset: 3,
      }))
      expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      const spans = flangePanelSpans(sheet, [0, 0, 2], [40, 0, 2])
      expect(spans).toHaveLength(1)
      expect(spans[0].start).toBeCloseTo(7, 6)
      expect(spans[0].end).toBeCloseTo(27, 6)
      const BA = (Math.PI / 2) * (2 + 0.44 * 2)
      expect(sheet.flat.area).toBeCloseTo(40 * 20 + 20 * (BA + 26), 3)

      const withExpr = h.run(sketchFlangeFeatures(base, top, sketch, 'fl1', {
        length: 30, start_offset: '2+3', end_offset: '1+2',
      }))
      expect(row(h, withExpr, 'fl1'), JSON.stringify(row(h, withExpr, 'fl1'))).toMatchObject({ status: 'ok' })
      const exprSheet = sheetOf(withExpr)
      const exprSpans = flangePanelSpans(exprSheet, [0, 0, 2], [40, 0, 2])
      expect(exprSpans).toHaveLength(1)
      expect(exprSpans[0].start).toBeCloseTo(10, 6)
      expect(exprSpans[0].end).toBeCloseTo(27, 6)
      expect(exprSheet.flat.area).toBeCloseTo(40 * 20 + 17 * (BA + 26), 3)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('gives the same flange from a B-skin sketch line on the same side', () => {
    const base = plateDoc(40, 20)
    const top = faceQueryAtZ(base, 'max')
    const bottom = faceQueryAtZ(base, 'min')
    const aSketch = edgeLineSketch('sk2', top, [{ id: 'l1', coords: [-15, -10, 10, -10] }])
    const bSketch = edgeLineSketch('sk2', bottom, [{ id: 'l1', coords: [15, -10, -10, -10] }])
    const h = new SharedHarness(oc!)
    try {
      const aDoc = sketchFlangeFeatures(base, top, aSketch, 'fl1', { length: 30 })
      const aResponse = h.run(aDoc)
      expect(row(h, aResponse, 'fl1'), JSON.stringify(row(h, aResponse, 'fl1'))).toMatchObject({ status: 'ok' })
      const aSheet = sheetOf(aResponse)
      const bResponse = h.run(sketchFlangeFeatures(base, top, bSketch, 'fl1', { length: 30 }))
      expect(row(h, bResponse, 'fl1'), JSON.stringify(row(h, bResponse, 'fl1'))).toMatchObject({ status: 'ok' })
      const bSheet = sheetOf(bResponse)
      expect(bSheet.model.panels).toHaveLength(2)
      expect(bSheet.model.bends).toHaveLength(1)
      expect(bSheet.model.bends[0].id).toBe(aSheet.model.bends[0].id)
      expect([...bSheet.face_uuids].sort()).toEqual([...aSheet.face_uuids].sort())
      expect(bSheet.flat.area).toBeCloseTo(aSheet.flat.area, 4)
      const aSpans = flangePanelSpans(aSheet, [0, 0, 2], [40, 0, 2])
      const bSpans = flangePanelSpans(bSheet, [0, 0, 2], [40, 0, 2])
      expect(bSpans[0].start).toBeCloseTo(aSpans[0].start, 6)
      expect(bSpans[0].end).toBeCloseTo(aSpans[0].end, 6)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('dedupes one sketch line picked by its stored and viewport spellings', () => {
    const base = plateDoc(40, 20)
    const top = faceQueryAtZ(base, 'max')
    const sketch = edgeLineSketch('sk2', top, [{ id: 'l1', coords: [-15, -10, 10, -10] }])
    const h = new SharedHarness(oc!)
    try {
      const doc = sketchFlangeFeatures(base, top, sketch)
      const features = (doc.features as Dict[]).map((entry) =>
        entry.kind === 'sheet_edge_flange'
          ? { ...entry, sheet_edge_flange: { ...(entry.sheet_edge_flange as Dict), edges: ['@sk2/l1', 'entity:sk2:l1'] } }
          : entry)
      const response = h.run({ features })
      expect(row(h, response, 'fl1'), JSON.stringify(row(h, response, 'fl1'))).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.panels).toHaveLength(2)
      expect(sheet.model.bends).toHaveLength(1)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)

  it('refuses a line spanning two collinear outline edges across a notch as running past them', () => {
    const base = plateDoc(40, 20)
    const slot = {
      id: 'skcut', kind: 'sketch', label: 'Notch', plane: '@builtin_plane_front',
      entities: [
        { id: 'b', kind: 'line' }, { id: 'r', kind: 'line' },
        { id: 't', kind: 'line' }, { id: 'l', kind: 'line' },
      ],
      initial: {
        b: [15, -10, 25, -10], r: [25, -10, 25, 6],
        t: [25, 6, 15, 6], l: [15, 6, 15, -10],
      },
      constraints: [],
    }
    const notched: Dict = {
      features: [
        ...(base.features as Dict[]),
        slot,
        { id: 'cut1', kind: 'extrude', label: 'Notch cut', sketch: '$skcut', distance: 4, operation: 'cut' },
      ],
    }
    const top = faceQueryAtZ(notched, 'max')
    const sketch = edgeLineSketch('sk2', '@builtin_plane_front', [{ id: 'l1', coords: [10, 0, 30, 0] }])
    const h = new SharedHarness(oc!)
    try {
      const response = h.run(sketchFlangeFeatures(notched, top, sketch))
      const result = row(h, response, 'fl1')
      expect(result.status).not.toBe('ok')
      expect(String(result.exception ?? '')).toContain('past the end of its edge')
      expect(String(result.exception ?? '')).not.toContain('does not lie on an outline edge')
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

  it('applies the offsets to every picked edge', () => {
    const convert = trackedDoc(46)
    const xEdge = outlineEdgeQuery(convert, { extreme: { axis: [1, 0, 0], side: 'max' } })
    const yEdge = outlineEdgeQuery(convert, { extreme: { axis: [0, 1, 0], side: 'max' } })
    const h = new SharedHarness(oc!)
    try {
      const response = h.run({
        features: [
          ...(convert.features as Dict[]),
          flange('fl1', [xEdge, yEdge], {
            length: 20, start_offset: 5, end_offset: 10,
          }),
        ],
      })
      const result = row(h, response, 'fl1')
      expect(result, JSON.stringify(result)).toMatchObject({ status: 'ok' })
      const sheet = sheetOf(response)
      expect(sheet.model.panels).toHaveLength(3)
      expect(sheet.model.bends).toHaveLength(2)
      expect((result.edge_starts as unknown[]).length).toBe(2)
      const BA = (Math.PI / 2) * (2 + 0.44 * 2)
      const expectedArea = 46 * 40 + ((40 - 15) + (46 - 15)) * (BA + 16)
      expect(sheet.flat.area).toBeCloseTo(expectedArea, 4)
    } finally {
      h.table.disposeAll()
    }
  }, 240_000)
})
