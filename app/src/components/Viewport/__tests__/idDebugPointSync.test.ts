import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { IdPipeline } from '@/picking'
import { DEBUG_POINT_MARK_PX, syncPointMarks } from '../idDebugPointSync'
import { buildPointMarkMaterial } from '../IdDebugOverlayMaterial'

describe('collision view point marks', () => {
  it('draws every point pick as a square, over the layers\' own geometry, and leaves the ID pass alone', () => {
    const pipeline = new IdPipeline({ width: 16, height: 16 })
    pipeline.sketchVertexLayer.registerPart({
      partKey: 'S1', vertices: [[1, 2, 0], [3, 4, 0]], vertexQueries: ['vertex:S1:l:start', 'vertex:S1:l:end'],
    })
    pipeline.originLayer.registerPart({
      partKey: '@builtin_origin', vertices: [[0, 0, 0]], vertexQueries: ['@builtin_origin'],
    })
    const idMesh = pipeline.sketchVertexLayer.scene.children[0] as THREE.Points
    const idMaterial = idMesh.material as THREE.ShaderMaterial

    const group = new THREE.Group()
    const material = buildPointMarkMaterial()
    syncPointMarks(group, pipeline, material, 2)

    expect(group.children).toHaveLength(2)
    const marks = group.children[0] as THREE.Points
    expect(marks.geometry).toBe(idMesh.geometry)
    // Device pixels, so the square keeps its CSS size on a dense display.
    expect(material.uniforms.uSize.value).toBe(2 * DEBUG_POINT_MARK_PX)
    expect(DEBUG_POINT_MARK_PX).toBeGreaterThan(1)
    expect(material.vertexShader).toContain('gl_PointSize = uSize')

    // The ID picture itself still marks one pixel, with its own mesh and material.
    expect(pipeline.sketchVertexLayer.scene.children).toEqual([idMesh])
    expect(idMesh.material).toBe(idMaterial)
    expect(idMaterial.vertexShader).toContain('gl_PointSize = 1.0')
    material.dispose()
    pipeline.dispose()
  })

  it('follows registration and never keeps a geometry its layer disposed', () => {
    const pipeline = new IdPipeline({ width: 16, height: 16 })
    const group = new THREE.Group()
    const material = buildPointMarkMaterial()
    const register = (x: number) => pipeline.sketchVertexLayer.registerPart({
      partKey: 'S1', vertices: [[x, 0, 0]], vertexQueries: ['vertex:S1:p:xy'],
    })
    register(1)
    syncPointMarks(group, pipeline, material)
    const first = group.children[0]
    syncPointMarks(group, pipeline, material)
    expect(group.children[0]).toBe(first)

    register(2)
    syncPointMarks(group, pipeline, material)
    expect(group.children).toHaveLength(1)
    expect(group.children[0]).not.toBe(first)

    pipeline.sketchVertexLayer.unregisterPart('S1')
    syncPointMarks(group, pipeline, material)
    expect(group.children).toHaveLength(0)
    material.dispose()
    pipeline.dispose()
  })
})
