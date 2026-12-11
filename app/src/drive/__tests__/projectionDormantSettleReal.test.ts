// @vitest-environment node
//
// The headless settle stop rule with a dormant projection: the write-back
// installs `cast` and `dormant` on the pass that sees the source die, the next
// pass installs nothing, and a second run of the stored document lands on the
// same hash. Without the exact no-op comparison the cast would be reinstalled
// every pass and the reply would hit the settle cap.
import { describe, it, expect } from 'vitest'
import type { PartDoc, SketchFeature } from '@/types/cad'
import { runHeadless, seedBuiltins } from '../headlessOps'
import { MUTATION_EXAMPLES } from '../mutationExamples'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}

const ready = oc && solveBytes

function emptyDoc(): PartDoc {
  return seedBuiltins({ version: 1, kind: 'part', features: [] } as PartDoc)
}

function example(name: string) {
  const found = MUTATION_EXAMPLES.find(entry => entry.name === name)
  if (!found) throw new Error(`no mutation example '${name}'`)
  return found
}

function sketchOf(doc: PartDoc, id: string): SketchFeature {
  const feature = (doc.features ?? []).find(candidate => candidate.id === id)
  if (feature?.kind !== 'sketch') throw new Error(`no sketch ${id}`)
  return feature
}

const EDGE = '?15,4,9,15,7,7;@u|e_92c5d4ed1b46bd1d@ex1@body_ex1@sk1/Xkck0RRPy6V4_iVJ@cls_yp@cls_zp:straightedge'

describe.skipIf(!ready)('a dormant projection settles', () => {
  it('keeps the cast, stops the settle and hashes the same twice', async () => {
    const setup = await runHeadless({
      doc: emptyDoc(),
      steps: [
        ...example('box').steps,
        { mutation: { type: 'add_sketch', featureId: 'sk2', label: 'Held', plane: '@builtin_plane_top' } },
        {
          mutation: {
            type: 'add_projected_entity', featureId: 'sk2', kind: 'line',
            source: EDGE, entityId: 'pe1',
          },
        },
      ],
    })
    expect(setup.ok).toBe(true)

    const dead = await runHeadless({
      doc: setup.doc!,
      steps: [{ mutation: { type: 'delete_feature', featureId: 'ex1' } }],
      featureDeltas: 'all',
    })
    const projection = (sketchOf(dead.doc!, 'sk2').constraints ?? [])
      .find(constraint => constraint.kind === 'projection')!
    expect(projection.dormant).toBe(true)
    // A single entity's cast is its `initial` block; no face `cast` map.
    expect(sketchOf(dead.doc!, 'sk2').initial?.pe1).toBeDefined()
    expect(dead.notes.some(note => note.text.includes('did not settle'))).toBe(false)

    const again = await runHeadless({ doc: dead.doc!, steps: [], featureDeltas: 'all' })
    expect(again.notes.some(note => note.text.includes('did not settle'))).toBe(false)
    expect(again.docHash).toBe(dead.docHash)
    expect(again.doc).toEqual(dead.doc)
  }, 180_000)
})
