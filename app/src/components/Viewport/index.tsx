import { useCallback, useEffect, useMemo, useRef, useState, forwardRef, useImperativeHandle, Suspense } from 'react'
import type { ReactNode } from 'react'
import { Canvas } from '@react-three/fiber'
import { Environment } from '@react-three/drei'
import * as THREE from 'three'
import type { Feature, PartFeature, Sketch, PartResult, PlaneTransform } from '@/types/cad'
import Geometry3D from '@/components/Geometry3D'
import { CubeGizmoCanvas } from '@/components/misc/CubeGizmo'
import { GizmoFrame } from '@/components/misc/GizmoCorner'
import '@/components/Viewport/ViewportHud.css'
import { type GizmoRequest, type Hit, type Pv } from '@/components/misc/CubeGizmo.utils'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { sectionControlsShown, useSectionStore } from '@/stores/sectionStore'
import { useEditorState } from '@/hooks/useEditorState'
import { executeCommand } from '@/hooks/commandRegistry'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { variableScopeAt } from '@/kernel/features/variable'
import Part3D from '@/components/Geometry3D/Part3D'
import PreviewEdgeOverlay from '@/components/Geometry3D/PreviewEdgeOverlay'
import OriginMarker from '@/components/Viewport/OriginMarker'
import FeatureHandles from '@/components/Viewport/FeatureHandles'
import RevolveAxisGuide from '@/components/Viewport/RevolveAxisGuide'
import { FlangeStartMarkers } from '@/components/Viewport/FlangeStartMarkers'
import PartSectionHandle from '@/components/Viewport/PartSectionHandle'
import SectionOverlapCap from '@/components/Geometry3D/SectionOverlapCap'
import ReferencePlane from '@/components/Viewport/ReferencePlane'
import { useEditReferences } from '@/components/editors/useEditReferences'
import CheckerballOrbs from '@/components/Viewport/CheckerballOrbs'
import { instancePatternSites } from '@/components/Viewport/instancePatternSites'
import { usePartSelectionColor } from '@/components/Geometry3D/partSelectionColor'
import { ANCHOR_GIZMO_PX, nextOrbHit, orbsAtCursor, type OrbCycleState } from '@/utils/anchorGizmos'
import { hiddenSelectedBuiltinPlanes } from '@/utils/featureVisibility'
import SceneController from '@/components/Viewport/SceneController'
import FrameFit from '@/components/Viewport/FrameFit'
import { fitGate } from '@/components/Viewport/fitGate'
import { RenderOnChange, RenderOnce } from '@/components/Viewport/RenderOnChange'
import { useSceneExposure } from '@/components/Viewport/SceneExposure'
import { useShaderProbe } from '@/components/Viewport/shaderProbe'
import { useDocCrossingProbe } from '@/components/Viewport/useDocCrossingProbe'
import ShaderWarmup from '@/components/Viewport/ShaderWarmup'
import { useLayerPipelineEffects } from '@/components/Viewport/viewOptionsEffects'
import { usePartSectionFrame, useSectionPipelineEffects } from '@/viewport/useSection'
import { autoRangeFromMeshes } from '@/components/Geometry3D/curvature'
import { MsaaRender } from '@/components/Viewport/MsaaRender'
import { VIEWPORT_CANVAS_GL } from '@/components/Viewport/viewportRenderProfile'
import { INITIAL_CAMERA } from '@/components/Viewport/cameraConstants'
import { fitToContent, hasPartFitBounds, alignToFrame, alignToFace, scaleViewAbout, traceCamera, beginThumbnailCamera } from '@/components/Viewport/cameraController'
import type { TurntableControls } from '@/components/Viewport/turntable'
import EnvLight, { ENV_INTENSITY } from '@/components/Viewport/EnvLight'
import { ENV_HDR_URL } from '@/components/Viewport/envMap'
import { captureThumbnail } from '@/components/Viewport/captureThumbnail'
import UserDefinedPlane from '@/components/Viewport/UserDefinedPlane'
import HelixCurve from '@/components/Viewport/HelixCurve'
import { collectMarkSites, threadSitesFromKey, threadSitesKey } from '@/components/Geometry3D/threadShading'
import { lengthUnitOf, MM_PER_LENGTH_UNIT } from '@/utils/lengthUnit'
import { BUILTIN_PLANE_ROTATIONS } from '@/utils/builtinPlanes'
import { VIEWPORT_BACKGROUND_CSS } from '@/components/Viewport/viewportColor'
import { BUILTIN_FEATURE_IDS } from '@/utils/builtins'
import { calculatePlaneSize, getActiveSketchPlane, sketchBoundsInPlane, sketchPlaneRect } from '@/components/Viewport/viewportPlaneSizing'
import { builtinPlaneTransform } from '@/utils/geometry/partSnapProjection'
import { SketchPlaneDisplay } from '@/components/Viewport/SketchPlaneDisplay'
import ContextMenuDialog from '@/components/dialogs/ContextMenuDialog'
import { IdPickingDriver } from '@/picking'
import SceneProbeDriver from '@/components/Viewport/SceneProbeDriver'
import IdDebugOverlay from '@/components/Viewport/IdDebugOverlay'
import IdPickReadout from '@/components/Viewport/IdPickReadout'
import type { IdPipeline } from '@/picking'
import {
  PART_EDITOR_CONSUMED_LAYERS,
  markClickConsumedByIdDispatch,
  useIdBufferPointerDispatch,
  wasLastClickConsumedByIdDispatch,
  wasLastClickStaleResolve,
  setLastClickStationaryPrimary,
  setLastClickBandDragging,
} from '@/components/Viewport/idDispatch/useIdBufferPointerDispatch'
import { clearAllHover } from '@/components/Viewport/idDispatch/brepAdapters'
import { useRubberBandSelect } from '@/components/Viewport/useRubberBandSelect'
import { shouldOpenRubberBand } from '@/components/Viewport/bandStartPolicy'
import { pressHitFor } from '@/components/Viewport/idDispatch/pressHit'
import { missClearsNormalSelection } from '@/components/Viewport/emptyClickClear'
import { DEFAULT_PART_ROUGHNESS } from '@/components/Geometry3D/constants'
import { createClickGestureTracker, isStationaryPrimaryClick } from '@/utils/clickGesture'
import { useLongPress } from '@/hooks/useLongPress'
import { createPointerClaims } from '@/viewport/pointerClaim'
import { useSelectionPointerUpCleanup } from '@/components/interaction/useSelectionPointerUpCleanup'
import { useDrawToolClickGuardCleanup } from '@/components/Viewport/idDispatch/drawToolClickGuard'
import { useBandClickGuardCleanup } from '@/components/Viewport/idDispatch/bandClickGuard'
import { SheetFlatAnnotations } from '@/components/Viewport/SheetFlatAnnotations'
import { useFlatMeshes } from '@/hooks/useFlatMeshes'
import { partsWithFlatSwap, sheetViewOf } from '@/utils/sheetView'
import {
  getPartsToRender,
  getGhostPartsToRender,
  getSketchesToRender,
  getPreviewParts,
  partLayerOf,
  sketchForRender,
  snapSketchesFor,
  type PartRenderItem,
} from '@/components/Viewport/partUtils'
import { sketchFrame } from '@/utils/geometry/sketchFrame'
import type { SketchData } from '@/types/cad'

// Stabilized props for the R3F Canvas. Inline objects would produce new
// references every Viewport render, forcing CanvasImpl to re-render needlessly.
const CANVAS_STYLE = { width: '100%', height: '100%', background: VIEWPORT_BACKGROUND_CSS }
// The shared canvas GL profile: no browser antialiasing (MsaaRender resolves
// into its own target), alpha and the renderer stencil three's transmission
// pass needs. Both viewports use the same profile.
const CANVAS_GL = VIEWPORT_CANVAS_GL
// `isolation: isolate` makes this div a stacking context, which pens every
// overlay drei portals next to the canvas inside the viewport. drei hands each
// `<Html>` a z-index interpolated over its default range -- up to ~16.8 million
// at the near plane -- so without the pen the constraint tiles (Constraints.tsx)
// and dimension labels (DimensionLabel.tsx) outrank the app's dialogs (9999)
// and paint over them, the closer to the camera the more reliably. The callout
// is off because a hold on the pane opens the app's menu, not iOS's copy sheet.
const PARENT_STYLE: React.CSSProperties = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, touchAction: 'none', isolation: 'isolate', WebkitTouchCallout: 'none' }

export interface ViewportProps {
  onRightClick?: (pos: [number, number]) => void
  // A DOM overlay's own right-click (a constraint tile): the pane's canvas
  // listener never sees it, so the overlay names the selection it picked and the
  // page can open the same menu with that target.
  onSelectionContextMenu?: (selectionId: string, pos: [number, number]) => void
  // Bottom-left overlay content: the measurement readout for the current picks.
  // A node rather than a fixed component so the part and assembly editors can
  // each hand in their own readout.
  readout?: ReactNode
  // The viewer options button. The HUD hands it into the cube frame's corner
  // row, beside Home; the page keeps supplying the node.
  viewOptions?: ReactNode
}

// eslint-disable-next-line react-refresh/only-export-components -- test-only pure helper exported alongside the component for direct unit tests
export function isActive(
  id: string,
  features: Feature[] | undefined,
  rollbackPos: number | undefined,
  visible: Set<string> | undefined,
): boolean {
  if (!features || features.length === 0) return true
  const idx = features.findIndex(f => f.id === id)
  if (idx < 0) return false
  return (rollbackPos === undefined || idx < rollbackPos) && (!visible || visible.has(id))
}

// Three-bit answer for the built-in planes a hidden-but-selected display
// request covers. Kept as a primitive so the editor-store selector below
// re-renders the viewport only when one of the three flips, not on every
// unrelated selection or hover change.
function hiddenPlaneMask(planes: ReadonlySet<string>): number {
  return (planes.has('Front') ? 1 : 0) | (planes.has('Top') ? 2 : 0) | (planes.has('Right') ? 4 : 0)
}

export interface ViewportHandle {
  captureScreenshotForSaving: () => Promise<string | null>
  // A preview thumbnail: frames the standard home direction at the tighter
  // thumbnail margin, captures, then restores the live camera exactly.
  capturePreviewThumbnail: () => Promise<string | null>
  // `onSettled` runs once the camera actually framed content, on the attempt
  // that succeeds rather than on the call that armed the fit. The first-solve
  // thumbnail hangs off it: a capture taken a tick after the request photographs
  // whatever camera happened to be live, often before the fit landed.
  autoZoomToFit: (force?: boolean, onSettled?: () => void) => void
  cancelPendingFit: () => void
  alignCameraToFrame: (frame: PlaneTransform) => void
  alignCameraToFace: (faceNormal: [number, number, number], faceCenter: [number, number, number]) => void
  // Follow a document scaled by `factor` about the world `centre`: the camera
  // scales the same way so the picture does not move. Camera-only.
  scaleCameraAbout: (factor: number, centre: [number, number, number]) => void
}

export default forwardRef<ViewportHandle, ViewportProps>(function Viewport({
  onRightClick,
  onSelectionContextMenu,
  readout,
  viewOptions,
}: ViewportProps, ref) {
  // Session/solver facts come from the publication store; the editor FSM and
  // the derived non-solve fields come from L2.
  const features = usePartEditorStore(s => s.features) as Feature[]
  const doc = usePartEditorStore(s => s.doc)
  const visibleFeatures = usePartEditorStore(s => s.visibleFeatures)
  const visibleParts = usePartEditorStore(s => s.visibleParts)
  const solveResults = usePartEditorStore(s => s.solveResults) as Record<string, SketchData> | undefined
  const sketchFrames = usePartEditorStore(s => s.sketchFrames)
  const parts = usePartEditorStore(s => s.parts)
  // The applied-solve marker: the retry key for a fit that is armed before the
  // solved geometry has been published (see the fit effect below).
  const solveApplied = usePartEditorStore(s => s.solveApplied)
  const pickParts = usePartEditorStore(s => s.pickParts)
  const worldStatus = usePartEditorStore(s => s.worldStatus)
  const sheets = usePartEditorStore(s => s.sheets)
  const publishFlatRefusals = usePartEditorStore(s => s.publishFlatRefusals)
  const otherSketches = usePartEditorStore(s => s.otherSketches) as Record<string, Sketch>
  const rollbackPosition = useEditorState(s => s.rollbackPosition) ?? undefined
  const ghostMode = useEditorState(s => s.ghostMode)
  const partColors = useEditorState(s => s.partColors)
  const partStyle = useEditorState(s => s.partStyle)
  const activeFeatureId = useEditorState(s => s.activeSketchFeatureId) ?? undefined
  const editingFeatureId = useEditorState(s => s.editingFeatureId)
  const activePickField = useSketchEditorStore(s => s.activePickField)
  const pointFieldPicking = activePickField !== null
    && (features ?? []).some((feature) => {
      if (feature.id !== activePickField.featureId) return false
      if (feature.kind === 'instance_pattern') {
        return activePickField.field === 'targets' || activePickField.field === 'reference'
      }
      if (feature.kind === 'transform') {
        return activePickField.field === 'translation_from' || activePickField.field === 'translation_to'
      }
      return false
    })
  const partSelectedColor = usePartSelectionColor()
  const [hoveredOrbKey, setHoveredOrbKey] = useState<string | null>(null)
  const orbClickRef = useRef(false)
  // Repeated clicks at one coincident orb cluster cycle through its sites, so
  // the origin stays reachable beside a body vertex at the same point.
  const orbCycleRef = useRef<OrbCycleState | null>(null)
  // A hidden built-in plane shows while selected, in the selected look, and
  // goes when deselected. This stays out of `visibleFeatures` (which drives the
  // tree eye, Hide/Show and the document write); the selection subscription
  // returns only the three-bit answer so an unrelated selection change does not
  // re-render the viewport.
  const selectedHiddenPlaneMask = useEditorState(s =>
    hiddenPlaneMask(hiddenSelectedBuiltinPlanes(features ?? [], s.normalSelection)))
  const editReferences = useEditReferences()
  const editReferenceHiddenPlaneMask = hiddenPlaneMask(
    hiddenSelectedBuiltinPlanes(features ?? [], editReferences),
  )
  const hiddenPlaneSelectionMask = selectedHiddenPlaneMask | editReferenceHiddenPlaneMask
  const collisionDebug = useViewOptionsStore(s => s.collisionDebug)
  const sectionControls = useSectionStore(sectionControlsShown)
  const shading = useViewOptionsStore(s => s.shading)
  const edges = useViewOptionsStore(s => s.edges)
  const curvature = useViewOptionsStore(s => s.curvature)
  const curvatureKind = useViewOptionsStore(s => s.curvature_kind)
  const setCurvatureAutoRange = useViewOptionsStore(s => s.setCurvatureAutoRange)

  const featureDefs = doc?.features as PartFeature[] | undefined

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const pvRef = useRef<Pv[]>([])
  const hoverRef = useRef<Hit | null>(null)
  const snapRef = useRef<GizmoRequest | null>(null)
  const cameraRef = useRef<THREE.Camera | null>(null)
  const controlsRef = useRef<TurntableControls | null>(null)
  const glRef = useRef<THREE.WebGLRenderer | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  const projectScratch = useRef(new THREE.Vector3())
  // The Canvas's own invalidate, published by RenderOnChange. The viewport
  // draws on demand, so the camera paths below (fit, plane/face alignment) have
  // to ask for their frame themselves.
  const invalidateRef = useRef<(() => void) | null>(null)
  // The latest solve publication as this render received it: the part record
  // and its applied-solve marker, which the store writes in one update. Pairing
  // them means the fit can never read a marker whose part record has not been
  // delivered to the viewport yet.
  const publishedRef = useRef<{ parts: Record<string, PartResult>; solveApplied: number }>({
    parts: {},
    solveApplied: 0,
  })
  // Written during render so the stable fit callbacks read the pair this render
  // emitted; a discarded concurrent render can only leave a pair the store
  // really published, and the next commit replaces it.
  // eslint-disable-next-line react-hooks/refs -- mirror the latest publication into a ref for use inside the stable fit callbacks
  publishedRef.current = { parts, solveApplied }
  const idPipelineRef = useRef<IdPipeline | null>(null)
  const onIdPipelineReady = useCallback((p: IdPipeline) => { idPipelineRef.current = p }, [])
  // One registry per viewport: the dispatcher claims on a handle press and the
  // controller reads the claims, so neither pane can freeze the other's camera.
  const [pointerClaims] = useState(() => createPointerClaims())

  // 267.2/267.4/267.5: canvas-level pointer dispatcher backed by the ID buffer.
  // Consumes dimensionLabel, B-rep face/edge/vertex, sketch, plane, and origin
  // layers (the shared PART_EDITOR_CONSUMED_LAYERS set).
  const consumedLayers = PART_EDITOR_CONSUMED_LAYERS
  // The pick under a hold, published as hover so the menu opens on the same
  // target a mouse right-click would have hovered. Touch has no hover of its
  // own, so the dispatcher fills this in for the hold that asks.
  const longPressHoverRef = useRef<((clientX: number, clientY: number) => void) | null>(null)
  // The hold's click suppression is created with the hold below, while the
  // dispatcher's listeners need it now: one ref closes the loop, and the click
  // it guards only ever arrives after a hold has existed.
  const longPressRef = useRef<{ suppressClick: () => boolean } | null>(null)
  const suppressHoldClick = useCallback(() => longPressRef.current?.suppressClick() ?? false, [])
  const clearIdBufferHover = useIdBufferPointerDispatch({
    glRef, consumedLayers, pointerClaims,
    hoverAtRef: longPressHoverRef,
    suppressClick: suppressHoldClick,
  })

  // The pane's one context-menu entry, shared by the stationary right release
  // and the touch or pen hold. A fit spline's pending stamp-down turns the click
  // into a commit; the gate applies to a hold too, so the two gestures cannot
  // disagree about a stationary release.
  const openViewportMenuAt = useCallback((clientX: number, clientY: number) => {
    if (useSketchEditorStore.getState().finishDraw()) return
    onRightClick?.([clientX, clientY])
  }, [onRightClick])

  // A touch or pen hold on the pane is the right click. The pick is published
  // first so the menu names what the finger was over, then torn down: nothing
  // is hovering once the finger lifts. The HUD (view options and the cube) is a
  // control surface of its own, never the pane.
  const longPress = useLongPress({
    pressIgnoreSelector: '.viewport-hud',
    onHold: ([clientX, clientY]) => {
      longPressHoverRef.current?.(clientX, clientY)
      openViewportMenuAt(clientX, clientY)
      clearIdBufferHover()
    },
  })
  useEffect(() => { longPressRef.current = longPress }, [longPress])

  // Shading/Edges change the ID layers, so a toggle has to dirty the buffer and
  // drop the hover that was resolved against the old ones. The registration
  // hooks dirty the buffer themselves; this adds the hover half.
  useLayerPipelineEffects(clearIdBufferHover)
  // The section changes what the pick buffer sees without a camera move.
  const sectionFrame = usePartSectionFrame()
  useSectionPipelineEffects(sectionFrame, clearIdBufferHover)

  // Bumped when the scene-side prerequisites of a fit become live (the
  // Canvas-owned camera via SceneController, gl/scene via onCreated). R3F
  // renders the scene tree on a later frame than this component's mount, so a
  // fit armed by a warm second-document first solve can fire while the camera
  // is still absent -- tryFit then stays pending, and without this tick the
  // only retry (a bodies change) has already fired and never fires again.
  // The two sources must stay separate: onCreated fires before the scene tree
  // in R3F, so the camera arrival is usually the later event and must not be
  // swallowed by a shared one-shot. onSceneReady needs no latch of its own --
  // it is called from scene-tree effects (never mid-render) and is one-shot
  // per instance inside SceneController.
  const [sceneTick, setSceneTick] = useState(0)
  const onSceneReady = useCallback(() => setSceneTick(t => t + 1), [])

  // Brightness lands on the renderer itself, not on a scene instance; the
  // readiness tick is what tells this hook the renderer ref is finally set.
  useSceneExposure(glRef, invalidateRef, sceneTick)

  const createdLiveRef = useRef(false)
  const onCreated = useCallback((state: { gl: THREE.WebGLRenderer; scene: THREE.Scene }) => {
    glRef.current = state.gl
    sceneRef.current = state.scene
    // Object-level clipping planes (the section view) are ignored by three
    // until this is on. It costs nothing when no material carries a plane.
    state.gl.localClippingEnabled = true
    // Rides the same readiness tick as the scene camera: tryFit's
    // empty-document fallback reads sceneRef, so its availability must also
    // re-attempt a fit that was armed before the Canvas had rendered. Latched:
    // a caller may invoke onCreated while rendering, and re-entering setState
    // from there would loop renders.
    if (createdLiveRef.current) return
    createdLiveRef.current = true
    setSceneTick(t => t + 1)
  }, [])

  // The renderer only exists after onCreated; sceneTick is the readiness signal
  // the probe hook waits for. The label ties each console line to this pane.
  useShaderProbe(glRef, sceneTick, 'part')
  useDocCrossingProbe()

  const captureScreenshotForSaving = useCallback(
    (): Promise<string | null> => captureThumbnail(glRef.current, sceneRef.current, cameraRef.current),
    [],
  )

  // Preview thumbnails use the standard home direction at the tighter margin
  // and put the live camera back before resolving, so a save never leaves the
  // user looking at the home view. One at a time: a second request while a
  // capture is in flight is a miss so the snapshot and restore cannot
  // interleave with the running capture.
  const thumbnailCaptureRef = useRef(false)
  const capturePreviewThumbnail = useCallback(async (): Promise<string | null> => {
    if (thumbnailCaptureRef.current) return null
    const camera = cameraRef.current as THREE.OrthographicCamera | null
    const gl = glRef.current
    const scene = sceneRef.current
    if (!camera || !gl || !scene) return null
    thumbnailCaptureRef.current = true
    try {
      const restoreCamera = beginThumbnailCamera(camera, controlsRef.current, publishedRef.current.parts, scene)
      if (!restoreCamera) return null
      try {
        return await captureThumbnail(gl, scene, camera, { restoreCamera })
      } finally {
        // Idempotent: captureThumbnail's own cleanup already restored unless
        // it returned before its try block.
        restoreCamera()
      }
    } finally {
      thumbnailCaptureRef.current = false
      invalidateRef.current?.()
    }
  }, [])

  // Auto-fit: frame a document's content once, when its geometry first becomes
  // available. `fitPending` is armed by autoZoomToFit() (called imperatively on
  // each document's first solve) and disarmed once fitToContent succeeds. Because
  // it is a re-armable intent, not a permanent latch, loading a second document
  // into the same Viewport re-fits. Camera-only; never mutates app state.
  //
  // An unforced fit does not attempt until this render has seen the document's
  // first applied solve (fitGate). The first-solve callback is a macrotask
  // behind the solve while the solved part arrives through the store
  // publication, and fitToContent's plane fallback succeeds on the reference
  // planes, so an earlier attempt would spend the one fit framing them.
  const fitPendingRef = useRef(false)
  // What armed the pending fit. A forced fit (the cube's Home) must still be
  // forced when the frame retries it, or a press made before the camera was
  // live would be downgraded to a load fit and held by the gate.
  const fitKindRef = useRef<'auto' | 'force'>('auto')
  // Every explicit user camera move during this document's load. A load fit
  // armed after one would reframe the view the user already chose, so the
  // unforced arming is skipped for the rest of the document.
  const userCameraMovesRef = useRef(0)
  // The waiter for the next successful fit, if any. One at a time: the only
  // caller that arms one is the editor's first solve, and a remount replaces it.
  const fitSettledRef = useRef<(() => void) | null>(null)

  const tryFit = useCallback((force = false, inFrame = false) => {
    if (!fitPendingRef.current) return
    // Don't auto-reframe while editing a sketch: rollback-driven body changes
    // during edit must not reposition the camera. The intent stays pending and
    // lands once the edit ends. `force` is the cube's Home press: a deliberate
    // user request always reframes, even mid-edit.
    const editingSketch = !!useEditorState.getState().activeSketchFeatureId
    const published = publishedRef.current
    const hasParts = Object.keys(published.parts).length > 0
    const decision = fitGate({
      force,
      editingSketch,
      solveApplied: published.solveApplied,
      hasParts,
      hasPartBounds: hasPartFitBounds(published.parts),
    })
    if (decision === 'hold') {
      traceCamera('fit:hold', editingSketch ? 'editing sketch' : published.solveApplied < 1 ? 'no applied solve yet' : 'bodies have no vertex bounds yet')
      return
    }
    const camera = cameraRef.current as THREE.OrthographicCamera | null
    if (!camera) return
    // Geometry (binary) arrives after the JSON solve, so the first attempts may
    // find no bounds; stay pending and retry in the next frame.
    if (fitToContent(camera, controlsRef.current, published.parts, sceneRef.current)) {
      fitPendingRef.current = false
      // The fit frame draws the fitted camera itself. Anywhere else the move is
      // outside React, so it has to ask for that frame.
      if (!inFrame) invalidateRef.current?.()
      traceCamera('fit:done')
      const settled = fitSettledRef.current
      fitSettledRef.current = null
      settled?.()
    }
  }, [])

  // Imperative: re-arm the fit for the current document and attempt immediately.
  // This is the single camera-framing entry point: Part.handleFirstSolve calls
  // it (unforced) on each document's first solve, and the cube's Home calls it
  // with force=true to reframe on demand. Guards (editing / no geometry yet /
  // solve not published) live in tryFit, so a stale or mid-edit unforced call
  // is harmless. A document with nothing
  // measurable never settles; its thumbnail is a miss rather than an unframed
  // or blank capture.
  const autoZoomToFit = useCallback((force = false, onSettled?: () => void) => {
    traceCamera('fit:request', 'force=', force)
    if (force) {
      // An explicit Home press outranks a gesture made during the load and
      // restarts the gesture record with the new framing.
      userCameraMovesRef.current = 0
    } else if (userCameraMovesRef.current > 0) {
      // The user already chose the view while this document was loading; the
      // first-solve arming would undo that choice. Drop the intent, and with it
      // the first-solve thumbnail (the assembly makes the same trade on a grab).
      traceCamera('fit:skip', 'user camera move during the load')
      fitPendingRef.current = false
      fitSettledRef.current = null
      return
    }
    fitPendingRef.current = true
    fitKindRef.current = force ? 'force' : 'auto'
    // A new request owns the waiter: a Home press must not inherit the first
    // solve's capture and fire it on the forced fit.
    fitSettledRef.current = onSettled ?? null
    tryFit(force)
    // Still pending (the solve has not been published, or the camera is not
    // live): ask for a frame so the frame-time retry runs.
    if (fitPendingRef.current) invalidateRef.current?.()
  }, [tryFit])

  // The held fit runs inside the frame, before R3F draws: the frame that first
  // contains the solved geometry then paints with the fitted camera. Retrying
  // from an effect would be the same race one task later, because an effect is
  // not ordered against the demand-driven draw. The kind is carried, so a
  // forced fit pressed before the camera was live is still forced here.
  const fitBeforeDraw = useCallback(() => {
    tryFit(fitKindRef.current === 'force', true)
  }, [tryFit])

  // Ask for that retry frame as the fit's prerequisites change: the solved part
  // and its marker are published, or the Canvas-owned camera becomes live
  // (sceneTick; a warm second-document solve can arm the fit before the scene
  // tree has ever rendered). Store writes invalidate on their own, but the
  // sceneTick render does not, and this is also what turns a fit armed after the
  // last frame into one that is attempted. We deliberately do NOT react to
  // edit-state (activeFeatureId) changes: a fit must only land for the initial
  // solve or the cube's Home press, never on edit-exit, undo, or any other
  // solve. tryFit no-ops unless a fit is armed.
  useEffect(() => {
    if (fitPendingRef.current) invalidateRef.current?.()
  }, [parts, solveApplied, sceneTick])

  // The gesture count belongs to one document's load: the solver resets the
  // applied-solve marker on a document change, and the counter follows it.
  useEffect(() => {
    if (solveApplied === 0) userCameraMovesRef.current = 0
  }, [solveApplied])

  // Disarm any pending (deferred) fit so a subsequent doc/body change cannot
  // reframe the camera. Undo/redo use this: undo exits the active sketch edit,
  // which would otherwise let a fit deferred during the edit land and move the
  // camera. Undo/redo must never change the camera.
  const cancelPendingFit = useCallback(() => {
    if (fitPendingRef.current) traceCamera('fit:cancel')
    fitPendingRef.current = false
    // A cancelled fit must not hand a stale thumbnail a frame from a later,
    // unrelated fit (a Home press, for instance).
    fitSettledRef.current = null
  }, [])

  // Any explicit camera intent owns the view from here on. A load fit already
  // pending is dropped, and one armed later is skipped by autoZoomToFit, so a
  // gesture made while a slow part solved is never undone when it lands. The
  // first-solve thumbnail goes with it, which is the assembly's rule too: a
  // view captured from a drag is not a preview of the document.
  const noteUserCameraMove = useCallback(() => {
    userCameraMovesRef.current += 1
    cancelPendingFit()
  }, [cancelPendingFit])

  const alignCameraToFrame = useCallback((frame: PlaneTransform) => {
    noteUserCameraMove()  // the user's framing, not the load fit's
    const camera = cameraRef.current as THREE.OrthographicCamera | null
    if (!camera) return
    alignToFrame(camera, controlsRef.current, frame)
    invalidateRef.current?.()  // camera move outside React, same as the fit
  }, [cameraRef, noteUserCameraMove])

  const alignCameraToFace = useCallback(
    (faceNormal: [number, number, number], faceCenter: [number, number, number]) => {
      noteUserCameraMove()  // the user's framing, not the load fit's
      const camera = cameraRef.current as THREE.OrthographicCamera | null
      if (!camera) return
      alignToFace(camera, controlsRef.current, faceNormal, faceCenter)
      invalidateRef.current?.()  // camera move outside React, same as the fit
    },
    [cameraRef, noteUserCameraMove],
  )

  // One stable callback for every component that asks the Canvas for a frame
  // while acting through refs (the orientation cube's hover and snap).
  const requestRender = useCallback(() => invalidateRef.current?.(), [])

  const scaleCameraAbout = useCallback(
    (factor: number, centre: [number, number, number]) => {
      noteUserCameraMove()  // a user gesture, not the load fit's
      const camera = cameraRef.current
      if (!camera) return
      scaleViewAbout(camera, controlsRef.current, factor, new THREE.Vector3(...centre))
      invalidateRef.current?.()  // camera move outside React, same as the fit
    },
    [noteUserCameraMove],
  )

  useImperativeHandle(
    ref,
    () => ({
      captureScreenshotForSaving,
      capturePreviewThumbnail,
      autoZoomToFit,
      cancelPendingFit,
      alignCameraToFrame,
      alignCameraToFace,
      scaleCameraAbout,
    }),
    [captureScreenshotForSaving, capturePreviewThumbnail, autoZoomToFit, cancelPendingFit, alignCameraToFrame, alignCameraToFace, scaleCameraAbout],
  )

  // Which button opened the gesture and how far it travelled. Shared with the
  // assembly viewport (utils/clickGesture) so the two editors can never disagree
  // about what counts as a click and what counts as a camera drag.
  const clickGesture = useRef(createClickGestureTracker())

  // Layer 3B: clear isPointerDown on any pointer-up (including off-canvas releases).
  useSelectionPointerUpCleanup()

  // Layer 3C: clear a stale draw-tool click-consumed flag when a gesture ends
  // without ever producing a click on the canvas (see drawToolClickGuard.ts).
  useDrawToolClickGuardCleanup()

  // Same hygiene for the band guard: a teardown no click follows (cancel,
  // stranded release) must not eat the next gesture's click.
  useBandClickGuardCleanup()

  // 268: rubber-band drag-box selection on empty canvas space. Shares the
  // dispatcher's consumedLayers so a sweep never collects a layer the editor
  // does not consume.
  const rubberBand = useRubberBandSelect(glRef, consumedLayers)

  const onPointerMissed = useCallback(() => {
    if (missClearsNormalSelection({
      clickConsumedByIdDispatch: wasLastClickConsumedByIdDispatch(),
      clickWasStaleResolve: wasLastClickStaleResolve(),
      bandDragging: rubberBand.state.isDraggingRef.current,
      stationaryPrimaryClick: isStationaryPrimaryClick(clickGesture.current.state),
    })) {
      useSketchEditorStore.getState().clearNormalSelection()
    }
  }, [rubberBand])

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (!e.isPrimary) return  // Ignore non-primary pointers (multi-touch)
    // A touch or pen press may become the pane's menu on release; the mouse's
    // own right-click is left to the native context menu event and the release.
    longPress.onPointerDown(e)
    clickGesture.current.down(e.pointerId, e.button, e.clientX, e.clientY)

    // 268: attempt rubber-band on left-click in empty space.
    if (e.button === 0) {
      const s = useSketchEditorStore.getState()
      const hasHover = !!(s.hoveredSelectionId
        || s.hoveredVertexId
        || s.hoveredConstraintEntityIds.size > 0)
      // The band gate is a pure decision (bandStartPolicy) so the dimension
      // placement case is unit tested away from the Viewport. A pending
      // dimension pick means the next empty-space click finalises the
      // dimension; opening a box there would swallow that click (bandClickGuard)
      // and replace the selection, so the pane must not start a band then.
      // The dispatcher's own resolve of this press (pressHitFor) outranks the
      // lagging hover: a press on a dimension label is the label's drag even
      // when no hover reached it yet.
      if (shouldOpenRubberBand({
        activeTool: s.activeTool,
        dimensionPickCount: s.dimensionPicks.length,
        hasHover,
        pressHit: pressHitFor(e.nativeEvent),
      })) {
        // Capture is NOT taken here. Everything interactive in this pane -- the R3F
        // event source, the id-buffer canvas, the cube gizmo overlay -- is a
        // descendant, so capturing on press retargets the whole gesture and its
        // trailing click onto this div and starves all of them. A stationary press is
        // an ordinary click and must keep its own target; the band takes capture on
        // the move that first opens a box instead (handlePointerMove).
        rubberBand.onPointerDown(e)
      }
    }
  }, [longPress, rubberBand])

  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    if (!e.isPrimary) return  // Ignore non-primary pointers (multi-touch)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (orbClickRef.current) {
      // The click event lands right after this release; clear the swallow flag
      // on the next macrotask so a press that never produces a click cannot
      // eat a later one.
      setTimeout(() => { orbClickRef.current = false }, 0)
    }
    const hadDown = clickGesture.current.state.origin !== null
    const click = clickGesture.current.up(e.pointerId, e.clientX, e.clientY)
    // A release with no matching press (the gesture started outside the pane)
    // owns neither the rubber band nor the context menu.
    if (!hadDown) return

    // Read the rubber-band drag flag BEFORE teardown: onPointerUp runs endDrag
    // synchronously and clears the ref, so reading after it would always be false.
    const bandWasDragging = rubberBand.state.isDraggingRef.current

    // Always commit or cancel the rubber-band so it never stays sticky after release.
    rubberBand.onPointerUp()

    // Publish the two halves of the miss-clear predicate the backplane path
    // cannot read for itself. The Canvas `onPointerMissed` path reads these same
    // facts from live refs; both paths must reach the identical predicate so a
    // click that clears in one clears in the other.
    setLastClickStationaryPrimary(isStationaryPrimaryClick(click))
    setLastClickBandDragging(bandWasDragging)

    if (click.wasDrag) return

    if (e.button === 2) {
      // A stationary right click is the fit spline's mouse stamp-down (the twin
      // of Enter). It commits in the shared entry, after the gesture tracker has
      // ruled out a right-drag orbit, and it must not also open the context menu.
      openViewportMenuAt(e.clientX, e.clientY)
    }
  }, [openViewportMenuAt, rubberBand])

  // The browser tore the gesture away (a touch became a scroll, the pointer
  // was lost): no pointer-up will follow, so drop the band and the click
  // gesture here or a stale origin would pair with the NEXT release.
  const handlePointerCancel = useCallback((e: React.PointerEvent) => {
    if (!e.isPrimary) return  // a secondary pointer going away owns no part of the primary gesture
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    clickGesture.current.reset()
    rubberBand.onPointerCancel()
    orbClickRef.current = false
    // No click follows a cancel: the backplane must not treat a lost gesture as
    // empty-space deselect.
    setLastClickStationaryPrimary(false)
    setLastClickBandDragging(false)
  }, [rubberBand])

  const showOrigin = isActive('Origin', features, rollbackPosition, visibleFeatures)
  const showFront  = isActive('Front',  features, rollbackPosition, visibleFeatures) || (hiddenPlaneSelectionMask & 1) !== 0
  const showTop    = isActive('Top',    features, rollbackPosition, visibleFeatures) || (hiddenPlaneSelectionMask & 2) !== 0
  const showRight  = isActive('Right',  features, rollbackPosition, visibleFeatures) || (hiddenPlaneSelectionMask & 4) !== 0

  const sheetViews = useMemo(
    () => sheetViewOf(features ?? [], parts, sheets),
    [features, parts, sheets],
  )
  const flatMeshes = useFlatMeshes({ features: features ?? [], partResults: parts, sheets })
  const flatRefusals = flatMeshes.refusals
  useEffect(() => {
    publishFlatRefusals(flatRefusals)
  }, [flatRefusals, publishFlatRefusals])

  const partItems = useMemo(
    () => partsWithFlatSwap(
      getPartsToRender(parts, features, rollbackPosition, visibleParts),
      sheetViews,
      flatMeshes.meshes,
    ),
    [parts, features, rollbackPosition, visibleParts, sheetViews, flatMeshes.meshes]
  )

  // The legend names the range the bodies are actually painted with, and the
  // range spans the whole visible scene. Parts only compute their own field;
  // this is the one place that sees them all.
  useEffect(() => {
    if (!curvature) {
      setCurvatureAutoRange(null)
      return
    }
    const meshes = partItems.filter(item => item.visible).map(item => item.mesh)
    setCurvatureAutoRange(autoRangeFromMeshes(meshes, curvatureKind))
  }, [curvature, curvatureKind, partItems, setCurvatureAutoRange])

  // Show ALL pickBodies regardless of rollbackPosition -- these represent the body
  // state before entering edit mode, and the user needs to see every prior body to
  // pick faces/edges as references for the feature being edited. Parts the edit
  // removes stay, marked doomed (see getGhostBodiesToRender).
  const pickPartItems = useMemo(
    () => getGhostPartsToRender(pickParts, parts, features, partStyle),
    [pickParts, parts, features, partStyle]
  )

  // The ghost layer is the edit-time frame: ghostMode while a feature edit is
  // open, and the solver's settling status after the panel closes. The exit
  // solve keeps the pair alive until it applies, so the first new frame is the
  // final model, never the truncated preview drawn as a solid.
  const partLayer = partLayerOf(ghostMode, worldStatus)

  // While an instance pattern's Points or Reference field, or a transform's
  // reference/target point field, is the active pick, the pickable bodies (the
  // ghost layer during an edit, the solid layer otherwise) offer their point
  // sites as checkerballs, plus the origin.
  const orbSites = useMemo(() => {
    if (!pointFieldPicking) return []
    const items = partLayer === 'ghost' ? pickPartItems : partItems
    return instancePatternSites(items, { showFaces: shading, showEdges: edges })
  }, [pointFieldPicking, partLayer, pickPartItems, partItems, shading, edges])

  const orbViews = useMemo(
    () => orbSites.map(site => ({ ...site, aimed: editReferences.has(site.ref) })),
    [orbSites, editReferences],
  )

  // A cycle belongs to the pick field it was started on, so disarming the
  // picker, moving to another field or another feature starts clean.
  const pickFieldKey = activePickField === null
    ? null
    : `${activePickField.featureId}\n${activePickField.field}`
  useEffect(() => {
    orbCycleRef.current = null
    setHoveredOrbKey(null)
  }, [pointFieldPicking, pickFieldKey])

  const previewPartItems = useMemo(() => {
    if (partLayer === 'ghost') {
      return getPartsToRender(parts, features, undefined, visibleParts)
    }
    return getPreviewParts(parts, features, rollbackPosition, visibleParts)
  }, [parts, features, rollbackPosition, visibleParts, partLayer])

  const activeSketchFeatures = useMemo(
    () => getSketchesToRender(features, rollbackPosition, visibleFeatures),
    [features, rollbackPosition, visibleFeatures]
  )

  // Build a combined otherSketches that includes cross-sketch entities AND projected body geometry.
  // Part geometry is projected to 2D using the active sketch's plane transform so snap detection
  // can treat it as regular sketch candidates (with a BODY_SNAP_FEAT_PREFIX sentinel featureId).
  // The decision lives in partUtils so it is unit tested away from the Viewport.
  const combinedOtherSketches = useMemo(
    () => snapSketchesFor(
      otherSketches,
      activeFeatureId,
      activeFeatureId ? solveResults?.[activeFeatureId] : undefined,
      features?.find(f => f.id === activeFeatureId),
      partItems,
    ),
    [activeFeatureId, solveResults, features, partItems, otherSketches],
  )

  const planeSizes = useMemo(() => {
    const sizes: Record<string, number> = {}
    features?.forEach(f => {
      if (f.kind === 'plane') {
        sizes[f.id] = calculatePlaneSize(f.definition, parts)
      }
    })
    return sizes
  }, [features, parts])

  // The marked walls each body shades. The hide/rollback filter runs on the
  // feature list first, so a hidden hole or mark takes its thread shading with
  // it. The pitch is scaled to the document unit here, the one place that knows it.
  const lengthUnit = lengthUnitOf(doc?.length_unit)
  const threadKey = useMemo(
    () => threadSitesKey(collectMarkSites(
      (features ?? []).filter(f => isActive(f.id, features, rollbackPosition, visibleFeatures)),
      solveResults,
      lengthUnit,
    )),
    [features, rollbackPosition, visibleFeatures, solveResults, lengthUnit],
  )
  // Keyed on content, so an edit that leaves every thread alone keeps the
  // index identity and no threaded body rebuilds its geometry for it.
  const threadSites = useMemo(() => threadSitesFromKey(threadKey), [threadKey])

  // CSS pixels relative to the canvas, matching the pointer's client coords so
  // the checkerball hit test uses the same space the orbs are drawn in.
  const cssCursorFromPointer = useCallback((e: { clientX: number; clientY: number }) => {
    const gl = glRef.current
    if (!gl) return null
    const rect = gl.domElement.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }, [])

  // World point to CSS pixels through the live camera, matching the assembly
  // viewport's orb projection.
  const toScreen = useCallback((point: [number, number, number]): [number, number] | null => {
    const camera = cameraRef.current
    const gl = glRef.current
    if (!camera || !gl) return null
    const rect = gl.domElement.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null
    const v = projectScratch.current.set(point[0], point[1], point[2]).project(camera)
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) return null
    return [(v.x * 0.5 + 0.5) * rect.width, (0.5 - v.y * 0.5) * rect.height]
  }, [])

  // A checkerball click is a pick of the site's stored ref: it goes through the
  // normal selection arrival path, never a parallel mutation path. The
  // pointerdown is caught in the capture phase so it neither starts an orbit
  // nor reaches the ID buffer's click resolver, and the trailing click is
  // swallowed for the same reason.
  const handleOrbPointerDownCapture = useCallback((e: React.PointerEvent) => {
    if (orbSites.length === 0 || e.button !== 0 || e.isPrimary === false) return
    if (e.target instanceof Element && e.target.closest('.viewport-hud')) return
    const css = cssCursorFromPointer(e)
    const hits = css ? orbsAtCursor(orbSites, toScreen, css, ANCHOR_GIZMO_PX) : []
    const step = nextOrbHit(hits, orbCycleRef.current)
    if (step === null) return
    orbCycleRef.current = step.cycle
    const orb = step.hit
    e.preventDefault()
    e.stopPropagation()
    orbClickRef.current = true
    // The cue names the candidate the following click picks, so it moves on
    // as soon as a click advances the cluster.
    setHoveredOrbKey(nextOrbHit(hits, step.cycle)?.hit.key ?? null)
    useSketchEditorStore.getState().toggleNormalSelection(orb.ref)
  }, [cssCursorFromPointer, orbSites, toScreen])

  const handleOrbClickCapture = useCallback((e: React.MouseEvent) => {
    if (!orbClickRef.current) return
    orbClickRef.current = false
    e.preventDefault()
    e.stopPropagation()
    markClickConsumedByIdDispatch()
  }, [])

  // Latch the travel as it happens, then hand the move on to the rubber band. An
  // orbit that swings out and returns near its start would otherwise read as a
  // stationary click when only the two end points are compared.
  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    // The pointer id rides along: a second finger's move must not latch the
    // primary gesture's click tracker (utils/clickGesture guards on it).
    clickGesture.current.move(e.pointerId, e.clientX, e.clientY)
    if (orbSites.length > 0) {
      if (e.buttons !== 0) {
        setHoveredOrbKey(prev => prev === null ? prev : null)
      } else {
        const css = cssCursorFromPointer(e)
        const hits = css ? orbsAtCursor(orbSites, toScreen, css, ANCHOR_GIZMO_PX) : []
        const key = nextOrbHit(hits, orbCycleRef.current)?.hit.key ?? null
        setHoveredOrbKey(prev => prev === key ? prev : key)
      }
    }
    // The box just opened: from here on the gesture belongs to the band, and
    // capture is what delivers its release even if it lands off-pane.
    if (rubberBand.onPointerMove(e)) e.currentTarget.setPointerCapture(e.pointerId)
  }, [cssCursorFromPointer, orbSites, rubberBand, toScreen])

  // Pointer-leave must tear the hover down: the id-buffer dispatch hook only
  // listens for move/down/click, so a stale hover would otherwise block the
  // rubber-band start on re-entry and offer "Normal to" for a face the pointer
  // is no longer over. Same teardown the assembly viewport applies. Beyond the
  // store clear, clearIdBufferHover also invalidates the dispatcher's own
  // in-flight GPU-readback resolve: without it, a hover resolve already
  // launched before the pointer left can land a frame later and redraw the
  // highlight the leave was meant to clear.
  const handlePointerLeave = useCallback(() => {
    clearAllHover()
    clearIdBufferHover()
    setHoveredOrbKey(null)
    orbCycleRef.current = null
  }, [clearIdBufferHover])

  const handleContextMenu = useCallback((e: React.MouseEvent) => { e.preventDefault() }, [])

  const renderPartItem = (b: PartRenderItem, capBand: number) => (
    <Part3D
      key={b.key}
      featureId={b.featureId}
      partId={b.partId}
      mesh={b.mesh}
      edges={b.edges}
      edgeQueries={b.edgeQueries}
      edgeCreatedBy={b.edgeCreatedBy}
      vertices={b.vertices}
      vertexQueries={b.vertexQueries}
      hiddenEdges={b.hiddenEdges}
      hiddenVertices={b.hiddenVertices}
      visible={b.visible}
      color={partColors?.[b.key]}
      transparency={partStyle?.[b.key]?.transparency ?? 0}
      roughness={partStyle?.[b.key]?.roughness ?? DEFAULT_PART_ROUGHNESS}
      metalness={partStyle?.[b.key]?.metalness ?? 0}
      transmission={partStyle?.[b.key]?.transmission ?? 0}
      finish={partStyle?.[b.key]?.finish ?? null}
      mmPerUnit={MM_PER_LENGTH_UNIT[lengthUnit]}
      doomed={b.doomed}
      showFaces={shading}
      showEdges={edges}
      capBand={capBand}
      threadSites={threadSites}
    />
  )

  return (
    <div
      style={PARENT_STYLE}
      onPointerDownCapture={handleOrbPointerDownCapture}
      onClickCapture={handleOrbClickCapture}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerMove={handlePointerMove}
      onPointerCancel={handlePointerCancel}
      onPointerLeave={handlePointerLeave}
      onContextMenu={handleContextMenu}
    >
      <Canvas
        orthographic
        camera={INITIAL_CAMERA}
        style={CANVAS_STYLE}
        gl={CANVAS_GL}
        // Demand, not the R3F default "always": the scene draws when something
        // that feeds it changed (RenderOnChange below, the reconciler's own
        // instance invalidations, TurntableControls' change listener), never once
        // per display refresh. An idle viewport presents nothing, so a
        // compositor that mishandles a re-presented canvas has no frame to get
        // wrong, and the GPU and battery stay idle with it.
        frameloop="demand"
        onCreated={onCreated}
        onPointerMissed={onPointerMissed}
      >
        <RenderOnChange invalidateRef={invalidateRef} />
        <MsaaRender />

        <SceneController
          key="scene-ctrl"
          gizmoCanvasRef={canvasRef}
          pvRef={pvRef}
          hoverRef={hoverRef}
          snapRef={snapRef}
          cameraRef={cameraRef}
          controlsRef={controlsRef}
          pointerClaims={pointerClaims}
          onReady={onSceneReady}
          onUserCameraMove={noteUserCameraMove}
        />

        {/* The load-time fit runs here, at the start of a frame and before the
            draw, so the first frame with the solved part is already framed. */}
        <FrameFit onFrame={fitBeforeDraw} />

        <IdPickingDriver onReady={onIdPipelineReady} />
        <SceneProbeDriver />
        {collisionDebug && <IdDebugOverlay />}

        {/* Local boundary so the 1.47 MB HDR no longer hides and re-shows the
            entire Canvas subtree (which destroys and recreates the IdPipeline on
            every cold new-tab reveal). Mirrors PlaneVisual's <Text> boundary. */}
        <Suspense fallback={null}>
          <Environment files={ENV_HDR_URL} background={false} environmentIntensity={ENV_INTENSITY} />
          {/* The open stages are compiled once the HDR has landed: the env map
              is part of the program key. */}
          <ShaderWarmup
            kind="part"
            glRef={glRef}
            sceneRef={sceneRef}
            cameraRef={cameraRef}
            ready={sceneTick}
          />
          {/* The env map lands after the first painted frame and touches no
              R3F instance, so on demand it asks for its own frame. */}
          <RenderOnce />
        </Suspense>
        <EnvLight />

        {showOrigin && <OriginMarker />}
        {showFront  && <ReferencePlane rotation={BUILTIN_PLANE_ROTATIONS.builtin_plane_front} label="Front" />}
        {showTop    && <ReferencePlane rotation={BUILTIN_PLANE_ROTATIONS.builtin_plane_top} label="Top" />}
        {showRight  && <ReferencePlane rotation={BUILTIN_PLANE_ROTATIONS.builtin_plane_right} label="Right" />}

        {(features ?? [])
          .filter(f => f.kind === 'plane' && !BUILTIN_FEATURE_IDS.has(f.id))
          .filter(f => isActive(f.id, features, rollbackPosition, visibleFeatures))
          .map(f => {
            const solveResult = solveResults?.[f.id]
            if (!solveResult?.plane_transform) return null
            return (
              <UserDefinedPlane
                key={f.id}
                featureId={f.id}
                label={f.label || f.id}
                planeTransform={solveResult.plane_transform}
                size={planeSizes[f.id]}
              />
            )
          })}

        {(features ?? [])
          .filter(f => f.kind === 'helix')
          .filter(f => isActive(f.id, features, rollbackPosition, visibleFeatures))
          .map(f => {
            const curve = solveResults?.[f.id]?.curve
            if (!curve) return null
            return (
              <HelixCurve
                key={f.id}
                featureId={f.id}
                curve={curve}
                isEditing={editingFeatureId === f.id}
              />
            )
          })}

        {(() => {
          const sketchPlaneQuery = getActiveSketchPlane(activeFeatureId, features)
          if (!sketchPlaneQuery) return null

          const sketchFeature = features?.find(f => f.id === activeFeatureId)
          const sketchLabel = sketchFeature?.label || activeFeatureId

          // The quad covers the solved sketch plus a margin, and never shrinks
          // below the default square (all it shows before the first solve). It
          // updates per solve, not per drag frame: the drag preview lives
          // inside Geometry3D.
          const quad = builtinPlaneTransform(sketchPlaneQuery)
          const authored = featureDefs?.find(fd => fd.id === activeFeatureId)
          const solveResult = activeFeatureId ? solveResults?.[activeFeatureId] : undefined
          const frame = authored?.kind === 'sketch' && activeFeatureId
            ? sketchFrame(solveResult, sketchFrames?.[activeFeatureId], authored.plane, authored.edit_frame, editingFeatureId === activeFeatureId)
            : undefined
          const bounds = quad && frame && solveResult?.solved
            ? sketchBoundsInPlane(solveResult.solved, frame.plane_transform, quad)
            : null

          return (
            <SketchPlaneDisplay
              key="sketch-plane"
              planeQuery={sketchPlaneQuery}
              rect={sketchPlaneRect(bounds, lengthUnit)}
              sketchLabel={sketchLabel}
            />
          )
        })()}

        {activeSketchFeatures.map(f => {
          const solveResult = solveResults?.[f.id]
          const authored = featureDefs?.find(fd => fd.id === f.id)
          const fullFeatureDef = authored?.kind === 'sketch' ? authored : f
          const rememberedFrame = sketchFrames?.[f.id]
          const frame = sketchFrame(
            solveResult,
            rememberedFrame,
            fullFeatureDef.plane,
            fullFeatureDef.edit_frame,
            editingFeatureId === f.id,
          )
          // Solved geometry when the solve has landed, else the authored
          // `initial` shape: the choice is pure and tested in partUtils. The
          // The frame's originLocal keeps the fallback's derived constraints on
          // the same document origin during the pruned window, and the variable
          // scope lets a pre-solve expression label show its value.
          const scopeFeatures = featureDefs ?? []
          const scopeIndex = scopeFeatures.findIndex(feature => feature.id === f.id)
          const variables = scopeIndex >= 0 ? variableScopeAt(scopeFeatures, scopeIndex, solveResults) : {}
          const { sketch, constraints } = sketchForRender(
            solveResults?.[f.id], fullFeatureDef, variables, frame?.originLocal,
          )
          // Face-projection members are solve-time entities, not document rows;
          // the editor's kind/selection maps need them alongside the authored
          // rows or a projected member reads as a ghost. A construction wire's
          // members carry the flag so the editor's construction set agrees with
          // the dashed render.
          const constructionWires = new Set(
            (fullFeatureDef.constraints ?? [])
              .filter(c => c.kind === 'projection' && c.construction === true)
              .map(c => c.id),
          )
          const derivedEntities = Object.entries(solveResult?.projection_members ?? {})
            .flatMap(([constraintId, report]) => report.entities.map(e => ({
              id: e.id,
              kind: e.kind,
              ...(constructionWires.has(constraintId) ? { construction: true } : {}),
            })))
          const entities = [...(fullFeatureDef.entities ?? []), ...derivedEntities]
          const isActiveFeature = f.id === activeFeatureId
          return (
            <Geometry3D
              key={f.id}
              featureId={f.id}
              solved={sketch}
              entities={entities}
              projectionMembers={solveResult?.projection_members}
              constraints={constraints}
              topology={solveResult?.topology}
              activeFeatureId={activeFeatureId}
              plane={fullFeatureDef.plane}
              result={solveResult}
              rememberedFrame={rememberedFrame}
              editFrame={fullFeatureDef.edit_frame}
              solveStatus={solveResult?.status}
              entityStatus={solveResult?.features}
              otherSketches={isActiveFeature ? combinedOtherSketches : undefined}
              featureDef={fullFeatureDef}
              documentFeatures={featureDefs}
              droppedConstraints={solveResult?.dropped_constraints}
              // activeSketchFeatures is already the folded visible set (and
              // drops suppressed rows), so these two are true/false for every
              // sketch here. They are passed anyway: the registration helper is
              // the second gate, and a caller that maps a wider feature list
              // cannot silently skip it.
              visible={visibleFeatures.has(f.id)}
              suppressed={f.suppressed === true}
              onSelectionContextMenu={onSelectionContextMenu}
            />
          )
        })}

        {partLayer === 'ghost' ? (
          <>
            {pickPartItems.map(renderPartItem)}
            <PreviewEdgeOverlay items={previewPartItems} pickItems={pickPartItems} />
          </>
        ) : (
          <>
            {partItems.map(renderPartItem)}
            <SheetFlatAnnotations items={partItems} />
          </>
        )}

        {/* The checkerball point picker while an instance pattern's Points or
            Reference field is armed, over the same bodies the ID buffer makes
            pickable. */}
        {orbSites.length > 0 && (
          <CheckerballOrbs orbs={orbViews} hoveredKey={hoveredOrbKey} selectedColor={partSelectedColor} />
        )}

        {/* Red where two bodies claim the same cut face. Follows Shading, like
            the caps it paints over. */}
        {shading && <SectionOverlapCap invalidate={requestRender} />}

        {/* Draggable editing arrow for the feature open in the editor panel. */}
        <FeatureHandles />
        {/* The revolve axis line while the editor holds it or the Axis field hovers a candidate. */}
        <RevolveAxisGuide />
        {/* The open edge flange editor marks each picked edge's start end. */}
        <FlangeStartMarkers />
        {/* The section plane's faint outline and its offset drag arrow. Only
            mounted while a section shows its controls: it owns the same
            screen-scaled arrow machinery as a feature handle, which needs a
            live camera. The cut does not depend on it. */}
        {sectionControls && <PartSectionHandle frame={sectionFrame} />}
      </Canvas>

      {/* Reads the pick pass in words while the collision debug view is on:
          which entities the cursor's disc actually covers, in the order the
          click would take them. The buffer overlay can only show that a mark
          exists, not which entity it is. */}
      {collisionDebug && <IdPickReadout glRef={glRef} />}

      {/* 268: rubber-band drag-box selection overlay. A box is crossing-only;
          the window-mode styling and its mode branch were deleted with the
          dead window selection path. */}
      {rubberBand.state.dragging && rubberBand.state.rect && (
        <div style={(() => {
          const color = '#81c784'
          const fill  = 'rgba(129,199,132,0.08)'
          // CSS `dashed` has no length control; use background gradients for custom dash size.
          const dash = `${color} 0, ${color} 5px, transparent 5px, transparent 8px`
          return {
            position: 'absolute' as const,
            left: rubberBand.state.rect.x,
            top: rubberBand.state.rect.y,
            width: rubberBand.state.rect.w,
            height: rubberBand.state.rect.h,
            backgroundImage: [
              `repeating-linear-gradient(90deg, ${dash})`,
              `repeating-linear-gradient(90deg, ${dash})`,
              `repeating-linear-gradient(0deg,  ${dash})`,
              `repeating-linear-gradient(0deg,  ${dash})`,
            ].join(', '),
            backgroundSize: '8px 1px, 8px 1px, 1px 8px, 1px 8px',
            backgroundPosition: '0 0, 0 100%, 0 0, 100% 0',
            backgroundRepeat: 'repeat-x, repeat-x, repeat-y, repeat-y',
            backgroundColor: fill,
            pointerEvents: 'none' as const,
            zIndex: 10,
          }
        })()} />
      )}

      <div className="viewport-hud">
        <GizmoFrame
          viewOptions={viewOptions}
          // The Home button and the `f` key are one path, the view_home
          // command, which comes back to autoZoomToFit(true) through the
          // handle: forced, so it reframes in either direction and also mid
          // sketch edit, where the unforced load fit is held off.
          onHome={() => executeCommand('view_home')}
        >
          <CubeGizmoCanvas
            canvasRef={canvasRef}
            pvRef={pvRef}
            hoverRef={hoverRef}
            snapRef={snapRef}
            cameraRef={cameraRef}
            // The cube's hover highlight and its click-to-snap move the camera
            // through refs, and its 2D canvas is painted from the render loop's
            // useFrame; with the loop on demand each of those needs a frame.
            onRequestRender={requestRender}
          />
        </GizmoFrame>
      </div>
      <div className="viewport-readout">{readout}</div>
      <ContextMenuDialog />
    </div>
  )
})
