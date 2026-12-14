import { describe, it, expect, vi } from 'vitest'
import { followSketchScale } from '@/components/Viewport/followSketchScale'
import type { PartDoc, SketchData } from '@/types/cad'

const sketchDoc = (plane = '@builtin_plane_front'): PartDoc => ({
  version: 1,
  kind: 'part',
  features: [{ id: 'sk1', kind: 'sketch', plane }],
} as unknown as PartDoc)

const frontResult = (): Record<string, SketchData> => ({
  sk1: {
    solved: {},
    plane_transform: { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [0, 0, 0] },
  },
})

const topResult = (): Record<string, SketchData> => ({
  sk1: {
    solved: {},
    plane_transform: { rotation: [1, 0, 0, 0, 0, -1, 0, 1, 0], origin: [0, 0, 0] },
  },
})

const fakeViewport = () => ({ scaleCameraAbout: vi.fn() })

describe('followSketchScale', () => {
  it('lifts the sketch-local centre through the front frame and scales once', () => {
    const viewport = fakeViewport()
    followSketchScale(viewport, sketchDoc(), frontResult(), undefined, 'sk1', 10, [5, -2])
    expect(viewport.scaleCameraAbout).toHaveBeenCalledTimes(1)
    expect(viewport.scaleCameraAbout).toHaveBeenCalledWith(10, [5, -2, 0])
  })

  it('uses the sketch plane frame (top plane local y runs along world -z)', () => {
    const viewport = fakeViewport()
    followSketchScale(viewport, sketchDoc('@builtin_plane_top'), topResult(), undefined, 'sk1', 4, [3, 2])
    expect(viewport.scaleCameraAbout).toHaveBeenCalledWith(4, [3, 0, -2])
  })

  it('falls back to the builtin the sketch names when no solve frame landed yet', () => {
    const viewport = fakeViewport()
    followSketchScale(viewport, sketchDoc('@builtin_plane_top'), undefined, undefined, 'sk1', 4, [3, 2])
    expect(viewport.scaleCameraAbout).toHaveBeenCalledWith(4, [3, 0, -2])
  })

  it('does not use an edit_frame preview while the sketch is the open edit', () => {
    const viewport = fakeViewport()
    const face = { rotation: [1, 0, 0, 0, 0, -1, 0, 1, 0], origin: [0, 0, 5] }
    const doc = {
      version: 1,
      kind: 'part',
      features: [{ id: 'sk1', kind: 'sketch', plane: '?face-1', edit_frame: face }],
    } as unknown as PartDoc
    followSketchScale(viewport, doc, undefined, undefined, 'sk1', 10, [0, 0])
    expect(viewport.scaleCameraAbout).not.toHaveBeenCalled()
  })

  it('is an intentional no-op without a viewport, a sketch, or a resolvable frame', () => {
    const viewport = fakeViewport()
    followSketchScale(null, sketchDoc(), frontResult(), undefined, 'sk1', 10, [0, 0])
    followSketchScale(viewport, sketchDoc(), frontResult(), undefined, 'missing', 10, [0, 0])
    // A face sketch with no solve and no remembered frame has no builtin
    // fallback, so there is no centre to lift into world.
    followSketchScale(viewport, sketchDoc('?face-1'), undefined, undefined, 'sk1', 10, [0, 0])
    expect(viewport.scaleCameraAbout).not.toHaveBeenCalled()
  })
})
