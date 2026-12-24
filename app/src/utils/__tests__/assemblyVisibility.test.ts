// The one rule for which bodies an assembly draws, and what a hide takes with it.
import { describe, it, expect } from 'vitest'
import type { PartInstance, PartResult } from '@/types/cad'
import { drawnPickParts, type AssemblyPickPart } from '@/utils/assemblyPick'
import { getAssemblyPartGroups } from '@/utils/assemblyRender'
import {
  drawnPartIds, dropHiddenPicks, type AssemblyDrawnInput, type AssemblyEntityPicks,
} from '@/utils/assemblyVisibility'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

const instance = (handle: string, visible?: boolean): PartInstance => ({
  handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: IDENTITY_TRANSFORM,
  ...(visible !== undefined && { visible }),
})

const part = (handle: string, index: number, leafPath?: string): PartResult => ({
  id: `${handle}:body_${index}`,
  created_by: handle,
  modified_by: [],
  mesh: { vertices: new Float32Array(9), faces: new Uint32Array([0, 1, 2]) },
  ...(leafPath !== undefined && { leaf_path: leafPath }),
})

const PARTS: Record<string, PartResult> = {
  'p1:body_0': part('p1', 0),
  'sub:body_0': part('sub', 0, 'left'),
  'sub:body_1': part('sub', 1, 'nested/right'),
}
const ALL: AssemblyDrawnInput = { parts: PARTS, instances: [instance('p1'), instance('sub')] }
const P1_HIDDEN: AssemblyDrawnInput = { parts: PARTS, instances: [instance('p1', false), instance('sub')] }
const SUB_HIDDEN: AssemblyDrawnInput = { parts: PARTS, instances: [instance('p1'), instance('sub', false)] }

const picks = (over: Partial<AssemblyEntityPicks> = {}): AssemblyEntityPicks => ({
  entitySelection: new Set(), hoveredEntity: null, hoverHits: [], hoverLatched: false, hoveredOrbKey: null,
  ...over,
})

describe('drawnPartIds', () => {
  it.each([
    ['everything', ALL, ['p1:body_0', 'sub:body_0', 'sub:body_1']],
    ['no hidden instance', P1_HIDDEN, ['sub:body_0', 'sub:body_1']],
    ['no body of a hidden sub-assembly', SUB_HIDDEN, ['p1:body_0']],
    ['no part of a removed instance', { ...ALL, instances: [instance('sub')] }, ['sub:body_0', 'sub:body_1']],
  ])('lists %s', (_name, input, expected) => {
    expect([...drawnPartIds(input)]).toEqual(expected)
    // The pick scene and the drawn scene are the same scene.
    const groups = getAssemblyPartGroups(input.parts, [...input.instances], null, new Set())
    expect(groups.flatMap(g => g.items.map(item => item.partId))).toEqual(expected)
  })
})

describe('drawnPickParts', () => {
  const pick = (handle: string, index: number): AssemblyPickPart => ({
    handle, partKey: `${handle}:body_${index}`, faces: null, edges: null, vertices: null, faceBoundaries: null,
  })
  const all = [pick('p1', 0), pick('sub', 0), pick('sub', 1)]

  it('returns the very list when every part is drawn', () => {
    expect(drawnPickParts(all, drawnPartIds(ALL))).toBe(all)
  })

  it('drops hidden parts and sub-assemblies, keeping the other objects', () => {
    const noP1 = drawnPickParts(all, drawnPartIds(P1_HIDDEN))
    expect(noP1).toHaveLength(2)
    expect(noP1[0]).toBe(all[1])
    const noSub = drawnPickParts(all, drawnPartIds(SUB_HIDDEN))
    expect(noSub).toHaveLength(1)
    expect(noSub[0]).toBe(all[0])
  })
})

describe('dropHiddenPicks', () => {
  it('drops the hidden part and keeps the others and the built-ins', () => {
    const out = dropHiddenPicks(picks({
      entitySelection: new Set(['p1|0|face|2', 'sub|0|edge|1', '__builtin|top']),
      hoveredEntity: 'p1|0|vertex|0',
    }), ALL, P1_HIDDEN)
    expect(out).toEqual({ entitySelection: new Set(['sub|0|edge|1', '__builtin|top']), hoveredEntity: null })
  })

  it('drops the picks on every part inside a hidden sub-assembly', () => {
    const out = dropHiddenPicks(picks({
      entitySelection: new Set(['p1|0|face|0', 'sub|0|face|0', 'sub|1|face|0']),
    }), ALL, SUB_HIDDEN)
    expect(out).toEqual({ entitySelection: new Set(['p1|0|face|0']) })
  })

  it('releases the latch only when no hovered hit is left', () => {
    const latched = { hoverLatched: true, hoveredOrbKey: 'p1|a1' }
    expect(dropHiddenPicks(picks({
      ...latched, hoverHits: [{ entityKey: 'p1|0|face|0' }, { entityKey: 'sub|0|face|0' }],
    }), ALL, P1_HIDDEN)).toEqual({ hoverHits: [{ entityKey: 'sub|0|face|0' }], hoveredOrbKey: null })
    expect(dropHiddenPicks(picks({
      ...latched, hoverHits: [{ entityKey: 'p1|0|face|0' }],
    }), ALL, P1_HIDDEN)).toEqual({ hoverHits: [], hoveredOrbKey: null, hoverLatched: false })
  })

  it('changes nothing when a part is shown, or when the hidden one held no pick', () => {
    const held = picks({ entitySelection: new Set(['sub|0|face|0']), hoveredEntity: 'sub|1|face|0' })
    expect(dropHiddenPicks(held, P1_HIDDEN, ALL)).toBeNull()
    expect(dropHiddenPicks(held, ALL, P1_HIDDEN)).toBeNull()
  })
})
