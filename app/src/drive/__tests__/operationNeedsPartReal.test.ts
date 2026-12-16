// @vitest-environment node
//
// Add and cut both need an existing part; only `operation: new` starts one.
// An additive extrude beside material it cannot join used to mint a separate
// body with an `add joined nothing` warning, and a cut against an empty store
// used to succeed as a silent no-op. Both now fail their feature and name
// `operation: new` as the fix. This pins that the run reply carries each
// failure, that the same document with `new` builds clean, and that the rule
// is not extrude-only (a revolve cut is refused the same way). Also pins the
// inert inline `up_to`: without `termination: up_to` it must not change the
// blind extrude.

import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { runHeadless, measureHeadless, emptyDriveDoc } from '../headlessOps'
import type { ScriptStep } from '../scriptRunner'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { nonSketchProblems } from './buildProblems'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc && solveBytes

const m = (mutation: Record<string, unknown>): ScriptStep => ({ mutation } as ScriptStep)

// A 2 x 2 post at the origin, then a second profile at x 5..7 sharing no volume.
function twoPosts(): ScriptStep[] {
  return [
    m({ type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_front' }),
    m({ type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [2, 2] }),
    m({ type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 3, operation: 'new' }),
    m({ type: 'add_sketch', featureId: 'sk2', plane: '@builtin_plane_front' }),
    m({ type: 'add_rect', featureId: 'sk2', p0: [5, 0], p1: [7, 2] }),
    m({ type: 'add_extrude', featureId: 'ex2', sketchQuery: '$sk2', distance: 3 }),
  ]
}

// One fully constrained 2 x 2 sketch on Front and a single extrude with the
// given operation.
function singleExtrude(operation: string): ScriptStep[] {
  return [
    m({ type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_front' }),
    m({
      type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [2, 2],
      p0Ref: '@builtin_origin', dimensions: true,
    }),
    m({ type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 3, operation }),
  ]
}

describe.skipIf(!ready)('an additive extrude that reaches no body (real OCC + Rust solver)', () => {
  it('reports the failed feature in the run reply and mints no body', async () => {
    const result = await runHeadless({ doc: emptyDriveDoc(), steps: twoPosts() })
    // `ok` is the call's verdict, not the solve's: a failed feature is listed
    // in `features` and the reply stays a successful run.
    expect(result.ok).toBe(true)
    const problem = result.features.find(feature => feature.id === 'ex2')
    expect(problem).toMatchObject({ id: 'ex2', kind: 'extrude', status: 'exception' })
    expect(problem!.message).toContain('add does not merge with any existing part')
    expect(problem!.message).toContain('use operation: new')
    expect(result.features.find(feature => feature.id === 'ex1')).toBeUndefined()
    expect(result.bodies).toEqual(['body_ex1'])
  }, 120_000)

  it('treats up_to without termination as a blind extrude', async () => {
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      steps: [
        m({ type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_front' }),
        m({ type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [2, 2] }),
        // The Front plane passes through this profile: reading `up_to` without
        // `termination: up_to` would fail, so 2 x 2 x 3 proves it stayed blind.
        m({
          type: 'add_extrude', featureId: 'ex1', sketchQuery: '$sk1', distance: 3, operation: 'new',
          up_to: '@builtin_plane_front',
        }),
      ],
    })
    expect(result.ok).toBe(true)
    expect(nonSketchProblems(result.features)).toEqual([])
    const measured = await measureHeadless(result.doc as PartDoc)
    expect(measured!.measures.volume).toBeCloseTo(12, 6)
  }, 120_000)
})

describe.skipIf(!ready)('a cut against an empty document (real OCC + Rust solver)', () => {
  it('fails the first extrude cut and mints no body', async () => {
    const result = await runHeadless({ doc: emptyDriveDoc(), steps: singleExtrude('cut') })
    expect(result.ok).toBe(true)
    const problem = result.features.find(feature => feature.id === 'ex1')
    expect(problem).toMatchObject({ id: 'ex1', kind: 'extrude', status: 'exception' })
    expect(problem!.message).toContain('cut has no existing part to cut into')
    expect(problem!.message).toContain('use operation: new')
    expect(result.bodies).toEqual([])
  }, 120_000)

  it('builds clean when the same first extrude is switched to new', async () => {
    const result = await runHeadless({ doc: emptyDriveDoc(), steps: singleExtrude('new') })
    expect(result.ok).toBe(true)
    expect(nonSketchProblems(result.features)).toEqual([])
    expect(result.bodies).toEqual(['body_ex1'])
    const measured = await measureHeadless(result.doc as PartDoc)
    expect(measured!.measures.volume).toBeCloseTo(12, 6)
  }, 120_000)

  it('fails a first revolve cut the same way', async () => {
    // A rectangle beside the Top plane revolves into a valid tool; with no part
    // at all the cut still cannot mean anything, so the rule is not extrude-only.
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      steps: [
        m({ type: 'add_sketch', featureId: 'sk1', plane: '@builtin_plane_front' }),
        m({
          type: 'add_rect', featureId: 'sk1', p0: [10, 0], p1: [20, 30],
          p0Ref: '@builtin_origin', dimensions: true,
        }),
        m({
          type: 'add_revolve', featureId: 'rev1', sketchQuery: '$sk1', angle: 360,
          axis: 'Top', operation: 'cut',
        }),
      ],
    })
    expect(result.ok).toBe(true)
    const problem = result.features.find(feature => feature.id === 'rev1')
    expect(problem).toMatchObject({ id: 'rev1', kind: 'revolve', status: 'exception' })
    expect(problem!.message).toContain('revolve: cut has no existing part to cut into')
    expect(problem!.message).toContain('use operation: new')
    expect(result.bodies).toEqual([])
  }, 120_000)
})
