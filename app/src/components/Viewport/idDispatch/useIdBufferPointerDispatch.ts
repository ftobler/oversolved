import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type * as THREE from 'three'
import { getLivePipeline } from '@/picking'
import type { ResolvedHit } from '@/picking'
import { HoverScheduler } from '@/picking/HoverScheduler'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { dimensionLabelAdapter } from './dimensionLabelAdapter'
import { featureHandleAdapter } from './featureHandleAdapter'
import { brepFaceAdapter, brepEdgeAdapter, brepVertexAdapter, clearAllHover, setSelectionIdOnHover } from './brepAdapters'
import { sketchEntityAdapter } from './sketchEntityAdapter'
import { sketchVertexAdapter } from './sketchVertexAdapter'
import { planeAdapter } from './planeAdapter'
import { originAdapter } from './originAdapter'
import { effectiveAllowedLayers, sketchEditOpen } from '@/registry/toolPickConfig'
import type { ActiveTool } from '@/types/cad'
import { findEdgeKindForQuery } from '@/picking/partDispatchCallbacks'
import { dispatchSketchClick } from './dispatchSketchClick'
import { takeDrawToolClickConsumed } from './drawToolClickGuard'
import { takeBandClickConsumed } from './bandClickGuard'
import { notePressHit } from './pressHit'
import { createHandleGestureOwner } from './handleGestureOwner'
import type { PointerClaims } from '@/viewport/pointerClaim'
import { missClearsNormalSelection } from '@/components/Viewport/emptyClickClear'
import { dimensionLabelDomHit } from '@/picking/dimensionLabelDom'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useSectionStore, SECTION_FACE_NOT_FLAT_REASON, SECTION_PICK_MISS_REASON } from '@/stores/sectionStore'
import { sectionPickLayers, sectionPickSource } from '@/viewport/sectionPick'
import { faceFrameFromSolve } from '@/viewport/faceFrameFromSolve'
import {
  DIMENSION_LABEL_LAYER_NAME, FACE_LAYER_NAME, EDGE_LAYER_NAME, VERTEX_LAYER_NAME,
  PLANE_LAYER_NAME, SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME, ORIGIN_LAYER_NAME,
  SKETCH_SURFACE_LAYER_NAME, FEATURE_HANDLE_LAYER_NAME, REFERENCE_EDGE_LAYER_NAME,
  PART_EDITOR_PICK_LAYER_NAMES,
} from '@/picking'

/**
 * The layers the part-editor id-buffer dispatcher consumes from the pick
 * buffer: everything it routes (handles, labels, B-rep, sketch, plane, origin).
 * Built from the one canonical pick-layer list so it stays a partition of the
 * same list the tool presets exclude from (toolPickConfig.ts), not a
 * hand-kept copy. `Viewport/index.tsx` passes this to both the dispatcher and
 * the rubber-band select so the two can never disagree about what the editor
 * consumes.
 */
export const PART_EDITOR_CONSUMED_LAYERS: ReadonlySet<string> = new Set(PART_EDITOR_PICK_LAYER_NAMES)

/**
 * Layers the dispatcher resolves but never toggles into normalSelection:
 * feature handles are a drag affordance and dimension labels are edited in
 * place by their adapter. The click router and the rubber-band select both
 * consult this set, so neither can leak a fhandle:/dim: key into selection.
 */
export const SWALLOW_ONLY_PICK_LAYERS: ReadonlySet<string> = new Set([
  FEATURE_HANDLE_LAYER_NAME, DIMENSION_LABEL_LAYER_NAME,
])

/**
 * Records whether the most recent left-click was consumed by the id-buffer
 * dispatcher. R3F's `onPointerMissed` fires AFTER our native click listener;
 * the Viewport reads this flag to decide whether to clear selection.
 */
let lastClickIdHit = false
let lastClickWasStale = false
// The other two halves of the shared "miss clears" predicate. The backplane
// clear path (Drawing.tsx) has no access to the Viewport's click-gesture or
// rubber-band refs, so the Viewport publishes them here at gesture end, reading
// the rubber-band flag before its own teardown so a just-finished sweep does not
// clear the selection it was building. The Canvas `onPointerMissed` path reads
// the live refs instead; both must feed the identical predicate so the two clear
// paths cannot drift.
let lastClickStationaryPrimary = false
let lastClickBandDragging = false

function setLastClickIdHit(v: boolean): void { lastClickIdHit = v }
export function wasLastClickConsumedByIdDispatch(): boolean { return lastClickIdHit }

export function wasLastClickStaleResolve(): boolean { return lastClickWasStale }

export function setLastClickStationaryPrimary(v: boolean): void { lastClickStationaryPrimary = v }
function wasLastClickStationaryPrimary(): boolean { return lastClickStationaryPrimary }

export function setLastClickBandDragging(v: boolean): void { lastClickBandDragging = v }
function wasLastClickBandDragging(): boolean { return lastClickBandDragging }

/**
 * Whether a click that fell through to the DrawPlane backplane should clear the
 * normal selection. Mirrors the Canvas `onPointerMissed` guard so the two clear
 * paths agree: sketch entities and vertices are visual-only (no R3F handlers),
 * so their clicks reach the backplane. If the id-buffer dispatcher already
 * consumed the click (it resolved an entity/vertex/etc.), clearing here would
 * wipe the just-toggled element -- and selecting a second one would wipe the
 * first, making multi-select (e.g. two vertices for a constraint) impossible.
 * A stale resolve (id buffer mid-rebuild) is a transient transition, not empty
 * space, so it must not clear either. The native click listener runs before
 * R3F's synthesized click, so both flags are fresh by the time this is read.
 */
export function shouldClearSelectionOnBackplaneClick(): boolean {
  return missClearsNormalSelection({
    clickConsumedByIdDispatch: wasLastClickConsumedByIdDispatch(),
    clickWasStaleResolve: wasLastClickStaleResolve(),
    bandDragging: wasLastClickBandDragging(),
    stationaryPrimaryClick: wasLastClickStationaryPrimary(),
  })
}

interface DispatchParams {
  canvasRef?: RefObject<HTMLCanvasElement | null>
  glRef: RefObject<THREE.WebGLRenderer | null>
  consumedLayers: ReadonlySet<string>
  // The viewport's registry of pointers a handle press owns. Claimed at the
  // press so the camera can refuse the pointer before React commits the store
  // gate. Absent in tests that do not exercise the camera.
  pointerClaims?: PointerClaims
  // Filled with a synchronous resolver the viewport calls when a touch or pen
  // hold opens its menu. A finger leaves no hover behind, so the menu's pick has
  // to be resolved and published at the release point or it would name nothing.
  hoverAtRef?: RefObject<((clientX: number, clientY: number) => void) | null>
  // True for the click a recognised hold's release dispatches. That click
  // belongs to the menu: it must neither toggle a pick nor read as an
  // empty-space deselect.
  suppressClick?: () => boolean
}

function cursorFromEvent(e: { clientX: number; clientY: number }, canvas: HTMLCanvasElement): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect()
  const xCss = e.clientX - rect.left
  const yCss = e.clientY - rect.top
  const scaleX = canvas.width > 0 && rect.width > 0 ? canvas.width / rect.width : 1
  const scaleY = canvas.height > 0 && rect.height > 0 ? canvas.height / rect.height : 1
  return { x: xCss * scaleX, y: yCss * scaleY }
}

/**
 * The one key-derivation function shared by hover and click. Both selection
 * stores are written with this so they can never disagree about identity.
 */
export function hitToSelectionKey(hit: ResolvedHit): string {
  return hit.entityKey
}

/**
 * Whether a click on `layer` should be auto-projected into the sketch being
 * dimensioned rather than toggled into the normal selection. Only meaningful
 * while the dimension tool is active inside a sketch.
 */
function isDimensionToolArmed(): boolean {
  const state = useSketchEditorStore.getState()
  return state.activeTool === 'dimension' && sketchEditOpen(state.activeFeatureId)
}

/**
 * Area layers that name no dimension target. The ladder keeps them above the
 * planes and below sketch geometry, so a hit on one means no curve or point is
 * within reach. They share the face rung because both are areas: an edge or
 * vertex outranks either, a B-rep face in front of an area still occludes it by
 * depth, and between the two distance decides. Planes are absent: the dimension
 * preset never resolves them (toolPickConfig.ts), so they already arrive here as
 * a miss.
 */
const DIMENSION_BACKDROP_LAYERS: ReadonlySet<string> = new Set([
  SKETCH_SURFACE_LAYER_NAME, FACE_LAYER_NAME,
])

/**
 * Whether a click on `layer` is the placement click of a pending dimension.
 * Only with picks pending: with none, an area click keeps its plain selection
 * toggle (the pinned face decision), since there is nothing to place yet.
 */
function isDimensionPlacementOverArea(layer: string): boolean {
  if (!DIMENSION_BACKDROP_LAYERS.has(layer)) return false
  const state = useSketchEditorStore.getState()
  return state.activeTool === 'dimension' && state.dimensionPicks.length > 0
}

function isBrepDimensionPick(layer: string): boolean {
  if (layer !== EDGE_LAYER_NAME && layer !== VERTEX_LAYER_NAME) return false
  return isDimensionToolArmed()
}

/**
 * Resolve the ID buffer synchronously at a pointer event's pixel, filtered to
 * `allowed` layers. The single resolve seam: the click-selection dispatch and
 * the project draw tool both call this, so the two can never disagree about
 * what is under the cursor. (The project tool used to trust the async hover the
 * move-handler had last written, which lags a frame and can hold a different
 * pixel's hit -- the dual path that made edge picks flaky.) A miss while the
 * buffer is mid-rebuild flags `lastClickWasStale` so callers treat it as a
 * transient transition, not empty space.
 *
 * A dimension label's text is a DOM overlay, not ID-buffer geometry: when the
 * pointer is over its rendered glyphs that box answers first, so a click on the
 * outer characters of a wide label still reaches the label instead of the
 * geometry behind it.
 */
export function resolvePickAtEvent(
  e: { clientX: number; clientY: number },
  canvas: HTMLCanvasElement,
  gl: THREE.WebGLRenderer,
  allowed: ReadonlySet<string>,
): ResolvedHit | null {
  const pipeline = getLivePipeline()
  if (!pipeline || allowed.size === 0) return null
  if (allowed.has(DIMENSION_LABEL_LAYER_NAME)) {
    const label = dimensionLabelDomHit(e.clientX, e.clientY)
    if (label) return label
  }
  const hit = pipeline.resolveSync(gl, cursorFromEvent(e, canvas), { allowedLayers: allowed })
  if (hit === null && pipeline.isDirty()) lastClickWasStale = true
  return hit
}

// Map layer name → hover adapter. The optional second arg is the hovered
// primitive's per-primitive pick key (b-rep layers), used to isolate a single
// primitive when its query string is not unique.
const hoverAdapters: Record<string, ((entityKey: string, pickKey?: string) => void) | undefined> = {
  [FACE_LAYER_NAME]: brepFaceAdapter.onHover,
  [EDGE_LAYER_NAME]: brepEdgeAdapter.onHover,
  [REFERENCE_EDGE_LAYER_NAME]: setSelectionIdOnHover,
  [VERTEX_LAYER_NAME]: brepVertexAdapter.onHover,
  [SKETCH_ENTITY_LAYER_NAME]: sketchEntityAdapter.onHover,
  [SKETCH_VERTEX_LAYER_NAME]: sketchVertexAdapter.onHover,
  [SKETCH_SURFACE_LAYER_NAME]: setSelectionIdOnHover,
  [PLANE_LAYER_NAME]: planeAdapter.onHover,
  [ORIGIN_LAYER_NAME]: originAdapter.onHover,
  [DIMENSION_LABEL_LAYER_NAME]: undefined,  // handled separately
  // Handle hover rides hoveredSelectionId: the arrow derives its highlight
  // from the store key. A press on a handle refuses the rubber band through the
  // press record (pressHit); the hover blocks it only for an unresolved press.
  [FEATURE_HANDLE_LAYER_NAME]: setSelectionIdOnHover,
}

/**
 * Layer names the hover router will act on: every hoverAdapters entry with a
 * defined handler, plus dimensionLabel which applyHoverHit routes through its
 * own onOver/onOut. The click router's default is "toggle into normalSelection"
 * for any unmatched layer, so a consumed layer missing here is selectable but
 * never highlighted, silently. The dev assertion below fails that fast.
 */
export const HOVER_ROUTED_LAYERS: ReadonlySet<string> = new Set<string>([
  ...Object.keys(hoverAdapters).filter(name => hoverAdapters[name] !== undefined),
  DIMENSION_LABEL_LAYER_NAME,
])

if (import.meta.env?.DEV) {
  for (const layer of PART_EDITOR_CONSUMED_LAYERS) {
    if (!HOVER_ROUTED_LAYERS.has(layer)) {
      console.error(`[idDispatch] consumed layer '${layer}' has no hover route; it will be selectable but never highlighted`)
    }
  }
}

/**
 * @returns `clearHover`, a stable callback that tears down this dispatcher's
 * hover state and invalidates any in-flight GPU-readback resolve, so a caller
 * (pointer-leave) can stop a stale hit from landing a frame after the pointer
 * left. Backed by a ref because the real implementation lives inside the
 * effect below and is only assigned once attached.
 */
export function useIdBufferPointerDispatch({ canvasRef, glRef, consumedLayers, pointerClaims, hoverAtRef, suppressClick }: DispatchParams): () => void {
  const clearHoverRef = useRef<() => void>(() => {})

  useEffect(() => {
    let lastHoverEntity: string | null = null
    let lastHoverLayer: string | null = null
    let lastHoverPickKey: string | null = null
    let attached: HTMLCanvasElement | null = null
    let raf = 0
    // What the dispatcher's own last apply left in the store, field by field.
    // The store listener compares these against the live values to notice a
    // foreign writer (see M1 below); `applyingHover` is the latch that keeps the
    // dispatcher's own writes out of that comparison.
    let appliedSelectionId: string | null = null
    let appliedPickKey: string | null = null
    let appliedVertexId: string | null = null
    let applyingHover = false
    // The cursor and layer filter of the last pointer move, so a foreign clear
    // can re-resolve without waiting for the pointer to move. Null after
    // pointer-leave: a cursor that left the canvas must not get a hover back.
    // The filter is re-derived at resolve time, not stored, so a tool switch
    // that keeps the layer allowed cannot replay the pre-switch set.
    let lastCursor: { x: number; y: number } | null = null
    let cancelHoverReResolveWait: (() => void) | null = null

    // One gesture owner per attached dispatcher: its press/move/click state is
    // the whole-"gesture" rule, kept outside React so it unit-tests without a
    // Viewport. The pressed arrow's key is what keeps it hot while the owner
    // freezes hover.
    const handleGesture = createHandleGestureOwner()
    let pressedHandleKey: string | null = null
    // Pointer ids of the secondary presses since the primary one. The click
    // cannot ask isPrimary itself: Chrome dispatches click as a PointerEvent
    // whose isPrimary is false even for a plain mouse click, so a gate on it
    // swallowed every click. The click's pointerId is reliable, so it is matched
    // against the presses that were seen as secondary.
    const secondaryPointerIds = new Set<number>()

    // The effective allowed set is re-read on every pointermove and again on the
    // rAF flush; under a filtered tool that is a fresh Set allocation each call.
    // Cache it keyed on activeTool: consumedLayers is a stable prop (the effect
    // re-runs if it changes), so the set only turns over on a tool switch, and
    // effectiveAllowedLayers returns consumedLayers by identity under no filter
    // so idle hover still allocates nothing.
    let allowedCache: ReadonlySet<string> | null = null
    let allowedCacheTool: ActiveTool | undefined
    let allowedCacheSectionPicking: boolean | undefined
    const computeAllowed = (): ReadonlySet<string> => {
      const tool = useSketchEditorStore.getState().activeTool
      const sectionPicking = useSectionStore.getState().picking
      if (
        allowedCache === null
        || tool !== allowedCacheTool
        || sectionPicking !== allowedCacheSectionPicking
      ) {
        allowedCacheTool = tool
        allowedCacheSectionPicking = sectionPicking
        // An armed section pick is a face/plane gesture. Hover uses the same
        // narrow set as the click, so the highlight cannot promise an edge the
        // pick will refuse.
        allowedCache = sectionPicking
          ? sectionPickLayers(consumedLayers)
          : effectiveAllowedLayers(consumedLayers, tool)
      }
      return allowedCache
    }

    const resolveSync = (e: { clientX: number; clientY: number }, canvas: HTMLCanvasElement): ResolvedHit | null => {
      const gl = glRef.current
      if (!gl) return null
      return resolvePickAtEvent(e, canvas, gl, computeAllowed())
    }

    const applyHoverHit = (layer: string | null, entityKey: string | null, pickKey?: string) => {
      const pick = pickKey ?? null
      // Include pickKey in the dedup: two b-rep primitives can share an entityKey
      // (colliding query) while being different primitives, so a move between
      // them changes only pickKey and must still re-apply the highlight.
      if (layer === lastHoverLayer && entityKey === lastHoverEntity && pick === lastHoverPickKey) return
      applyingHover = true
      try {
        // Tear down old state (clearAllHover covers all store hover fields;
        // dim-label is handled separately via its own callback).
        if (lastHoverLayer === DIMENSION_LABEL_LAYER_NAME && lastHoverEntity !== null) {
          dimensionLabelAdapter.onOut(lastHoverEntity)
        } else if (lastHoverLayer !== null) {
          clearAllHover()
        }
        // Apply new state.  Non-dim layers already had store cleared above.
        if (layer === DIMENSION_LABEL_LAYER_NAME && entityKey !== null) {
          dimensionLabelAdapter.onOver(entityKey)
        } else if (layer !== null && entityKey !== null) {
          hoverAdapters[layer]?.(entityKey, pick ?? undefined)
        }
      } finally {
        applyingHover = false
        // Record exactly what this apply left behind, all three fields, after
        // the adapters ran. The M1 reconcile compares against these.
        const s = useSketchEditorStore.getState()
        appliedSelectionId = s.hoveredSelectionId
        appliedPickKey = s.hoveredPickKey
        appliedVertexId = s.hoveredVertexId
      }
      lastHoverLayer = layer
      lastHoverEntity = entityKey
      lastHoverPickKey = pick
    }

    // One coalescing and cancellation owner for the hover resolve, shared with
    // the assembly viewport. The resolve wrapper turns the pipeline's single
    // hit into the scheduler's hit list; onHits applies it. The scheduler also
    // owns the stale-buffer retain, so both editors keep a hover through a
    // rebuild instead of flickering on every solver commit.
    const hoverScheduler = new HoverScheduler({
      resolve: async (q) => {
        const pipeline = getLivePipeline()
        const gl = glRef.current
        if (!pipeline || !gl) return []
        const hit = await pipeline.resolveAsync(gl, q.cursor, { allowedLayers: q.allowed })
        return hit ? [hit] : []
      },
      isBufferStale: () => getLivePipeline()?.isDirty() ?? false,
      onHits: (hits) => {
        const top = hits[0]
        applyHoverHit(top?.layer ?? null, top?.entityKey ?? null, top?.pickKey)
      },
    })

    // A4: after another writer changes the hover fields, the dedup cache no
    // longer describes the store and the pointer may never move again. One
    // resolve at the last cursor puts the highlight back. A dirty buffer is
    // waited out on the pipeline's own render-complete signal: the scheduler's
    // stale-buffer retain would keep the old highlight on an empty read, so
    // resolving now would change nothing.
    const cancelReResolveWait = () => {
      cancelHoverReResolveWait?.()
      cancelHoverReResolveWait = null
    }
    const reResolveHoverAtCursor = () => {
      cancelReResolveWait()
      if (lastCursor === null) return
      const schedule = () => {
        if (lastCursor === null) return
        const allowed = computeAllowed()
        if (allowed.size === 0) return
        hoverScheduler.schedule({ cursor: lastCursor, allowed })
      }
      const pipeline = getLivePipeline()
      if (!pipeline || !pipeline.isDirty()) {
        schedule()
        return
      }
      // One shot: the first clean render retries, and any later foreign write
      // starts a fresh wait (a burst collapses into the last one).
      let off = () => {}
      off = pipeline.subscribeRenderComplete(() => {
        off()
        cancelHoverReResolveWait = null
        schedule()
      })
      cancelHoverReResolveWait = off
    }

    // Tear the hover down AND make sure it cannot come back. The scheduler's
    // clear bumps its epoch and cancels the queued trailing frame, so an
    // already-launched resolveAsync readback lands as a no-op; the explicit
    // applyHoverHit(null, null) tears down even when the stale guard in onHits
    // would have skipped the scheduler's empty report. Forgetting the last
    // cursor is what stops a foreign-clear re-resolve from resurrecting a hover
    // after the pointer left the canvas.
    const clearHover = () => {
      cancelReResolveWait()
      lastCursor = null
      hoverScheduler.clear()
      applyHoverHit(null, null)
    }
    clearHoverRef.current = clearHover
    // The hold's synchronous pick, published as the same hover a mouse leaves
    // under its cursor. Resolved at the release pixel rather than read from the
    // last move, which on a finger is no move at all.
    if (hoverAtRef !== undefined) {
      hoverAtRef.current = (clientX: number, clientY: number) => {
        if (attached === null) return
        const hit = resolveSync({ clientX, clientY }, attached)
        applyHoverHit(hit?.layer ?? null, hit?.entityKey ?? null, hit?.pickKey)
      }
    }

    // The dedup cache (lastHover*) is this dispatcher's private record of what is
    // hovered, but the store's hover fields have other writers, and the active
    // tool's layer filter is applied only at resolve time. This listener keeps
    // both in step the instant the store changes, without waiting for a pointer
    // event. Re-entrancy latch: clearHover -> applyHoverHit -> clearAllHover
    // writes the store again while this listener is on the stack.
    let handlingStoreHoverChange = false
    const unsubStoreHover = useSketchEditorStore.subscribe((state, prev) => {
      // A sketch vertex / edge or dimension-label drag turns live on a move
      // (Dragging.tsx) after its adapter armed it on the press. Observing it
      // here, not in onPointerMove, keeps the click verdict independent of
      // canvas-vs-window listener order: the activation move may be the last
      // move before release.
      if (state.drag !== null && prev.drag === null) handleGesture.noteDragActivated()
      if (handlingStoreHoverChange) return
      handlingStoreHoverChange = true
      try {
        // ─── L6: a keyboard tool switch changed which layers may hover ───
        // The dispatcher only re-filters on the next pointer event, so state it
        // has already produced under the old tool would otherwise outlive the
        // switch until a pixel of movement.
        if (state.activeTool !== prev.activeTool) {
          // Invalidate any in-flight resolve unconditionally, even with nothing
          // hovered yet: a readback launched under the old tool could still be
          // between resolveAsync and its .then, and landing it now would paint
          // a highlight for a layer the new tool forbids.
          hoverScheduler.invalidate()
          // clearHover() also runs the correct teardown (dim-label onOut), so
          // only call it when a highlight is actually applied and the new
          // filter rejects it.
          if (lastHoverLayer !== null) {
            const allowed = computeAllowed()
            if (allowed.size === 0 || !allowed.has(lastHoverLayer)) {
              clearHover()
              return
            }
          }
        }
        // ─── M1: any other writer changed the store hover under us ───
        // Part3D's per-body callback teardown (fires on every solve commit),
        // Part.tsx resetTransientState, the solve seam, and the draw-plane
        // press publish all write the hover fields. The dedup cache still names
        // what the dispatcher painted, so a later same-pixel move returns at
        // applyHoverHit's guard: the wrong primitive stays lit, or the right
        // one stays dark while its click still resolves. Compare every field
        // the hover mechanism owns (a sketch vertex rides hoveredVertexId only,
        // so a selection-only check misses it), drop the cache without an
        // adapter call (the store already shows the new state), and re-resolve
        // once at the still cursor.
        // The dimension-label layer is excluded: it hovers through its own
        // onOver/onOut and writes none of these fields, so a store write is not
        // its business.
        // This branch also fires during the dispatcher's own applyHoverHit
        // writes; those are latched by applyingHover, so they are skipped here.
        // applyHoverHit unconditionally re-assigns all three lastHover* locals
        // after the apply step, which keeps the cache paired with the store for
        // every write it does; do not weaken either.
        const foreignHoverWrite = state.hoveredSelectionId !== appliedSelectionId
          || state.hoveredPickKey !== appliedPickKey
          || state.hoveredVertexId !== appliedVertexId
        if (
          foreignHoverWrite
          && !applyingHover
          && lastHoverLayer !== null
          && lastHoverLayer !== DIMENSION_LABEL_LAYER_NAME
        ) {
          lastHoverEntity = null
          lastHoverLayer = null
          lastHoverPickKey = null
          reResolveHoverAtCursor()
        }
      } finally {
        handlingStoreHoverChange = false
      }
    })

    // Arming or disarming a section pick changes which layer set hover may
    // resolve from. Drop the highlight now instead of waiting for the pointer
    // to move: an edge lit under the armed cursor is a promise the pick refuses.
    const unsubSectionPicking = useSectionStore.subscribe((state, prev) => {
      if (state.picking !== prev.picking) clearHover()
    })

    /**
     * Hover resolves are capped at ~two per animation frame by the scheduler:
     * the first move in a frame resolves immediately, and every further move
     * until the next frame collapses into one trailing resolve at the last
     * cursor. Reading the ID buffer blocks the main thread until the GPU has
     * drained its queue, so coalescing costs at most one frame of hover latency
     * and avoids stacking those stalls on every pointer event.
     */
    const onPointerMove = (e: MouseEvent) => {
      if (!attached) return
      // A handle drag owns the gesture: do not resolve a hover for whatever the
      // arrow passes over. invalidate() stops a resolve already in flight from
      // landing, and the arrow itself is re-applied because it is the one hover
      // this gesture may paint: a face that was hovered just before the press,
      // or a hover a mid-drag pointerleave cleared, would otherwise stay lit or
      // leave the arrow cold.
      handleGesture.move(e.buttons)
      // A move with no button held means the release was never seen. Drop the
      // camera claim with the handle ownership, or a lost pointerup would leave
      // the camera locked for the rest of the session.
      if ((e.buttons & 1) === 0) pointerClaims?.clear()
      // Keep the key on exactly the owner's handle state: a stranded release
      // (move with no button held) resets the owner, so it must drop the key
      // too or a later suppressed branch could repaint a dead gesture.
      if (!handleGesture.ownsHandle()) pressedHandleKey = null
      if (handleGesture.suppressHover()) {
        hoverScheduler.invalidate()
        // suppressHover implies the handle press, so the key is the pressed
        // arrow here.
        if (
          pressedHandleKey !== null
          && (lastHoverLayer !== FEATURE_HANDLE_LAYER_NAME || lastHoverEntity !== pressedHandleKey)
        ) {
          applyHoverHit(FEATURE_HANDLE_LAYER_NAME, pressedHandleKey)
        }
        return
      }
      const allowed = computeAllowed()
      if (allowed.size === 0) {
        // clearHover drops the queued trailing resolve AND invalidates any
        // readback already launched for the now-disallowed layer set -- either
        // one landing after this point would reapply a hover with nothing
        // left to un-set it.
        clearHover()
        return
      }
      // Remember where this move resolved: a foreign hover write while the
      // pointer sits still re-resolves here under the then-current filter.
      const cursor = cursorFromEvent(e, attached)
      lastCursor = cursor
      // A dimension label's glyph block is DOM, not ID-buffer geometry, and its
      // box is already exact: apply the label hover now instead of paying a
      // readback that could only find the ring at the label's centre. The
      // invalidate is what stops a resolve launched before the pointer entered
      // the text from landing on top of it.
      if (allowed.has(DIMENSION_LABEL_LAYER_NAME)) {
        const label = dimensionLabelDomHit(e.clientX, e.clientY)
        if (label) {
          hoverScheduler.invalidate()
          applyHoverHit(label.layer, label.entityKey)
          return
        }
      }
      // A tool switch inside the frame cancels the queued resolve (the store
      // listener calls invalidate), so the trailing query always carries the
      // current allowed set rather than a stale one.
      hoverScheduler.schedule({ cursor, allowed })
    }

    const onClick = (e: MouseEvent) => {
      setLastClickIdHit(false)
      lastClickWasStale = false
      // The click a hold's release dispatches is the menu's: it must not toggle
      // the pick it named, and claiming it keeps both deselect paths (the Canvas
      // miss and the DrawPlane backplane) from clearing under the open menu.
      if (suppressClick?.() === true) {
        setLastClickIdHit(true)
        return
      }
      // A tap from a second finger is not this gesture's click. Claiming it
      // keeps the backplane from clearing on an ignored tap, and it must not
      // reach takeClick: that would consume the primary pointer's ownership and
      // let the primary release click resolve the pixel again.
      const clickPointerId = (e as PointerEvent).pointerId
      if (typeof clickPointerId === 'number' && secondaryPointerIds.delete(clickPointerId)) {
        setLastClickIdHit(true)
        return
      }
      if (e.button !== 0 || !attached) return
      // A press that owns the gesture must not resolve the RELEASE pixel. For a
      // handle that pixel is whatever face, edge or vertex the arrow has moved
      // away from (it unregisters its own ID geometry while dragging), and for
      // a sketch drag it is the dragged element: picking either one selects an
      // element the user never aimed at, and an open feature's pick chip takes
      // the pick too. Consumed also claims the click for onPointerMissed, so
      // the backplane does not clear the selection either.
      if (handleGesture.takeClick()) {
        setLastClickIdHit(true)
        pressedHandleKey = null
        return
      }
      // A sketch drawing tool (e.g. project) already consumed this click on
      // pointer-down and may have reset the tool to null since. Don't let the
      // click also toggle normal selection on the entity it just acted on.
      if (takeDrawToolClickConsumed()) {
        setLastClickIdHit(true)
        return
      }
      // A rubber-band release owns this click wherever it landed: the band
      // just committed (or tore down) a box selection, and resolving the
      // release pixel here would toggle whatever sub-shape sits under the
      // sweep's end cursor on top of the boxed set, or finalize pending
      // dimension picks when the sweep ended over empty space. Consumed also
      // claims the click for onPointerMissed, so the committed box survives.
      if (takeBandClickConsumed()) {
        setLastClickIdHit(true)
        return
      }
      // An armed section pick owns this click: resolve against the editor's
      // consumed layers, narrowed to the face and plane layers. Under a drawing
      // tool the face and plane layers are excluded from hover, but a section
      // pick is a distinct gesture and must still see them.
      const sectionPicking = useSectionStore.getState().picking
      const hit = sectionPicking && glRef.current
        ? resolvePickAtEvent(e, attached, glRef.current, sectionPickLayers(consumedLayers))
        : resolveSync(e, attached)
      if (sectionPicking) {
        const source = hit ? sectionPickSource(hit) : null
        if (!source) {
          // A miss over the model is not a cancel: the first one says what the
          // pick expects and stays armed. A second miss means the user cannot
          // find a target, so it disarms rather than leaving every later click
          // swallowed.
          if (useSectionStore.getState().pickError !== null) {
            useSectionStore.getState().cancelPicking()
          } else {
            useSectionStore.getState().setPickError(SECTION_PICK_MISS_REASON)
          }
          setLastClickIdHit(true)
          return
        }
        // A curved face has no planar frame to cut with. Refuse it and say
        // why, instead of storing a source that would auto-disable later.
        if (
          hit!.layer === FACE_LAYER_NAME
          && !faceFrameFromSolve(usePartEditorStore.getState().parts, hit!.entityKey, hit!.pickKey)
        ) {
          useSectionStore.getState().setPickError(SECTION_FACE_NOT_FLAT_REASON)
          setLastClickIdHit(true)
          return
        }
        useSectionStore.getState().setPlane(source)
        useSectionStore.getState().setPicking(false)
        setLastClickIdHit(true)
        return
      }
      if (!hit) {
        // Empty-space click during dimension placement -> finalise.
        // The store decides whether the current picks are enough to dispatch.
        // A stale-buffer miss (id buffer mid-rebuild) is a transient
        // transition, not empty space -- the same rule
        // shouldClearSelectionOnBackplaneClick applies -- so it must not
        // prematurely commit a dimension placement.
        const store = useSketchEditorStore.getState()
        if (!wasLastClickStaleResolve() && store.activeTool === 'dimension' && store.dimensionPicks.length > 0) {
          store.finalizeDimensionPlacement([e.clientX, e.clientY])
          setLastClickIdHit(true)
        }
        return
      }
      if (isDimensionPlacementOverArea(hit.layer)) {
        // An area under the placement click is backdrop, not a target: the
        // label of a circle's diameter or a rectangle's width lands inside the
        // region it measures, and a body face may sit behind the sketch.
        useSketchEditorStore.getState().finalizeDimensionPlacement([e.clientX, e.clientY])
        setLastClickIdHit(true)
        return
      }
      // Single click outcome for every selectable layer: toggle into normal
      // selection. The only exceptions are active sketch TOOLS (dimension /
      // entity / vertex drawing), which are not a parallel pick path, they
      // are the current tool acting. Pick chips are a consumer layer that
      // observes normalSelection downstream; they never branch the click.
      // Swallow-only layers: resolved but never toggled into normalSelection.
      // A feature handle is a drag affordance, not a selectable entity:
      // consume the click so it neither toggles selection nor clears it via
      // the backplane. A dimension label routes to its adapter and the
      // verdict is honored: in the mount window between ID registration and
      // registerDimCallbacks nothing is registered, so the unhandled click
      // falls through unconsumed -- empty-space semantics (backplane /
      // onPointerMissed) apply instead of eating a click the label never saw.
      if (SWALLOW_ONLY_PICK_LAYERS.has(hit.layer)) {
        if (
          hit.layer === FEATURE_HANDLE_LAYER_NAME
          || (hit.layer === DIMENSION_LABEL_LAYER_NAME
            && dimensionLabelAdapter.onClick(hit.entityKey, e.clientX, e.clientY))
        ) {
          setLastClickIdHit(true)
        }
        return
      } else if (hit.layer === SKETCH_ENTITY_LAYER_NAME) {
        sketchEntityAdapter.onClick(hit.entityKey, e.clientX, e.clientY)
      } else if (hit.layer === SKETCH_VERTEX_LAYER_NAME) {
        sketchVertexAdapter.onClick(hit.entityKey, e.clientX, e.clientY)
      } else if (hit.layer === SKETCH_SURFACE_LAYER_NAME) {
        // The sketch surface has no per-primitive identity (pickKey === query),
        // so toggle the query alone like a sketch entity/vertex. Falling into
        // the B-rep branch would mint a phantom selectedPicks claim
        // {query -> {query}} for a layer that never distinguishes primitives.
        useSketchEditorStore.getState().toggleNormalSelection(hitToSelectionKey(hit))
      } else if (hit.layer === ORIGIN_LAYER_NAME && isDimensionToolArmed()) {
        // The origin is a legitimate dimension target (DimensionTool accepts
        // `@builtin_` point picks and resolveDimension has a two_vertices
        // path), but it resolves on the origin layer, which otherwise only
        // toggles normal selection. Route it through the sketch-click path so
        // the dimension tool records the pick. Planes never get here: a plane
        // names no point, so the dimension preset (toolPickConfig.ts) drops
        // the plane layer and a click on one reads as empty space.
        dispatchSketchClick(hit.entityKey, undefined, e.clientX, e.clientY)
      } else if (isBrepDimensionPick(hit.layer)) {
        // Dimensioning a body edge / vertex from inside a sketch: project it
        // into the sketch and dimension the projection. Faces are excluded --
        // a face lowers to a whole wire, which names no single dim target.
        useSketchEditorStore.getState().addBrepDimensionPick(hit.entityKey, {
          isVertexPick: hit.layer === VERTEX_LAYER_NAME,
          sourceKind: findEdgeKindForQuery(hit.entityKey) ?? null,
        })
      } else {
        // face / edge / vertex (B-rep) / plane / origin. Carry the hit's
        // per-primitive pickKey so the highlight isolates the exact primitive
        // clicked even when its query collides with a sibling's. pickKey equals
        // the query for layers with no per-primitive identity (planes, origin);
        // passing it through unchanged there is NOT a no-op, it mints a
        // redundant self-claim ({query -> {query}}) in selectedPicks the same
        // way the sketch-surface branch above explicitly avoids, so omit it
        // when it carries no extra identity.
        const key = hitToSelectionKey(hit)
        useSketchEditorStore.getState().toggleNormalSelection(key, hit.pickKey === key ? undefined : hit.pickKey)
      }
      setLastClickIdHit(true)
    }

    const onDoubleClick = (e: MouseEvent) => {
      // dblclick is a plain MouseEvent in every browser, with neither isPrimary
      // nor pointerId, so a second finger's double tap cannot be told apart here.
      if (e.button !== 0 || !attached) return
      const hit = resolveSync(e, attached)
      if (!hit) return
      // Only dimension labels and feature handles care about double-click
      // (opens the value-edit dialog; single-click selects so Delete can
      // target the dim).
      if (hit.layer === DIMENSION_LABEL_LAYER_NAME) {
        dimensionLabelAdapter.onDoubleClick(hit.entityKey, e.clientX, e.clientY)
      } else if (hit.layer === FEATURE_HANDLE_LAYER_NAME) {
        featureHandleAdapter.onDoubleClick(hit.entityKey, e.clientX, e.clientY)
      }
    }

    // The armed section pick owns Escape and the context menu while it is on:
    // without a cancel path a miss would keep swallowing every canvas click.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !useSectionStore.getState().picking) return
      e.preventDefault()
      e.stopPropagation()
      useSectionStore.getState().cancelPicking()
    }
    const onContextMenu = (e: MouseEvent) => {
      if (!useSectionStore.getState().picking) return
      e.preventDefault()
      useSectionStore.getState().cancelPicking()
    }

    const onPointerDown = (e: MouseEvent) => {
      // A second finger must not take a gesture that is already owned or start a
      // parallel one; the Viewport's parent press handler applies the same rule.
      // isPrimary is trustworthy on pointerdown, unlike on click.
      const pe = e as PointerEvent
      if (pe.isPrimary === false) {
        if (typeof pe.pointerId === 'number') secondaryPointerIds.add(pe.pointerId)
        return
      }
      // A primary press starts a new gesture, so secondary ids left by a finger
      // whose click never arrived cannot match a later pointer that reuses them.
      secondaryPointerIds.clear()
      if (e.button !== 0 || !attached) return
      // Only the primary button opens a handle gesture, so only it drops a claim
      // stranded by a lost release. Clearing above the button guard would let a
      // right-button orbit press eat a live left-drag claim.
      pointerClaims?.clear()
      const hit = resolveSync(e, attached)
      // Hand the pane's band gate this press's owner. Only an answer that can be
      // trusted is recorded: a miss on a mid-rebuild buffer, or no renderer or
      // pipeline at all, leaves no record so the gate falls back to hover.
      const pipeline = getLivePipeline()
      if (glRef.current && pipeline && (hit !== null || !pipeline.isDirty())) {
        notePressHit(e, hit?.layer ?? null)
      }
      // The press starts the gesture: ownership comes from this hit only (a miss
      // clears it), before the adapter runs so a refusing handle still owns the
      // gesture it was pressed on.
      handleGesture.press(hit?.layer ?? null)
      pressedHandleKey = hit?.layer === FEATURE_HANDLE_LAYER_NAME ? hit.entityKey : null
      if (!hit) return
      // From the press on, the arrow is the only hover this gesture may paint.
      // Clearing a face that the cursor passed over on its way to the arrow is
      // what stops the drag from promising a pick it cannot make.
      if (hit.layer === FEATURE_HANDLE_LAYER_NAME) {
        hoverScheduler.invalidate()
        applyHoverHit(FEATURE_HANDLE_LAYER_NAME, hit.entityKey)
      }
      const dragPendingBefore = useSketchEditorStore.getState().dragPending
      const tool = useSketchEditorStore.getState().activeTool
      if (hit.layer === FEATURE_HANDLE_LAYER_NAME) {
        featureHandleAdapter.onPointerDown(hit.entityKey, e.clientX, e.clientY)
      } else if (hit.layer === DIMENSION_LABEL_LAYER_NAME) {
        dimensionLabelAdapter.onPointerDown(hit.entityKey, e.clientX, e.clientY)
      } else if (hit.layer === SKETCH_VERTEX_LAYER_NAME && (tool === 'drag' || tool === null)) {
        sketchVertexAdapter.onPointerDown(hit.entityKey, e.clientX, e.clientY)
      } else if (hit.layer === SKETCH_ENTITY_LAYER_NAME && (tool === 'drag' || tool === null)) {
        sketchEntityAdapter.onPointerDown(hit.entityKey, e.clientX, e.clientY)
      }
      // Armed means this press's adapter changed the pending drag. A pending left
      // by an earlier gesture is not this gesture's, so only a set or replace
      // during this press arms the click half of the owner rule.
      const dragPendingAfter = useSketchEditorStore.getState().dragPending
      const armed = dragPendingAfter !== null && dragPendingAfter !== dragPendingBefore
      handleGesture.noteDragArmed(armed)
      // The press owns this pointer for the whole gesture. A handle press owns
      // it even when the handle refuses the drag (an expression value), which
      // matches the click owner's rule; a sketch or label drag owns it once the
      // adapter armed one. The camera reads this synchronously on its next move.
      if (typeof pe.pointerId === 'number' && (hit.layer === FEATURE_HANDLE_LAYER_NAME || armed)) {
        pointerClaims?.claim(pe.pointerId)
      }
    }

    // A release or a torn-away gesture ends the claim with the gesture. This is
    // the canvas listener, so an off-canvas release is left to the stranded
    // move check and the next press's clear.
    const onPointerUpRelease = (e: PointerEvent) => {
      if (typeof e.pointerId === 'number') pointerClaims?.release(e.pointerId)
    }

    const attach = (c: HTMLCanvasElement) => {
      attached = c
      c.addEventListener('pointermove', onPointerMove)
      c.addEventListener('pointerdown', onPointerDown)
      c.addEventListener('pointerup', onPointerUpRelease)
      c.addEventListener('pointercancel', onPointerUpRelease)
      c.addEventListener('click', onClick)
      c.addEventListener('dblclick', onDoubleClick)
      c.addEventListener('contextmenu', onContextMenu)
      window.addEventListener('keydown', onKeyDown, true)
      // A DOM overlay inside the R3F container (constraint tile, dimension
      // label) is a sibling of the canvas, not a descendant, so moving onto one
      // fires pointerleave here. The move/click listeners never see those
      // events, and without this the last canvas hover would freeze under the
      // overlay until the pointer returns to the canvas.
      c.addEventListener('pointerleave', clearHover)
    }

    const initial = canvasRef?.current ?? glRef.current?.domElement ?? null
    if (initial) {
      attach(initial)
    } else {
      const tryAttach = () => {
        const c = canvasRef?.current ?? glRef.current?.domElement ?? null
        if (c) { attach(c); return }
        raf = requestAnimationFrame(tryAttach)
      }
      raf = requestAnimationFrame(tryAttach)
    }

    return () => {
      if (raf) cancelAnimationFrame(raf)
      unsubStoreHover()
      unsubSectionPicking()
      // Also bumps hoverEpoch, so a readback launched just before unmount
      // cannot write a stale hover into the store after this hook is gone.
      clearHover()
      clearHoverRef.current = () => {}
      if (hoverAtRef !== undefined) hoverAtRef.current = null
      if (attached) {
        attached.removeEventListener('pointermove', onPointerMove)
        attached.removeEventListener('pointerdown', onPointerDown)
        attached.removeEventListener('pointerup', onPointerUpRelease)
        attached.removeEventListener('pointercancel', onPointerUpRelease)
        attached.removeEventListener('click', onClick)
        attached.removeEventListener('dblclick', onDoubleClick)
        attached.removeEventListener('contextmenu', onContextMenu)
        window.removeEventListener('keydown', onKeyDown, true)
        attached.removeEventListener('pointerleave', clearHover)
        attached = null
      }
    }
  }, [canvasRef, glRef, consumedLayers, pointerClaims, hoverAtRef, suppressClick])

  return useCallback(() => { clearHoverRef.current() }, [])
}
