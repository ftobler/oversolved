// Screen-space axis math shared by the feature-edit arrows and the section
// plane's offset arrow: map the cursor onto a world ray and a 3D axis.
import { useCallback, useRef } from 'react'
import * as THREE from 'three'
import { useThree } from '@react-three/fiber'
import { closestParamOnAxis, type Ray } from '@/utils/gizmoMath'

export interface AxisDragTools {
  // The world ray under a pointer position, or null when the canvas has no
  // measurable size.
  rayFrom: (clientX: number, clientY: number) => Ray | null
  // The axis parameter under the cursor, or null when the pointer rays past it.
  cursorAxisParam: (e: PointerEvent, axisPoint: [number, number, number], axisDir: [number, number, number]) => number | null
}

export function useAxisDrag(): AxisDragTools {
  const { camera, gl } = useThree()
  const raycasterRef = useRef(new THREE.Raycaster())

  const rayFrom = useCallback((clientX: number, clientY: number): Ray | null => {
    const rect = gl.domElement.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null
    const ndc = {
      x: ((clientX - rect.left) / rect.width) * 2 - 1,
      y: -((clientY - rect.top) / rect.height) * 2 + 1,
    }
    const rc = raycasterRef.current
    rc.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera)
    const o = rc.ray.origin
    const d = rc.ray.direction
    return { origin: [o.x, o.y, o.z], direction: [d.x, d.y, d.z] }
  }, [camera, gl])

  const cursorAxisParam = useCallback((
    e: PointerEvent,
    axisPoint: [number, number, number],
    axisDir: [number, number, number],
  ): number | null => {
    const ray = rayFrom(e.clientX, e.clientY)
    if (!ray) return null
    return closestParamOnAxis(ray, axisPoint, axisDir)
  }, [rayFrom])

  return { rayFrom, cursorAxisParam }
}
