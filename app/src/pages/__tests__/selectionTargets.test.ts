// The target resolvers behind the row menu's bulk verbs: the clicked-row rule,
// and the narrowing each verb does before the page commits one group.
import { describe, it, expect } from 'vitest'
import {
  contextTargetIds, countedLabel, resolveColorTargets, resolveDeleteTargets, resolveSuppressionTargets,
} from '@/pages/selectionTargets'
import type { PartFeature, PartResult } from '@/types/cad'

const extrude = (id: string, suppressed = false): PartFeature => ({
  id,
  kind: 'extrude',
  suppressed,
  extrude: { sketch: '$sk1', distance: 10, direction: 'normal' },
})

const BUILT_INS = new Set(['Origin', 'Top', 'Front', 'Right'])
const FEATURES: PartFeature[] = [
  { id: 'Origin', kind: 'origin' },
  { id: 'Top', kind: 'plane' },
  { id: 'sk1', kind: 'sketch' },
  extrude('ex1'),
  extrude('ex2'),
  extrude('ex3', true),
  extrude('ex4'),
]
const PARTS: Record<string, PartResult> = {
  body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [] },
  body_ex2: { id: 'body_ex2', created_by: 'ex2', modified_by: [] },
  body_ex3: { id: 'body_ex3', created_by: 'ex3', modified_by: [] },
}

describe('contextTargetIds', () => {
  it('acts on the whole selection when the clicked row is in it', () => {
    expect(contextTargetIds(new Set(['@a', '@b']), '@a')).toEqual(['@a', '@b'])
  })

  it('acts on the clicked row alone when it is outside the selection', () => {
    expect(contextTargetIds(new Set(['@a', '@b']), '@c')).toEqual(['@c'])
  })

  it('acts on the whole selection for a bare viewport right-click', () => {
    expect(contextTargetIds(new Set(['@a', '@b']), null)).toEqual(['@a', '@b'])
  })
})

describe('resolveSuppressionTargets', () => {
  const base = {
    features: FEATURES,
    builtInIds: BUILT_INS,
    activeSketchFeatureId: undefined,
  }

  it('suppresses every authored feature in the selection, skipping a built-in', () => {
    const targets = resolveSuppressionTargets({
      ...base,
      selection: new Set(['@builtin_plane_top', '@ex1', '@ex2']),
      clickedSelectionId: '@ex1',
    })
    expect(targets.featureIds).toEqual(['ex1', 'ex2'])
    expect(targets.clickedSuppressed).toBe(false)
  })

  it('skips features already suppressed when the clicked row is not', () => {
    const targets = resolveSuppressionTargets({
      ...base,
      selection: new Set(['@ex1', '@ex3']),
      clickedSelectionId: '@ex1',
    })
    // ex3 is already suppressed, so the verb writes only ex1.
    expect(targets.featureIds).toEqual(['ex1'])
  })

  it('unsuppresses from a suppressed clicked row, skipping the rows already shown', () => {
    const targets = resolveSuppressionTargets({
      ...base,
      selection: new Set(['@ex1', '@ex3']),
      clickedSelectionId: '@ex3',
    })
    // ex1 is already shown, so the verb writes only the suppressed row.
    expect(targets.featureIds).toEqual(['ex3'])
    expect(targets.clickedSuppressed).toBe(true)
  })

  it('unsuppresses every suppressed row in the selection', () => {
    const targets = resolveSuppressionTargets({
      ...base,
      selection: new Set(['@ex1', '@ex3', '@ex4']),
      clickedSelectionId: '@ex3',
      features: [
        ...FEATURES.filter(feature => feature.id !== 'ex4'),
        extrude('ex4', true),
      ],
    })
    expect(targets.featureIds).toEqual(['ex3', 'ex4'])
    expect(targets.clickedSuppressed).toBe(true)
  })

  it('skips the open sketch', () => {
    const targets = resolveSuppressionTargets({
      ...base,
      selection: new Set(['@sk1', '@ex1']),
      clickedSelectionId: '@ex1',
      activeSketchFeatureId: 'sk1',
    })
    expect(targets.featureIds).toEqual(['ex1'])
  })

  it('greys the verb when the clicked row has no suppression of its own', () => {
    const targets = resolveSuppressionTargets({
      ...base,
      selection: new Set(['@ex1', '@builtin_plane_top']),
      clickedSelectionId: '@builtin_plane_top',
    })
    expect(targets.featureIds).toEqual([])
  })

  it('acts on a clicked row outside the selection alone', () => {
    const targets = resolveSuppressionTargets({
      ...base,
      selection: new Set(['@ex1', '@ex2']),
      clickedSelectionId: '@ex4',
    })
    expect(targets.featureIds).toEqual(['ex4'])
  })
})

describe('resolveColorTargets', () => {
  it('names every selected part once', () => {
    expect(resolveColorTargets({
      selection: new Set(['@body_ex1', '@body_ex2', '@body_ex1']),
      clickedSelectionId: '@body_ex1',
      features: FEATURES,
      parts: PARTS,
    })).toEqual(['body_ex1', 'body_ex2'])
  })

  it('resolves the parts a body-producing feature made', () => {
    expect(resolveColorTargets({
      selection: new Set(['@ex1']),
      clickedSelectionId: '@ex1',
      features: FEATURES,
      parts: PARTS,
    })).toEqual(['body_ex1'])
  })

  it('skips rows that name no part', () => {
    expect(resolveColorTargets({
      selection: new Set(['@builtin_plane_top', '@sk1', '@body_ex1']),
      clickedSelectionId: '@body_ex1',
      features: FEATURES,
      parts: PARTS,
    })).toEqual(['body_ex1'])
  })
})

describe('resolveDeleteTargets', () => {
  it('counts features and keeps the candidate ids', () => {
    const targets = resolveDeleteTargets({
      selection: new Set(['@ex1', '@ex2']),
      clickedSelectionId: '@ex1',
      features: FEATURES,
      parts: PARTS,
    })
    expect(targets.ids).toEqual(['@ex1', '@ex2'])
    expect(targets.removable).toBe(2)
    expect(targets.noun).toBe('feature')
  })

  it('counts parts', () => {
    const targets = resolveDeleteTargets({
      selection: new Set(['@body_ex1', '@body_ex2']),
      clickedSelectionId: '@body_ex1',
      features: FEATURES,
      parts: PARTS,
    })
    expect(targets.removable).toBe(2)
    expect(targets.noun).toBe('part')
  })

  it('counts a part and its creating feature once', () => {
    const targets = resolveDeleteTargets({
      selection: new Set(['@ex1', '@body_ex1']),
      clickedSelectionId: '@ex1',
      features: FEATURES,
      parts: PARTS,
    })
    // The body vanishes with its generator, so the press removes one thing.
    expect(targets.removable).toBe(1)
    expect(targets.noun).toBe('feature')
  })

  it('names a mixed set items', () => {
    const targets = resolveDeleteTargets({
      selection: new Set(['@ex1', '@body_ex2']),
      clickedSelectionId: '@ex1',
      features: FEATURES,
      parts: PARTS,
    })
    expect(targets.removable).toBe(2)
    expect(targets.noun).toBe('item')
  })

  it('counts nothing for a built-in row and keeps the ids for the handler', () => {
    const targets = resolveDeleteTargets({
      selection: new Set(['@builtin_plane_top']),
      clickedSelectionId: '@builtin_plane_top',
      features: FEATURES,
      parts: PARTS,
    })
    expect(targets.removable).toBe(0)
    expect(targets.noun).toBeNull()
    expect(targets.ids).toEqual(['@builtin_plane_top'])
  })

  it('counts a face pick and leaves it in the ids', () => {
    const face = 'face:ex1:?9;@ex1face0:face'
    const targets = resolveDeleteTargets({
      selection: new Set([face, '@ex1']),
      clickedSelectionId: '@ex1',
      features: FEATURES,
      parts: PARTS,
    })
    expect(targets.ids).toEqual([face, '@ex1'])
    expect(targets.removable).toBe(2)
    expect(targets.noun).toBe('item')
  })

  it('counts the whole face group as one write, however many faces it names', () => {
    const faceA = 'face:ex1:?9;@ex1face0:face'
    const faceB = 'face:ex1:?9;@ex1face1:face'
    const targets = resolveDeleteTargets({
      selection: new Set([faceA, faceB]),
      clickedSelectionId: faceA,
      features: FEATURES,
      parts: PARTS,
    })
    expect(targets.plan.faceQueries).toEqual(['?9;@ex1face0:face', '?9;@ex1face1:face'])
    // One add_delete_face heals both, so the label counts one write.
    expect(targets.removable).toBe(1)
    expect(targets.noun).toBe('item')
  })

  it('counts exactly the mutations the shared plan produces for a mixed press', () => {
    // A feature, the part it made, a face on it, a built-in and a lone part.
    // The plan the page builds its group from is the plan the count reads.
    const face = 'face:ex1:?9;@ex1face0:face'
    const targets = resolveDeleteTargets({
      selection: new Set(['@ex1', '@body_ex1', face, '@builtin_plane_top', '@body_ex2']),
      clickedSelectionId: '@ex1',
      features: FEATURES,
      parts: PARTS,
    })
    expect(targets.plan).toEqual({
      featureIds: ['ex1'],
      // body_ex1 vanishes with ex1 and gets no delete_body.
      partIds: ['body_ex2'],
      faceQueries: ['?9;@ex1face0:face'],
    })
    const mutations = targets.plan.featureIds.length
      + targets.plan.partIds.length
      + (targets.plan.faceQueries.length > 0 ? 1 : 0)
    expect(targets.removable).toBe(mutations)
    expect(targets.removable).toBe(3)
    expect(targets.noun).toBe('item')
  })
})

describe('countedLabel', () => {
  it('stays bare for one target', () => {
    expect(countedLabel('Suppress', 1, 'feature')).toBe('Suppress')
    expect(countedLabel('Suppress', 0, 'feature')).toBe('Suppress')
  })

  it('names the count and its noun for several', () => {
    expect(countedLabel('Suppress', 3, 'feature')).toBe('Suppress 3 features')
    expect(countedLabel('Color', 2, 'part')).toBe('Color 2 parts')
    expect(countedLabel('Delete', 4, 'item')).toBe('Delete 4 items')
  })
})
