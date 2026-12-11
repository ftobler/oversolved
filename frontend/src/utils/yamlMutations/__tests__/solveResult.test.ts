// @vitest-environment node
//
// A failed sketch solve must not be baked into the document. Its compromise is
// a least-squares answer, not geometry the user asked for, and writing it back
// reseeds the next solve from a worse place until the reply never settles.

import { describe, it, expect } from 'vitest'
import type { PartDoc, SketchFeature } from '@/types/cad'
import { applyGeometryToFeature, shouldBakeSketchGeometry } from '../solveResult'
import { applySolveToDoc } from '@/drive/solveWriteBack'

describe('shouldBakeSketchGeometry', () => {
  it('refuses only the overconstrained verdict', () => {
    expect(shouldBakeSketchGeometry({ status: 'overconstrained' })).toBe(false)
    expect(shouldBakeSketchGeometry({ status: 'underconstrained' })).toBe(true)
    expect(shouldBakeSketchGeometry({ status: 'fully_constrained' })).toBe(true)
  })

  it('bakes when the result carries no verdict at all', () => {
    expect(shouldBakeSketchGeometry({})).toBe(true)
    expect(shouldBakeSketchGeometry(undefined)).toBe(true)
  })
})

describe('applySolveToDoc and a failed sketch', () => {
  const doc = (): PartDoc => ({
    version: 1,
    kind: 'part',
    features: [
      {
        id: 'sk1',
        kind: 'sketch',
        entities: [{ id: 'l1', kind: 'line' }],
        initial: { l1: [0, 0, 2, 0] },
      },
      {
        id: 'sk2',
        kind: 'sketch',
        entities: [{ id: 'e1', kind: 'point' }],
        initial: { e1: [1, 2] },
      },
    ],
  } as unknown as PartDoc)

  it('keeps an overconstrained sketch and still bakes its sibling', () => {
    const written = applySolveToDoc(doc(), {
      result: {
        sk1: { status: 'overconstrained', geometry: { l1: [0, 0, 3, 0] } },
        sk2: { status: 'underconstrained', geometry: { e1: [3, 4] } },
      },
    })
    expect(written.movedFeatureIds).toEqual(['sk2'])
    expect(written.geometryMoved).toBe(true)
    const sk1 = written.doc.features!.find(f => f.id === 'sk1') as { initial?: Record<string, number[]> }
    const sk2 = written.doc.features!.find(f => f.id === 'sk2') as { initial?: Record<string, number[]> }
    expect(sk1.initial).toEqual({ l1: [0, 0, 2, 0] })
    expect(sk2.initial).toEqual({ e1: [3, 4] })
  })

  it('reports no move when the only sketch failed', () => {
    const written = applySolveToDoc(doc(), {
      result: { sk1: { status: 'overconstrained', geometry: { l1: [0, 0, 3, 0] } } },
    })
    expect(written.movedFeatureIds).toEqual([])
    expect(written.geometryMoved).toBe(false)
  })
})

describe('the solve write-back of the projection cast and dormancy', () => {
  function faceFeature(): SketchFeature {
    return {
      id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [{ id: 'u1', kind: 'point' }],
      initial: { u1: [0, 0] },
      constraints: [{ id: 'proj_face', kind: 'projection', source: '?face', members: { tok: 'm1' } }],
    } as unknown as SketchFeature
  }

  function faceDoc(): PartDoc {
    return { version: 1, kind: 'part', features: [faceFeature()] } as unknown as PartDoc
  }

  function projection(doc: PartDoc) {
    const feature = (doc.features ?? [])[0]
    if (feature?.kind !== 'sketch') throw new Error('not a sketch')
    const constraint = (feature.constraints ?? []).find(c => c.id === 'proj_face')
    if (constraint === undefined) throw new Error('no projection')
    return { feature, constraint }
  }

  const edit = (kinds: string[] = []) => ({
    projectionMembers: {
      proj_face: {
        members: { tok: 'm1' },
        entities: kinds.map(kind => ({ id: 'm1', kind })),
        orphans: [] as string[],
      },
    },
  })

  it('installs, refreshes and deletes the cast, and never bakes a member into initial', () => {
    const doc = faceDoc()
    const geometry = { m1: [0, 0, 10, 0], u1: [0, 0] }
    expect(applyGeometryToFeature(doc, 'sk1', geometry, undefined, edit(["line"]))).toBe(true)
    expect(projection(doc).constraint.cast).toEqual({ tok: { kind: 'line', params: [0, 0, 10, 0] } })
    expect(Object.keys(projection(doc).feature.initial ?? {})).toEqual(['u1'])

    // An identical solve is the exact no-op the headless settle stops on.
    expect(applyGeometryToFeature(doc, 'sk1', geometry, undefined, edit(["line"]))).toBe(false)

    // The member moved: the cast follows the solve's geometry.
    const moved = { m1: [5, 5, 15, 5], u1: [0, 0] }
    expect(applyGeometryToFeature(doc, 'sk1', moved, undefined, edit(["line"]))).toBe(true)
    expect(projection(doc).constraint.cast).toEqual({ tok: { kind: 'line', params: [5, 5, 15, 5] } })

    // Every member excluded: the map and the cast both go.
    expect(applyGeometryToFeature(doc, 'sk1', geometry, undefined, {
      projectionMembers: { proj_face: { members: {}, entities: [], orphans: [] } },
    })).toBe(true)
    expect(projection(doc).constraint.members).toBeUndefined()
    expect(projection(doc).constraint.cast).toBeUndefined()
  })

  it('installs and clears dormant, and answers the exact no-op', () => {
    const doc = faceDoc()
    const geometry = { m1: [0, 0, 10, 0], u1: [0, 0] }
    // Seed the cast first, then mark the projection dormant.
    applyGeometryToFeature(doc, 'sk1', geometry, undefined, edit(["line"]))
    expect(applyGeometryToFeature(doc, 'sk1', geometry, undefined, { dormant: ['proj_face'] })).toBe(true)
    expect(projection(doc).constraint.dormant).toBe(true)
    expect(applyGeometryToFeature(doc, 'sk1', geometry, undefined, { dormant: ['proj_face'] })).toBe(false)
    // An omitted `dormant` is a partial edit, not a request to clear every flag.
    expect(applyGeometryToFeature(doc, 'sk1', geometry, undefined, {})).toBe(false)
    expect(projection(doc).constraint.dormant).toBe(true)
    // An explicit empty list is the solve saying every source resolved.
    expect(applyGeometryToFeature(doc, 'sk1', geometry, undefined, { dormant: [] })).toBe(true)
    expect(projection(doc).constraint.dormant).toBeUndefined()
  })
})
