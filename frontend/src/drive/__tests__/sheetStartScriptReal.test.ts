// @vitest-environment node
//
// The MCP example script through the real kernel: the plate converts, the cut
// is accepted, and the add is refused with the policy sentence. The measure
// reply lists the tracked body under `sheets`, and the run row carries the
// sheet delta.

import { describe, it, expect } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { runHeadless, measureHeadless, seedBuiltins } from '../headlessOps'
import { createDriveJournal } from '../journal'
import { MUTATION_EXAMPLES } from '../mutationExamples'

const installed = occInstalled()
if (installed) {
  setOccLoader(loadOcc)
  setSketchSolver(loadSolver())
  setSketchTopology(loadTopology())
}

describe.skipIf(!installed)('the sheet metal example script', () => {
  it('converts, cuts, refuses the add, and reports the sheet', async () => {
    const example = MUTATION_EXAMPLES.find((entry) => entry.name === 'sheet-metal-start')
    expect(example).toBeDefined()
    const doc = seedBuiltins({ version: 1, kind: 'part', features: [] })
    const result = await runHeadless({ doc, steps: example!.steps, journal: createDriveJournal(doc) })
    expect(result.doc).not.toBeNull()

    // The add's *mutation* landed (the doc holds ex3); its solve is the refusal.
    const problem = result.features.find((entry) => entry.id === 'ex3')
    expect(problem, JSON.stringify(result.features)).toBeDefined()
    expect(problem!.message).toContain('is not a sheet operation; end the sheet first')
    // A refusal message names user-facing elements, never a construction UUID.
    expect(problem!.message).not.toMatch(/u_[0-9a-f]/)
    expect(problem!.message).not.toContain('@u|')

    const measure = await measureHeadless(result.doc!)
    expect(measure).not.toBeNull()
    expect(measure!.sheets).toBeDefined()
    expect(measure!.sheets).toHaveLength(1)
    expect(measure!.sheets![0]).toMatchObject({
      body: 'body_ex1',
      status: 'tracked',
      panels: 1,
      bends: 0,
    })
    expect(measure!.sheets![0].thickness).toBeCloseTo(10, 6)
    expect(measure!.sheets![0].area).toBeGreaterThan(0)
    expect(measure!.sheets![0].flat_bbox).toHaveLength(2)

    // The Convert row carries the recognized sheet, so an agent reads the
    // model from `run` without a second measure call.
    const startRow = result.featureDeltas?.find((entry) => entry.id === 'sm1')
    expect(startRow, JSON.stringify(result.featureDeltas)).toBeDefined()
    expect(startRow!.sheet).toBeDefined()
    expect(startRow!.sheet!.bends).toBe(0)
    expect(startRow!.sheet!.area).toBeGreaterThan(0)
  }, 240_000)
})
