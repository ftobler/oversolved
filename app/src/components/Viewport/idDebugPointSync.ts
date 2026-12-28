import * as THREE from 'three'
import type { IdPipeline } from '@/picking'
import { RENDER_ORDER_ID_DEBUG } from '@/utils/core/partColors'

/** Side of the square a point pick is shown as, in CSS pixels. */
export const DEBUG_POINT_MARK_PX = 5

/**
 * Make `group` hold one square-drawing Points per registered part of the layers
 * that mark a point with one pixel. The geometry is the layer's own, so a mark
 * is shown exactly where and exactly as long as it is registered.
 */
export function syncPointMarks(group: THREE.Group, pipeline: IdPipeline, material: THREE.ShaderMaterial, pixelRatio = 1): void {
  material.uniforms.uSize.value = DEBUG_POINT_MARK_PX * pixelRatio
  const geometries = [pipeline.sketchVertexLayer, pipeline.originLayer, pipeline.dimensionLabelLayer]
    .flatMap(layer => layer.partGeometries())
  const unchanged = geometries.length === group.children.length
    && geometries.every((geometry, i) => (group.children[i] as THREE.Points).geometry === geometry)
  if (unchanged) return
  group.clear()
  for (const geometry of geometries) {
    const marks = new THREE.Points(geometry, material)
    marks.frustumCulled = false
    marks.renderOrder = RENDER_ORDER_ID_DEBUG + 1  // over the full-screen ID picture
    marks.raycast = () => undefined
    group.add(marks)
  }
}
