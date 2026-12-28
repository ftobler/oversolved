import { useEffect, useState } from 'react'
import * as THREE from 'three'
import { useFrame } from '@react-three/fiber'
import { useIdPipeline } from '@/picking'
import { buildPointMarkMaterial } from './IdDebugOverlayMaterial'
import { syncPointMarks } from './idDebugPointSync'

/**
 * The sketch points, the origin and the label marks of the collision view. In
 * the ID picture each is a single pixel, which is lost in the line of its
 * entity, so a pickable point looked as if it were missing. This draws in the
 * debug view only; the ID picture and the pick reach do not change.
 */
export default function IdDebugPointMarks() {
  const pipeline = useIdPipeline()
  const [group] = useState(() => new THREE.Group())
  const [material] = useState(buildPointMarkMaterial)

  useEffect(() => () => { group.clear(); material.dispose() }, [group, material])

  // Before the draw of every frame, so a geometry its layer disposed is never
  // drawn again.
  useFrame(({ gl }) => {
    if (pipeline) syncPointMarks(group, pipeline, material, gl.getPixelRatio())
    else group.clear()
  })

  return <primitive object={group} />
}
