// @vitest-environment node
//
// The report document replayed through the drive's sketch-edit session steps:
// full solve at 18, open sketch 1's edit (rolled-back solve), set the length to
// 19 (rolled-back edit solve), close the edit (full exit solve). Before the
// near-grid snap the exit solve showed the report's errors on sketch 5 and the
// features it feeds; after it the run is clean and its validation matches a
// fresh build.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PartDoc } from '@/types/cad'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { setSolveLocalsForTest } from '@/kernel/solveLocally'
import { partSpecFromText } from '@/utils/partExport'
import { yieldToEventLoop } from '@/testing/yieldToEventLoop'
import { runHeadless } from '../headlessOps'

const oc = await loadOcc()
const solveBytes = loadSolver()
const topologyBytes = loadTopology()
const ready = oc !== null && solveBytes !== null

const SKETCH_ID = '10EG8FjjLI8pRDRhKB2YVkeM'
const CONSTRAINT_ID = 'c_length_LSzm3jMM'
const DOC_ID = 'kiste-sketch-edit-exit-drive'

const RECIPE = join(process.cwd(), 'regressions', 'kiste-sketch-edit-exit', 'recipe.yaml')

describe.skipIf(!ready)('sketch edit exit through drive edit-session steps (real OCC + Rust solver)', () => {
  beforeAll(() => {
    setSolveLocalsForTest(async () => oc)
    setSketchSolver(solveBytes ?? null)
    setSketchTopology(topologyBytes)
  })

  afterAll(() => {
    setSolveLocalsForTest(null)
    setSketchSolver(null)
    setSketchTopology(null)
  })

  it('replays full 18, edit 19 rolled back, and exits clean', async () => {
    const loaded = partSpecFromText(readFileSync(RECIPE, 'utf8')) as unknown as PartDoc
    // Full solve at 18, then the editor sequence: open sketch 1, change its
    // length to 19 while the solve is rolled back at it, then close and exit.
    const at18 = await runHeadless({
      doc: loaded,
      docId: DOC_ID,
      steps: [],
      featureDeltas: 'all',
      frames: 'all',
    })
    expect(at18.ok).toBe(true)
    expect(at18.features).toEqual([])
    expect(at18.doc).not.toBeNull()
    await yieldToEventLoop()

    const exit = await runHeadless({
      doc: at18.doc!,
      docId: DOC_ID,
      validate: true,
      featureDeltas: 'all',
      frames: 'all',
      steps: [
        { edit: 'open', featureId: SKETCH_ID },
        {
          mutation: {
            type: 'set_constraint_value',
            featureId: SKETCH_ID,
            constraintId: CONSTRAINT_ID,
            value: 19,
          },
        },
        { edit: 'close' },
      ],
    })
    expect(exit.ok).toBe(true)
    expect(exit.outcome.steps.map(step => [step.kind, step.id, step.ok])).toEqual([
      ['edit', 'open_edit', true],
      ['mutation', 'set_constraint_value', true],
      ['edit', 'close_edit', true],
    ])
    // At 19 mm the pattern copy's wall lands exactly on the body's outer wall
    // (21 - 9.5 = 11.5), the two merge under one name, and the wall piece beside
    // them is named anew. The last chamfer picked an edge of that piece, so it goes
    // red: a cut piece answers for its pick only while its surroundings hold.
    expect(exit.features).toMatchObject([
      { id: 'DnQT5h29HpBIJAwl3iEN8GSg', status: 'exception', message: 'chamfer: no edges resolved' },
    ])
    expect(exit.validation).toMatchObject({ passed: true, diffs: {} })
  }, 240_000)
})
