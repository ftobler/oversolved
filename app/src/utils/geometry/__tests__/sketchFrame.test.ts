import { describe, it, expect } from 'vitest'
import { builtinPlaneTransform } from '@/utils/geometry/partSnapProjection'
import { sketchFrame } from '@/utils/geometry/sketchFrame'
import type { PlaneTransform } from '@/types/cad'

const FACE: PlaneTransform = {
  rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  origin: [1, 2, 3],
}

const OTHER: PlaneTransform = {
  rotation: [0, 1, 0, -1, 0, 0, 0, 0, 1],
  origin: [9, 9, 9],
}

describe('sketchFrame', () => {
  it('uses this solve frame over the remembered one', () => {
    const frame = sketchFrame(
      { plane_transform: OTHER, originLocal: [-1, -2] },
      { plane_transform: FACE, originLocal: [4, 5] },
      '?1;@sketch0abc:flatface',
    )
    expect(frame).toEqual({ plane_transform: OTHER, originLocal: [-1, -2] })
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
