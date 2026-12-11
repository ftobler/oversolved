// @vitest-environment node
//
// The MCP edge-flange example through the real kernel: the plate converts, two
// adjacent flanges land in one fuse, a hole in one flange keeps the sheet
// tracked and reaches `measure flat` as a hole loop, and the role maps still
// name an outline edge after re-recognition so a later flange can be selected
// and built.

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

describe.skipIf(!installed)('the sheet edge-flange example script', () => {
  it('builds two adjacent flanges and reports the tracked sheet', async () => {
    const example = MUTATION_EXAMPLES.find((entry) => entry.name === 'sheet-edge-flange')
    expect(example).toBeDefined()
    const doc = seedBuiltins({ version: 1, kind: 'part', features: [] })
    const result = await runHeadless({ doc, steps: example!.steps, journal: createDriveJournal(doc) })
    expect(result.doc).not.toBeNull()

    expect(result.features, JSON.stringify(result.features)).toEqual([])

    const measure = await measureHeadless(result.doc!)
    expect(measure).not.toBeNull()
    expect(measure!.sheets).toHaveLength(1)
    expect(measure!.sheets![0]).toMatchObject({ status: 'tracked', panels: 3, bends: 2 })
    expect(measure!.sheets![0].thickness).toBeCloseTo(2, 6)

    const flangeRow = result.featureDeltas?.find((entry) => entry.id === 'fl1')
    expect(flangeRow, JSON.stringify(result.featureDeltas)).toBeDefined()
    expect(flangeRow!.sheet).toBeDefined()
    expect(flangeRow!.sheet!.bends).toBe(2)

    // The hole in the +x flange keeps the sheet tracked and reaches the flat
    // pattern as one hole loop.
    const holeRow = result.featureDeltas?.find((entry) => entry.id === 'ho1')
    expect(holeRow, JSON.stringify(result.featureDeltas)).toBeDefined()
    expect(holeRow!.sheet).toBeDefined()
    expect(result.part.solveOutcomes().skh.status).toBe('fully_constrained')
    const skin = await selectHeadless(
      result.doc!, { kind: 'face', where: { sheet: { role: 'a_skin' } } },
      { docId: 'sheet-edge-flange-flat' },
    )
    expect(skin?.queries.length ?? 0).toBeGreaterThan(0)
    const flat = await measureHeadless(result.doc!, {
      docId: 'sheet-edge-flange-flat', flat: { face: skin!.queries[0], outline: true },
    })
    expect(flat?.flat?.ok, JSON.stringify(flat?.flat)).toBe(true)
    if (flat?.flat?.ok) {
      expect(flat.flat.panels).toHaveLength(3)
      expect(flat.flat.bend_table).toHaveLength(2)
      expect(flat.flat.holes).toHaveLength(1)
      expect(flat.flat.holes![0].length).toBeGreaterThan(0)
    }
  }, 240_000)

  it('builds a U on the new flange own outline edge after re-recognition', async () => {
    const example = MUTATION_EXAMPLES.find((entry) => entry.name === 'sheet-edge-flange')
    expect(example).toBeDefined()
    const doc = seedBuiltins({ version: 1, kind: 'part', features: [] })
    // One flange first, so the second pick is that new flange's own outline
    // edge after a re-recognition. This is the role-map round trip the U needs.
    const firstSteps: ScriptStep[] = [
      ...example!.steps.slice(0, 4),
      {
        mutation: {
          type: 'add_sheet_edge_flange', featureId: 'fl1', label: 'Edge flange',
          edges: [{
            selector: {
              kind: 'edge',
              where: {
                and: [
                  { sheet: { role: 'outline_a', panel: 'fixed' } },
                  { extreme: { axis: 'x', side: 'max' } },
                ],
              },
            },
          }],
          length: 30, length_ref: 'outer', angle: 90, direction: 'up',
        },
      },
    ]
    const first = await runHeadless({ doc, steps: firstSteps, journal: createDriveJournal(doc) })
    expect(first.doc).not.toBeNull()
    expect(first.features, JSON.stringify(first.features)).toEqual([])

    // The role map follows the re-recognized body: this query is minted from
    // the body after the first bend and names the new flange's free-end outline
    // edge. A second flange there folds back into a U.
    const picked = await selectHeadless(first.doc!, {
      kind: 'edge',
      where: {
        and: [
          { sheet: { role: 'outline_a' } },
          { extreme: { axis: 'z', side: 'min' } },
        ],
      },
    }, { docId: 'sheet-edge-flange-pick' })
    expect(picked, 'the role map must still name an outline edge').not.toBeNull()
    expect(picked!.queries.length).toBeGreaterThan(0)

    const second = await runHeadless({
      doc: first.doc!,
      steps: [{
        mutation: {
          type: 'add_sheet_edge_flange', featureId: 'fl2', label: 'Edge flange',
          edges: [picked!.queries[0]], length: 20, length_ref: 'outer', angle: 90, direction: 'down',
        },
      }],
      journal: createDriveJournal(first.doc!),
    })
    expect(second.features, JSON.stringify(second.features)).toEqual([])
    const measure = await measureHeadless(second.doc!)
    expect(measure!.sheets).toHaveLength(1)
    expect(measure!.sheets![0]).toMatchObject({ status: 'tracked', panels: 3, bends: 2 })
  }, 240_000)
})
