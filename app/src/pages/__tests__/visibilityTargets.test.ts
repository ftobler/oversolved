// The Hide/Show target rule, stated once without React: the right-clicked item
// is the scope when it is not part of the selection, otherwise the selection is;
// each selected id maps to the part or reference feature that owns a visibility
// flag, and only the targets already in the wanted state are dropped.

import { describe, it, expect } from 'vitest'
import type { PartFeature, PartResult } from '@/types/cad'
import { resolveVisibilityTargets, type VisibilityTargetsInput } from '@/pages/visibilityTargets'

function feature(id: string, kind: string, extra: Partial<PartFeature> = {}): PartFeature {
  return { id, kind, ...extra } as PartFeature
}

const EXTRUDES = [
  feature('ex1', 'extrude'),
  feature('ex2', 'extrude'),
  feature('ex3', 'extrude'),
  feature('ex4', 'extrude'),
  feature('sk1', 'sketch'),
  feature('pl1', 'plane'),
  feature('Origin', 'origin'),
  feature('Top', 'plane'),
]

function body(id: string, createdBy: string): [string, PartResult] {
  return [id, { id, created_by: createdBy, modified_by: [] } as PartResult]
}

const BODIES = Object.fromEntries([
  body('body_ex1', 'ex1'),
  body('body_ex2', 'ex2'),
  body('body_ex3', 'ex3'),
  body('body_ex4', 'ex4'),
])

function input(overrides: Partial<VisibilityTargetsInput>): VisibilityTargetsInput {
  return {
    selection: new Set(),
    clickedSelectionId: null,
    features: EXTRUDES,
    bodies: BODIES,
    visibleFeatures: new Set(['sk1', 'pl1']),
    visibleParts: undefined,
    ...overrides,
  }
}

describe('resolveVisibilityTargets', () => {
  it('acts on every selected part when the right-clicked part is one of them', () => {
    const result = resolveVisibilityTargets(input({
      selection: new Set(['@body_ex1', '@body_ex2', '@body_ex3']),
      clickedSelectionId: '@body_ex2',
    }))
    expect(result).toEqual({
      parts: ['body_ex1', 'body_ex2', 'body_ex3'],
      features: [],
      clickedVisible: true,
    })
  })

  it('acts on the clicked part alone when it is outside the selection', () => {
    const result = resolveVisibilityTargets(input({
      selection: new Set(['@body_ex1', '@body_ex2', '@body_ex3']),
      clickedSelectionId: '@body_ex4',
    }))
    expect(result.parts).toEqual(['body_ex4'])
    expect(result.clickedVisible).toBe(true)
  })

  it('maps a face and an edge of one part to that part once', () => {
    const result = resolveVisibilityTargets(input({
      selection: new Set(['@body_ex1/face/0', 'edge:ex1:?4;@body_ex1:edge', '@body_ex2']),
      clickedSelectionId: '@body_ex1/face/0',
    }))
    expect(result.parts).toEqual(['body_ex1', 'body_ex2'])
  })

  it('maps a selected sketch and plane to their own eyes beside the part', () => {
    const result = resolveVisibilityTargets(input({
      selection: new Set(['@body_ex1', '@sk1', '@pl1']),
      clickedSelectionId: '@body_ex1',
    }))
    expect(result.parts).toEqual(['body_ex1'])
    expect(result.features).toEqual(['sk1', 'pl1'])
  })

  it('contributes a body-producing row as the parts it made, not as a blocker', () => {
    const result = resolveVisibilityTargets(input({
      selection: new Set(['@ex1', '@sk1']),
      clickedSelectionId: '@sk1',
    }))
    expect(result.parts).toEqual(['body_ex1'])
    expect(result.features).toEqual(['sk1'])
  })

  it('keys a built-in plane by its feature id and skips the origin', () => {
    const result = resolveVisibilityTargets(input({
      selection: new Set(['@builtin_plane_top', '@builtin_origin', '@body_ex2']),
      clickedSelectionId: '@builtin_plane_top',
      visibleFeatures: new Set(['Top', 'sk1', 'pl1']),
    }))
    expect(result.features).toEqual(['Top'])
    expect(result.parts).toEqual(['body_ex2'])
  })

  it('skips targets already in the state the clicked item asks for', () => {
    const mixed = input({
      selection: new Set(['@body_ex1', '@body_ex2']),
      visibleParts: new Set(['body_ex1']),
    })

    const fromVisible = resolveVisibilityTargets({ ...mixed, clickedSelectionId: '@body_ex1' })
    expect(fromVisible.clickedVisible).toBe(true)
    expect(fromVisible.parts).toEqual(['body_ex1'])

    const fromHidden = resolveVisibilityTargets({ ...mixed, clickedSelectionId: '@body_ex2' })
    expect(fromHidden.clickedVisible).toBe(false)
    expect(fromHidden.parts).toEqual(['body_ex2'])
  })

  it('reads a suppressed feature eye from its stored flag', () => {
    const suppressed = [
      ...EXTRUDES,
      feature('sk2', 'sketch', { suppressed: true, visible: false }),
    ]
    const result = resolveVisibilityTargets(input({
      features: suppressed,
      selection: new Set(['@sk2']),
      clickedSelectionId: '@sk2',
      visibleFeatures: new Set(['sk2']),
    }))
    expect(result.clickedVisible).toBe(false)
    expect(result.features).toEqual(['sk2'])
  })

  it('acts on the selection for a bare right-click with no item under the pointer', () => {
    const result = resolveVisibilityTargets(input({
      selection: new Set(['@body_ex1', '@body_ex2']),
      clickedSelectionId: null,
    }))
    expect(result.parts).toEqual(['body_ex1', 'body_ex2'])
    expect(result.clickedVisible).toBe(true)
  })

  it('contributes nothing for an entity, a mate or a vanished body', () => {
    const result = resolveVisibilityTargets(input({
      selection: new Set(['entity:sk1:L1', '@body_gone', '@ex5']),
      clickedSelectionId: 'entity:sk1:L1',
    }))
    expect(result).toEqual({ parts: [], features: [], clickedVisible: true })
  })
})
