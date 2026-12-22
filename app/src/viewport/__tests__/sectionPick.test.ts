import { describe, it, expect } from 'vitest'
import {
  SECTION_PICK_LAYERS, sectionPickLayers, sectionSelectionId, sectionSourceFromSelection,
} from '@/viewport/sectionPick'
import { assemblySectionSource } from '@/viewport/assemblySectionPick'
import {
  EDGE_LAYER_NAME, FACE_LAYER_NAME, ORIGIN_LAYER_NAME, PLANE_LAYER_NAME, VERTEX_LAYER_NAME,
} from '@/picking/layerNames'
import { assemblyBuiltinEntityKey } from '@/utils/anchorCandidates'
import { ASSEMBLY_FRONT_ID, ASSEMBLY_RIGHT_ID, ASSEMBLY_TOP_ID } from '@/utils/assemblyBuiltins'
import type { MateRef } from '@/types/cad'

const isPlane = (id: string) => id === 'Plane1'

describe('sectionSourceFromSelection', () => {
  it('turns a face pick into a query source with the clicked primitive', () => {
    expect(sectionSourceFromSelection('?04;abcd', 'ex1/body_ex1#face#2', isPlane))
      .toEqual({ kind: 'query', query: '?04;abcd', pickKey: 'ex1/body_ex1#face#2' })
    expect(sectionSourceFromSelection('?04;abcd', undefined, isPlane))
      .toEqual({ kind: 'query', query: '?04;abcd' })
  })

  it('keys a user plane by its bare feature id, as the solve result does', () => {
    expect(sectionSourceFromSelection('@Plane1', undefined, isPlane)).toEqual({ kind: 'query', query: 'Plane1' })
  })

  it('maps a builtin reference plane to the builtin source', () => {
    expect(sectionSourceFromSelection('@builtin_plane_top', undefined, isPlane)).toEqual({ kind: 'builtin', id: 'top' })
  })
})

describe('sectionSelectionId', () => {
  it('names a source the way the viewport selects it', () => {
    expect(sectionSelectionId({ kind: 'query', query: 'Plane1' })).toBe('@Plane1')
    expect(sectionSelectionId({ kind: 'query', query: '?04;abcd' })).toBe('?04;abcd')
    expect(sectionSelectionId({ kind: 'builtin', id: 'top' })).toBeNull()
    expect(sectionSelectionId({ kind: 'mate_ref', ref: { part: 'a', anchor: 'x' } })).toBeNull()
  })
})

describe('sectionPickLayers', () => {
  it('narrows the consumed layers to faces and planes', () => {
    const consumed = new Set([FACE_LAYER_NAME, EDGE_LAYER_NAME, VERTEX_LAYER_NAME, PLANE_LAYER_NAME])
    expect([...sectionPickLayers(consumed)].sort()).toEqual([FACE_LAYER_NAME, PLANE_LAYER_NAME].sort())
    expect([...SECTION_PICK_LAYERS].sort()).toEqual([FACE_LAYER_NAME, PLANE_LAYER_NAME].sort())
  })

  it('never adds a layer the editor does not consume', () => {
    expect(sectionPickLayers(new Set([EDGE_LAYER_NAME])).size).toBe(0)
  })
})

describe('assemblySectionSource', () => {
  const FLAT: MateRef = { part: 'inst_a', anchor: 'flat' }
  const ROUND: MateRef = { part: 'inst_a', anchor: 'bore' }
  const refs = { 'A|0|face|0': [FLAT], 'A|0|face|1': [ROUND, FLAT], 'A|0|edge|0': [FLAT], 'A|0|vertex|0': [FLAT] }
  const anchorOf = (ref: MateRef) => ({ kind: ref.anchor === 'flat' ? 'plane' as const : 'cylinder' as const })

  it('holds a flat face by its reference, never by the positional entity key', () => {
    expect(assemblySectionSource({ layer: FACE_LAYER_NAME, entityKey: 'A|0|face|0' }, refs, anchorOf))
      .toEqual({ kind: 'mate_ref', ref: FLAT })
  })

  it('refuses a curved face, an edge, a vertex and an unknown face', () => {
    for (const hit of [
      { layer: FACE_LAYER_NAME, entityKey: 'A|0|face|1' },
      { layer: EDGE_LAYER_NAME, entityKey: 'A|0|edge|0' },
      { layer: VERTEX_LAYER_NAME, entityKey: 'A|0|vertex|0' },
      { layer: ORIGIN_LAYER_NAME, entityKey: assemblyBuiltinEntityKey('AssemblyOrigin') },
      { layer: FACE_LAYER_NAME, entityKey: 'gone' },
    ]) expect(assemblySectionSource(hit, refs, anchorOf)).toBeNull()
  })

  it('maps the assembly planes to the builtin sources', () => {
    for (const [id, plane] of [[ASSEMBLY_FRONT_ID, 'front'], [ASSEMBLY_TOP_ID, 'top'], [ASSEMBLY_RIGHT_ID, 'right']]) {
      expect(assemblySectionSource({ layer: PLANE_LAYER_NAME, entityKey: assemblyBuiltinEntityKey(id) }, refs, anchorOf))
        .toEqual({ kind: 'builtin', id: plane })
    }
  })
})
