// Hiding a part drops the picks that point at it, on whichever path hides it.
import { describe, it, expect, beforeEach } from 'vitest'
import type { PartInstance, PartResult } from '@/types/cad'
import { DEFAULT_ASSEMBLY_EDITOR_DATA, useAssemblyStore } from '@/stores/assemblyStore'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

const instance = (handle: string, visible: boolean): PartInstance => ({
  handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: IDENTITY_TRANSFORM, visible,
})

const part = (handle: string, index: number, leafPath?: string): PartResult => ({
  id: `${handle}:body_${index}`,
  created_by: handle,
  modified_by: [],
  mesh: { vertices: new Float32Array(9), faces: new Uint32Array([0, 1, 2]) },
  ...(leafPath !== undefined && { leaf_path: leafPath }),
})

const state = () => useAssemblyStore.getState()

/** What the page does on every document change, an undo included. */
const publish = (instances: PartInstance[]) => state().setSnapshot({ ...state(), instances })

describe('hiding drops picks', () => {
  beforeEach(() => {
    state().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    state().resetTransientAssemblyState()
    useAssemblyStore.setState({
      parts: { 'p1:body_0': part('p1', 0), 'sub:body_0': part('sub', 0, 'left'), 'sub:body_1': part('sub', 1, 'right') },
      instances: [instance('p1', true), instance('sub', true)],
      entitySelection: new Set(['p1|0|face|0', 'sub|0|face|0', 'sub|1|face|0']),
      hoveredEntity: 'p1|0|face|0',
      hoverHits: [{ entityKey: 'p1|0|face|0' }],
      hoverLatched: true,
    })
  })

  it('on a document change that hides an instance, and does not bring them back', () => {
    publish([instance('p1', false), instance('sub', true)])
    expect(state().entitySelection).toEqual(new Set(['sub|0|face|0', 'sub|1|face|0']))
    expect(state().hoveredEntity).toBeNull()
    expect(state().hoverHits).toEqual([])
    expect(state().hoverLatched).toBe(false)

    publish([instance('p1', true), instance('sub', true)])
    expect(state().entitySelection).toEqual(new Set(['sub|0|face|0', 'sub|1|face|0']))
    expect(state().hoveredEntity).toBeNull()
  })

  it('on a child eye, keeping the sibling and the other parts', () => {
    state().setLeafVisible('sub/left', false)
    expect(state().entitySelection).toEqual(new Set(['p1|0|face|0', 'sub|1|face|0']))
    expect(state().hoveredEntity).toBe('p1|0|face|0')
    expect(state().hoverLatched).toBe(true)
  })

  it('leaves the selection object alone when nothing was hidden', () => {
    const before = state().entitySelection
    publish([instance('p1', true), instance('sub', true)])
    state().setLeafVisible('sub/left', true)
    expect(state().entitySelection).toBe(before)
  })
})
