import { describe, it, expect } from 'vitest'
import { builtinPlaneTransform } from '@/utils/geometry/partSnapProjection'
import { sketchFrame } from '@/utils/geometry/sketchFrame'
import type { PlaneTransform, SketchData } from '@/types/cad'

const FACE: PlaneTransform = {
  rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  origin: [1, 2, 3],
}

const OTHER: PlaneTransform = {
  rotation: [0, 1, 0, -1, 0, 0, 0, 0, 1],
  origin: [9, 9, 9],
}

describe('sketchFrame', () => {
  // A result that exists (the sketch ran) but carries no frame: the plane pick
  // did not resolve.
  const FAILED: Pick<SketchData, 'plane_transform' | 'originLocal'> = { plane_transform: undefined }

  it('uses this solve frame over the remembered and edit-time ones', () => {
    const frame = sketchFrame(
      { plane_transform: OTHER, originLocal: [-1, -2] },
      { plane_transform: FACE, originLocal: [4, 5] },
      '?1;@sketch0abc:flatface',
      { rotation: [0, 0, 1, 0, 1, 0, -1, 0, 0], origin: [7, 8, 9] },
    )
    expect(frame).toEqual({ plane_transform: OTHER, originLocal: [-1, -2] })
  })

  it('a failed result prefers the edit-time frame over the remembered one', () => {
    // The plane pick broke after an upstream move: the last edit-time position
    // is what the user can recognise, not where the face went afterwards.
    const frame = sketchFrame(
      FAILED,
      { plane_transform: FACE, originLocal: [4, 5] },
      '?1;@sketch0abc:flatface',
      OTHER,
    )
    expect(frame).toEqual({
      plane_transform: OTHER,
      originLocal: [-9, 9],
    })
  })

  it('an absent result prefers the remembered frame over the edit-time one', () => {
    // A pruned result or a pending solve must not drop the sketch onto an older
    // edit-time frame for the solve's duration (the spring-back flicker).
    const frame = sketchFrame(
      undefined,
      { plane_transform: FACE, originLocal: [4, 5] },
      '?1;@sketch0abc:flatface',
      OTHER,
    )
    expect(frame).toEqual({ plane_transform: FACE, originLocal: [4, 5] })
  })

  it('a failed result with no remembered frame uses the edit-time frame', () => {
    const frame = sketchFrame(FAILED, undefined, '?1;@sketch0abc:flatface', FACE)
    expect(frame).toEqual({ plane_transform: FACE, originLocal: [-1, -2] })
  })

  it('an absent result with no remembered frame uses the edit-time frame', () => {
    const frame = sketchFrame(undefined, undefined, '?1;@sketch0abc:flatface', FACE)
    expect(frame).toEqual({ plane_transform: FACE, originLocal: [-1, -2] })
  })

  it('derives originLocal from the edit-time frame, never the remembered one', () => {
    // A remembered origin belongs to the remembered frame; pairing it with the
    // edit-time transform would describe a document origin in the wrong plane.
    const frame = sketchFrame(
      FAILED,
      { plane_transform: OTHER, originLocal: [4, 5] },
      '?1;@sketch0abc:flatface',
      FACE,
    )
    expect(frame?.plane_transform).toEqual(FACE)
    expect(frame?.originLocal).toEqual([-1, -2])
  })

  it('uses the remembered frame over the builtin a query names', () => {
    const frame = sketchFrame(
      undefined,
      { plane_transform: FACE, originLocal: [4, 5] },
      '@builtin_plane_top',
    )
    expect(frame).toEqual({ plane_transform: FACE, originLocal: [4, 5] })
  })

  it('answers the builtin frame for a named builtin with no result or memory', () => {
    const frame = sketchFrame(undefined, undefined, '@builtin_plane_top')
    expect(frame?.plane_transform).toEqual(builtinPlaneTransform('@builtin_plane_top'))
    expect(frame?.originLocal).toEqual([0, 0])
  })

  it('treats an absent query as the Front default, as the kernel does', () => {
    expect(sketchFrame(undefined, undefined, undefined)?.plane_transform)
      .toEqual(builtinPlaneTransform('@builtin_plane_front'))
  })

  it('answers nothing for a face query with no result and no memory', () => {
    // Identity here would be the spring-back: the sketch is not drawn at all.
    expect(sketchFrame(undefined, undefined, '?1;@sketch0abc:flatface')).toBeUndefined()
    expect(sketchFrame(undefined, undefined, '@pl1')).toBeUndefined()
  })

  it('derives originLocal from the frame it returns when memory carries none', () => {
    const frame = sketchFrame(undefined, { plane_transform: FACE }, '?1;@sketch0abc:flatface')
    // The document origin expressed in the face frame: -origin under identity.
    expect(frame?.originLocal).toEqual([-1, -2])
  })
})
