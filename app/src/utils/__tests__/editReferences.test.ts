// The pure edit-reference derivation: the open feature's schema pick fields and
// their stored values, read through the same normalized schema data the editor
// form uses, with stored absolute sketch refs canonicalized to the viewport
// selection ids the sketch highlighters match. No open editor means no
// references.

import { describe, it, expect } from 'vitest'
import type { PartFeature } from '@/types/cad'
import { editReferencePartIds, editReferencesFor } from '@/components/editors/editReferences'

const EDGE_A = '?1;@u|a@body_sm1:straightedge'
const EDGE_B = '?1;@u|b@body_sm1:straightedge'
const FACE = '?1;@u|f@body_ex1:flatface'
const PART_A = '@body_ex1'
const PART_B = '@body_ex2'

const features: PartFeature[] = [
  { id: 'sk1', kind: 'sketch' },
  { id: 'sk2', kind: 'sketch' },
  { id: 'sm1', kind: 'sheet_metal_start', sheet_metal_start: { fixed_face: FACE, k_factor: 0.44 } },
  {
    id: 'ef1', kind: 'sheet_edge_flange',
    sheet_edge_flange: { edges: [EDGE_A, EDGE_B], length: 10, length_ref: 'outer', angle: 90, direction: 'up' },
  },
  { id: 'fil1', kind: 'fillet', fillet: { edges: [EDGE_A], radius: 2 } },
  {
    id: 'bo1', kind: 'boolean',
    boolean: { operation: 'subtract', target: PART_A, tools: [PART_B], clearance: 0, keep_tools: false },
  },
]

function featureOf(id: string, kind: string, payload: Record<string, unknown>): PartFeature {
  return { id, kind, [kind]: payload } as PartFeature
}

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
    expect(editReferencesFor('bo1', features)).toEqual(new Set([PART_A, PART_B]))
  })

  it('canonicalizes stored absolute sketch refs in a hole location list', () => {
    const hole = featureOf('h1', 'hole', {
      sketch: ['@sk1/l1/start', 'vertex:sk1:l1:end', '@sk1/p1'],
      diameter: 10, depth_mode: 'blind', depth: 20, direction: 'reverse', style: 'simple',
    })
    expect(editReferencesFor('h1', [...features, hole])).toEqual(
      new Set(['vertex:sk1:l1:start', 'vertex:sk1:l1:end', 'entity:sk1:p1']),
    )
  })

  it('collects a shell\'s face field', () => {
    const shell = featureOf('sh1', 'shell', { faces: [FACE], thickness: 2, direction: 'inward', join: 'sharp' })
    expect(editReferencesFor('sh1', [...features, shell])).toEqual(new Set([FACE]))
  })

  it('canonicalizes a sweep\'s path and profile refs', () => {
    const sweep = featureOf('sw1', 'sweep', {
      path: ['@sk1/l1'], sketch: ['@sk2/p1'], multisection: false, transition: 'mitre', operation: 'add',
    })
    expect(editReferencesFor('sw1', [...features, sweep])).toEqual(
      new Set(['entity:sk1:l1', 'entity:sk2:p1']),
    )
  })

  it('canonicalizes a curve pattern\'s path', () => {
    const curve = featureOf('cp1', 'curve_pattern', {
      subject: 'body', operation: 'add', count: 3, spacing: 'equal', orientation: 'tangent',
      path: ['@sk1/l1'], source_features: [],
    })
    expect(editReferencesFor('cp1', [...features, curve])).toEqual(new Set(['entity:sk1:l1']))
  })

  it('canonicalizes an instance pattern\'s targets and reference point', () => {
    const instance = featureOf('ip1', 'instance_pattern', {
      subject: 'body', operation: 'add', orientation: 'normal',
      targets: ['@sk1/l1/start'], reference: '@sk1/l2/end', source_features: [],
    })
    expect(editReferencesFor('ip1', [...features, instance])).toEqual(
      new Set(['vertex:sk1:l1:start', 'vertex:sk1:l2:end']),
    )
  })

  it('collects a mirror\'s body, feature sources, target and plane', () => {
    const mirror = featureOf('mi1', 'mirror', {
      subject: 'feature', body: PART_A, source_features: ['@ex1'], target_body: '@ex2',
      plane: '@builtin_plane_front', keep_original: true, merge: true,
    })
    expect(editReferencesFor('mi1', [...features, mirror])).toEqual(
      new Set([PART_A, '@ex1', '@ex2', '@builtin_plane_front']),
    )
  })

  it('collects a transform\'s bodies, absolute axis and origin', () => {
    const transform = featureOf('tr1', 'transform', {
      bodies: ['@ex1', PART_B], operation: 'new', translation: [0, 0, 0], rotation_angle: 0, scale: 1,
      rotation_axis: '@sk1/l1', scale_center_from: '@builtin_origin',
    })
    expect(editReferencesFor('tr1', [...features, transform])).toEqual(
      new Set(['@ex1', PART_B, 'entity:sk1:l1', '@builtin_origin']),
    )
  })

  it('keeps a Delete Part field\'s feature-level body refs for body resolution', () => {
    const del = featureOf('db1', 'delete_body', { bodies: ['@ex1', PART_B] })
    expect(editReferencesFor('db1', [...features, del])).toEqual(new Set(['@ex1', PART_B]))
  })

  it('holds no reference for a sketch, on a builtin plane or on a body face', () => {
    const sketches: PartFeature[] = [
      { id: 'skp', kind: 'sketch', plane: '@builtin_plane_front' },
      { id: 'skf', kind: 'sketch', plane: FACE },
    ]
    expect(editReferencesFor('skp', sketches)).toEqual(new Set())
    expect(editReferencesFor('skf', sketches)).toEqual(new Set())
  })

  it('collects a plane definition\'s active references', () => {
    const planeFeatures: PartFeature[] = [
      ...features,
      {
        id: 'pl1', kind: 'plane',
        definition: { mode: 'mid_plane', plane: '@builtin_plane_front', plane2: '@builtin_plane_right', face: FACE },
      } as PartFeature,
      {
        id: 'pl2', kind: 'plane',
        definition: { mode: 'line_angle', line: '@sk1/l1', angle: 30 },
      } as PartFeature,
    ]
    expect(editReferencesFor('pl1', planeFeatures)).toEqual(
      new Set(['@builtin_plane_front', '@builtin_plane_right']),
    )
    expect(editReferencesFor('pl2', planeFeatures)).toEqual(new Set(['entity:sk1:l1']))
  })

  it('replaces one open editor\'s references when switching to another', () => {
    const fillet = editReferencesFor('fil1', features)
    const boolean = editReferencesFor('bo1', features)
    expect(fillet).toEqual(new Set([EDGE_A]))
    expect(boolean).toEqual(new Set([PART_A, PART_B]))
    expect(boolean.has(EDGE_A)).toBe(false)
  })
})

describe('editReferencePartIds', () => {
  const parts = {
    body_ex1: { created_by: 'ex1' },
    body_ex1_1: { created_by: 'ex1' },
    body_ex2: { created_by: 'ex2' },
  }

  it('resolves a feature ref to every body that feature made', () => {
    expect(editReferencePartIds(new Set(['@ex1', '@body_ex2']), [parts])).toEqual(
      new Set(['body_ex1', 'body_ex1_1', 'body_ex2']),
    )
  })

  it('resolves source-feature refs and leaves face queries to the primitive highlighters', () => {
    expect(editReferencePartIds(new Set(['@ex2', EDGE_A]), [parts])).toEqual(new Set(['body_ex2']))
  })

  it('resolves against every body store passed', () => {
    const pickParts = { body_old: { created_by: 'old' } }
    expect(editReferencePartIds(new Set(['@old']), [parts, pickParts])).toEqual(new Set(['body_old']))
  })
})
