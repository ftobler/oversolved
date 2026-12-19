// The pure edit-reference derivation: the open feature's schema pick fields and
// their stored values, read through the same normalized schema data the editor
// form uses. No open editor means no references.

import { describe, it, expect } from 'vitest'
import type { PartFeature } from '@/types/cad'
import { editReferencesFor } from '@/utils/editReferences'

const EDGE_A = '?1;@u|a@body_sm1:straightedge'
const EDGE_B = '?1;@u|b@body_sm1:straightedge'
const FACE = '?1;@u|f@body_ex1:flatface'
const BODY_A = '@body_ex1'
const BODY_B = '@body_ex2'

const features: PartFeature[] = [
  { id: 'sm1', kind: 'sheet_metal_start', sheet_metal_start: { fixed_face: FACE, k_factor: 0.44 } },
  {
    id: 'ef1', kind: 'sheet_edge_flange',
    sheet_edge_flange: { edges: [EDGE_A, EDGE_B], length: 10, length_ref: 'outer', angle: 90, direction: 'up', position: 'bend_outside' },
  },
  { id: 'fil1', kind: 'fillet', fillet: { edges: [EDGE_A], radius: 2 } },
  {
    id: 'bo1', kind: 'boolean',
    boolean: { operation: 'subtract', target: BODY_A, tools: [BODY_B], clearance: 0, keep_tools: false },
  },
]

describe('editReferencesFor', () => {
  it('is empty when no editor is open or the open feature is missing', () => {
    expect(editReferencesFor(null, features).size).toBe(0)
    expect(editReferencesFor('gone', features).size).toBe(0)
  })

  it('collects every held query of an edge flange editor', () => {
    expect(editReferencesFor('ef1', features)).toEqual(new Set([EDGE_A, EDGE_B]))
  })

  it('collects the fillet edges and ignores its scalar fields', () => {
    expect(editReferencesFor('fil1', features)).toEqual(new Set([EDGE_A]))
  })

  it('collects both the boolean target and its tool bodies', () => {
    expect(editReferencesFor('bo1', features)).toEqual(new Set([BODY_A, BODY_B]))
  })

  it('collects a sketch plane and a plane definition\'s active references', () => {
    const planeFeatures: PartFeature[] = [
      { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front' },
      {
        id: 'pl1', kind: 'plane',
        definition: { mode: 'mid_plane', plane: '@builtin_plane_front', plane2: '@builtin_plane_right', face: FACE },
      } as PartFeature,
    ]
    expect(editReferencesFor('sk1', planeFeatures)).toEqual(new Set(['@builtin_plane_front']))
    expect(editReferencesFor('pl1', planeFeatures)).toEqual(
      new Set(['@builtin_plane_front', '@builtin_plane_right']),
    )
  })
})
