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

const FACE_QUERY = '?1;@sketch0abc:flatface'
const OTHER_FACE_QUERY = '?2;@sketch1def:flatface'

describe('sketchFrame', () => {
  // A result that exists (the sketch ran) but carries no frame: the plane pick
  // did not resolve.
  const FAILED: Pick<SketchData, 'plane_transform' | 'originLocal'> = { plane_transform: undefined }

  it('uses this solve frame over the remembered and edit-time ones', () => {
    const frame = sketchFrame(
      { plane_transform: OTHER, originLocal: [-1, -2] },
      { plane_transform: FACE, originLocal: [4, 5], plane: FACE_QUERY },
      FACE_QUERY,
      { rotation: [0, 0, 1, 0, 1, 0, -1, 0, 0], origin: [7, 8, 9] },
    )
    expect(frame).toEqual({ plane_transform: OTHER, originLocal: [-1, -2] })
  })

  it('a failed result prefers the edit-time frame over the remembered one', () => {
    // The plane pick broke after an upstream move: the last edit-time position
    // is what the user can recognise, not where the face went afterwards.
    const frame = sketchFrame(
      FAILED,
      { plane_transform: FACE, originLocal: [4, 5], plane: FACE_QUERY },
      FACE_QUERY,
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
      { plane_transform: FACE, originLocal: [4, 5], plane: FACE_QUERY },
      FACE_QUERY,
      OTHER,
    )
    expect(frame).toEqual({ plane_transform: FACE, originLocal: [4, 5] })
  })

  it('a failed result with no remembered frame uses the edit-time frame', () => {
    const frame = sketchFrame(FAILED, undefined, FACE_QUERY, FACE)
    expect(frame).toEqual({ plane_transform: FACE, originLocal: [-1, -2] })
  })

  it('an absent result with no remembered frame uses the edit-time frame', () => {
    const frame = sketchFrame(undefined, undefined, FACE_QUERY, FACE)
    expect(frame).toEqual({ plane_transform: FACE, originLocal: [-1, -2] })
  })

  it('derives originLocal from the edit-time frame, never the remembered one', () => {
    // A remembered origin belongs to the remembered frame; pairing it with the
    // edit-time transform would describe a document origin in the wrong plane.
    const frame = sketchFrame(
      FAILED,
      { plane_transform: OTHER, originLocal: [4, 5], plane: FACE_QUERY },
      FACE_QUERY,
      FACE,
    )
    expect(frame?.plane_transform).toEqual(FACE)
    expect(frame?.originLocal).toEqual([-1, -2])
  })

  it('uses the remembered frame over the builtin a query names', () => {
    const frame = sketchFrame(
      undefined,
      { plane_transform: FACE, originLocal: [4, 5], plane: '@builtin_plane_top' },
      '@builtin_plane_top',
    )
    expect(frame).toEqual({ plane_transform: FACE, originLocal: [4, 5] })
  })

  it('answers the builtin frame for a named builtin with no result or memory', () => {
    const frame = sketchFrame(undefined, undefined, '@builtin_plane_top')
    expect(frame?.plane_transform).toEqual(builtinPlaneTransform('@builtin_plane_top'))
    expect(frame?.originLocal).toEqual([0, 0])
  })

  it('returns no frame for an absent or empty plane, even with remembered and stored frames', () => {
    const remembered = { plane_transform: FACE, originLocal: [4, 5] as [number, number], plane: undefined }
    const stored = FACE
    expect(sketchFrame(undefined, undefined, undefined)).toBeUndefined()
    expect(sketchFrame(undefined, undefined, '')).toBeUndefined()
    expect(sketchFrame(undefined, undefined, '   ')).toBeUndefined()
    expect(sketchFrame(undefined, remembered, undefined, stored)).toBeUndefined()
    expect(sketchFrame(undefined, remembered, '', stored)).toBeUndefined()
    expect(sketchFrame(undefined, remembered, '   ', stored)).toBeUndefined()
    expect(sketchFrame(FAILED, remembered, undefined, stored)).toBeUndefined()
    // A result that claims a frame cannot place a sketch with no plane.
    expect(sketchFrame({ plane_transform: OTHER }, remembered, undefined, stored)).toBeUndefined()
  })

  it('hides the edit_frame preview while the sketch is the open edit', () => {
    expect(sketchFrame(FAILED, undefined, FACE_QUERY, FACE, true)).toBeUndefined()
    // The same broken-plane sketch outside the edit keeps its preview.
    expect(sketchFrame(FAILED, undefined, FACE_QUERY, FACE, false))
      .toEqual({ plane_transform: FACE, originLocal: [-1, -2] })
    // A remembered frame is no preview while editing either.
    expect(sketchFrame(
      FAILED,
      { plane_transform: FACE, originLocal: [4, 5], plane: FACE_QUERY },
      FACE_QUERY,
      undefined,
      true,
    )).toBeUndefined()
  })

  it('draws an open edit from its own solve frame', () => {
    expect(sketchFrame(
      { plane_transform: OTHER, originLocal: [-1, -2] },
      undefined,
      FACE_QUERY,
      FACE,
      true,
    )).toEqual({ plane_transform: OTHER, originLocal: [-1, -2] })
  })

  it('answers nothing for a face query with no result and no memory', () => {
    // Identity here would be the spring-back: the sketch is not drawn at all.
    expect(sketchFrame(undefined, undefined, FACE_QUERY)).toBeUndefined()
    expect(sketchFrame(undefined, undefined, '@pl1')).toBeUndefined()
  })

  it('derives originLocal from the frame it returns when memory carries none', () => {
    const frame = sketchFrame(undefined, { plane_transform: FACE, plane: FACE_QUERY }, FACE_QUERY)
    // The document origin expressed in the face frame: -origin under identity.
    expect(frame?.originLocal).toEqual([-1, -2])
  })

  it('draws nothing when the remembered frame belongs to another plane', () => {
    // The user re-picked the plane and the new one does not resolve yet. The
    // old frame is a position known to be wrong, never a fallback.
    expect(sketchFrame(undefined, { plane_transform: FACE, plane: FACE_QUERY }, OTHER_FACE_QUERY))
      .toBeUndefined()
    expect(sketchFrame(FAILED, { plane_transform: FACE, plane: FACE_QUERY }, OTHER_FACE_QUERY))
      .toBeUndefined()
  })

  it('keeps the last correct frame when the same plane fails later', () => {
    // An upstream edit removed the face: the pick still names it, so the frame
    // it had is the last known correct position, not a wrong one.
    const frame = sketchFrame(
      FAILED,
      { plane_transform: FACE, originLocal: [4, 5], plane: FACE_QUERY },
      FACE_QUERY,
    )
    expect(frame).toEqual({ plane_transform: FACE, originLocal: [4, 5] })
  })

  it('treats Front, builtin_plane_front and @builtin_plane_front as one plane', () => {
    // The chip may store a legacy bare name; the frame memory must still place
    // it instead of calling the same plane a mismatch.
    const frame = sketchFrame(undefined, { plane_transform: FACE, plane: 'Front' }, '@builtin_plane_front')
    expect(frame?.plane_transform).toEqual(FACE)
    expect(sketchFrame(undefined, { plane_transform: FACE, plane: 'builtin_plane_front' }, 'Front'))
      .toEqual({ plane_transform: FACE, originLocal: [-1, -2] })
  })

  it('does not match an absent remembered plane to Front', () => {
    // An absent plane is not Front; a frame remembered without one never places
    // a sketch that has since picked another plane.
    expect(sketchFrame(
      undefined,
      { plane_transform: FACE, plane: undefined },
      '?1;@sketch0abc:flatface',
    )).toBeUndefined()
    expect(sketchFrame(undefined, { plane_transform: FACE, plane: undefined }, '@builtin_plane_front'))
      .toEqual({ plane_transform: builtinPlaneTransform('@builtin_plane_front'), originLocal: [0, 0] })
  })
})
