// @vitest-environment node
//
// Delete-face rung 1's extension ladder (occ/defeature.ts EXTENSION_SCALES)
// against the real OCC build's OversolvedDefeaturing helper.
//
// Upstream defeaturing grows every neighbour of a feature by the feature's bbox
// diagonal. On a long narrow feature that is tens of times the gap. It costs
// the 15 s of bugreports/kiste.yaml's delete_face, and the oversized walls
// split faces far from the feature, so upstream's history reports them deleted
// and their names were re-minted. The ladder tries 1/16 and 1/4 of that length
// before upstream's own.
//
// - A narrow slot heals at the first scale, its history names exactly the picks
//   as deleted and every other face as kept or modified once, and the solid is
//   upstream's.
// - A chamfer on a short edge has a gap wider than the short extensions reach,
//   so the ladder falls through to scale 1 and still matches upstream.
// - On a slot, a chamfer, a through hole and a rib, every short scale that
//   deletes the picks builds upstream's solid (the evidence for accepting a
//   short scale without a volume check of its own).
// - A call mixing a healable group with an impossible one heals the first and
//   refuses only the second.
// - The kiste prefix (the regression fixture) heals at the first scale, and
//   every face name of the body before the delete survives except the picks'.
//
// Skips when OCC.js or the Rust solver is absent, like every *Real suite.
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest'
import { loadOcc } from '../loadOcc'
import { DisposeScope, drainList } from '../disposeScope'
import { canonicalEdges, canonicalFaces } from '../partNames'
import { faceCentroid, makeBox, makeBoxAt, makeCylinder, shapeBndBox } from '../primitives'
import { booleanWithDiff, exploreSolids } from '../booleans'
import { applyChamferWithDiff } from '../edgeModifier'
import { applyDeleteFacesWithLineage, EXTENSION_SCALES } from '../defeature'
import { volumeOf } from '../volume'
import { noProgress } from '../defaultArgs'
import { startPhaseTiming, stopPhaseTiming } from '../phaseTimer'
import type { OccModule, OccShape, OccSubShape } from '../occTypes'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { setSketchSolver, resetSketchSolver } from '@/kernel/features/sketch'
import { buildAndMeasureLocally, setSolveLocalsForTest } from '@/kernel/solveLocally'
import { partSpecFromText } from '@/utils/partExport'
import { loadRegressionCase } from '@/regressions/corpus'

const oc = await loadOcc()
const OCC = oc as OccModule
const solveBytes = loadSolver()

/** A 80 x 40 x 10 block with a 1 x 1 mm slot along its full length, and the
 *  slot's walls and floor: one feature with an 80 mm diagonal and a 1 mm gap. */
function slottedBlock(scope: DisposeScope): { shape: OccShape; picks: OccShape[] } {
  const block = makeBox(OCC, scope, 80, 40, 10)
  const tool = scope.track(new OCC.BRepPrimAPI_MakeBox_3(scope.track(new OCC.gp_Pnt_3(-1, 19.5, 9)), 82, 1, 2).Shape())
  const shape = scope.track(booleanWithDiff(OCC, scope, block, tool, 'cut').shape)
  const picks = (canonicalFaces(OCC, scope, shape) as OccShape[]).filter((face) => {
    const c = faceCentroid(OCC, scope, face)
    return Math.abs(c[2] - 9) < 1e-9 || Math.abs(c[1] - 19.5) < 1e-9 || Math.abs(c[1] - 20.5) < 1e-9
  })
  return { shape, picks }
}

/** A 40 x 40 x 10 block with a 4 mm chamfer on one 10 mm vertical edge, and
 *  the chamfer face: a 11.5 mm diagonal whose neighbours must each grow 4 mm. */
function chamferedCorner(scope: DisposeScope): { shape: OccShape; picks: OccShape[] } {
  const block = makeBox(OCC, scope, 40, 40, 10)
  const edge = (canonicalEdges(OCC, scope, block) as OccShape[]).find((e) => {
    const { min, max } = shapeBndBox(OCC, scope, e)
    return Math.max(Math.abs(min[0]), Math.abs(min[1]), Math.abs(max[0]), Math.abs(max[1])) < 1e-6
  })
  if (edge === undefined) throw new Error('the block has no edge on the z axis')
  const ch = applyChamferWithDiff(OCC, scope, block, { kind: 'distance', distance: 4 }, [edge])
  expect(ch.success).toBe(true)
  return { shape: scope.track(ch.shape), picks: ch.diff.new_faces as OccShape[] }
}

/** A 40 x 40 x 10 block with a r = 3 through hole, and the bore: the
 *  neighbours (top and bottom) already meet, nothing has to grow far. */
function drilledBlock(scope: DisposeScope): { shape: OccShape; picks: OccShape[] } {
  const block = makeBox(OCC, scope, 40, 40, 10)
  const tool = scope.track(makeCylinder(OCC, scope, [20, 20, -1], [0, 0, 1], 3, 12))
  const shape = scope.track(booleanWithDiff(OCC, scope, block, tool, 'cut').shape)
  const picks = (canonicalFaces(OCC, scope, shape) as OccShape[]).filter((face) => {
    const c = faceCentroid(OCC, scope, face)
    return Math.hypot(c[0] - 20, c[1] - 20) < 3.5 && c[2] > 0.5 && c[2] < 9.5
  })
  return { shape, picks }
}

/** A 40 x 40 x 10 block with a 4 x 30 x 3 rib on top, and the rib's faces: a
 *  boss, whose removal cuts material where the slot's fills it. */
function ribbedBlock(scope: DisposeScope): { shape: OccShape; picks: OccShape[] } {
  const block = makeBox(OCC, scope, 40, 40, 10)
  const rib = scope.track(makeBoxAt(OCC, scope, [18, 5, 10], 4, 30, 3))
  const shape = scope.track(booleanWithDiff(OCC, scope, block, rib, 'fuse').shape)
  const picks = (canonicalFaces(OCC, scope, shape) as OccShape[]).filter((face) => {
    const c = faceCentroid(OCC, scope, face)
    return c[2] > 10 + 1e-6
  })
  return { shape, picks }
}

/** Upstream's verdict on the same picks, for the equality checks. */
function upstream(scope: DisposeScope, shape: OccShape, picks: OccShape[]): { volume: number; faces: number } {
  const maker = scope.track(new OCC.BRepAlgoAPI_Defeaturing())
  maker.SetShape(shape)
  for (const face of picks) maker.AddFaceToRemove(face)
  maker.SetToFillHistory(true)
  maker.Build(noProgress(OCC))
  expect(maker.IsDone()).toBe(true)
  expect(picks.every((face) => maker.IsDeleted(face))).toBe(true)
  const out = scope.track(maker.Shape())
  return { volume: volumeOf(OCC, scope, out), faces: canonicalFaces(OCC, scope, out).length }
}

describe.skipIf(!oc)('delete-face extension ladder (real OCC)', () => {
  afterEach(() => {
    stopPhaseTiming()
  })

  it('the ladder is short, then shorter than upstream, then upstream', () => {
    expect(EXTENSION_SCALES[EXTENSION_SCALES.length - 1]).toBe(1)
    for (let i = 1; i < EXTENSION_SCALES.length; i++) {
      expect(EXTENSION_SCALES[i]).toBeGreaterThan(EXTENSION_SCALES[i - 1])
    }
  })

  it('a narrow slot heals at the first scale with exactly the picks deleted', () => {
    const scope = new DisposeScope()
    try {
      const { shape, picks } = slottedBlock(scope)
      expect(picks).toHaveLength(3)

      startPhaseTiming()
      const result = applyDeleteFacesWithLineage(OCC, scope, shape, picks)
      const phases = stopPhaseTiming()
      expect(result.applied, result.failedGroups[0]?.reason).toBe(true)
      scope.track(result.shape)
      // One try: the shortest extension already closes a 1 mm gap.
      expect(phases.get('defeature.try')?.calls).toBe(1)
      expect(phases.get('defeature.occt')?.calls).toBe(1)
      expect(volumeOf(OCC, scope, result.shape)).toBeCloseTo(80 * 40 * 10, 6)
      expect(exploreSolids(OCC, scope, result.shape)).toHaveLength(1)
      const reference = upstream(scope, shape, picks)
      expect(volumeOf(OCC, scope, result.shape)).toBeCloseTo(reference.volume, 6)
      expect(canonicalFaces(OCC, scope, result.shape)).toHaveLength(reference.faces)

      // The history census at that scale: the picks die, nothing else does, and
      // no face splits into several images.
      const maker = scope.track(new OCC.OversolvedDefeaturing())
      maker.SetShape(shape)
      for (const face of picks) maker.AddFaceToRemove(face)
      maker.SetToFillHistory(true)
      maker.SetExtensionScale(EXTENSION_SCALES[0])
      maker.Build(noProgress(OCC))
      expect(maker.IsDone()).toBe(true)
      for (const face of canonicalFaces(OCC, scope, shape) as OccShape[]) {
        const isPick = picks.some((p) => (p as OccSubShape).IsSame(face))
        expect(maker.IsDeleted(face)).toBe(isPick)
        if (!isPick) expect(drainList(scope, maker.Modified(face)).length).toBeLessThanOrEqual(1)
      }
    } finally {
      scope.dispose()
    }
  })

  it('a gap wider than the short extensions falls through to upstream scale 1', () => {
    const scope = new DisposeScope()
    try {
      const { shape, picks } = chamferedCorner(scope)
      expect(picks).toHaveLength(1)

      startPhaseTiming()
      const result = applyDeleteFacesWithLineage(OCC, scope, shape, picks)
      const phases = stopPhaseTiming()
      expect(result.applied, result.failedGroups[0]?.reason).toBe(true)
      scope.track(result.shape)
      // Every scale ran: the two short ones could not close a 4 mm gap.
      expect(phases.get('defeature.try')?.calls).toBe(EXTENSION_SCALES.length)
      expect(phases.get('defeature.occt')?.calls).toBe(1)
      expect(volumeOf(OCC, scope, result.shape)).toBeCloseTo(40 * 40 * 10, 6)
      const reference = upstream(scope, shape, picks)
      expect(volumeOf(OCC, scope, result.shape)).toBeCloseTo(reference.volume, 6)
      expect(canonicalFaces(OCC, scope, result.shape)).toHaveLength(reference.faces)
    } finally {
      scope.dispose()
    }
  })

  // A short scale is accepted on IsDeleted plus the generic guards, with no
  // volume check of its own (a removal may fill or cut, so no direction is
  // known). This is the evidence that a short extension fails cleanly instead of
  // closing the gap on a nearer, wrong intersection: on every fixture, a short
  // scale that deletes the picks yields upstream's solid.
  it.each([
    ['slot', slottedBlock],
    ['chamfered corner', chamferedCorner],
    ['through hole', drilledBlock],
    ['rib', ribbedBlock],
  ])('a short scale that removes the %s builds upstream\'s solid', (_name, fixture) => {
    const scope = new DisposeScope()
    try {
      const { shape, picks } = fixture(scope)
      expect(picks.length).toBeGreaterThan(0)
      const reference = upstream(scope, shape, picks)
      for (const scale of EXTENSION_SCALES) {
        const maker = scope.track(new OCC.OversolvedDefeaturing())
        maker.SetShape(shape)
        for (const face of picks) maker.AddFaceToRemove(face)
        maker.SetToFillHistory(true)
        maker.SetExtensionScale(scale)
        maker.Build(noProgress(OCC))
        if (!maker.IsDone() || !picks.every((face) => maker.IsDeleted(face))) continue
        const out = scope.track(maker.Shape())
        expect(volumeOf(OCC, scope, out), `scale ${scale}`).toBeCloseTo(reference.volume, 6)
        expect(canonicalFaces(OCC, scope, out), `scale ${scale}`).toHaveLength(reference.faces)
        expect(exploreSolids(OCC, scope, out)).toHaveLength(1)
      }
    } finally {
      scope.dispose()
    }
  })

  it('a call that mixes a healable group with an impossible one keeps the healed group', () => {
    const scope = new DisposeScope()
    try {
      const { shape, picks } = slottedBlock(scope)
      // The bottom face: its four side walls are parallel to each other's
      // extensions and never close it, at any scale.
      const bottom = (canonicalFaces(OCC, scope, shape) as OccShape[]).find(
        (face) => Math.abs(faceCentroid(OCC, scope, face)[2]) < 1e-9,
      )
      if (bottom === undefined) throw new Error('the slotted block has no bottom face')

      startPhaseTiming()
      const result = applyDeleteFacesWithLineage(OCC, scope, shape, [...picks, bottom])
      const phases = stopPhaseTiming()
      expect(result.applied).toBe(true)
      scope.track(result.shape)
      // Only the bottom refuses, as its own group; the slot is filled.
      expect(result.failedGroups.map((g) => g.faceIndices)).toEqual([[picks.length]])
      expect(volumeOf(OCC, scope, result.shape)).toBeCloseTo(80 * 40 * 10, 6)
      expect(exploreSolids(OCC, scope, result.shape)).toHaveLength(1)
      // Every scale was tried (none carried both groups), then the insurance
      // redo rebuilt the slot alone.
      expect(phases.get('defeature.try')?.calls).toBe(EXTENSION_SCALES.length + 1)
      expect(phases.get('defeature.occt')?.calls).toBe(2)
    } finally {
      scope.dispose()
    }
  })
})

/** The face UUIDs a body publishes (one per rendered face). */
function faceNamesOf(response: { bodies: Record<string, unknown> }): Set<string> {
  const names = new Set<string>()
  for (const part of Object.values(response.bodies)) {
    const uuids = (part as { mesh?: { face_uuids?: unknown } }).mesh?.face_uuids
    if (!Array.isArray(uuids)) continue
    for (const uuid of uuids) if (typeof uuid === 'string') names.add(uuid)
  }
  return names
}

describe.skipIf(!oc || !solveBytes)('delete-face extension ladder on the kiste prefix (real OCC + solver)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes)
    setSolveLocalsForTest(async () => oc)
  })
  afterAll(() => {
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  it('heals at the first scale and keeps every face name but the picks', { timeout: 120_000 }, async () => {
    const doc = partSpecFromText(loadRegressionCase('delete-face-patterned-body').recipe)
    const features = doc.features as Array<Record<string, unknown>>
    const deleteFace = features[features.length - 1]
    expect(deleteFace.kind).toBe('delete_face')
    // A face query names its face's UUID right after `@u|`.
    const pickUuids = ((deleteFace.delete_face as { faces: string[] }).faces)
      .map((query) => /@u\|(u_[0-9a-f.]+)@/.exec(query)?.[1])
    expect(pickUuids.every((uuid) => uuid !== undefined)).toBe(true)

    const before = await buildAndMeasureLocally({ ...doc, features: features.slice(0, -1) })
    startPhaseTiming()
    const after = await buildAndMeasureLocally(doc)
    const phases = stopPhaseTiming()
    if (before === null || after === null) throw new Error('the kernel did not build')
    expect((after.response.result[deleteFace.id as string] as { status?: string }).status).toBe('ok')
    // The 1 mm ledge rings close at 1/16 of their 100 mm diagonal.
    expect(phases.get('defeature.try')?.calls).toBe(1)

    const kept = faceNamesOf(after.response)
    const lost = [...faceNamesOf(before.response)].filter((uuid) => !kept.has(uuid))
    // Upstream's full extension lost 38 names here (faces it split and the
    // unify merged back without a Modified link); the ladder loses the picks.
    expect(lost.sort()).toEqual([...pickUuids].sort())
  })
})
