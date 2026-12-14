// @vitest-environment node
//
// A sketch without a plane is unplaced end to end through the drive and the
// real kernel: add_sketch stays legal and the reply names the row unplaced, an
// extrude consuming it fails instead of building on Front, a B-rep operand on
// it is refused, and clearing/restoring its plane through the session drops
// the frame and brings it back without touching the authored entities.
import { describe, it, expect } from 'vitest'
import type { PartDoc, SketchFeature } from '@/types/cad'
import { runHeadless, selectHeadless, emptyDriveDoc } from '../headlessOps'
import type { ScriptStep } from '../scriptRunner'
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

const step = (mutation: Record<string, unknown>): ScriptStep => ({ mutation } as ScriptStep)

function sketchOf(doc: PartDoc | null, id: string): SketchFeature | undefined {
  const feature = doc?.features?.find(candidate => candidate.id === id)
  return feature?.kind === 'sketch' ? feature : undefined
}

describe.skipIf(!ready)('unplaced sketches (real OCC + Rust solver)', () => {
  it('add_sketch without a plane stays legal and the reply names it unplaced', async () => {
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      docId: 'unplaced-add',
      steps: [step({ type: 'add_sketch', featureId: 'sk1', label: 'Sketch' })],
    })
    expect(result.ok).toBe(true)
    expect(result.outcome.steps[0].ok).toBe(true)
    const feature = sketchOf(result.doc, 'sk1')
    expect(feature).toBeDefined()
    expect(feature?.plane).toBeUndefined()
    expect(result.part.solveOutcomes().sk1?.status).toBe('needs_plane')
    const problem = result.features.find(row => row.id === 'sk1')
    expect(problem).toMatchObject({ id: 'sk1', kind: 'sketch', status: 'needs_plane' })
    expect(problem?.message).toBe('Unplaced: the sketch has no plane; pick a plane to place it.')
    expect(result.part.featureFrames()?.sk1).toBeUndefined()
  }, 120_000)

  it('an extrude of the unplaced sketch fails by name instead of building on Front', async () => {
    const result = await runHeadless({
      doc: emptyDriveDoc(),
      docId: 'unplaced-extrude',
      steps: [
        step({ type: 'add_sketch', featureId: 'sk1', label: 'Unplaced' }),
        step({ type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [10, 10] }),
        step({
          type: 'add_extrude', featureId: 'ex1', label: 'Extrude',
          sketchQuery: '$sk1', distance: 10, operation: 'new',
        }),
      ],
    })
    expect(result.outcome.ok).toBe(true)
    expect(result.part.solveOutcomes().sk1?.status).toBe('needs_plane')
    const extrude = result.features.find(row => row.id === 'ex1')
    expect(extrude).toBeDefined()
    expect(extrude?.message).toMatch(/sketch was not found|no closed profile|has no plane/)
    expect(result.bodies).toEqual([])
    expect(result.part.featureFrames()?.sk1).toBeUndefined()
  }, 120_000)

  it('clearing a solved extruded sketch plane fails the extrude and builds no body', async () => {
    const built = await runHeadless({
      doc: emptyDriveDoc(),
      docId: 'clear-extrude-built',
      steps: [
        step({ type: 'add_sketch', featureId: 'sk1', label: 'Box', plane: '@builtin_plane_top' }),
        step({
          type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [10, 10],
          p0Ref: '@builtin_origin', dimensions: true,
        }),
        step({
          type: 'add_extrude', featureId: 'ex1', label: 'Box',
          sketchQuery: '$sk1', distance: 5, operation: 'new',
        }),
      ],
    })
    expect(built.ok).toBe(true)
    expect(built.bodies).toHaveLength(1)

    const cleared = await runHeadless({
      doc: built.doc!,
      docId: 'clear-extrude',
      steps: [step({ type: 'set_feature_plane', featureId: 'sk1', plane: '' })],
    })
    expect(cleared.ok).toBe(true)
    expect(cleared.outcome.steps[0].ok).toBe(true)
    expect(cleared.part.solveOutcomes().sk1?.status).toBe('needs_plane')
    const sketchRow = cleared.features.find(row => row.id === 'sk1')
    expect(sketchRow).toMatchObject({ status: 'needs_plane' })
    const extrude = cleared.features.find(row => row.id === 'ex1')
    expect(extrude).toBeDefined()
    expect(extrude?.status).not.toBe('ok')
    expect(extrude?.message).toMatch(/sketch was not found|no closed profile|has no plane/)
    expect(cleared.bodies).toEqual([])
    expect(cleared.part.featureFrames()?.sk1).toBeUndefined()
  }, 180_000)

  it('refuses a B-rep constraint operand on an unplaced sketch by name', async () => {
    const built = await runHeadless({
      doc: emptyDriveDoc(),
      docId: 'unplaced-brep-box',
      steps: [
        step({ type: 'add_sketch', featureId: 'sk1', label: 'Box', plane: '@builtin_plane_top' }),
        step({
          type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [10, 10],
          p0Ref: '@builtin_origin', dimensions: true,
        }),
        step({
          type: 'add_extrude', featureId: 'ex1', label: 'Box',
          sketchQuery: '$sk1', distance: 5, operation: 'new',
        }),
      ],
    })
    expect(built.ok).toBe(true)
    const vertices = (await selectHeadless(built.doc!, { kind: 'vertex' }))!
    expect(vertices.queries.length).toBeGreaterThan(0)
    const refused = await runHeadless({
      doc: built.doc!,
      docId: 'unplaced-brep',
      steps: [
        step({ type: 'add_sketch', featureId: 'sk2', label: 'Unplaced' }),
        step({
          type: 'add_constraint', featureId: 'sk2', kind: 'coincident',
          targets: [vertices.queries[0], '@builtin_origin'],
        }),
      ],
    })
    const outcome = refused.outcome.steps[1]
    expect(outcome.ok).toBe(false)
    expect(outcome.error?.code).toBe('refused')
    expect(outcome.error?.message).toContain("sketch 'sk2' has no solved frame")
  }, 180_000)

  it('clearing the plane through script steps drops the frame and restoring Top solves the same entities', async () => {
    const built = await runHeadless({
      doc: emptyDriveDoc(),
      docId: 'unplaced-flow-built',
      steps: [
        step({ type: 'add_sketch', featureId: 'sk1', label: 'Sketch', plane: '@builtin_plane_top' }),
        step({
          type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [10, 10],
          entityIds: ['b', 'r', 't', 'l'], p0Ref: '@builtin_origin', dimensions: true,
        }),
      ],
    })
    expect(built.ok).toBe(true)
    expect(built.part.solveOutcomes().sk1?.status).toBe('fully_constrained')
    expect(built.part.featureFrames()?.sk1).toMatchObject({ normal: [0, 1, 0] })
    const authored = (() => {
      const feature = sketchOf(built.doc, 'sk1')
      return {
        entities: structuredClone(feature?.entities),
        constraints: structuredClone(feature?.constraints),
      }
    })()

    const cleared = await runHeadless({
      doc: built.doc!,
      docId: 'unplaced-flow-cleared',
      steps: [step({ type: 'set_feature_plane', featureId: 'sk1', plane: '' })],
    })
    expect(cleared.ok).toBe(true)
    expect(cleared.outcome.steps[0].ok).toBe(true)
    expect(cleared.part.solveOutcomes().sk1?.status).toBe('needs_plane')
    expect(cleared.features.find(row => row.id === 'sk1')).toMatchObject({ status: 'needs_plane' })
    expect(cleared.part.featureFrames()?.sk1).toBeUndefined()
    const unplaced = sketchOf(cleared.doc, 'sk1')
    expect(unplaced?.plane).toBe('')
    expect(unplaced?.edit_frame).toBeUndefined()
    expect(unplaced?.entities).toEqual(authored.entities)
    expect(unplaced?.constraints).toEqual(authored.constraints)

    const restored = await runHeadless({
      doc: cleared.doc!,
      docId: 'unplaced-flow-restored',
      steps: [step({ type: 'set_feature_plane', featureId: 'sk1', plane: '@builtin_plane_top' })],
    })
    expect(restored.ok).toBe(true)
    expect(restored.outcome.steps[0].ok).toBe(true)
    expect(restored.part.solveOutcomes().sk1?.status).toBe('fully_constrained')
    expect(restored.part.featureFrames()?.sk1).toMatchObject({ normal: [0, 1, 0] })
    const placed = sketchOf(restored.doc, 'sk1')
    expect(placed?.entities).toEqual(authored.entities)
    expect(placed?.constraints).toEqual(authored.constraints)

    // A whitespace-only plane is the same clear and stores the normalised "".
    const blanked = await runHeadless({
      doc: restored.doc!,
      docId: 'unplaced-flow-blanked',
      steps: [step({ type: 'set_feature_plane', featureId: 'sk1', plane: '   ' })],
    })
    expect(blanked.ok).toBe(true)
    expect(blanked.outcome.steps[0].ok).toBe(true)
    expect(blanked.part.solveOutcomes().sk1?.status).toBe('needs_plane')
    expect(sketchOf(blanked.doc, 'sk1')?.plane).toBe('')
  }, 180_000)
})
