// @vitest-environment node
//
// The headless solver write-back: bake geometry and reconcile part_style from
// the body set the solve reported. A consumed body must lose its colour entry
// rather than leaving a stale id in the document forever. The report also says
// whether fresh sketch geometry was installed, which is the headless settle's
// cue to solve the written document again.

import { describe, it, expect } from 'vitest'
import type { PartResult, PartDoc } from '@/types/cad'
import { BUILTIN_FEATURE_DEFAULTS } from '@/utils/builtins'
import { applySolveToDoc, partSolvePayload } from '../solveWriteBack'

function part(id: string): PartResult {
  return { id, created_by: `feature_${id}`, modified_by: [] }
}

function doc(style: Record<string, unknown>): PartDoc {
  return { version: 1, kind: 'part', features: [], part_style: style } as unknown as PartDoc
}

describe('applySolveToDoc', () => {
  it('drops the colour entry of a body the solve consumed', () => {
    const { doc: written } = applySolveToDoc(
      doc({ body_ex1: { name: 'part 1', color: '#111111' }, body_ex2: { name: 'part 2', color: '#222222' } }),
      { result: {}, bodies: { body_ex1: part('body_ex1') } },
    )
    expect(written.part_style).toHaveProperty('body_ex1')
    expect(written.part_style).not.toHaveProperty('body_ex2')
  })

  it('frees the consumed part number for the next new body', () => {
    const { doc: written } = applySolveToDoc(
      doc({ body_ex1: { name: 'part 1', color: '#111111' }, body_ex2: { name: 'part 2', color: '#222222' } }),
      { result: {}, bodies: { body_ex1: part('body_ex1'), body_ex3: part('body_ex3') } },
    )
    expect(written.part_style!.body_ex3.name).toBe('part 2')
  })

  it('leaves no style behind when the solve has no body', () => {
    const { doc: written } = applySolveToDoc(
      doc({ body_ex1: { name: 'part 1', color: '#111111' } }),
      { result: {}, bodies: {} },
    )
    expect(written.part_style).toEqual({})
  })

  it('seeds a new body with the colour its STEP file gave it', () => {
    const { doc: written } = applySolveToDoc(doc({}), {
      result: {},
      bodies: { body_imp: { ...part('body_imp'), import_color: '#808080' }, body_ex1: part('body_ex1') },
    })
    expect(written.part_style!.body_imp).toMatchObject({ name: 'part 1', color: '#808080' })
    // A modelled body beside it still takes the palette colour.
    expect(written.part_style!.body_ex1.color).not.toBe('#808080')
  })

  it('never repaints an existing entry from the file colour', () => {
    const { doc: written } = applySolveToDoc(doc({ body_imp: { name: 'Housing', color: '#123456' } }), {
      result: {},
      bodies: { body_imp: { ...part('body_imp'), import_color: '#808080' } },
    })
    expect(written.part_style!.body_imp).toEqual({ name: 'Housing', color: '#123456' })
  })

  it('does not touch part_style when the response carries no body set', () => {
    const { doc: written } = applySolveToDoc(doc({ body_ex1: { name: 'kept' } }), { result: {} })
    expect(written.part_style).toEqual({ body_ex1: { name: 'kept' } })
  })
})

describe('applySolveToDoc edit frame', () => {
  const FRAME = { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [3, 0, 10] }
  const OTHER = { rotation: [0, 1, 0, -1, 0, 0, 0, 0, 1], origin: [5, 5, 20] }

  const sketchDoc = (editFrame?: unknown): PartDoc => ({
    version: 1,
    kind: 'part',
    features: [{
      id: 'sk1',
      kind: 'sketch',
      plane: '?1;@sketch0abc:flatface',
      ...(editFrame === undefined ? {} : { edit_frame: editFrame }),
    }],
  } as unknown as PartDoc)

  const frameOf = (written: PartDoc) =>
    (written.features![0] as { edit_frame?: unknown }).edit_frame
  const response = {
    result: { sk1: { status: 'ok', geometry: {}, plane_transform: FRAME } },
  }

  it('seeds an absent frame from a resolving headless solve', () => {
    const { doc: written } = applySolveToDoc(sketchDoc(), response)
    expect(frameOf(written)).toEqual(FRAME)
  })

  it('seeds an absent frame on another feature while a non-sketch edit is open', () => {
    const { doc: written } = applySolveToDoc(sketchDoc(), response, 'ex1')
    expect(frameOf(written)).toEqual(FRAME)
  })

  it('leaves an existing frame alone when its sketch is not the open edit', () => {
    const { doc: written } = applySolveToDoc(sketchDoc(OTHER), response, 'ex1')
    expect(frameOf(written)).toEqual(OTHER)
  })

  it('never seeds a frame while the plane is cleared or absent', () => {
    for (const plane of ['', undefined]) {
      const cleared = sketchDoc()
      const feature = cleared.features![0] as { plane?: string }
      if (plane === undefined) delete feature.plane
      else feature.plane = plane
      const { doc: written } = applySolveToDoc(cleared, {
        result: { sk1: { status: 'ok', geometry: {}, plane_transform: FRAME } },
      })
      expect(frameOf(written), JSON.stringify(plane)).toBeUndefined()
    }
  })

  it('refreshes the open sketch edit frame', () => {
    const { doc: written } = applySolveToDoc(sketchDoc(OTHER), response, 'sk1')
    expect(frameOf(written)).toEqual(FRAME)
  })
})

describe('partSolvePayload edit-session fields', () => {
  const editDoc = (rollback?: number): PartDoc => ({
    version: 5,
    kind: 'part',
    ...(rollback === undefined ? {} : { rollback }),
    features: [
      ...BUILTIN_FEATURE_DEFAULTS.map(feature => ({ ...feature })),
      { id: 'sk1', kind: 'sketch', entities: [], initial: {} },
      { id: 'ex1', kind: 'extrude', extrude: { sketch: ['sk1'], distance: 5 } },
      { id: 'ex2', kind: 'extrude', extrude: { sketch: ['sk1'], distance: 3 } },
    ],
  } as unknown as PartDoc)
  const ids = (payload: Record<string, unknown>) =>
    (payload.features as { id: string }[]).map(feature => feature.id)

  it('slices at the open edit rollback and carries is_preview and pick_boundary', () => {
    const payload = partSolvePayload(editDoc(), 'doc', {
      editingFeatureId: 'ex1',
      rollbackPosition: 6,
      pickBoundary: 1,
    })
    expect(ids(payload)).toEqual(['sk1', 'ex1'])
    expect(payload.rollback_position).toBe(2)
    expect(payload.is_preview).toBe(true)
    expect(payload.pick_boundary).toBe(1)
  })

  it('omits pick_boundary when the open edit has none', () => {
    const payload = partSolvePayload(editDoc(), 'doc', {
      editingFeatureId: 'sk1',
      rollbackPosition: 5,
      pickBoundary: null,
    })
    expect(ids(payload)).toEqual(['sk1'])
    expect(payload.rollback_position).toBe(1)
    expect(payload.is_preview).toBe(true)
    expect(payload).not.toHaveProperty('pick_boundary')
  })

  it('restores the parked document rollback after the edit closes', () => {
    const closed = partSolvePayload(editDoc(5), 'doc', {
      editingFeatureId: null,
      rollbackPosition: null,
      pickBoundary: null,
    })
    expect(ids(closed)).toEqual(['sk1'])
    expect(closed.rollback_position).toBe(1)
    expect(closed.is_preview).toBe(true)
    expect(closed).not.toHaveProperty('pick_boundary')

    const unrolled = partSolvePayload(editDoc(), 'doc')
    expect(ids(unrolled)).toEqual(['sk1', 'ex1', 'ex2'])
    expect(unrolled.rollback_position).toBe(3)
    expect(unrolled.is_preview).toBe(false)
    expect(unrolled).not.toHaveProperty('pick_boundary')
  })
})

describe('applySolveToDoc report', () => {
  const sketchDoc = (initial?: Record<string, number[]>): PartDoc => ({
    version: 1,
    kind: 'part',
    features: [
      ...(initial === undefined ? [] : [{ id: 'sk1', kind: 'sketch', entities: [{ id: 'l1', kind: 'line' }], initial }]),
      { id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
    ],
  } as unknown as PartDoc)

  it('reports the sketch whose geometry was installed, in document order', () => {
    const first = applySolveToDoc(sketchDoc({ l1: [0, 0, 1, 0] }), {
      result: {
        sk1: { status: 'underconstrained', geometry: { l1: [0, 0, 2, 0] } },
        ex1: { status: 'ok', geometry: { x: [1] } },
      },
    })
    expect(first.geometryMoved).toBe(true)
    expect(first.movedFeatureIds).toEqual(['sk1'])
    const writtenSketch = first.doc.features!.find(feature => feature.id === 'sk1') as
      { initial?: Record<string, number[]> } | undefined
    expect(writtenSketch?.initial).toEqual({ l1: [0, 0, 2, 0] })

    const second = applySolveToDoc(first.doc, {
      result: { sk1: { status: 'underconstrained', geometry: { l1: [0, 0, 2, 0] } } },
    })
    expect(second.geometryMoved).toBe(false)
    expect(second.movedFeatureIds).toEqual([])
  })

  it('lists only sketches: a non-sketch geometry row is not a move', () => {
    const written = applySolveToDoc(sketchDoc(), {
      result: { ex1: { status: 'ok', geometry: { x: [1] } } },
    })
    expect(written.geometryMoved).toBe(false)
  })

  it('installs a resolving face cast on an overconstrained solve but keeps initial', () => {
    const faceDoc = {
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk8',
        kind: 'sketch',
        entities: ['l1', 'held', 'gone'].map(id => ({ id, kind: 'line' })),
        initial: { l1: [0, 0, 1, 0], gone: [7, 7, 8, 8] },
        constraints: [
          { id: 'proj_face', kind: 'projection', source: '?face', members: { 'u|e_a': 'proj_face.eaaaaaaa' } },
          { id: 'proj_held', kind: 'projection', target: '$held', source: '?edge' },
          { id: 'proj_gone', kind: 'projection', target: '$gone', source: '?gone' },
        ],
      }],
    } as unknown as PartDoc
    const response = {
      result: {
        sk8: {
          status: 'overconstrained',
          geometry: { l1: [0, 0, 9, 0], held: [2, 3, 4, 5.00000001], gone: [1, 1, 9, 9] },
          projection_members: {
            proj_face: {
              members: { 'u|e_a': 'proj_face.eaaaaaaa' },
              entities: [{ id: 'proj_face.eaaaaaaa', kind: 'line', params: [0, 0, 4, 0] }],
              orphans: [],
            },
          },
          projection_dormant: ['proj_gone'],
        },
      },
    }
    const first = applySolveToDoc(faceDoc, response)
    const sketch = first.doc.features![0] as {
      initial?: Record<string, number[]>
      constraints?: { id: string; cast?: unknown; dormant?: boolean }[]
    }
    // F3: the cast is source geometry, so the failed solve still installs it.
    expect(sketch.constraints?.find(c => c.id === 'proj_face')?.cast).toEqual({
      'u|e_a': { kind: 'line', params: [0, 0, 4, 0] },
    })
    // The compromise is not baked, neither for a drawn line nor for a projection
    // that lost its source. A resolved projection's params are source geometry
    // too and are stored. The installed edit is a real doc move.
    expect(sketch.initial).toEqual({ l1: [0, 0, 1, 0], held: [2, 3, 4, 5], gone: [7, 7, 8, 8] })
    expect(first.geometryMoved).toBe(true)
    expect(first.movedFeatureIds).toEqual(['sk8'])

    // The cast is settled from the document grid: a second pass installs nothing.
    const second = applySolveToDoc(first.doc, response)
    expect(second.geometryMoved).toBe(false)
  })
})
