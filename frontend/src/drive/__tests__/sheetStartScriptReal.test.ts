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
import { runHeadless, measureHeadless, selectHeadless, seedBuiltins } from '../headlessOps'
import { createDriveJournal } from '../journal'
import { MUTATION_EXAMPLES } from '../mutationExamples'
import type { ScriptStep } from '../scriptRunner'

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
    // A checked edit the transaction recognized carries the same delta.
    const cutRow = result.featureDeltas?.find((entry) => entry.id === 'ex2')
    expect(cutRow, JSON.stringify(result.featureDeltas)).toBeDefined()
    expect(cutRow!.sheet).toBeDefined()
    expect(cutRow!.sheet!.area).toBeGreaterThan(0)

    // `measure flat` on a tracked body answers the tracked model (its own K)
    // rather than a fresh recognition with the caller's default.
    const skin = await selectHeadless(
      result.doc!, { kind: 'face', where: { sheet: { role: 'a_skin' } } }, { docId: 'sheet-script-flat' },
    )
    expect(skin?.queries.length).toBeGreaterThan(0)
    const tracked = await measureHeadless(result.doc!, {
      docId: 'sheet-script-flat', flat: { face: skin!.queries[0] },
    })
    expect(tracked?.flat?.ok, JSON.stringify(tracked?.flat)).toBe(true)
    if (tracked?.flat?.ok) expect(tracked.flat.k).toBeCloseTo(0.44, 9)
  }, 240_000)

  it('reports a sheet refusal with selector-ready hint queries', async () => {
    const box = MUTATION_EXAMPLES.find((entry) => entry.name === 'box')
    const sheet = MUTATION_EXAMPLES.find((entry) => entry.name === 'sheet-metal-start')
    expect(box).toBeDefined()
    expect(sheet).toBeDefined()
    const start = sheet!.steps.find(
      (step) => 'mutation' in step && step.mutation.type === 'add_sheet_metal_start',
    )
    if (start === undefined || !('mutation' in start) || start.mutation.type !== 'add_sheet_metal_start') {
      throw new Error('the sheet example has no start step')
    }
    const steps: ScriptStep[] = [
      ...box!.steps,
      { mutation: { ...start.mutation, thickness: 1.5 } },
    ]
    const doc = seedBuiltins({ version: 1, kind: 'part', features: [] })
    const result = await runHeadless({ doc, steps, journal: createDriveJournal(doc) })
    const problem = result.features.find((entry) => entry.id === 'sm1')
    expect(problem, JSON.stringify(result.features)).toBeDefined()
    expect(problem!.status).toBe('exception')
    expect(problem!.hint).toBeDefined()
    expect(problem!.hint!.faces.length).toBeGreaterThan(0)
    expect(problem!.hint!.queries).toEqual([...problem!.hint!.faces, ...problem!.hint!.edges])
    for (const query of problem!.hint!.queries) {
      expect(query.startsWith('?'), query).toBe(true)
      expect(query).toContain('@u|')
    }
    // The query is selector-ready: it resolves to the same panel when used as
    // the fixed face of an on-request flatten.
    const tracked = await measureHeadless(result.doc!, {
      docId: 'sheet-refusal-hint', flat: { face: problem!.hint!.faces[0] },
    })
    expect(tracked?.flat?.ok, JSON.stringify(tracked?.flat)).toBe(true)
  }, 240_000)
})
