import { describe, it, expect, vi } from 'vitest'
import { followSketchScale } from '@/components/Viewport/followSketchScale'
import type { PartDoc } from '@/types/cad'

const sketchDoc = (plane = '@builtin_plane_front'): PartDoc => ({
  version: 1,
  kind: 'part',
  features: [{ id: 'sk1', kind: 'sketch', plane }],
} as unknown as PartDoc)

const fakeViewport = () => ({ scaleCameraAbout: vi.fn() })

describe('followSketchScale', () => {
  it('lifts the sketch-local centre through the front frame and scales once', () => {
    const viewport = fakeViewport()
    followSketchScale(viewport, sketchDoc(), undefined, undefined, 'sk1', 10, [5, -2])
    expect(viewport.scaleCameraAbout).toHaveBeenCalledTimes(1)
    expect(viewport.scaleCameraAbout).toHaveBeenCalledWith(10, [5, -2, 0])
  })

  it('uses the sketch plane frame (top plane local y runs along world -z)', () => {
    const viewport = fakeViewport()
    followSketchScale(viewport, sketchDoc('@builtin_plane_top'), undefined, undefined, 'sk1', 4, [3, 2])
    expect(viewport.scaleCameraAbout).toHaveBeenCalledWith(4, [3, 0, -2])
  })

  it('is an intentional no-op without a viewport, a sketch, or a resolvable frame', () => {
    const viewport = fakeViewport()
    followSketchScale(null, sketchDoc(), undefined, undefined, 'sk1', 10, [0, 0])
    followSketchScale(viewport, sketchDoc(), undefined, undefined, 'missing', 10, [0, 0])
    // A face sketch with no solve and no remembered frame has no builtin
    // fallback, so there is no centre to lift into world.
    followSketchScale(viewport, sketchDoc('?face-1'), undefined, undefined, 'sk1', 10, [0, 0])
    expect(viewport.scaleCameraAbout).not.toHaveBeenCalled()
  })
})
