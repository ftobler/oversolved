// @vitest-environment node
//
// Named dimensions through the drive: add_constraint carries a name,
// set_constraint_name renames it and rewrites referring expressions, and the
// mutation catalog lists both rows.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHeadlessPart } from '../headlessPart'
import { mutationInfoOf, validateMutation } from '../mutationCatalog'
import { setIdSource } from '@/utils/yamlMutations'
import type { PartDoc, SketchFeature } from '@/types/cad'

function doc(): PartDoc {
  return {
    version: 1, kind: 'part',
    features: [
      {
        id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
        entities: [{ id: 'l1', kind: 'line' }],
        initial: { l1: [0, 0, 7, 0] },
        constraints: [],
      },
      {
        id: 'ex1', kind: 'extrude',
        extrude: { sketch: ['$sk1'], distance: 'slot_len / 2', direction: 'normal' },
      },
      {
        id: 'sk2', kind: 'sketch', plane: '@builtin_plane_front',
        entities: [{ id: 'l2', kind: 'line' }],
        initial: { l2: [0, 0, 5, 0] },
        constraints: [],
      },
    ],
  } as PartDoc
}

const sketchOf = (part: ReturnType<typeof createHeadlessPart>): SketchFeature =>
  part.getDoc()?.features?.find(feature => feature.id === 'sk1') as SketchFeature

const distanceOf = (part: ReturnType<typeof createHeadlessPart>): unknown =>
  (part.getDoc()?.features?.find(feature => feature.id === 'ex1') as
    { extrude?: { distance?: unknown } } | undefined)?.extrude?.distance

beforeEach(() => setIdSource(null))
afterEach(() => setIdSource(null))

describe('named dimensions through the drive', () => {
  it('adds a named constraint and renames it with the expression rewrite', async () => {
    const part = createHeadlessPart({ doc: doc() })
    const added = await part.run([
      {
        mutation: {
          type: 'add_constraint', featureId: 'sk1', kind: 'length',
          targets: ['entity:sk1:l1'], value: 7, name: 'slot_len',
        },
      },
    ])
    expect(added.ok).toBe(true)
    expect(sketchOf(part).constraints?.[0].name).toBe('slot_len')

    const renamed = await part.run([
      { mutation: { type: 'set_constraint_name', featureId: 'sk1', constraintId: sketchOf(part).constraints![0].id, name: 'slot' } },
    ])
    expect(renamed.ok).toBe(true)
    expect(sketchOf(part).constraints?.[0].name).toBe('slot')
    expect(distanceOf(part)).toBe('slot / 2')
  })

  it('refuses clearing a referenced name with the referencing feature named', async () => {
    const part = createHeadlessPart({ doc: doc() })
    await part.run([
      {
        mutation: {
          type: 'add_constraint', featureId: 'sk1', kind: 'length',
          targets: ['entity:sk1:l1'], value: 7, name: 'slot_len',
        },
      },
    ])
    const outcome = await part.run([
      { mutation: { type: 'set_constraint_name', featureId: 'sk1', constraintId: sketchOf(part).constraints![0].id, name: null } },
    ])
    expect(outcome.ok).toBe(false)
    const last = outcome.steps.at(-1)
    expect(last?.ok).toBe(false)
    expect(last?.error?.message).toContain('used by extrude 1')
    expect(sketchOf(part).constraints?.[0].name).toBe('slot_len')
  })

  it('accepts a constraint expression reading an earlier driven dimension from the solve', () => {
    const base = doc()
    const sk1 = base.features?.find(feature => feature.id === 'sk1') as SketchFeature
    sk1.constraints = [{ id: 'c_ref', kind: 'length', value: 1, driven: true, name: 'slot_len' }]
    const checked = validateMutation(
      {
        type: 'add_constraint', featureId: 'sk2', kind: 'length',
        targets: ['entity:sk2:l2'], value: 'slot_len * 2',
      },
      {
        doc: base,
        solveResults: {
          sk1: {
            status: 'underconstrained',
            constraints: {
              c_ref: {
                residual: 0,
                render: { kind: 'dim_linear', p1: [0, 0], p2: [7, 0], normal: [0, 1], value: 7 },
              },
            },
          },
        },
      },
    )
    expect(checked.ok).toBe(true)
  })

  it('lists both mutations and their name fields in the catalog', () => {
    expect(mutationInfoOf('add_constraint').fields.name).toMatchObject({ required: false })
    expect(mutationInfoOf('set_constraint_name').fields.name).toMatchObject({ required: true, nullable: true })
  })
})
