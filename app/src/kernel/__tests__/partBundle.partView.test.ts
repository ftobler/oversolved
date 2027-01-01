import { describe, it, expect } from 'vitest'
import {
  BUNDLE_SCHEMA, MISSING_PART_ERROR, PART_FRAME_ANCHORS, partFrameAnchorId,
  partViewOfBundle, toPartBundle, type Anchor, type PartBundle,
} from '../partBundle'
import type { PartResult } from '@/types/cad'

function emptyPart(id: string): PartResult {
  return { id, created_by: 'ex1', modified_by: [] }
}

function frameAnchors(): { anchors: Record<string, Anchor>; ids: string[] } {
  const anchors: Record<string, Anchor> = {}
  const ids: string[] = []
  for (const [name, anchor] of Object.entries(PART_FRAME_ANCHORS)) {
    const id = partFrameAnchorId(name)!
    ids.push(id)
    anchors[id] = { ...anchor, point: [...anchor.point], axis: [...anchor.axis] }
  }
  return { anchors, ids }
}

describe('BUNDLE_SCHEMA 14 part ownership', () => {
  it('toPartBundle records partId, partAnchors and frameAnchors', () => {
    const bundle = toPartBundle('doc', 'h', { body_a: emptyPart('body_a'), body_b: emptyPart('body_b') })
    expect(BUNDLE_SCHEMA).toBe(14)
    expect(bundle.bodies.map(body => body.partId)).toEqual(['body_a', 'body_b'])
    expect(Object.keys(bundle.partAnchors ?? {})).toEqual(['body_a', 'body_b'])
    expect(bundle.frameAnchors).toHaveLength(Object.keys(PART_FRAME_ANCHORS).length)
    const owned = Object.values(bundle.partAnchors ?? {}).flat()
    const frame = bundle.frameAnchors ?? []
    expect(new Set([...owned, ...frame]).size).toBe(Object.keys(bundle.anchors).length)
    expect(owned.some(id => frame.includes(id))).toBe(false)
  })

  it('partViewOfBundle slices one part and refuses missing or legacy multi-part', () => {
    const { anchors: frame, ids: frameIds } = frameAnchors()
    const a1: Anchor = { kind: 'plane', point: [0, 0, 0], axis: [0, 0, 1], geom_hash: '@u|a', created_by: 'ex' }
    const b1: Anchor = { kind: 'plane', point: [5, 0, 0], axis: [0, 0, 1], geom_hash: '@u|b', created_by: 'ex' }
    const mesh = (partId: string) => ({
      partId,
      mesh: { vertices: new Float32Array(0), indices: new Uint32Array(0), faceIdsPerTriangle: new Uint32Array(0) },
      edges: [],
    })
    const bundle: PartBundle = {
      doc_id: 'doc', content_hash: 'h', schema: BUNDLE_SCHEMA,
      bodies: [mesh('body_a'), mesh('body_b')],
      anchors: { ...frame, a1, b1 },
      partAnchors: { body_a: ['a1'], body_b: ['b1'] },
      frameAnchors: frameIds,
    }
    const explicit = partViewOfBundle(bundle, 'body_a')
    expect(explicit.ok).toBe(true)
    if (!explicit.ok) return
    expect(explicit.meshes.map(m => m.partId)).toEqual(['body_a'])
    expect(explicit.anchors.a1).toBeDefined()
    expect(explicit.anchors.b1).toBeUndefined()
    expect(explicit.anchors[frameIds[0]]).toBeDefined()

    expect(partViewOfBundle(bundle, 'gone')).toEqual({
      ok: false, reason: 'missing-part', error: MISSING_PART_ERROR,
    })
    expect(partViewOfBundle(bundle)).toMatchObject({ ok: false, reason: 'legacy-multi-part' })
  })

  it('partViewOfBundle accepts legacy single-part and empty bundles', () => {
    const { anchors: frame, ids: frameIds } = frameAnchors()
    const one: PartBundle = {
      doc_id: 'one', content_hash: 'h', schema: BUNDLE_SCHEMA,
      bodies: [{
        partId: 'body_1',
        mesh: { vertices: new Float32Array(0), indices: new Uint32Array(0), faceIdsPerTriangle: new Uint32Array(0) },
        edges: [],
      }],
      anchors: frame, partAnchors: {}, frameAnchors: frameIds,
    }
    expect(partViewOfBundle(one)).toMatchObject({ ok: true, meshes: [expect.objectContaining({ partId: 'body_1' })] })
    expect(partViewOfBundle(one, 'body_1')).toMatchObject({ ok: true, partId: 'body_1' })
    const zero: PartBundle = {
      doc_id: 'zero', content_hash: 'h', schema: BUNDLE_SCHEMA,
      bodies: [], anchors: frame, partAnchors: {}, frameAnchors: frameIds,
    }
    const zeroView = partViewOfBundle(zero)
    expect(zeroView.ok).toBe(true)
    if (zeroView.ok) expect(Object.keys(zeroView.anchors).sort()).toEqual([...frameIds].sort())
  })

  it('partViewOfBundle never leaks a sibling anchor through stale multi-body ownership', () => {
    const { anchors: frame, ids: frameIds } = frameAnchors()
    const a1: Anchor = { kind: 'plane', point: [0, 0, 0], axis: [0, 0, 1], geom_hash: '@u|a', created_by: 'ex' }
    const b1: Anchor = { kind: 'plane', point: [5, 0, 0], axis: [0, 0, 1], geom_hash: '@u|b', created_by: 'ex' }
    const mesh = (partId: string) => ({
      partId,
      mesh: { vertices: new Float32Array(0), indices: new Uint32Array(0), faceIdsPerTriangle: new Uint32Array(0) },
      edges: [],
    })
    const stale: PartBundle = {
      doc_id: 'doc', content_hash: 'h', schema: BUNDLE_SCHEMA,
      bodies: [mesh('body_a'), mesh('body_b')],
      anchors: { ...frame, a1, b1 },
      partAnchors: { body_a: ['old_a'], body_b: ['old_b'] },
      frameAnchors: frameIds,
    }
    const view = partViewOfBundle(stale, 'body_a')
    expect(view.ok).toBe(true)
    if (!view.ok) return
    expect(view.anchors.a1).toBeUndefined()
    expect(view.anchors.b1).toBeUndefined()
    expect(view.anchors[frameIds[0]]).toBeDefined()
  })

  it('partViewOfBundle refuses a part id on an assembly bundle', () => {
    const bundle = { ...toPartBundle('doc', 'h', {}), leaves: [] } as PartBundle & { leaves: [] }
    expect(partViewOfBundle(bundle, 'body_1')).toMatchObject({ ok: false, reason: 'assembly-target' })
    expect(partViewOfBundle(bundle).ok).toBe(true)
  })
})
