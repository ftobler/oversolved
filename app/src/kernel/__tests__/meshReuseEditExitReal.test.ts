// @vitest-environment node
//
// Render-mesh reuse across the edit-entry / edit-exit hand-off of one session
// (the BuildState chain `useSolver` keeps: every solve starts from the previous
// one's state, never from a cold build).
//
// Regression for bugreports/20261213_1722_revolve_fails_while_succeeding.md: the
// document's last feature is a revolve merged with `add` into part 1. Editing it
// to operation `new` splits that material into a second part, and the exit solve
// must hand part 1 its re-meshed body, never the pre-edit fused one that hides
// the new part inside it.
//
// The reuse proofs are the subject here, so every exit runs with the parity
// oracle on (`verifyMeshReuse`): a reused mesh that differs from a fresh
// tessellation of the same body fails the solve.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadOcc } from '../occ/loadOcc'
import { solveLocally, setSolveLocalsForTest } from '../solveLocally'
import { setSketchSolver, resetSketchSolver } from '../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { firstMeshDifference } from '../builderMeshReuse'
import type { BuildResponse } from '../builder'
import reported from './__fixtures__/revolveSplitEditDoc.json'

const oc = await loadOcc()
const solveBytes = loadSolver()

// The edited feature: the report's last revolve, merged with `add` into part 1.
const EDITED = 'KHkeUPuFJXmUr2p0MdjBdSs8'
const NEW_PART = 'body_' + EDITED
// `useSolver` sends the document without the four builtin rows; the pick
// boundary then indexes that list, which is why the harness strips them too.
const BUILTIN_IDS = new Set(['Origin', 'Top', 'Front', 'Right'])

type Feature = Record<string, unknown>

const docFeatures = (): Feature[] =>
  (reported.features as Feature[]).filter((f) => !BUILTIN_IDS.has(String(f.id)))

/** The document with the edited feature's revolve field(s) replaced. A null
 *  operation removes the key, which is the authored `add`. */
function withRevolve(fields: Record<string, unknown> | null): Feature[] {
  return docFeatures().map((f) => {
    if (f.id !== EDITED) return f
    const revolve = { ...(f.revolve as Record<string, unknown>) }
    if (fields === null) {
      delete revolve.operation
    } else {
      Object.assign(revolve, fields)
    }
    return { ...f, revolve }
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
    // 1. The document as saved: the revolve merges its material into part 1.
    const loaded = await solve(add, { bypassCache: true })
    expect(status(loaded, EDITED)).toBe('ok')
    expect(Object.keys(loaded.bodies)).toEqual(['body_ex1'])

    // 2. Enter the edited feature's editor.
    await enterEdit(add)

    // 3. The operation change solves while the editor is open.
    const split = withRevolve({ operation: 'new' })
    expect(status(await editInPlace(split), EDITED)).toBe('ok')

    // 4. Accept: the editor's one exit solve.
    const exit = await exitEdit(split)
    expect(Object.keys(exit.bodies).sort()).toEqual([NEW_PART, 'body_ex1'])

    // The quarter cylinder must no longer be inside part 1: the fused pre-edit
    // mesh reached z 5.658, the split part stops at the box top.
    expect(bboxOf(exit, 'body_ex1')[5]).toBeCloseTo(3.06, 2)

    // 5. The mesh must equal a fresh tessellation of the same body.
    const cold = await solve(split, { bypassCache: true })
    expect(firstMeshDifference(exit.bodies.body_ex1, cold.bodies.body_ex1)).toBeNull()
    expect(firstMeshDifference(exit.bodies[NEW_PART], cold.bodies[NEW_PART])).toBeNull()
  }, 120_000)

  it('an add -> cut -> add round trip exits fresh after each exit', async () => {
    const add = docFeatures()
    await solve(add, { bypassCache: true })

    const cut = withRevolve({ operation: 'cut' })
    await enterEdit(add)
    await editInPlace(cut)
    const cutExit = await exitEdit(cut)
    const cutCold = await solve(cut, { bypassCache: true })
    expect(firstMeshDifference(cutExit.bodies.body_ex1, cutCold.bodies.body_ex1)).toBeNull()

    // Back to the authored add: the material must be back inside part 1.
    await enterEdit(cut)
    await editInPlace(add)
    const addExit = await exitEdit(add)
    const addCold = await solve(add, { bypassCache: true })
    expect(Object.keys(addExit.bodies)).toEqual(['body_ex1'])
    expect(firstMeshDifference(addExit.bodies.body_ex1, addCold.bodies.body_ex1)).toBeNull()
    expect(bboxOf(addExit, 'body_ex1')[5]).toBeCloseTo(5.658, 2)
  }, 180_000)

  it('a parameter edit exits fresh and the next clean solve still reuses it', async () => {
    const add = docFeatures()
    const loaded = await solve(add, { bypassCache: true })

    const turned = withRevolve({ angle: 60 })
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
    expect(bboxOf(rolled, 'body_ex1')[5]).toBeCloseTo(3.06, 2)
  }, 180_000)
})
