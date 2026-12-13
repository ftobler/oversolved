// @vitest-environment node

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { cssPointToDevicePoint, pickAtCssPoint, type PickCanvasSize } from '../probePickAt'
import type { ResolvedHit } from '../IdResolver'
import {
  probePickAt, probeSourceKeys, resetSceneProbeStore, setProbePickResolver,
} from '../sceneProbeStore'

/**
 * `pickAt` is the probe's occlusion-aware answer: it asks the real resolver, not
 * the probe's own mark ranking. These tests pin the one conversion it owns
 * (canvas-relative CSS pixels to the resolver's device pixels) and the shape it
 * hands back, with a fake resolver standing in for the GL readback.
 */

const CANVAS: PickCanvasSize = {
  cssWidth: 800, cssHeight: 600, bufferWidth: 1600, bufferHeight: 1200,
}

const HITS: ResolvedHit[] = [
  { id: 7, layer: 'vertex', entityKey: 'edge@A', pickKey: 'b1/f1#vertex#3', distancePx: 1.5 },
  { id: 4, layer: 'face', entityKey: 'face@A', distancePx: 2.25 },
]

describe('cssPointToDevicePoint', () => {
  it('scales canvas-relative CSS pixels by the drawing buffer ratio', () => {
    expect(cssPointToDevicePoint({ x: 100, y: 50 }, CANVAS)).toEqual({ x: 200, y: 100 })
  })

  it('falls back to one device pixel per CSS pixel for an unmeasured canvas', () => {
    expect(cssPointToDevicePoint({ x: 100, y: 50 }, {
      cssWidth: 0, cssHeight: 0, bufferWidth: 0, bufferHeight: 0,
    })).toEqual({ x: 100, y: 50 })
  })
})

describe('pickAtCssPoint', () => {
  it('asks the resolver at the device pixel and keeps its order', () => {
    const resolveAll = vi.fn(() => HITS)
    const hits = pickAtCssPoint({ x: 400, y: 300 }, CANVAS, resolveAll)
    expect(resolveAll).toHaveBeenCalledWith({ x: 800, y: 600 })
    expect(hits).toEqual([
      { id: 7, pickKey: 'b1/f1#vertex#3', entityKey: 'edge@A', layer: 'vertex', distanceDevicePx: 1.5 },
      // A layer that mints no per-primitive key reports none.
      { id: 4, entityKey: 'face@A', layer: 'face', distanceDevicePx: 2.25 },
    ])
  })

  it('answers null when there is no resolver to ask', () => {
    expect(pickAtCssPoint({ x: 1, y: 2 }, CANVAS, () => null)).toBeNull()
  })

  it('answers an empty list when the resolver found nothing', () => {
    expect(pickAtCssPoint({ x: 1, y: 2 }, CANVAS, () => [])).toEqual([])
  })
})

describe('probe store pick resolver', () => {
  beforeEach(() => {
    resetSceneProbeStore()
  })

  it('answers null while no viewport has registered a resolver', () => {
    expect(probePickAt(400, 300)).toBeNull()
  })

  it('runs the registered resolver at the converted point', () => {
    const resolveAll = vi.fn(() => HITS)
    setProbePickResolver({ measure: () => CANVAS, resolveAll })
    expect(probePickAt(400, 300)?.map(h => h.entityKey)).toEqual(['edge@A', 'face@A'])
    expect(resolveAll).toHaveBeenCalledWith({ x: 800, y: 600 })
  })

  it('clears the resolver through its uninstall, but not a successor', () => {
    const uninstall = setProbePickResolver({ measure: () => CANVAS, resolveAll: () => HITS })
    const successor = { measure: () => CANVAS, resolveAll: () => [] }
    setProbePickResolver(successor)
    // The stale unmount must not delete the resolver that replaced it.
    uninstall()
    expect(probePickAt(1, 1)).toEqual([])
    const clear = setProbePickResolver(successor)
    clear()
    expect(probePickAt(1, 1)).toBeNull()
  })

  it('forgets the resolver on a store reset', () => {
    setProbePickResolver({ measure: () => CANVAS, resolveAll: () => HITS })
    resetSceneProbeStore()
    expect(probePickAt(1, 1)).toBeNull()
  })

  it('keeps the per-class source keys distinct', () => {
    const keys = [
      probeSourceKeys.face('f1/b1'),
      probeSourceKeys.edge('f1/b1'),
      probeSourceKeys.referenceEdge('f1/b1'),
      probeSourceKeys.vertex('f1/b1'),
      probeSourceKeys.plane('@builtin_plane_top'),
    ]
    expect(new Set(keys).size).toBe(keys.length)
  })
})
