// @vitest-environment node
//
// Regression for bugreports/20261213_1708_revolve3.md: "i can't pick the
// selected face for revolve3". The +X side of the box after two revolves is a
// flat PART face whose ancestry names one line of sk1, so the editor chip read
// it as a picked line and refused it with "a line has no area of its own". The
// headless drive accepted it all along; this pins the build the user meant,
// starting from the report's document verbatim and adding the face to the
// empty revolve 3 profile.
//
// Skips when OCC.js or the Rust solver is absent (mirrors the other real drive
// tests).

import { describe, it, expect } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { runHeadless, measureHeadless } from '../headlessOps'
import type { ScriptStep } from '../scriptRunner'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { healedPartDoc } from '@/testing/healedPartDoc'
import revolve3 from '@/kernel/features/__fixtures__/revolve3.json'
import { nonSketchProblems } from './buildProblems'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc && solveBytes

const REVOLVE3 = '2QxQbPbUYTkone5bArYWsmOS'

// The report's picked face, verbatim.
const REPORT_FACE =
  '?15,19,9,15,7;@u|u_2e17e10813201fe8@KHkeUPuFJXmUr2p0MdjBdSs8@body_ex1' +
  '@sk1/CBwI0hYnpud6k1Be@cls_xp:flatface'

const m = (mutation: Record<string, unknown>): ScriptStep => ({ mutation } as ScriptStep)

describe.skipIf(!ready)('the report face as a revolve profile (real OCC + Rust solver)', () => {
  it('adds it to revolve 3 and builds the box volume', async () => {
    const doc = healedPartDoc(revolve3) as PartDoc
    const result = await runHeadless({
      doc,
      steps: [m({ type: 'add_revolve_profile', featureId: REVOLVE3, sketchQuery: REPORT_FACE })],
    })
    expect(result.ok).toBe(true)
    expect(nonSketchProblems(result.features)).toEqual([])
    const measured = await measureHeadless(result.doc as PartDoc)
    expect(measured!.measures.volume).toBeCloseTo(60.817, 2)
  }, 120_000)
})
