// The bridge from a THREE camera to the ring drag's screen-space sample. Both
// editors build their ring input through this, so its two facts are pinned
// here: the canvas pixel frame (y down, rect-relative) and which way the camera
// looks.
import { describe, it, expect } from 'vitest'
import * as THREE from 'three'
import { ringScreenSample } from '@/components/Viewport/ringScreen'

function cameraAt(position: [number, number, number], lookAt: [number, number, number] = [0, 0, 0]) {
  const camera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
  camera.position.set(...position)
  camera.up.set(0, 1, 0)
  camera.lookAt(...lookAt)
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld(true)
  return camera
}

// The only thing the bridge reads off the canvas is its rect, so a stand-in is
// enough and keeps this file in the node environment.
function canvasWith(rect: { left: number; top: number; width: number; height: number }): HTMLCanvasElement {
  return { getBoundingClientRect: () => rect } as unknown as HTMLCanvasElement
}

describe('ringScreenSample', () => {
  it('projects into canvas pixels with y down, relative to the canvas rect', () => {
    const camera = cameraAt([0, 0, 100])
    const sample = ringScreenSample(camera, canvasWith({ left: 20, top: 10, width: 800, height: 600 }), 420, 310)!

    // One world unit is one pixel at this frustum. The rect's origin shifts the
    // frame, so the pointer at (420, 310) is (400, 300) inside a canvas whose
    // centre is also (400, 300): the pivot sits under the cursor.
    expect(sample.cursor).toEqual([400, 300])
    expect(sample.project([0, 0, 0])).toEqual([400, 300])
    expect(sample.project([100, 0, 0])![0]).toBeCloseTo(500, 6)
    expect(sample.project([0, 100, 0])![1]).toBeCloseTo(200, 6)
  })

  it('reports the camera forward direction, which decides the swing sign', () => {
    const gl = canvasWith({ left: 0, top: 0, width: 800, height: 600 })
    const ahead = ringScreenSample(cameraAt([0, 0, 100]), gl, 0, 0)!.viewForward
    expect(ahead[2]).toBe(-1)
    expect(Math.abs(ahead[0])).toBeLessThan(1e-12)
    expect(Math.abs(ahead[1])).toBeLessThan(1e-12)
    expect(ringScreenSample(cameraAt([0, 0, -100]), gl, 0, 0)!.viewForward[2]).toBe(1)
  })

  it('has no sample for a canvas with no measurable size', () => {
    const camera = cameraAt([0, 0, 100])
    expect(ringScreenSample(camera, canvasWith({ left: 0, top: 0, width: 0, height: 0 }), 0, 0)).toBeNull()
  })
})
