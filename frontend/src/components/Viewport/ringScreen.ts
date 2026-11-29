// The one bridge from a THREE camera to the ring drag's screen-space law: the
// pointer in canvas pixels, a projector for the ring's centre, and the camera's
// forward direction. Both the assembly triad and the section plane's rings call
// this, so they measure their swings the same way.
//
// The projector maps into the canvas's own CSS pixels (y down) rather than NDC,
// because that is the frame the dead zone and the ring's pixel radius are
// expressed in.
import * as THREE from 'three'
import type { RingScreenInput } from '@/utils/ringDrag'

const forward = new THREE.Vector3()
const scratch = new THREE.Vector3()

export function ringScreenSample(
  camera: THREE.Camera,
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): RingScreenInput | null {
  const rect = canvas.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return null
  camera.getWorldDirection(forward)
  return {
    cursor: [clientX - rect.left, clientY - rect.top],
    project: (point) => {
      scratch.set(point[0], point[1], point[2]).project(camera)
      if (!Number.isFinite(scratch.x) || !Number.isFinite(scratch.y)) return null
      return [((scratch.x + 1) / 2) * rect.width, ((1 - scratch.y) / 2) * rect.height]
    },
    viewForward: [forward.x, forward.y, forward.z],
  }
}
