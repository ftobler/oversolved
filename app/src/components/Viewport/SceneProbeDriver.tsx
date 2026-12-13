import { useCallback, useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
  cameraPoseChanged, createCameraPose, recordCameraPoseInto, type CameraPoseSnapshot,
} from '@/picking/cameraPose'
import { probeCameraFrom } from '@/picking/sceneProbe'
import {
  publishProbeCamera, publishProbeCanvas, setProbePickResolver,
} from '@/picking/sceneProbeStore'
import { getLivePipeline } from '@/picking/IdPipelineContext'
import { PART_EDITOR_CONSUMED_LAYERS } from '@/components/Viewport/idDispatch/useIdBufferPointerDispatch'
import { effectiveAllowedLayers } from '@/registry/toolPickConfig'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'

/**
 * Publishes the live camera pose and canvas size to the scene probe. Mounted
 * inside the Canvas next to IdPickingDriver.
 *
 * On change, never per frame: the pose is compared exactly like the ID
 * pipeline's own staleness check (world AND projection matrix, so a pure
 * orthographic wheel-zoom counts), and the store additionally no-ops an equal
 * publish. `camera.updateMatrixWorld()` keeps that comparison same-frame: the
 * renderer would otherwise only refresh the matrix after useFrame callbacks
 * have run, costing one frame of publish latency on every orbit step.
 *
 * It also registers the probe's real pick resolver: `pickAt` runs the same
 * `resolveAllSync` the click dispatch runs, with the active tool's own
 * allowed-layer filter, so a probe read answers "what would a click here
 * select" instead of ranking the marks the probe publishes. The resolver holds
 * the renderer, which is why it lives here and not in the store.
 */
export default function SceneProbeDriver() {
  const camera = useThree(state => state.camera)
  const size = useThree(state => state.size)
  const gl = useThree(state => state.gl)
  const lastPose = useRef<CameraPoseSnapshot | null>(null)

  // The canvas's own client origin moves with the layout (a panel opening), so
  // it is read where the size is published: before the first frame from the
  // effect, and every rendered frame after it. The store no-ops an equal
  // publish, so a still layout costs one rect read per drawn frame.
  const publishCanvas = useCallback(() => {
    const rect = gl.domElement.getBoundingClientRect()
    publishProbeCanvas(rect.width, rect.height, rect.left, rect.top)
  }, [gl])

  useEffect(() => {
    publishCanvas()
  }, [publishCanvas, size.width, size.height])

  useEffect(() => setProbePickResolver({
    measure: () => {
      const el = gl.domElement
      const rect = el.getBoundingClientRect()
      return {
        cssWidth: rect.width,
        cssHeight: rect.height,
        bufferWidth: el.width,
        bufferHeight: el.height,
      }
    },
    resolveAll: devicePoint => {
      const pipeline = getLivePipeline()
      if (!pipeline) return null
      // The same filter the click dispatch and the id readout use: a tool that
      // cannot pick a layer must not see it in an aim check either.
      const allowedLayers = effectiveAllowedLayers(
        PART_EDITOR_CONSUMED_LAYERS, useSketchEditorStore.getState().activeTool)
      return pipeline.resolveAllSync(gl, devicePoint, { allowedLayers })
    },
  }), [gl])

  // The viewport unmounted: a stale camera would make every later probe read
  // project through a canvas nobody is looking at.
  useEffect(() => () => publishProbeCamera(null), [])

  useFrame(() => {
    publishCanvas()
    camera.updateMatrixWorld()
    if (!lastPose.current) {
      lastPose.current = createCameraPose()
      recordCameraPoseInto(lastPose.current, camera)
      publishProbeCamera(probeCameraFrom(camera))
      return
    }
    if (!cameraPoseChanged(lastPose.current, camera)) return
    recordCameraPoseInto(lastPose.current, camera)
    publishProbeCamera(probeCameraFrom(camera))
  })

  return null
}
