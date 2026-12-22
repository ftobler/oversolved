import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { SECTION_CAP_SIZE } from '@/viewport/sectionPlane'
import {
  buildSectionCapFillMaterial,
  buildSectionCapStencilMaterial,
  orientSectionCapCount,
  placeSectionCapQuad,
  SECTION_OVERLAP_COUNT_ORDER,
  sectionCapRenderOrders,
} from '@/components/Geometry3D/sectionCaps'

interface SectionCapProps {
  // The body's own surface geometry. The stencil passes draw the same triangles
  // the body does, so the cut silhouette matches the visible solid exactly.
  geometry: THREE.BufferGeometry
  color: string
  enabled: boolean
  // Stable position of this body in the render list. Each body owns a band of
  // three render orders so its count, decrement and fill cannot interleave
  // with another body's.
  band?: number
  // Whether this body claims material for the red overlap mark. Off for a body
  // the open edit is about to consume: a cut's tool overlaps its target by
  // design.
  countOverlap?: boolean
}

type BeforeRender = THREE.Object3D['onBeforeRender']

const orientCount: BeforeRender = (_renderer, _scene, camera, _geometry, material) => {
  orientSectionCapCount(material, camera)
}

const clearThenOrientCount: BeforeRender = (renderer, scene, camera, geometry, material, group) => {
  renderer.clearStencil()
  orientCount(renderer, scene, camera, geometry, material, group)
}

/**
 * One body's stencil cap. Mounted inside the body's group only while a section
 * is on, and rendered after the body. `onBeforeRender` clears the stencil for
 * this body and `onAfterRender` clears it again, so bodies cannot accumulate a
 * count from each other.
 *
 * The same two count materials then draw once more, above every band and
 * without a clear, into the scene-wide count SectionOverlapCap reads.
 */
export default function SectionCap({ geometry, color, enabled, band = 0, countOverlap = true }: SectionCapProps) {
  const [backOrder, frontOrder, fillOrder] = sectionCapRenderOrders(band)
  const [backMaterial] = useState(() => buildSectionCapStencilMaterial(THREE.BackSide))
  const [frontMaterial] = useState(() => buildSectionCapStencilMaterial(THREE.FrontSide))
  const [fillMaterial] = useState(() => buildSectionCapFillMaterial(color))
  const [quadGeometry] = useState(() => new THREE.PlaneGeometry(SECTION_CAP_SIZE, SECTION_CAP_SIZE))
  const quadRef = useRef<THREE.Mesh>(null)

  // The fill wears the body's current colour; a part colour edit repaints the
  // cap without rebuilding the stencil materials.
  useEffect(() => {
    fillMaterial.uniforms.uColor.value.set(color)
  }, [fillMaterial, color])

  useEffect(() => () => {
    backMaterial.dispose()
    frontMaterial.dispose()
    fillMaterial.dispose()
    quadGeometry.dispose()
  }, [backMaterial, frontMaterial, fillMaterial, quadGeometry])

  if (!enabled) return null

  return (
    <group>
      <mesh
        geometry={geometry}
        material={backMaterial}
        renderOrder={backOrder}
        onBeforeRender={clearThenOrientCount}
      />
      <mesh
        geometry={geometry}
        material={frontMaterial}
        renderOrder={frontOrder}
        onBeforeRender={orientCount}
      />
      <mesh
        ref={quadRef}
        geometry={quadGeometry}
        material={fillMaterial}
        renderOrder={fillOrder}
        onBeforeRender={() => { if (quadRef.current) placeSectionCapQuad(quadRef.current) }}
        onAfterRender={renderer => { renderer.clearStencil() }}
        raycast={() => undefined}
      />
      {countOverlap && [backMaterial, frontMaterial].map(material => (
        <mesh
          key={material.uuid}
          geometry={geometry}
          material={material}
          renderOrder={SECTION_OVERLAP_COUNT_ORDER}
          onBeforeRender={orientCount}
          raycast={() => undefined}
        />
      ))}
    </group>
  )
}
