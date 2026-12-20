// @vitest-environment node
//
// The MCP sheet-bend example through the real kernel: the plate converts, the
// straight sketch line across it bends the panel 90 degrees, the sheet stays
// tracked with two panels and one bend, and the flat stays the 60 x 20 blank.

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

describe.skipIf(!installed)('the sheet bend example script', () => {
  it('bends the 60 x 20 plate along the sketch line and reports the tracked sheet', async () => {
    const example = MUTATION_EXAMPLES.find((entry) => entry.name === 'sheet-bend')
    expect(example).toBeDefined()
    const doc = seedBuiltins({ version: 1, kind: 'part', features: [] })
    const result = await runHeadless({ doc, steps: example!.steps, journal: createDriveJournal(doc) })
    expect(result.doc).not.toBeNull()

    expect(result.features, JSON.stringify(result.features)).toEqual([])
    const measure = await measureHeadless(result.doc!)
    expect(measure).not.toBeNull()
    expect(measure!.sheets).toHaveLength(1)
    expect(measure!.sheets![0]).toMatchObject({ status: 'tracked', panels: 2, bends: 1 })
    expect(measure!.sheets![0].thickness).toBeCloseTo(1, 6)
    expect(measure!.sheets![0].flat_bbox).not.toBeNull()
    const flat = measure!.sheets![0].flat_bbox!
    expect(Math.max(flat[1][0] - flat[0][0], flat[1][1] - flat[0][1])).toBeCloseTo(60, 3)
    expect(Math.min(flat[1][0] - flat[0][0], flat[1][1] - flat[0][1])).toBeCloseTo(20, 3)

    const bendRow = result.featureDeltas?.find((entry) => entry.id === 'sb1')
    expect(bendRow, JSON.stringify(result.featureDeltas)).toBeDefined()
    expect(bendRow!.sheet).toBeDefined()
    expect(bendRow!.sheet!.bends).toBe(1)
  }, 240_000)
})
