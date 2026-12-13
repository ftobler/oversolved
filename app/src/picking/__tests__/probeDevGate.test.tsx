// @vitest-environment jsdom

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import type { EdgeData, Mesh3D } from '@/types/cad'

// The probe is a dev affordance: a production build installs no bridge, so it
// must not pay for the marks either. The gate is `isDevBuild`, so pinning it
// false is the only way to prove the publishers stay silent.
vi.mock('@/kernel/isDevBuild', () => ({
  isDevBuild: () => false,
  isDevOrTestBuild: () => false,
}))

import { IdPipeline } from '../IdPipeline'
import { setLivePipeline } from '../IdPipelineContext'
import { useFaceIdRegistration } from '../useFaceIdRegistration'
import { useEdgeIdRegistration } from '../useEdgeIdRegistration'
import { useVertexIdRegistration } from '../useVertexIdRegistration'
import { usePlaneIdRegistration } from '../usePlaneIdRegistration'
import { getSceneProbe, resetSceneProbeStore } from '../sceneProbeStore'

const MESH: Mesh3D = {
  vertices: [[0, 0, 0], [10, 0, 0], [10, 10, 0]],
  faces: [[0, 1, 2]],
  triangle_to_face: [0],
  face_queries: ['face@a'],
}
const EDGES: EdgeData[] = [{ kind: 'line', start: [0, 0, 0], end: [10, 0, 0] }]

let pipeline: IdPipeline

beforeEach(() => {
  resetSceneProbeStore()
  pipeline = new IdPipeline({ width: 64, height: 64 })
  setLivePipeline(pipeline)
})

afterEach(() => {
  cleanup()
  setLivePipeline(null)
  pipeline.dispose()
})

describe('probe publication in a production build', () => {
  it('publishes no B-rep or plane marks, while still registering every layer', () => {
    renderHook(() => useFaceIdRegistration({ featureId: 'f1', partId: 'b1', mesh: MESH }))
    renderHook(() => useEdgeIdRegistration({
      featureId: 'f1', partId: 'b1', edges: EDGES, edgeQueries: ['edge@a'],
    }))
    renderHook(() => useVertexIdRegistration({
      featureId: 'f1', partId: 'b1',
      vertices: [[0, 0, 0], [10, 0, 0]], vertexQueries: ['vertex@a', 'vertex@b'],
    }))
    renderHook(() => usePlaneIdRegistration({ selectionId: '@builtin_plane_top', size: 20 }))

    expect(getSceneProbe().pickables).toEqual([])
    // Picking is production behaviour; only the probe publication is gated.
    expect(pipeline.faceLayer.partCount()).toBe(1)
    expect(pipeline.edgeLayer.partCount()).toBe(1)
    expect(pipeline.vertexLayer.partCount()).toBe(1)
    expect(pipeline.planeLayer.partCount()).toBe(1)
  })
})
