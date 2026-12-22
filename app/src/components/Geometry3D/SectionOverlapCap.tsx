import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { COLOR_ERROR } from '@/components/Geometry3D/constants'
import {
  buildSectionOverlapClearMaterial,
  buildSectionOverlapFillMaterial,
  placeSectionCapQuad,
  SECTION_OVERLAP_CLEAR_ORDER,
  SECTION_OVERLAP_FILL_ORDER,
} from '@/components/Geometry3D/sectionCaps'
import { useMarkColor } from '@/components/Viewport/markColor'
import { SECTION_CAP_SIZE } from '@/viewport/sectionPlane'
import { useSectionActive } from '@/viewport/useSection'

/**
 * Paints the cut face red where two or more solids overlap. Mounted once per
 * scene, outside any posed group; every body's SectionCap adds its solids to the
 * count between this component's clear and its fill.
 *
 * The clear is a draw of its own: the last body cap's clear after its fill is
 * skipped when that quad is frustum-culled. Neither mesh here may be culled, for
 * the same reason.
 */
export default function SectionOverlapCap() {
  const active = useSectionActive()
  const color = useMarkColor(COLOR_ERROR)
  const [clearMaterial] = useState(buildSectionOverlapClearMaterial)
  const [fillMaterial] = useState(buildSectionOverlapFillMaterial)
  const [quadGeometry] = useState(() => new THREE.PlaneGeometry(SECTION_CAP_SIZE, SECTION_CAP_SIZE))
  const quadRef = useRef<THREE.Mesh>(null)

  useEffect(() => {
    fillMaterial.uniforms.uColor.value.copy(color)
  }, [fillMaterial, color])

  useEffect(() => () => {
    clearMaterial.dispose()
    fillMaterial.dispose()
    quadGeometry.dispose()
  }, [clearMaterial, fillMaterial, quadGeometry])

  if (!active) return null

  return (
    <>
      <mesh
        geometry={quadGeometry}
        material={clearMaterial}
        renderOrder={SECTION_OVERLAP_CLEAR_ORDER}
        frustumCulled={false}
        onBeforeRender={renderer => { renderer.clearStencil() }}
        raycast={() => undefined}
      />
      <mesh
        ref={quadRef}
        geometry={quadGeometry}
        material={fillMaterial}
        renderOrder={SECTION_OVERLAP_FILL_ORDER}
        frustumCulled={false}
        onBeforeRender={() => { if (quadRef.current) placeSectionCapQuad(quadRef.current) }}
        onAfterRender={renderer => { renderer.clearStencil() }}
        raycast={() => undefined}
      />
    </>
  )
}
