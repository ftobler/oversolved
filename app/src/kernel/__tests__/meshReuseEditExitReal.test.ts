// @vitest-environment node
//
// Render-mesh reuse across the edit-entry / edit-exit hand-off of one session
// (the BuildState chain `useSolver` keeps: every solve starts from the previous
// one's state, never from a cold build).
//
// The document is authored here rather than read from
// bugreports/20261213_1722_revolve_fails_while_succeeding.md. Its own add fails
// the boolean soundness gate (the fuse loses 1.48 mm3, see
// features/__tests__/revolveFuseLossReal.test.ts), so part 1 keeps no fused
// material and the stale-mesh premise below would have no subject. The shape of
// the report is rebuilt with a sound fuse instead: a box, then a boss whose
// volume genuinely overlaps it and merges with `add` at ok. The boss reaches
// PAST the box top, so the pre-edit body carries its material and a bbox alone
// tells the fused body from the split one.
//
// Editing the trailing feature to operation `new` splits that material into a
// second part, and the exit solve must hand part 1 its re-meshed body, never the
// pre-edit fused one that hides the new part inside it.
//
// The reuse proofs are the subject here, so every exit runs with the parity
// oracle on (`verifyMeshReuse`): a reused mesh that differs from a fresh
// tessellation of the same body fails the solve.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadOcc } from '../occ/loadOcc'
import {
  solveLocally, measureSolveFeatures, setSolveLocalsForTest, lastBuildStateForTest, persistentTableForTest,
} from '../solveLocally'
import { setSketchSolver, resetSketchSolver } from '../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { firstMeshDifference } from '../builderMeshReuse'
import { DisposeScope } from '../occ/disposeScope'
import { resolveHeadlessDerivedSources } from '@/drive/headlessDerive'
import { partSolvePayload } from '@/drive/solveWriteBack'
import { resetDerivedSourceCache } from '../derivedSourceCache'
import type { BuildResponse } from '../builder'
import type { PartDoc } from '@/types/cad'
import type { PartSolid } from '../types3d'
import type { OccModule, OccShape } from '../occ/occTypes'

const oc = await loadOcc()
const solveBytes = loadSolver()

// The edited feature: the boss this document fuses into part 1.
const EDITED = 'ex2'
const NEW_PART = 'body_' + EDITED
// The box top, and the boss top 6 mm above it (the boxes overlap by 10 mm).
const BASE_Z = 10
const BOSS_TOP_Z = 16
// 20x20x10 box, a 10x10 boss through it, 10x10x10 of the two coincide.
const FUSED_VOLUME = 20 * 20 * 10 + 10 * 10 * 16 - 10 * 10 * 10

type Feature = Record<string, unknown>

/** A fully constrained rectangle on the front plane (x to +X, y to +Y), its
 *  bottom start pinned to (x, y) against `@builtin_origin`. */
function rectSketch(sketchId: string, x: number, y: number, w: number, h: number) {
  const x1 = x + w
  const y1 = y + h
  return {
    id: sketchId, kind: 'sketch' as const, label: 'Rectangle', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' as const }, { id: 'right', kind: 'line' as const },
      { id: 'top', kind: 'line' as const }, { id: 'left', kind: 'line' as const },
    ],
    initial: {
      bottom: [x, y, x1, y], right: [x1, y, x1, y1],
      top: [x1, y1, x, y1], left: [x, y1, x, y],
    },
    constraints: [
      { id: 'c1', kind: 'coincident' as const, a: { entity: 'bottom', point: 'end' as const }, b: { entity: 'right', point: 'start' as const } },
      { id: 'c2', kind: 'coincident' as const, a: { entity: 'right', point: 'end' as const }, b: { entity: 'top', point: 'start' as const } },
      { id: 'c3', kind: 'coincident' as const, a: { entity: 'top', point: 'end' as const }, b: { entity: 'left', point: 'start' as const } },
      { id: 'c4', kind: 'coincident' as const, a: { entity: 'left', point: 'end' as const }, b: { entity: 'bottom', point: 'start' as const } },
      { id: 'c5', kind: 'horizontal' as const, target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal' as const, target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical' as const, target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical' as const, target: { entity: 'left' } },
      { id: 'c9', kind: 'length' as const, target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length' as const, target: { entity: 'left' }, value: h },
      { id: 'c11', kind: 'point_distance_x' as const, a: { entity: 'bottom', point: 'start' as const }, b: '@builtin_origin', value: x, sign: -1 },
      { id: 'c12', kind: 'point_distance_y' as const, a: { entity: 'bottom', point: 'start' as const }, b: '@builtin_origin', value: y, sign: -1 },
    ],
  }
}

const extrude = (id: string, sketchId: string, distance: number, operation: string): Feature => ({
  id, kind: 'extrude', label: 'Extrude',
  extrude: { sketch: '$' + sketchId, distance, direction: 'normal', operation },
})

const DERIVED_PART = 'body_dv1_origin_body_src_ex'

function cylinderSource(r: number, h: number): PartDoc {
  return {
    version: 1, kind: 'part',
    features: [
      {
        id: 'src_sk', kind: 'sketch', label: 'Circle', plane: '@builtin_plane_front',
        entities: [{ id: 'c1', kind: 'circle' }],
        initial: { c1: [0, 0, r] },
        constraints: [{ id: 'd1', kind: 'diameter', target: { entity: 'c1' }, value: r * 2 }],
      },
      extrude('src_ex', 'src_sk', h, 'new'),
    ],
  } as unknown as PartDoc
}

// A host part with a derive at the origin and a trailing feature to edit, so
// the pick boundary sits on the checkpoint holding the derived body.
const deriveHost = (tailDistance: number): Feature[] => [
  rectSketch('sk1', 0, 0, 20, 20),
  extrude('ex1', 'sk1', BASE_Z, 'new'),
  { id: 'dv1', kind: 'derive_part', label: 'Copy', derive_part: { source: 'src' } },
  rectSketch('sk2', 30, 0, 4, 4),
  extrude('ex2', 'sk2', tailDistance, 'new'),
]

async function solveDerived(
  features: Feature[], source: PartDoc, docId: string,
  options: Parameters<typeof solveLocally>[1] = {},
): Promise<BuildResponse> {
  const doc = { version: 1, kind: 'part', features } as unknown as PartDoc
  const payload = partSolvePayload(doc, docId)
  const lookup = await resolveHeadlessDerivedSources(payload, docId, new Map([['src', source]]), undefined)
  const r = await solveLocally(payload, { derivedSources: lookup, ...options })
  if (!r) throw new Error('OCC unavailable')
  return r
}

// The document the chain is driven with. The boss's sketch sits before the box
// because the authored order is what the rollback test needs: the edited feature
// must be the last one after a feature that makes a body, so the slice that
// rolls the bar back lands on the pick checkpoint itself.
const docFeatures = (): Feature[] => [
  rectSketch('sk1', 0, 0, 20, 20),
  rectSketch('sk2', 5, 5, 10, 10),
  extrude('ex1', 'sk1', BASE_Z, 'new'),
  extrude(EDITED, 'sk2', BOSS_TOP_Z, 'add'),
]

/** The document with the edited feature's extrude field(s) replaced. A null
 *  argument removes the operation key, which is the authored `add`. */
function withExtrude(fields: Record<string, unknown> | null): Feature[] {
  return docFeatures().map((f) => {
    if (f.id !== EDITED) return f
    const extrudeField = { ...(f.extrude as Record<string, unknown>) }
    if (fields === null) {
      delete extrudeField.operation
    } else {
      Object.assign(extrudeField, fields)
    }
    return { ...f, extrude: extrudeField }
  })
}

async function solve(features: Feature[], options: Parameters<typeof solveLocally>[1] = {}): Promise<BuildResponse> {
  const r = await solveLocally({ features }, { rollbackPosition: features.length, ...options })
  if (!r) throw new Error('OCC unavailable')
  return r
}

/** An entry solve, as `enterEditFeature` issues it: the stack at the edited
 *  feature's rollback pin, with the pick world boundary before it. */
const enterEdit = (features: Feature[]) => solve(features, { pickBoundary: features.length - 1 })
/** A keystroke solve while the editor is open: same pin, same boundary. */
const editInPlace = (features: Feature[]) => solve(features, { pickBoundary: features.length - 1 })
/** The exit solve: the full stack, no pick boundary. */
const exitEdit = (features: Feature[]) => solve(features, { verifyMeshReuse: true })

const bboxOf = (r: BuildResponse, bid: string): number[] => {
  const mesh = (r.bodies as Record<string, { mesh: { vertices: number[][] } }>)[bid]?.mesh
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const v of mesh?.vertices ?? []) {
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], v[i])
      hi[i] = Math.max(hi[i], v[i])
    }
  }
  return [...lo, ...hi].map((n) => Math.round(n * 1000) / 1000)
}

const status = (r: BuildResponse, fid: string) => (r.result[fid] as Record<string, unknown>).status

describe.skipIf(!oc || !solveBytes)('mesh reuse across an edit exit (real OCC + Rust solver)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes)
    setSolveLocalsForTest(async () => oc)
  })

  afterAll(() => {
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  it('an add -> new edit exits with part 1 re-meshed, not the fused pre-edit body', async () => {
    const add = docFeatures()
    // 1. The document as saved: the boss merges its material into part 1.
    const loaded = await solve(add, { bypassCache: true })
    expect(status(loaded, EDITED)).toBe('ok')
    expect(Object.keys(loaded.bodies)).toEqual(['body_ex1'])
    // The add really carried the boss: the fused body reaches the boss top and
    // holds both solids less the volume they share.
    expect(bboxOf(loaded, 'body_ex1')[5]).toBeCloseTo(BOSS_TOP_Z, 2)
    const measures = await measureSolveFeatures(loaded)
    expect(measures?.find((m) => m.id === EDITED)?.volume).toBeCloseTo(FUSED_VOLUME, 1)

    // 2. Enter the edited feature's editor.
    await enterEdit(add)

    // 3. The operation change solves while the editor is open.
    const split = withExtrude({ operation: 'new' })
    expect(status(await editInPlace(split), EDITED)).toBe('ok')

    // 4. Accept: the editor's one exit solve.
    const exit = await exitEdit(split)
    expect(Object.keys(exit.bodies).sort()).toEqual(['body_ex1', NEW_PART])

    // The boss must no longer be inside part 1: the fused pre-edit mesh reached
    // the boss top, the split part 1 stops at the box top and the boss is its
    // own body.
    expect(bboxOf(exit, 'body_ex1')[5]).toBeCloseTo(BASE_Z, 2)
    expect(bboxOf(exit, NEW_PART)[5]).toBeCloseTo(BOSS_TOP_Z, 2)

    // 5. The mesh must equal a fresh tessellation of the same body.
    const cold = await solve(split, { bypassCache: true })
    expect(firstMeshDifference(exit.bodies.body_ex1, cold.bodies.body_ex1)).toBeNull()
    expect(firstMeshDifference(exit.bodies[NEW_PART], cold.bodies[NEW_PART])).toBeNull()
  }, 120_000)

  it('an add -> cut -> add round trip exits fresh after each exit', async () => {
    const add = docFeatures()
    await solve(add, { bypassCache: true })

    const cut = withExtrude({ operation: 'cut' })
    await enterEdit(add)
    await editInPlace(cut)
    const cutExit = await exitEdit(cut)
    const cutCold = await solve(cut, { bypassCache: true })
    expect(firstMeshDifference(cutExit.bodies.body_ex1, cutCold.bodies.body_ex1)).toBeNull()
    // The cut removed the boss's material from part 1, all of which lay inside
    // the box, so the body is the box with a hole through it.
    expect(bboxOf(cutExit, 'body_ex1')[5]).toBeCloseTo(BASE_Z, 2)

    // Back to the authored add: the material must be back inside part 1.
    await enterEdit(cut)
    await editInPlace(add)
    const addExit = await exitEdit(add)
    const addCold = await solve(add, { bypassCache: true })
    expect(Object.keys(addExit.bodies)).toEqual(['body_ex1'])
    expect(firstMeshDifference(addExit.bodies.body_ex1, addCold.bodies.body_ex1)).toBeNull()
    expect(bboxOf(addExit, 'body_ex1')[5]).toBeCloseTo(BOSS_TOP_Z, 2)
  }, 180_000)

  it('a parameter edit exits fresh and the next clean solve still reuses it', async () => {
    const add = docFeatures()
    const loaded = await solve(add, { bypassCache: true })

    // A shorter boss fuses a different shape into part 1.
    const turned = withExtrude({ distance: 12 })
    await enterEdit(add)
    const edit = await editInPlace(turned)
    const exit = await exitEdit(turned)

    // The edited feature rebuilt the body: the edit's mesh is a new one, and the
    // exit serves it as the previous final.
    expect(edit.bodies.body_ex1).not.toBe(loaded.bodies.body_ex1)
    expect(exit.bodies.body_ex1).toBe(edit.bodies.body_ex1)

    // Nothing dirty: the reuse still serves that exact mesh, so the hardening
    // did not turn mesh reuse off.
    const clean = await solve(turned)
    expect(clean.bodies.body_ex1).toBe(exit.bodies.body_ex1)

    const cold = await solve(turned, { bypassCache: true })
    expect(firstMeshDifference(exit.bodies.body_ex1, cold.bodies.body_ex1)).toBeNull()
    expect(bboxOf(exit, 'body_ex1')[5]).toBeCloseTo(12, 2)
  }, 120_000)

  it('a rollback to a checkpoint holding only the pick world re-meshes it', async () => {
    const add = docFeatures()
    await solve(add, { bypassCache: true })
    // The editor's pick world is cached on the checkpoint before the edited
    // feature; it carries no render provenance.
    const entry = await enterEdit(add)
    const pickWorld = entry.pick_bodies as Record<string, unknown>

    // Roll the bar back to that checkpoint: fully clean, but the mesh cached
    // there is a pick world, never a final render. The render must still be the
    // rollback's own body set, re-meshed rather than served as a final.
    const sliced = add.slice(0, add.length - 1)
    const rolled = await solve(sliced, { verifyMeshReuse: true })
    const cold = await solve(sliced, { bypassCache: true })
    expect(Object.keys(rolled.bodies)).toEqual(['body_ex1'])
    expect(rolled.bodies.body_ex1).not.toBe(pickWorld.body_ex1)
    expect(firstMeshDifference(rolled.bodies.body_ex1, cold.bodies.body_ex1)).toBeNull()
    expect(bboxOf(rolled, 'body_ex1')[5]).toBeCloseTo(BASE_Z, 2)
  }, 180_000)

  it('reuses a derived body at the origin across solves, a pick boundary and a tail edit', async () => {
    resetDerivedSourceCache({ dispose: true })
    const source = cylinderSource(5, 5)
    const docId = 'derive-reuse-host'
    const r0 = await solveDerived(deriveHost(40), source, docId, { bypassCache: true, verifyMeshReuse: true })
    expect(status(r0, 'dv1')).toBe('ok')
    expect(r0.bodies[DERIVED_PART]).toBeTruthy()

    const r1 = await solveDerived(deriveHost(40), source, docId, { verifyMeshReuse: true })
    expect(r1.bodies[DERIVED_PART]).toBe(r0.bodies[DERIVED_PART])

    const r2 = await solveDerived(deriveHost(40), source, docId, {
      pickBoundary: 4, rollbackPosition: 5, verifyMeshReuse: true,
    })
    const pick = r2.pick_bodies as Record<string, unknown>
    expect(pick[DERIVED_PART]).toBe(r2.bodies[DERIVED_PART])

    // A tail edit leaves the derived body untouched and reuses its mesh.
    const r3 = await solveDerived(deriveHost(45), source, docId, { verifyMeshReuse: true })
    expect(r3.bodies[DERIVED_PART]).toBe(r0.bodies[DERIVED_PART])
    expect(r3.bodies.body_ex2).not.toBe(r0.bodies.body_ex2)

    const cold = await solveDerived(deriveHost(45), source, `${docId}-cold`, { bypassCache: true })
    expect(firstMeshDifference(r2.bodies[DERIVED_PART], cold.bodies[DERIVED_PART])).toBeNull()
    expect(firstMeshDifference(r3.bodies[DERIVED_PART], cold.bodies[DERIVED_PART])).toBeNull()
  }, 180_000)

  it('ignores a finer solver triangulation left on a derived body\'s pick checkpoint', async () => {
    resetDerivedSourceCache({ dispose: true })
    const source = cylinderSource(5, 5)
    const docId = 'derive-reuse-fine-mesh'
    const r0 = await solveDerived(deriveHost(40), source, docId, { bypassCache: true, verifyMeshReuse: true })
    expect(status(r0, 'dv1')).toBe('ok')

    // A solver sampling mesh (for example representativePoints in
    // defeatureWedge) left a finer triangulation on the derived body's retained
    // checkpoint shape. A clean derive no longer leaves one and copy drift is
    // zero, so the triangulation leak is the reproduced mismatch mechanism.
    const checkpoint = lastBuildStateForTest()!.checkpoints.sk2
    const derivedPart = checkpoint.body_store_snapshot[DERIVED_PART] as PartSolid
    const table = persistentTableForTest()!
    const shape = table.get<OccShape>(derivedPart.shape!)
    const occ = oc as OccModule
    const scope = new DisposeScope()
    try {
      const exp = scope.track(new occ.TopExp_Explorer_2(
        shape, occ.TopAbs_ShapeEnum.TopAbs_FACE, occ.TopAbs_ShapeEnum.TopAbs_SHAPE,
      ))
      for (; exp.More(); exp.Next()) {
        const face = scope.track(occ.TopoDS.Face_1(exp.Current()))
        // Leave a finer triangulation on the face, as a solver sampling mesh
        // would, then check the render still matches a clean copy.
        scope.track(new occ.BRepMesh_IncrementalMesh_2(face, 0.01, false, 0.3, false))
        const tri = scope.track(occ.BRep_Tool.Triangulation(face, scope.track(new occ.TopLoc_Location_1()), 0))
        expect(tri.IsNull()).toBe(false)
      }
    } finally {
      scope.dispose()
    }

    const r1 = await solveDerived(deriveHost(40), source, docId, {
      pickBoundary: 4, rollbackPosition: 5, verifyMeshReuse: true,
    })
    const pick = r1.pick_bodies as Record<string, unknown>
    expect(pick[DERIVED_PART]).toBe(r1.bodies[DERIVED_PART])
    const cold = await solveDerived(deriveHost(40), source, `${docId}-cold`, { bypassCache: true })
    expect(firstMeshDifference(r1.bodies[DERIVED_PART], cold.bodies[DERIVED_PART])).toBeNull()
  }, 180_000)

  it('re-tessellates a derived body when its source changes and follows the new geometry', async () => {
    resetDerivedSourceCache({ dispose: true })
    const docId = 'derive-reuse-source-edit'
    const r0 = await solveDerived(deriveHost(40), cylinderSource(5, 5), docId, {
      bypassCache: true, verifyMeshReuse: true,
    })
    const r1 = await solveDerived(deriveHost(40), cylinderSource(8, 5), docId, { verifyMeshReuse: true })
    expect(status(r1, 'dv1')).toBe('ok')
    // The source closure key change dirtied the derive: new shape, new mesh.
    expect(r1.bodies[DERIVED_PART]).not.toBe(r0.bodies[DERIVED_PART])
    expect(r1.bodies.body_ex1).toBe(r0.bodies.body_ex1)
    const cold = await solveDerived(deriveHost(40), cylinderSource(8, 5), `${docId}-cold`, {
      bypassCache: true,
    })
    expect(firstMeshDifference(r1.bodies[DERIVED_PART], cold.bodies[DERIVED_PART])).toBeNull()
    const mesh = (r1.bodies[DERIVED_PART] as { mesh: { vertices: number[][] } }).mesh
    const maxX = Math.max(...mesh.vertices.map((v) => v[0]))
    expect(maxX).toBeCloseTo(8, 2)
  }, 180_000)

  it('keeps a derived body stable when the source cache is evicted and rebuilt', async () => {
    resetDerivedSourceCache({ dispose: true })
    const source = cylinderSource(5, 5)
    const r0 = await solveDerived(deriveHost(40), source, 'derive-cache-a', {
      bypassCache: true, verifyMeshReuse: true,
    })
    resetDerivedSourceCache({ dispose: true })
    const r1 = await solveDerived(deriveHost(40), source, 'derive-cache-b', {
      bypassCache: true, verifyMeshReuse: true,
    })
    expect(status(r1, 'dv1')).toBe('ok')
    expect(firstMeshDifference(r1.bodies[DERIVED_PART], r0.bodies[DERIVED_PART])).toBeNull()
    const r2 = await solveDerived(deriveHost(40), source, 'derive-cache-b', { verifyMeshReuse: true })
    expect(r2.bodies[DERIVED_PART]).toBe(r1.bodies[DERIVED_PART])
    expect(firstMeshDifference(r2.bodies[DERIVED_PART], r0.bodies[DERIVED_PART])).toBeNull()
  }, 180_000)
})
