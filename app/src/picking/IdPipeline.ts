import * as THREE from 'three'
import { isDevBuild } from '@/kernel/isDevBuild'
import { IdRegistry } from './IdRegistry'
import { IdRenderTarget } from './IdRenderTarget'
import { IdResolver, type ResolveOptions, type ResolvedHit, type WindowGeometry } from './IdResolver'
import { FaceIdLayer } from './FaceIdLayer'
import { EdgeIdLayer } from './EdgeIdLayer'
import { VertexIdLayer } from './VertexIdLayer'
import type { IdLayer } from './IdLayer'
import {
  FACE_LAYER_NAME, EDGE_LAYER_NAME, REFERENCE_EDGE_LAYER_NAME, VERTEX_LAYER_NAME,
  PLANE_LAYER_NAME, SKETCH_SURFACE_LAYER_NAME, SKETCH_ENTITY_LAYER_NAME,
  SKETCH_VERTEX_LAYER_NAME, ORIGIN_LAYER_NAME, DIMENSION_LABEL_LAYER_NAME,
  FEATURE_HANDLE_LAYER_NAME, GIZMO_HANDLE_LAYER_NAME, pickPriorityOf, pickLadderPosition,
} from './layerNames'
import { DEFAULT_WINDOW_SIZE, pickRadiusPx } from './screenSpaceScale'
import { getSectionClipPlane } from '@/viewport/sectionClipping'
import { SECTION_CAP_SIZE } from '@/viewport/sectionPlane'
import { buildIdCapBackMaterial, buildIdCapFrontMaterial, buildIdCapFillMaterial } from './idCapMaterials'

// Layer name constants now live in the pure ./layerNames module (no three.js)
// so tool/selection policy can import them headlessly. Re-export here so the
// @/picking barrel and existing import sites keep resolving them unchanged.
// DEFAULT_WINDOW_SIZE moved to ./screenSpaceScale for the same reason: the
// probe needs it without the three.js pipeline; re-exported for old importers.
export {
  PLANE_LAYER_NAME, SKETCH_SURFACE_LAYER_NAME, SKETCH_ENTITY_LAYER_NAME,
  SKETCH_VERTEX_LAYER_NAME, ORIGIN_LAYER_NAME, DIMENSION_LABEL_LAYER_NAME,
  FEATURE_HANDLE_LAYER_NAME, GIZMO_HANDLE_LAYER_NAME,
}
export { DEFAULT_WINDOW_SIZE, pickRadiusPx }
export { buildIdCapBackMaterial, buildIdCapFrontMaterial, buildIdCapFillMaterial }

/**
 * Bounds on the device-pixel ratio the pick window is scaled by.
 *
 * The floor is the load-bearing one. Below 100% browser zoom the ratio drops
 * under 1 (the rubber band already contends with that, see useRubberBandSelect),
 * and honouring it literally would read FEWER device pixels than the flat CSS
 * window this was before it scaled at all -- turning a fix for HiDPI into a
 * regression for anyone zoomed out. Holding at 1 makes the scale strictly
 * one-way: never tighter than it has always been, more generous as the display
 * gets denser.
 *
 * The ceiling catches a nonsense ratio (a mis-sized canvas reporting a huge
 * drawing buffer) before it turns one hover into a 66 KB readback. No real
 * display is near it.
 */
const MIN_PICK_PIXEL_RATIO = 1
const MAX_PICK_PIXEL_RATIO = 8

/**
 * Consecutive per-layer render failures tolerated before the layer is latched
 * out of the pipeline. One transient throw keeps today's behaviour (buffer
 * stays dirty, retry next frame); a layer that fails this many frames in a row
 * is broken, and holding the whole buffer dirty for it disables every pick.
 * Latching it out trades that layer's picks for the rest of the scene's.
 */
const LAYER_FAILURE_LATCH_THRESHOLD = 2

/**
 * A CSS-pixel window edge converted to a device-pixel one.
 *
 * The DPR scale is applied to the window's RADIUS, not its edge, because the
 * radius is the quantity with a meaning -- how far from the cursor a pick
 * reaches. The odd edge is then rebuilt from it, which keeps the centre pixel
 * the cursor's own (the resolver measures distance from `(n - 1) / 2`) instead
 * of letting the shared centre pixel get scaled along with the two sides.
 */
function scaledWindowSize(cssSize: number, ratio: number): number {
  // Guarded like the ratio is: a non-finite size would survive every downstream
  // check (`NaN <= 0` and `length < NaN` are both false), so the resolver would
  // answer an empty window instead of failing.
  const css = Number.isFinite(cssSize) ? Math.max(1, Math.round(cssSize)) : DEFAULT_WINDOW_SIZE
  const cssRadius = pickRadiusPx(css)
  return 2 * Math.round(cssRadius * ratio) + 1
}

// Screen-space edge length of the B-rep vertex pick cube. Three pixels is the
// smallest odd size that still leaves a lit centre pixel after rasterisation,
// and its half-extent toward the camera is what lifts the vertex out of the
// face it sits on in the depth buffer.
export const VERTEX_PICK_CUBE_PIXELS = 3

// The largest device-pixel window `readWindow` can ever ask for: the default CSS
// window scaled by the DPR ceiling, plus the one-pixel margin it reads on every
// side. The clipped sub-region read is bounded by this, so one buffer this size
// is reused for every hover instead of a fresh Uint8Array per sub-read.
const MAX_READ_WINDOW_DEVICE_SIZE = scaledWindowSize(DEFAULT_WINDOW_SIZE, MAX_PICK_PIXEL_RATIO) + 2
// Deliberately the exact worst-case common-path sub-read size, so the grow check
// in readWindow never fires for the default window. If a scaledWindowSize
// rounding change ever makes the common path exceed this, size up to keep that
// path allocation-free -- it must never reallocate at read time.
const MAX_READ_WINDOW_BYTES = MAX_READ_WINDOW_DEVICE_SIZE * MAX_READ_WINDOW_DEVICE_SIZE * 4

export interface IdPipelineOptions {
  width: number
  height: number
  // Pick window edge in CSS pixels for hover/click resolves. Defaults to
  // DEFAULT_WINDOW_SIZE, whose inscribed disc is a 5 px reach.
  windowSize?: number
  /**
   * Device pixels per CSS pixel of the ID target. Default 1; the driver keeps
   * it in step with the canvas each frame via `setPixelRatio`.
   */
  pixelRatio?: number
}

// The ID cap's three stand-in materials live in ./idCapMaterials and are
// re-exported above so the shader warm-up keeps its existing import site.

interface PendingAsyncQuery {
  cursorPx: { x: number; y: number }
  opts: ResolveOptions | undefined
  // Every caller waiting for the result of this (or any superseding) read.
  subscribers: ((hit: ResolvedHit | null) => void)[]
}

/**
 * Orchestrates the off-screen ID render target, its layers, and the
 * resolver. One instance per Canvas.
 *
 * Mounts the full ladder of pick layers (plane, B-rep face/edge/vertex, sketch
 * surface/entity/vertex, origin, dimension label, feature handle, gizmo handle),
 * ordered by priority. The driver auto-marks the buffer dirty on a camera-pose
 * change and on resize; callers can also `markDirty()` directly. The next
 * `renderIfDirty()` renders once, and `render()` marks the buffer clean unless a
 * layer failed.
 *
 * The viewport draws on demand, so this class owns the frame requests that keep
 * a dirty buffer from waiting for an unrelated store write: `setRequestFrame`
 * installs the Canvas's `invalidate`, every clean-to-dirty mark from outside a
 * frame asks for one frame, and a render that leaves a failed layer in place
 * asks for its own retry. The driver's in-frame camera mark passes `inFrame`
 * because its `tryRender` consumes the mark in that frame. A layer that fails
 * twice in a row is latched out (skipped), reported through `onLayerLatched` and
 * re-admitted by any later registration on it. `subscribeRenderComplete` fires
 * after a pass that leaves the buffer clean, the signal a sibling feature uses
 * to know the pixels after a registration are current.
 */
export class IdPipeline {
  readonly registry: IdRegistry
  readonly target: IdRenderTarget
  readonly resolver: IdResolver
  readonly faceLayer: FaceIdLayer
  readonly edgeLayer: EdgeIdLayer
  readonly referenceEdgeLayer: EdgeIdLayer
  readonly vertexLayer: VertexIdLayer
  readonly planeLayer: FaceIdLayer
  readonly sketchEntityLayer: EdgeIdLayer
  readonly sketchSurfaceLayer: FaceIdLayer
  readonly sketchVertexLayer: VertexIdLayer
  readonly originLayer: VertexIdLayer
  readonly dimensionLabelLayer: VertexIdLayer
  readonly featureHandleLayer: EdgeIdLayer
  readonly gizmoHandleLayer: FaceIdLayer
  private layers: IdLayer[]
  // CSS pixels; see DEFAULT_WINDOW_SIZE.
  private windowSize: number
  private pixelRatio = 1
  private renderCount = 0
  private lastDirtyReason: string | null = null
  private nextAsync: PendingAsyncQuery | null = null
  private inFlightAsync: PendingAsyncQuery | null = null
  private disposed = false
  // Consecutive render-failure count per layer name; reset to 0 on any success.
  private layerFailureStreak = new Map<string, number>()
  // Layers that hit the failure threshold and are now skipped entirely. The
  // buffer is allowed to go clean without them.
  private latchedOutLayers = new Set<string>()
  /**
   * Asks the Canvas for one frame (R3F's `invalidate`). Installed by
   * `IdPickingDriver`; null keeps the class headless, where the caller owns its
   * own loop and a mark must never try to drive a Canvas.
   */
  private requestFrame: (() => void) | null = null
  /**
   * Called once on the clean-to-latched transition, with the layer name and the
   * throwing error. The driver forwards it to the user-visible warn channel;
   * the pipeline has no store access, so this is the whole seam.
   */
  onLayerLatched: ((name: string, error: unknown) => void) | null = null
  // Listeners that learned a render finished with the buffer clean.
  private readonly renderCompleteListeners = new Set<() => void>()
  // Cached layer name to priority map. Rebuilt lazily and only invalidated by
  // addLayer; resolveSync/resolveAllSync read it on every hover, so a fresh
  // Record per call was pure churn.
  private layerPriorityCache: Readonly<Record<string, number>> | null = null
  // Reusable scratch for readWindow's clipped sub-region read, pre-sized to the
  // largest window the DPR cap allows. Grows only if a caller ever configures a
  // window larger than the default. Held here and not beside the resolver's
  // decode scratch because only readWindow stitches through it.
  private subScratch = new Uint8Array(MAX_READ_WINDOW_BYTES)
  // The rest of a per-move resolve: the options object the resolver reads, the
  // window geometry it measures from, and the read result readWindow returns.
  // All three are reused, so a pointer move allocates only the sub-read view.
  private readonly resolveOptionsScratch: ResolveOptions = {}
  private readonly windowGeometryScratch: WindowGeometry = {}
  private readonly readScratch: { scratch: Uint8Array; windowSize: number; geometry: WindowGeometry } = {
    scratch: new Uint8Array(0),
    windowSize: 0,
    geometry: this.windowGeometryScratch,
  }
  // Section-view cap occluder. The stencil passes reuse the face layer's own
  // triangles with a stand-in material, so the cap can never disagree with the
  // silhouette the face IDs were drawn from. The fill writes the reserved
  // "nothing" id over the cut opening and writes depth, which is what stops an
  // edge or interior back face behind the solid-looking cap from being picked.
  private sectionActive = false
  // Bumps when the ID target is swapped (the section adds or drops its stencil).
  // The debug overlay subscribes to it: binding the target's texture in an
  // effect needs a value that changes when the texture identity does, not just
  // when the pipeline identity or the section's resolved flag does.
  private targetRevision = 0
  private readonly targetRevisionListeners = new Set<() => void>()
  private readonly capBackMaterial = buildIdCapBackMaterial()
  private readonly capFrontMaterial = buildIdCapFrontMaterial()
  private readonly capFillMaterial = buildIdCapFillMaterial()
  private readonly capQuadGeometry = new THREE.PlaneGeometry(SECTION_CAP_SIZE, SECTION_CAP_SIZE)
  private readonly capQuad = new THREE.Mesh(this.capQuadGeometry, this.capFillMaterial)
  private readonly capFillScene = new THREE.Scene()
  private readonly capUp = new THREE.Vector3(0, 0, 1)

  // Reused across render()'s renderer-state save/restore so a hover frame mints
  // no THREE objects, mirroring the pose-buffer reuse in IdPickingDriver.
  private readonly prevClearColorScratch = new THREE.Color()
  private readonly prevViewportScratch = new THREE.Vector4()
  private readonly prevScissorScratch = new THREE.Vector4()

  constructor(opts: IdPipelineOptions) {
    this.registry = new IdRegistry()
    this.target = new IdRenderTarget(opts.width, opts.height)
    this.resolver = new IdResolver(this.registry)
    // B-rep layers (face/edge/vertex) at the ladder's 0/10/20 rungs.
    this.faceLayer = new FaceIdLayer(this.registry, {
      name: FACE_LAYER_NAME, priority: pickPriorityOf(FACE_LAYER_NAME),
    })
    this.edgeLayer = new EdgeIdLayer(this.registry, {
      name: EDGE_LAYER_NAME, priority: pickPriorityOf(EDGE_LAYER_NAME),
    })
    // Reference curves share the edge rung and the face depth, but are never
    // handed the section plane: the visible helix is drawn unclipped, so its
    // pick must be too. The equal rung leaves distance to decide between a
    // reference curve and a body edge in the same pick window.
    this.referenceEdgeLayer = new EdgeIdLayer(this.registry, {
      name: REFERENCE_EDGE_LAYER_NAME, priority: pickPriorityOf(REFERENCE_EDGE_LAYER_NAME),
    })
    // depth-test-against-prev ranks the vertex cubes against the face depth,
    // which the pipeline restores after an area pass so a face still culls the
    // vertices behind it. The cubes have real depth extent, so ordinary depth
    // testing ranks vertex over edge over face without any always-win escape
    // hatch.
    this.vertexLayer = new VertexIdLayer(this.registry, {
      name: VERTEX_LAYER_NAME, priority: pickPriorityOf(VERTEX_LAYER_NAME),
      zPolicy: 'depth-test-against-prev', cubePixels: VERTEX_PICK_CUBE_PIXELS,
    })

    // Helper layers. The plane renders at a negative priority so it sits
    // behind the B-rep stack -- bodies occlude the plane in the ID buffer.
    // Order: planeFace (-10) -> face (0) -> sketchSurface (0) -> edge (10) ->
    // referenceEdge (10) -> vertex (20) -> sketchEntity (40) -> originMarker
    // (45) -> sketchVertex (50) -> ...
    // sketchSurface shares the face rung and renders right after it: an area is
    // a plane, so edges and vertices pick through it, and the pipeline restores
    // the face-only depth between the two passes. Priorities come from
    // PICK_LADDER, the one data table the probe reads too.
    this.planeLayer = new FaceIdLayer(this.registry, {
      name: PLANE_LAYER_NAME, priority: pickPriorityOf(PLANE_LAYER_NAME), zPolicy: 'clear-then-fresh',
    })
    this.sketchSurfaceLayer = new FaceIdLayer(this.registry, {
      name: SKETCH_SURFACE_LAYER_NAME, priority: pickPriorityOf(SKETCH_SURFACE_LAYER_NAME),
      zPolicy: 'depth-test-against-prev',
    })
    this.sketchEntityLayer = new EdgeIdLayer(this.registry, {
      name: SKETCH_ENTITY_LAYER_NAME, priority: pickPriorityOf(SKETCH_ENTITY_LAYER_NAME),
      zPolicy: 'clear-then-fresh', depthTest: false, depthWrite: false,
    })
    this.sketchVertexLayer = new VertexIdLayer(this.registry, {
      name: SKETCH_VERTEX_LAYER_NAME, priority: pickPriorityOf(SKETCH_VERTEX_LAYER_NAME),
      zPolicy: 'no-depth',
    })
    // Below the sketch vertex rather than above it, which is the one place the
    // ladder is not simply "later layers win". The origin has to beat the plane,
    // the body and the sketch geometry it sits on -- that is what 45 buys, and
    // it is why the marker is up here at all. It must NOT beat a sketch point
    // that shares its position, which happens the moment anything is
    // constrained to it, i.e. in almost every sketch: the marker is a global
    // datum that can be neither dragged nor dimensioned, so answering with it
    // where a real point exists takes capability away, while constraining to a
    // point already pinned to the origin lands in the same place. The point is
    // the more specific of two things at one spot, which is the rule the rest
    // of the ladder already expresses.
    this.originLayer = new VertexIdLayer(this.registry, {
      name: ORIGIN_LAYER_NAME, priority: pickPriorityOf(ORIGIN_LAYER_NAME), zPolicy: 'no-depth',
    })
    this.dimensionLabelLayer = new VertexIdLayer(this.registry, {
      name: DIMENSION_LABEL_LAYER_NAME, priority: pickPriorityOf(DIMENSION_LABEL_LAYER_NAME),
      zPolicy: 'no-depth',
    })
    // Feature editing handles (draggable extrude/fillet/revolve arrows) sit on
    // top of everything: while a handle is shown the user is mid-edit and the
    // grab gesture must never lose to a body or label underneath. An edge
    // layer, not a vertex layer: the whole arrow line is the grab target, so
    // the pick region matches the visible arrow instead of one snap point.
    this.featureHandleLayer = new EdgeIdLayer(this.registry, {
      name: FEATURE_HANDLE_LAYER_NAME, priority: pickPriorityOf(FEATURE_HANDLE_LAYER_NAME),
      zPolicy: 'no-depth', depthTest: false, depthWrite: false,
    })
    // The assembly triad, one step above even the feature handles: while a
    // triad is shown the part under it is already selected, so a pixel the
    // gizmo covers can only mean "grab the gizmo". A face layer, not an edge
    // one: the rings and plane quads are areas, not lines. `no-depth` clears
    // the depth buffer first, so the handles win against the body they sit
    // inside while still occluding each other correctly.
    this.gizmoHandleLayer = new FaceIdLayer(this.registry, {
      name: GIZMO_HANDLE_LAYER_NAME, priority: pickPriorityOf(GIZMO_HANDLE_LAYER_NAME),
      zPolicy: 'no-depth',
    })

    this.layers = []
    this.addLayer(this.planeLayer)           // -10  behind everything
    this.addLayer(this.faceLayer)            //   0
    this.addLayer(this.sketchSurfaceLayer)   //   0  an area is a plane: edges pick through it
    this.addLayer(this.edgeLayer)            //  10
    this.addLayer(this.referenceEdgeLayer)   //  10
    this.addLayer(this.vertexLayer)  //  20
    this.addLayer(this.sketchEntityLayer)    //  40
    this.addLayer(this.originLayer)          //  45
    this.addLayer(this.sketchVertexLayer)    //  50
    this.addLayer(this.dimensionLabelLayer)  //  70
    this.addLayer(this.featureHandleLayer)   //  80
    this.addLayer(this.gizmoHandleLayer)     //  90

    this.windowSize = opts.windowSize ?? DEFAULT_WINDOW_SIZE
    this.setPixelRatio(opts.pixelRatio ?? 1)
    this.capFillScene.add(this.capQuad)
  }

  /**
   * Turn the section's pick-space treatment on or off. This swaps the ID
   * target's stencil attachment, clips the three B-rep layers with the shared
   * plane, and dirties the buffer so the next resolve reads the cut.
   */
  setSectionActive(active: boolean): void {
    if (this.sectionActive === active) return
    // Mark first: the stencil swap below dirties the new target on its own, and
    // a mark after it would look like a mark from clean-to-dirty that was
    // already dirty, losing the frame the new cut needs.
    this.markDirty('section')
    this.sectionActive = active
    this.target.setStencil(active)
    this.targetRevision++
    for (const listener of this.targetRevisionListeners) listener()
    this.faceLayer.setClipping(active)
    this.edgeLayer.setClipping(active)
    this.vertexLayer.setClipping(active)
  }

  isSectionActive(): boolean {
    return this.sectionActive
  }

  // Identity counter for the current ID render target.
  getTargetRevision(): number {
    return this.targetRevision
  }

  // Change feed for getTargetRevision. IdDebugOverlay uses it through
  // useSyncExternalStore so a target swap rebinds even when no store field moves.
  subscribeTargetRevision(listener: () => void): () => void {
    this.targetRevisionListeners.add(listener)
    return () => { this.targetRevisionListeners.delete(listener) }
  }

  /**
   * Mount a layer. Layers are rendered in ascending `priority` order
   * (lowest priority first, highest priority drawn last and therefore
   * highest pick precedence within the depth-test policy). Two layers on one
   * rung draw in PICK_LADDER order, not registration order, so the pass list
   * cannot shift when a constructor happens to add them differently.
   * Lets the pipeline grow its layer set without modifying this class.
   */
  addLayer(layer: IdLayer): void {
    this.layers.push(layer)
    this.layers.sort((a, b) => (a.priority - b.priority)
      || (pickLadderPosition(a.name) - pickLadderPosition(b.name)))
    // A content change on any layer clears its latch and asks for a repaint;
    // that is how a re-admitted layer gets a frame without waiting for an
    // unrelated write.
    layer.setContentChangedListener?.(() => this.onLayerContentChanged(layer.name))
    // The priority map is derived from this.layers. Also invalidate here if a
    // removeLayer is ever added.
    this.layerPriorityCache = null
  }

  // Snapshot of mounted layers in render order.
  getLayers(): readonly IdLayer[] {
    return this.layers
  }

  // Layer name → priority mapping for the resolver.
  getLayerPriority(): Readonly<Record<string, number>> {
    if (this.layerPriorityCache) return this.layerPriorityCache
    const map: Record<string, number> = {}
    for (const l of this.layers) map[l.name] = l.priority
    this.layerPriorityCache = map
    return map
  }

  /**
   * Device pixels per CSS pixel of the ID target. The driver recomputes it each
   * frame from the drawing-buffer / canvas size ratio, so a window move to
   * another display (or a browser zoom) is picked up without a remount.
   *
   * Lives on the pipeline rather than being read off the renderer so the whole
   * resolve path stays testable without a GL context.
   */
  setPixelRatio(ratio: number): void {
    this.pixelRatio = Number.isFinite(ratio) && ratio > 0
      ? Math.min(Math.max(ratio, MIN_PICK_PIXEL_RATIO), MAX_PICK_PIXEL_RATIO)
      : 1
  }

  getPixelRatio(): number {
    return this.pixelRatio
  }

  // The configured window edge in CSS pixels (what the user aims with).
  getWindowSize(): number {
    return this.windowSize
  }

  /**
   * The window actually read from the target, in device pixels: the CSS-pixel
   * window's radius scaled by the current pixel ratio, with the odd edge rebuilt
   * from it. This is what keeps the catch radius a constant on-screen distance
   * at every DPR.
   */
  getEffectiveWindowSize(cssWindowSize?: number): number {
    return scaledWindowSize(cssWindowSize ?? this.windowSize, this.pixelRatio)
  }

  /**
   * Mark the buffer dirty. A mark from outside a frame asks the Canvas for the
   * frame that will render it, once per clean-to-dirty edge, so a burst of
   * registrations (a solve re-registering a whole sketch) costs one frame.
   *
   * A mark issued from inside a frame passes `inFrame: true`: the driver's own
   * `tryRender` consumes it in that same frame, and an invalidate from inside a
   * frame costs two extra frames (see `sceneInvalidation.ts`). One rule: marks
   * from outside a frame request one; the driver's in-frame mark does not.
   */
  markDirty(reason?: string, opts?: { inFrame?: boolean }): void {
    const wasDirty = this.target.isDirty()
    this.target.markDirty()
    if (reason) this.lastDirtyReason = reason
    if (!wasDirty && !opts?.inFrame) this.requestFrame?.()
  }

  /**
   * Install the frame requester (R3F's `invalidate`) or clear it with null.
   * The driver owns this for the lifetime of its Canvas and clears it on
   * unmount and on a pipeline swap, so a disposed pipeline never drives one.
   */
  setRequestFrame(fn: (() => void) | null): void {
    this.requestFrame = fn
  }

  /**
   * Install the latch report callback, or clear it with null. The plain field is
   * public for a test or a probe, but the driver goes through this method: the
   * pipeline instance comes out of a hook, and mutating a hook value directly is
   * refused by the lint rule (react-hooks/immutability).
   */
  setOnLayerLatched(handler: ((name: string, error: unknown) => void) | null): void {
    this.onLayerLatched = handler
  }

  /**
   * Change feed for "a render finished with the buffer clean", fired after the
   * render count advances, including the retry frame that finally cleared a
   * failed layer. A pass that leaves a layer failed and unlatched does not fire.
   *
   * A layer that latches out DURING the pass still counts: the pipeline has
   * deliberately amputated it and the buffer is clean for what remains, so the
   * notification means "no retry is pending", not "every layer drew". The
   * listener runs synchronously inside the frame, so it must not write one of
   * the scene-feeding stores (see `sceneInvalidation.ts`); it is for a read of
   * the just-rendered buffer.
   */
  subscribeRenderComplete(listener: () => void): () => void {
    this.renderCompleteListeners.add(listener)
    return () => { this.renderCompleteListeners.delete(listener) }
  }

  // A layer's registration set changed. Clearing the latch is the recovery the
  // old code lacked: a latched layer used to stay off until reload. A normal
  // registration is dirtied by its own hook, as before; the recovery is the
  // exception, because nothing else would ask for the frame that draws the
  // re-admitted layer. A registration that is still broken re-latches after the
  // threshold.
  private onLayerContentChanged(name: string): void {
    if (this.disposed) return
    const wasLatched = this.latchedOutLayers.delete(name)
    this.layerFailureStreak.delete(name)
    if (wasLatched) this.markDirty('registration')
  }

  // Latched-out layer names, in latch order. Test/debug accessor (readout).
  getLatchedLayers(): readonly string[] {
    return [...this.latchedOutLayers]
  }

  // The most recent reason passed to markDirty; the dev readout shows it.
  getLastDirtyReason(): string | null {
    return this.lastDirtyReason
  }

  // Total number of completed render() passes; the dev readout shows it.
  getRenderCount(): number {
    return this.renderCount
  }

  isDirty(): boolean {
    return this.target.isDirty()
  }

  // Canary accessor for the publish invariant: a disposed pipeline must never
  // reach the live slot, because its async resolve path is permanently deaf.
  isDisposed(): boolean {
    return this.disposed
  }

  resize(width: number, height: number): void {
    this.target.resize(width, height)
  }

  /**
   * Render every active layer into the ID target with its declared
   * z-policy. Caller passes the active camera so the offscreen view
   * matches the visible scene.
   */
  render(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    const prevTarget = renderer.getRenderTarget()
    const prevAutoClear = renderer.autoClear
    const prevClearColor = this.prevClearColorScratch
    renderer.getClearColor(prevClearColor)
    const prevClearAlpha = renderer.getClearAlpha()
    const prevViewport = this.prevViewportScratch
    const prevScissor = this.prevScissorScratch
    const hasViewportApi = typeof renderer.getViewport === 'function' && typeof renderer.setViewport === 'function'
    const hasScissorApi = typeof renderer.getScissor === 'function'
      && typeof renderer.setScissor === 'function'
      && typeof renderer.getScissorTest === 'function'
      && typeof renderer.setScissorTest === 'function'
    if (hasViewportApi) renderer.getViewport(prevViewport)
    if (hasScissorApi) renderer.getScissor(prevScissor)
    const prevScissorTest = hasScissorApi ? renderer.getScissorTest() : false
    let completed = false
    // Names of layers whose pass threw this cycle, consulted after the state
    // restore to decide whether the buffer may be marked clean.
    const failedLayers: string[] = []
    try {
      renderer.setRenderTarget(this.target.target)
      renderer.autoClear = false
      renderer.setClearColor(0x000000, 0)  // alpha=0 -> empty
      renderer.clear(true, true, false)

      const w = this.target.getWidth()
      const h = this.target.getHeight()
      let firstLayer = true
      // An area writes depth for its own overlaps, so two overlapping areas of
      // different sketches order by depth instead of draw order. Edges and
      // vertices must see the faces' depth only, never an area's: before the
      // first depth-testing layer after an area pass, the restore below puts
      // the face-only depth back. With no area registered it never runs and the
      // pass list is exactly the pre-area one.
      let areaDrew = false
      let restoredFaceDepth = false

      for (const layer of this.layers) {
        if (layer.scene.children.length === 0) continue
        // A latched-out layer is a known-broken pass. Skipping it before the
        // depth-clear switch keeps a later clear-then-fresh layer from
        // inheriting its stale decision, exactly as a throw would.
        if (this.latchedOutLayers.has(layer.name)) continue
        try {
          if (areaDrew && !restoredFaceDepth && layer.zPolicy === 'depth-test-against-prev') {
            this.restoreFaceDepth(renderer, camera)
            restoredFaceDepth = true
          }
          layer.onBeforeRender?.(w, h, this.pixelRatio, camera)

          switch (layer.zPolicy) {
            case 'clear-then-fresh':
              // Buffer-level clear at the top of render() already provides a
              // fresh depth attachment for the first layer; clear again only
              // when a later layer requests a fresh depth window.
              if (!firstLayer) renderer.clearDepth()
              break
            case 'no-depth':
              // Vertex-style layers run with depthTest disabled at the material
              // level, but we still clear depth so any future variant that does
              // want depth gets a fresh slate.
              renderer.clearDepth()
              break
            case 'depth-test-against-prev':
              // Reuse the previous layer's depth -- this is how edges get
              // culled by faces. No clear.
              break
          }
          // Advance before the render call, not after: a throw inside render()
          // must still leave the depth-clear decision correct for the layers
          // that follow.
          firstLayer = false
          renderer.render(layer.scene, camera)
          this.layerFailureStreak.set(layer.name, 0)
          if (layer === this.sketchSurfaceLayer) areaDrew = true
          // The cap occluder is part of the face pass: it runs after the face
          // ids have written depth, before edges and vertices test against it.
          // Its stencil is local to the ID target, so it is cleared inside.
          if (layer === this.faceLayer && this.sectionActive) {
            this.renderSectionCapOccluder(renderer, camera)
          }
        } catch (err) {
          // Skip only the failing layer; keep the pipeline alive.
          failedLayers.push(layer.name)
          const streak = (this.layerFailureStreak.get(layer.name) ?? 0) + 1
          this.layerFailureStreak.set(layer.name, streak)
          // Dev-gated: this repeats per failing frame, so the ungated latch warn
          // below is the production signal that the layer's picking is gone.
          if (isDevBuild()) console.warn(`ID layer render failed: ${layer.name}`, err)
          if (streak >= LAYER_FAILURE_LATCH_THRESHOLD && !this.latchedOutLayers.has(layer.name)) {
            // One report at the latch transition, not one per frame. The console
            // warn fires in every build; `onLayerLatched` is the user-visible
            // channel the driver forwards to a toast. Both are per episode: a
            // re-admitted layer that breaks again reports again.
            this.latchedOutLayers.add(layer.name)
            console.warn(
              `ID layer latched out after ${streak} consecutive render failures; `
              + `picking on it is disabled until its content changes: ${layer.name}`,
              err,
            )
            this.onLayerLatched?.(layer.name, err)
          }
        }
      }

      completed = true
    } finally {
      renderer.setRenderTarget(prevTarget)
      renderer.autoClear = prevAutoClear
      renderer.setClearColor(prevClearColor, prevClearAlpha)
      if (hasViewportApi) renderer.setViewport(prevViewport)
      if (hasScissorApi) {
        renderer.setScissor(prevScissor)
        renderer.setScissorTest(prevScissorTest)
      }
    }

    if (completed) {
      // A freshly failed layer leaves the buffer amputated: marking it clean
      // would make every later resolve answer from a partial image. Stay dirty
      // and ask for the retry frame ourselves: under the demand loop there is no
      // next frame unless something requests one. The requester is R3F's
      // `invalidate`, which from inside a frame schedules two frames; the latch
      // bounds that to one retry request per failure episode. A layer that has
      // been latched out is a deliberate amputation the pipeline has already
      // accepted and reported, so it must not keep the buffer dirty forever and
      // needs no retry.
      const blocking = failedLayers.filter(name => !this.latchedOutLayers.has(name))
      if (blocking.length === 0) this.target.markClean()
      this.registry.bumpCycle()
      this.renderCount++
      if (blocking.length > 0) {
        this.requestFrame?.()
      } else {
        for (const listener of this.renderCompleteListeners) listener()
      }
    }
  }

  renderIfDirty(renderer: THREE.WebGLRenderer, camera: THREE.Camera): boolean {
    if (!this.target.isDirty()) return false
    this.render(renderer, camera)
    return true
  }

  /**
   * Put the face-only depth back after a sketch area wrote its own.
   *
   * An area writes depth so overlapping areas order by depth, but an edge or
   * vertex that follows would then be culled by the very area the user wants to
   * see through. Only an area is see-through, never a B-rep face: redrawing the
   * faces' depth (same triangles, polygon offset and clipping, no colour) keeps
   * a face in front culling what lies behind it, and the section cap's depth
   * fill keeps a cut opening opaque. Runs at most once per render cycle, and
   * only when the area pass actually drew.
   */
  private restoreFaceDepth(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    renderer.clearDepth()
    this.faceLayer.renderDepthOnly(renderer, camera)
    // The cap's fill also writes depth over the cut opening. Without this the
    // restored buffer would let an edge behind the cap be picked again.
    if (this.sectionActive) this.renderSectionCapOccluder(renderer, camera)
  }

  /**
   * Write the "nothing" id over the cut opening.
   *
   * The face layer is DoubleSide, so through the cut the ID pass otherwise sees
   * the body's interior back faces, and a bore's far wall, as pickable. The cap
   * fills exactly the pixels where the section plane is inside a solid: back
   * faces increment the stencil, front faces decrement it, and the fill draws
   * where the count is non-zero. Both passes are clipped with the same plane as
   * the faces, and the stencil is cleared before and after so no other layer or
   * body inherits it.
   */
  private renderSectionCapOccluder(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    const plane = getSectionClipPlane()
    this.capQuad.position.copy(plane.normal).multiplyScalar(-plane.constant)
    this.capQuad.quaternion.setFromUnitVectors(this.capUp, plane.normal)
    // The fill render below runs outside the scene's own update pass in the
    // unit tests' stand-in renderer, and three's `render` would refresh it only
    // on a real renderer. Write it here so the transform is always current.
    this.capQuad.updateMatrixWorld(true)

    renderer.clear(false, false, true)
    this.faceLayer.renderPartsWith(renderer, camera, this.capBackMaterial)
    this.faceLayer.renderPartsWith(renderer, camera, this.capFrontMaterial)
    renderer.render(this.capFillScene, camera)
    renderer.clear(false, false, true)
  }

  /**
   * Synchronously resolve the entity under the cursor by reading a window
   * from the ID target. Cursor coordinates are canvas pixels with origin
   * at the top-left; this method translates to the renderer's bottom-left
   * read origin internally.
   *
   * Returns null when the window is empty or the cursor is off-screen.
   *
   * When the pipeline is dirty (pending re-render after geometry change),
   * the render target has stale pixel data. Resolving against stale data
   * can return wrong entityKeys (freed IDs recycled for different entities)
   * or null (freed IDs removed from the registry). This guard returns null
   * to skip stale resolves, at the cost of one frame of missed picks during
   * scene transitions. The caller's `onPointerMissed` handler should be
   * aware that a null return can be a transient transition state, not
   * necessarily empty space.
   */
  resolveSync(
    renderer: THREE.WebGLRenderer,
    cursorPx: { x: number; y: number },
    opts?: ResolveOptions,
  ): ResolvedHit | null {
    const read = this.readWindow(renderer, cursorPx, opts)
    if (!read) return null
    return this.resolver.decode(read.scratch, read.windowSize,
      this.resolveOptionsFor(opts, read.geometry))
  }

  /**
   * Every entity under the cursor, not just the winner. The mate pick chip
   * consumes this: at a corner one pixel names several matable entities, and the
   * user cycles among them. A co-located sketch point expands to every registered
   * member of its coordinate group, with the first entry (the anchor) leading.
   * `resolveAllSync(...)[0]` is `resolveSync(...)`.
   */
  resolveAllSync(
    renderer: THREE.WebGLRenderer,
    cursorPx: { x: number; y: number },
    opts?: ResolveOptions,
  ): ResolvedHit[] {
    const read = this.readWindow(renderer, cursorPx, opts)
    if (!read) return []
    return this.resolver.decodeAll(read.scratch, read.windowSize,
      this.resolveOptionsFor(opts, read.geometry))
  }

  // The caller's filter plus the pipeline's own cached priority map and the
  // window geometry, written into one reused object. The resolver only reads it
  // for the duration of the call.
  private resolveOptionsFor(opts: ResolveOptions | undefined, geometry: WindowGeometry): ResolveOptions {
    const out = this.resolveOptionsScratch
    out.windowSize = opts?.windowSize
    out.allowedLayers = opts?.allowedLayers
    out.layerPriority = this.getLayerPriority()
    out.windowGeometry = geometry
    return out
  }

  // Blit the pixel window under the cursor into the resolver's scratch buffer.
  private readWindow(
    renderer: THREE.WebGLRenderer,
    cursorPx: { x: number; y: number },
    opts?: ResolveOptions,
  ): { scratch: Uint8Array; windowSize: number; geometry: WindowGeometry } | null {
    if (this.target.isDirty()) return null  // render target is stale
    const w = this.target.getWidth()
    const h = this.target.getHeight()
    // opts.windowSize, like the pipeline default, is CSS pixels; the read below
    // is in device pixels, so it goes through the same DPR scale.
    const reachSize = this.getEffectiveWindowSize(opts?.windowSize)
    const radius = pickRadiusPx(reachSize)
    // Read one pixel wider on every side than the reach. The cursor sits
    // anywhere inside its own pixel, so the disc of radius `radius` around it
    // extends up to a pixel past the window that would be centred on that pixel
    // alone; without the margin the disc would be clipped on whichever side the
    // cursor leans toward, which is the asymmetry this whole path is here to
    // avoid. The resolver still cuts at `radius`, so the extra ring only ever
    // supplies pixels, never reach.
    const windowSize = reachSize + 2

    // floor, not round: the window is centred on the pixel the cursor is INSIDE.
    // Rounding centres it on the nearest pixel BOUNDARY instead, which offsets
    // the window half a pixel from the cursor on average.
    const cx = Math.floor(cursorPx.x)
    const cy = Math.floor(cursorPx.y)
    if (cx < 0 || cy < 0 || cx >= w || cy >= h) return null

    // Where the cursor sits relative to that pixel's centre, which is what lets
    // the resolver measure a true distance instead of an index difference.
    // Written into the reused geometry object: readWindow runs per pointer move.
    const geometry = this.windowGeometryScratch
    geometry.cursorOffsetX = cursorPx.x - (cx + 0.5)
    geometry.cursorOffsetY = cursorPx.y - (cy + 0.5)
    geometry.radiusPx = radius

    // Convert canvas cursor (top-left origin) to render-target read origin
    // (bottom-left): readY = h - cy - 1. The window of size N is centered
    // on (cx, readY), so its bottom-left corner is at (cx - half, readY - half).
    const half = Math.floor(windowSize / 2)
    const readY = h - cy - 1
    const x0 = cx - half
    const y0 = readY - half
    const readW = windowSize
    const readH = windowSize
    if (x0 + readW <= 0 || y0 + readH <= 0 || x0 >= w || y0 >= h) return null

    const scratch = this.resolver.getScratchBuffer(windowSize)
    // Bound-clip the read; pixels outside the target are left zero (empty),
    // which the resolver treats as "no entity".
    scratch.fill(0)
    const clampX = Math.max(0, x0)
    const clampY = Math.max(0, y0)
    const clampW = Math.min(w - clampX, readW - (clampX - x0))
    const clampH = Math.min(h - clampY, readH - (clampY - y0))
    if (clampW <= 0 || clampH <= 0) return null

    // Reuse the pre-sized scratch; grow it only if a caller ever configures a
    // window past the DPR-capped default. The buffer must be zeroed first, like
    // the fresh Uint8Array it replaced: readRenderTargetPixels has early-return
    // paths (no framebuffer yet, context loss) that leave it untouched, and a
    // stale tail from the previous hover would then stitch into the resolver
    // scratch and decode a phantom entity instead of resolving null.
    const subBytes = clampW * clampH * 4
    if (this.subScratch.length < subBytes) this.subScratch = new Uint8Array(subBytes)
    this.subScratch.fill(0, 0, subBytes)
    const sub = this.subScratch.subarray(0, subBytes)
    renderer.readRenderTargetPixels(this.target.target, clampX, clampY, clampW, clampH, sub)

    // Stitch sub into scratch at the right offset. Row 0 of sub corresponds
    // to readY clamped from below (small y); resolver expects row 0 = top
    // (small canvas y = large readY), so flip vertically while stitching.
    const offsetX = clampX - x0
    const offsetY = clampY - y0
    for (let row = 0; row < clampH; row++) {
      const srcRow = row
      // Flip: scratch row 0 is the top of the canvas window; sub row 0 is
      // bottom of the read region; so scratch row = (readH - 1) - (offsetY + row).
      const dstRow = (readH - 1) - (offsetY + srcRow)
      const srcBase = srcRow * clampW * 4
      const dstBase = (dstRow * readW + offsetX) * 4
      scratch.set(sub.subarray(srcBase, srcBase + clampW * 4), dstBase)
    }

    const read = this.readScratch
    read.scratch = scratch
    read.windowSize = windowSize
    return read
  }

  /**
   * Asynchronously resolve the entity under the cursor. Latest-wins
   * coalescing: if a new query arrives while one is in flight, the older
   * promise resolves with the newer cursor's result, so callers can safely
   * fire one query per pointermove without queueing up reads.
   *
   * The read itself is the synchronous path, deferred by a microtask; the async
   * wrapper only coalesces callers and settles them together.
   */
  resolveAsync(
    renderer: THREE.WebGLRenderer,
    cursorPx: { x: number; y: number },
    opts?: ResolveOptions,
  ): Promise<ResolvedHit | null> {
    // Post-dispose contract: a read over the dead target can only answer
    // "nothing", so answer it directly instead of scheduling work.
    if (this.disposed) return Promise.resolve(null)
    return new Promise<ResolvedHit | null>((resolve) => {
      // If a read is currently in flight, the caller will receive whatever
      // the NEXT scheduled read returns, i.e. the latest cursor wins.
      // Multiple synchronous calls before any microtask runs all coalesce
      // into a single queued read at the latest cursor.
      if (this.inFlightAsync) {
        if (this.nextAsync) {
          this.nextAsync.cursorPx = cursorPx
          this.nextAsync.opts = opts
          this.nextAsync.subscribers.push(resolve)
        } else {
          this.nextAsync = { cursorPx, opts, subscribers: [resolve] }
        }
        return
      }
      const query: PendingAsyncQuery = { cursorPx, opts, subscribers: [resolve] }
      this.inFlightAsync = query
      // Defer the actual read to a microtask so any further synchronous
      // resolveAsync calls in this turn get folded into nextAsync and
      // supersede this read.
      Promise.resolve().then(() => {
        const head = this.inFlightAsync
        if (!head) return
        // If a newer cursor arrived synchronously, promote it before reading.
        if (this.nextAsync) {
          for (const s of head.subscribers) this.nextAsync.subscribers.push(s)
          this.inFlightAsync = this.nextAsync
          this.nextAsync = null
        }
        this.runAsync(renderer, this.inFlightAsync!)
      })
    })
  }

  private runAsync(renderer: THREE.WebGLRenderer, query: PendingAsyncQuery): void {
    const done = (hit: ResolvedHit | null) => {
      for (const s of query.subscribers) s(hit)
      if (this.nextAsync) {
        const next = this.nextAsync
        this.nextAsync = null
        this.inFlightAsync = next
        this.runAsync(renderer, next)
      } else {
        this.inFlightAsync = null
      }
    }

    // Reliability over throughput: use sync read path even for hover coalescing.
    // Some browser/driver combos report:
    //   "INVALID_OPERATION: readPixels: PIXEL_PACK buffer should not be bound"
    // when async and sync reads interleave. resolveSync avoids that path.
    Promise.resolve().then(() => {
      // dispose() already settled every subscriber with null and nulled the
      // queues; re-entering done() here would double-settle and resurrect a
      // queue on a dead pipeline.
      if (this.disposed) return
      let hit: ResolvedHit | null = null
      try {
        hit = this.resolveSync(renderer, query.cursorPx, query.opts)
      } catch (err) {
        // A throwing readback used to strand every later hover: done() never
        // ran, inFlightAsync stayed set, and each pointermove leaked a
        // never-settled promise. Settle with null and let done() drain the
        // queue; the throw is caught here so it cannot surface as an unhandled
        // rejection. Dev-gated because a persistently broken readback would
        // otherwise warn once per pointer move; the loss is one dropped hover.
        if (isDevBuild()) console.warn('ID async resolve read failed', err)
      }
      done(hit)
    })
  }

  dispose(): void {
    // Settle every pending async-resolve subscriber with null, mirroring how a
    // failed readback resolves null: leaving the promises pending would hang
    // their callers and pin the closures forever. The deferred read microtask
    // sees empty queues and bows out.
    for (const query of [this.inFlightAsync, this.nextAsync]) {
      if (!query) continue
      for (const settle of query.subscribers) settle(null)
    }
    this.inFlightAsync = null
    this.nextAsync = null
    this.disposed = true
    // Mark the target dirty before tearing it down: readWindow bails on a dirty
    // target before any GL call, so a resolveSync or a late async microtask that
    // races dispose answers null instead of calling readRenderTargetPixels on a
    // disposed WebGLRenderTarget (which silently re-creates its GPU buffers).
    this.target.markDirty()
    for (const layer of this.layers) {
      // Drop the content hook before tearing the layer down: its dispose frees
      // every part, which would otherwise queue a repaint on a dead pipeline.
      layer.setContentChangedListener?.(null)
      layer.dispose()
    }
    this.capBackMaterial.dispose()
    this.capFrontMaterial.dispose()
    this.capFillMaterial.dispose()
    this.capQuadGeometry.dispose()
    this.target.dispose()
    this.registry.clear()
    this.targetRevisionListeners.clear()
    this.renderCompleteListeners.clear()
    this.requestFrame = null
    this.onLayerLatched = null
  }
}
