// @vitest-environment jsdom
// R1, the reported desync: a frame renders the ID buffer clean, then a passive
// registration effect marks it dirty with no frame behind it. Every later
// resolve answers null and hover keeps its last highlight until an unrelated
// store write. This harness is a fake demand loop: a frame runs only when the
// pipeline asked for one. The project tool's arm/disarm cycle is the case that
// carries no instance or store change of its own, which is the report's
// "known to happen on projection picking".
import { describe, it, expect, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import * as THREE from 'three'
import type { ActiveTool } from '@/types/cad'
import { IdPipeline } from '../IdPipeline'
import { setLivePipeline, useIdPipeline } from '../IdPipelineContext'
import { useRegisteredPart } from '../idRegistrationUtils'
import { sketchPickRegistrationEnabled } from '@/registry/toolPickConfig'
import { IdImage } from './pickCanvasHarness'

const SIZE = 32
const SKETCH_ID = 'S1'
const QUERY = 'entity:S1:L1'
const PIXEL = 16
const CURSOR = { x: PIXEL + 0.5, y: PIXEL + 0.5 }
const CAMERA = new THREE.Camera()

/**
 * A demand-driven stand-in for the viewport: one frame per requested frame,
 * no GL. `frameOnce` is the frame R3F would have drawn from the instance change
 * or store write that preceded the registration effect; `runRequested` is the
 * loop responding to the pipeline's own requests.
 */
class DemandLoop {
  private pending = 0
  private readonly image = new IdImage(SIZE, SIZE)
  private readonly readRenderer = this.image.renderer()
  private readonly renderRenderer: THREE.WebGLRenderer
  private readonly pipeline: IdPipeline

  constructor(pipeline: IdPipeline) {
    this.pipeline = pipeline
    pipeline.setRequestFrame(() => { this.pending++ })
    this.renderRenderer = {
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      autoClear: true,
      getClearColor: () => {},
      getClearAlpha: () => 0,
      setClearColor: () => {},
      clear: () => {},
      clearDepth: () => {},
      // Paints what a real layer pass would mark: the id its registration
      // allocated at the cursor pixel, in the pipeline's own layer order.
      render: (scene: THREE.Scene) => {
        for (const layer of this.pipeline.getLayers()) {
          if (layer.scene !== scene) continue
          const id = this.pipeline.registry.lookupKey(layer.name, QUERY)
          if (id !== undefined) this.image.mark(PIXEL, PIXEL, id)
        }
      },
    } as unknown as THREE.WebGLRenderer
  }

  frameOnce(): boolean {
    return this.pipeline.renderIfDirty(this.renderRenderer, CAMERA)
  }

  // Answers the queue the pipeline built. A failed layer asks for its retry
  // frame, so the queue can grow while it drains; the cap keeps a bug loud
  // instead of hanging the test.
  runRequested(maxFrames = 8): number {
    let ran = 0
    while (this.pending > 0 && ran < maxFrames) {
      this.pending--
      this.frameOnce()
      ran++
    }
    return ran
  }

  get pendingCount(): number {
    return this.pending
  }

  resolve(): { entityKey: string } | null {
    return this.pipeline.resolveSync(this.readRenderer, CURSOR)
  }
}

function registerSketchEdge(p: IdPipeline): boolean {
  p.sketchEntityLayer.registerPart({
    partKey: SKETCH_ID,
    segmentPositions: new Float32Array([0, 0, 0, 1, 0, 0]),
    segmentToEdge: new Uint32Array([0]),
    edgeQueries: [QUERY],
  })
  return true
}

function useRegisteredSketchEdge(enabled: boolean, version = 0): void {
  const pipeline = useIdPipeline()
  useRegisteredPart(
    pipeline,
    enabled,
    SKETCH_ID,
    registerSketchEdge,
    p => { p.sketchEntityLayer.unregisterPart(SKETCH_ID) },
    [version],
  )
}

// The real gate the viewport uses: the edited sketch registers only under a
// tool that picks it, so arming project withdraws it and disarming returns it.
function useEditedSketchUnderTool(tool: ActiveTool): void {
  const pipeline = useIdPipeline()
  const enabled = sketchPickRegistrationEnabled({
    activeFeatureId: SKETCH_ID,
    isEditing: true,
    activeTool: tool,
    visible: true,
    suppressed: false,
  })
  useRegisteredPart(
    pipeline,
    enabled,
    SKETCH_ID,
    registerSketchEdge,
    p => { p.sketchEntityLayer.unregisterPart(SKETCH_ID) },
    [],
  )
}

describe('demand-loop registration', () => {
  afterEach(() => {
    // Unpublishing reaches every mounted hook's subscription; act keeps the
    // state update where React expects it.
    act(() => { setLivePipeline(null) })
  })

  it('gets a frame after a registration effect that lands after the frame', () => {
    const p = new IdPipeline({ width: SIZE, height: SIZE })
    setLivePipeline(p)
    const loop = new DemandLoop(p)
    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useRegisteredSketchEdge(enabled),
      { initialProps: { enabled: false } },
    )

    // The frame that ran before the effect: it renders the old registration
    // set, then marks the buffer clean.
    expect(loop.frameOnce()).toBe(true)
    expect(p.isDirty()).toBe(false)

    rerender({ enabled: true })
    expect(p.sketchEntityLayer.partCount()).toBe(1)
    expect(p.getLastDirtyReason()).toBe('registration')
    expect(p.isDirty()).toBe(true)
    // The fix: the mark itself asked for the frame that will render it.
    expect(loop.pendingCount).toBe(1)

    expect(loop.runRequested()).toBe(1)
    expect(p.isDirty()).toBe(false)
    expect(loop.resolve()?.entityKey).toBe(QUERY)
    p.dispose()
  })

  it('re-registers the edited sketch on project disarm and resolves its edge again', () => {
    const p = new IdPipeline({ width: SIZE, height: SIZE })
    setLivePipeline(p)
    const loop = new DemandLoop(p)
    const { rerender } = renderHook<unknown, { tool: ActiveTool }>(
      ({ tool }) => useEditedSketchUnderTool(tool),
      { initialProps: { tool: null } },
    )

    loop.frameOnce()
    expect(p.isDirty()).toBe(false)
    expect(loop.resolve()?.entityKey).toBe(QUERY)

    // Arm project: the edited sketch's ids are withdrawn. No other store write
    // happens between these two renders.
    rerender({ tool: 'project' })
    expect(p.sketchEntityLayer.partCount()).toBe(0)
    expect(p.isDirty()).toBe(true)
    expect(loop.pendingCount).toBe(1)
    loop.runRequested()
    expect(p.isDirty()).toBe(false)
    expect(loop.resolve()).toBeNull()

    // Disarm: re-registration is the only thing that changed, so without the
    // requested frame the edge would stay unpickable for the session.
    rerender({ tool: null })
    expect(p.sketchEntityLayer.partCount()).toBe(1)
    expect(p.isDirty()).toBe(true)
    expect(loop.pendingCount).toBe(1)
    loop.runRequested()
    expect(p.isDirty()).toBe(false)
    expect(loop.resolve()?.entityKey).toBe(QUERY)
    p.dispose()
  })

  it('resolves nothing when the loop never answers a pending request', () => {
    const p = new IdPipeline({ width: SIZE, height: SIZE })
    setLivePipeline(p)
    const loop = new DemandLoop(p)
    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useRegisteredSketchEdge(enabled),
      { initialProps: { enabled: false } },
    )

    loop.frameOnce()
    rerender({ enabled: true })
    expect(p.isDirty()).toBe(true)
    // The stale-buffer rule is deliberate and unchanged: a dirty buffer is a
    // null resolve. The frame request is what keeps that window one frame long.
    expect(loop.resolve()).toBeNull()
    p.dispose()
  })

  it('keeps a re-registration to one requested frame', () => {
    const p = new IdPipeline({ width: SIZE, height: SIZE })
    setLivePipeline(p)
    const loop = new DemandLoop(p)
    const { rerender } = renderHook(
      ({ enabled, version }: { enabled: boolean; version: number }) =>
        useRegisteredSketchEdge(enabled, version),
      { initialProps: { enabled: true, version: 0 } },
    )

    loop.frameOnce()
    expect(p.isDirty()).toBe(false)
    // A dep change tears the registration down and rebuilds it inside one
    // commit: two dirty marks but one clean-to-dirty edge, so one frame.
    rerender({ enabled: true, version: 1 })
    expect(p.sketchEntityLayer.partCount()).toBe(1)
    expect(loop.pendingCount).toBe(1)
    loop.runRequested()
    expect(p.isDirty()).toBe(false)
    expect(loop.resolve()?.entityKey).toBe(QUERY)
    p.dispose()
  })
})
