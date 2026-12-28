// A part registered with an anchor is given in pixels: the layer sizes it from
// the camera it is about to render with, and leaves every other part alone.
import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { IdRegistry } from '../IdRegistry'
import { EdgeIdLayer } from '../EdgeIdLayer'
import { FaceIdLayer } from '../FaceIdLayer'

type Anchor = [number, number, number]

const edge = {
  make: (registry: IdRegistry) => new EdgeIdLayer(registry),
  register: (layer: EdgeIdLayer | FaceIdLayer, partKey: string, anchor?: Anchor) =>
    (layer as EdgeIdLayer).registerPart({
      partKey, anchor, segmentPositions: new Float32Array([0, 0, 0, 10, 0, 0]),
      segmentToEdge: [0], edgeQueries: [partKey],
    }),
}
const face = {
  make: (registry: IdRegistry) => new FaceIdLayer(registry),
  register: (layer: EdgeIdLayer | FaceIdLayer, partKey: string, anchor?: Anchor) =>
    (layer as FaceIdLayer).registerPart({
      partKey, anchor, positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
      triangleToFace: [0], faceQueries: [partKey],
    }),
}

function cameraAt(zoom: number): THREE.OrthographicCamera {
  const camera = new THREE.OrthographicCamera(-50, 50, 50, -50)
  camera.zoom = zoom
  camera.updateProjectionMatrix()
  return camera
}

/** World positions of each registered mesh's second vertex, in scene order. */
function secondVertices(layer: EdgeIdLayer | FaceIdLayer): number[][] {
  layer.scene.updateMatrixWorld()
  return layer.scene.children.map(child => {
    const mesh = child as THREE.Mesh
    return new THREE.Vector3()
      .fromBufferAttribute(mesh.geometry.getAttribute('position'), 1)
      .applyMatrix4(mesh.matrixWorld)
      .toArray()
  })
}

describe.each([['edges', edge], ['faces', face]])('screen-sized parts among %s', (_name, kind) => {
  it('follow the rendering camera around their anchor, beside world-sized parts', () => {
    const layer = kind.make(new IdRegistry())
    kind.register(layer, 'world')
    kind.register(layer, 'pixels', [100, 20, 3])
    layer.onBeforeRender(100, 100, 1, cameraAt(4))
    expect(secondVertices(layer)).toEqual([[10, 0, 0], [102.5, 20, 3]])
    layer.onBeforeRender(100, 100, 1, cameraAt(0.5))
    expect(secondVertices(layer)).toEqual([[10, 0, 0], [120, 20, 3]])
    layer.dispose()
  })

  it('keep their size on a denser display, where a pixel is still a CSS pixel', () => {
    const layer = kind.make(new IdRegistry())
    kind.register(layer, 'pixels', [0, 0, 0])
    layer.onBeforeRender(200, 200, 2, cameraAt(4))
    expect(secondVertices(layer)).toEqual([[2.5, 0, 0]])
    layer.dispose()
  })

  it('replace the previous part with nothing when the anchor is not finite', () => {
    const registry = new IdRegistry()
    const layer = kind.make(registry)
    kind.register(layer, 'pixels', [0, 0, 0])
    kind.register(layer, 'pixels', [NaN, 0, 0])
    expect(layer.partCount()).toBe(0)
    expect(layer.scene.children).toHaveLength(0)
    expect(registry.size()).toBe(0)
  })
})
