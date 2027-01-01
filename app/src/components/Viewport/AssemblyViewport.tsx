// The assembly editor's scene. Stage 6f: three earlier stages deferred their
// render work here: 6c's assembly origin + planes, 6d's drag and triad-gizmo
// pointer surface, and 6e's edge curves. Stage 7.5 added the ID-picking driver
// and hover-gated anchor gizmos on top.
//
// This is NOT the part editor's Viewport. That one is bound to partEditorStore
// and sketchEditorStore, which stay single-part by design, so the assembly gets
// its own shell over the same scene furniture (SceneController, EnvLight,
// CubeGizmoCanvas). What the shell computes is nothing: the render list comes
// from utils/assemblyRender.ts, every gesture goes through
// picking/assemblyPointer.ts, and the anchor set under the cursor comes from
// utils/anchorGizmos.ts, all viewport-free and unit-tested.

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, Suspense } from 'react'
import type { ReactNode } from 'react'
import { Canvas } from '@react-three/fiber'
import { Environment } from '@react-three/drei'
import * as THREE from 'three'
import { CubeGizmoCanvas } from '@/components/misc/CubeGizmo'
import { GizmoFrame } from '@/components/misc/GizmoCorner'
import '@/components/Viewport/ViewportHud.css'
import type { GizmoRequest, Hit, Pv } from '@/components/misc/CubeGizmo.utils'
import SceneController from '@/components/Viewport/SceneController'
import FrameFit from '@/components/Viewport/FrameFit'
import { fitGate } from '@/components/Viewport/fitGate'
import { RenderOnChange, RenderOnce } from '@/components/Viewport/RenderOnChange'
import { MsaaRender } from '@/components/Viewport/MsaaRender'
import { useSceneExposure } from '@/components/Viewport/SceneExposure'
import { useShaderProbe } from '@/components/Viewport/shaderProbe'
import { VIEWPORT_BACKGROUND_CSS } from '@/components/Viewport/viewportColor'
import { VIEWPORT_CANVAS_GL } from '@/components/Viewport/viewportRenderProfile'
import ShaderWarmup from '@/components/Viewport/ShaderWarmup'
import EnvLight, { ENV_INTENSITY } from '@/components/Viewport/EnvLight'
import { ENV_HDR_URL } from '@/components/Viewport/envMap'
import { INITIAL_CAMERA } from '@/components/Viewport/cameraConstants'
import { beginThumbnailCamera, fitToContent, hasPartFitBounds, shouldAutoFit, traceCamera } from '@/components/Viewport/cameraController'
import type { TurntableControls } from '@/components/Viewport/turntable'
import AnchorGizmos from '@/components/Viewport/assembly/AnchorGizmos'
import AssemblyPartMesh from '@/components/Viewport/assembly/AssemblyPartMesh'
import AssemblyBuiltin from '@/components/Viewport/assembly/AssemblyBuiltin'
import AssemblyPickLayers from '@/components/Viewport/assembly/AssemblyPickLayers'
import AssemblySelectionHighlight from '@/components/Viewport/assembly/AssemblySelectionHighlight'
import FlipAxisGizmo from '@/components/Viewport/assembly/FlipAxisGizmo'
import GizmoPickLayer from '@/components/Viewport/assembly/GizmoPickLayer'
import RollGuideGizmo, { type RollGuideSpec } from '@/components/Viewport/assembly/RollGuideGizmo'
import TriadGizmo from '@/components/Viewport/assembly/TriadGizmo'
import IdDebugOverlay from '@/components/Viewport/IdDebugOverlay'
import type { EdgeCurve } from '@/kernel/partBundle'
import { poseAnchorTable } from '@/kernel/anchorPose'
import IdPickingDriver from '@/picking/IdPickingDriver'
import type { IdPipeline } from '@/picking'
import {
  EDGE_LAYER_NAME, FACE_LAYER_NAME, FEATURE_HANDLE_LAYER_NAME, GIZMO_HANDLE_LAYER_NAME,
  ORIGIN_LAYER_NAME, PLANE_LAYER_NAME, VERTEX_LAYER_NAME,
} from '@/picking'
import { useAssemblyStore } from '@/stores/assemblyStore'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { sectionControlsShown, useSectionStore } from '@/stores/sectionStore'
import { autoRangeFromMeshes } from '@/components/Geometry3D/curvature'
import { useLayerPipelineEffects } from '@/components/Viewport/viewOptionsEffects'
import SectionPlaneHandle from '@/components/Viewport/SectionPlaneHandle'
import SectionOverlapCap from '@/components/Geometry3D/SectionOverlapCap'
import { sectionSourceForHit, useAssemblySection } from '@/components/Viewport/assembly/useAssemblySection'
import { SECTION_PICK_LAYERS } from '@/viewport/sectionPick'
import { ANCHOR_GIZMO_PX, mergeAnchorGizmos, orbAtCursor, refFrame, refHasFrameAxis, resolveAnchorGizmos } from '@/utils/anchorGizmos'
import { mateFlipAxis } from '@/utils/flipAxis'
import { entityKeysForMate, mateRefOverlay } from '@/utils/mateHighlight'
import {
  capBandsFor,
  drawnPartsCentre,
  drawnPoseTable,
  getAssemblyBuiltinsToRender,
  getAssemblyPartGroups,
  gizmoFrame,
  partBasesFor,
} from '@/utils/assemblyRender'
import { captureThumbnail } from '@/components/Viewport/captureThumbnail'
import { createAssemblyPointerAdapter, gestureAllowsSelect, missClearPlan, missClearsSelection } from '@/picking/assemblyPointer'
import type { PointerRef } from '@/utils/assemblyGesture'
import { p2w } from '@/components/Geometry3D/sketchSceneHelpers'
import { ringScreenSample } from '@/components/Viewport/ringScreen'
import { GIZMO_PIXELS, parseGizmoHandleKey } from '@/utils/gizmoPickGeometry'
import { canMove } from '@/utils/partManipulation'
import { partFreeDof } from '@/utils/core/assemblyStatus'
import { drawnPickParts, offsetPickParts } from '@/utils/assemblyPick'
import { drawnPartIds } from '@/utils/assemblyVisibility'
import { readRowSelection, readSelection } from '@/utils/assemblySelection'
import { decideAssemblyHit, entityHitsOf } from '@/utils/assemblyHitDecision'
import { rightClickMenuSubject } from '@/utils/assemblyRightClick'
import { useCursorPosition } from '@/hooks/useCursorPosition'
import { useLongPress } from '@/hooks/useLongPress'
import { executeCommand } from '@/hooks/commandRegistry'
import { HoverScheduler } from '@/picking/HoverScheduler'
import { createPointerClaims } from '@/viewport/pointerClaim'
import { screenShiftToRay, type Ray } from '@/utils/gizmoMath'
import { rotateVector, type Vec3 } from '@/utils/transform3d'
import type { PartResult } from '@/types/cad'

// Everything an assembly can resolve from one pixel: a part's B-rep entities,
// the assembly's own frame, the triad handle and the section's arrow and rings.
// One set for hover, click, aim and handle capture, so decideAssemblyHit is the
// single arbiter of what is on top; a handle is not kept out of the pick set and
// filtered by hand at each call site. A handle is a drag affordance, never a
// mate reference or a measurement target, and decideAssemblyHit enforces that.
// The one exception is an armed section chip, which narrows to a face or plane.
const ASSEMBLY_PICK_LAYERS: ReadonlySet<string> = new Set([
  FACE_LAYER_NAME, EDGE_LAYER_NAME, VERTEX_LAYER_NAME, PLANE_LAYER_NAME, ORIGIN_LAYER_NAME,
  GIZMO_HANDLE_LAYER_NAME, FEATURE_HANDLE_LAYER_NAME,
])

// The controls drawn over the canvas. A press on one is never a press on the pane.
const HUD_SELECTOR = '.viewport-hud'

// Stable identity: AssemblyPartMesh memoizes its edge buffer on `curves`, so a fresh
// [] per render would rebuild every body's line geometry on every frame.
const EMPTY_CURVES: EdgeCurve[] = []

// The tree subject's part half does not read the entity selection, and the
// accessor wants the orthogonal set: a shared empty set keeps a measurement
// click from rebuilding the render groups.
const EMPTY_ENTITIES: ReadonlySet<string> = new Set()

// React and R3F pointer events both carry the two fields the gesture machine
// keys on. A ThreeEvent spreads the native pointer's own fields, so the same
// accessor reads either one.
const pointerOf = (e: { pointerId: number; button: number }): PointerRef => ({ id: e.pointerId, button: e.button })

const CANVAS_STYLE = { width: '100%', height: '100%', background: VIEWPORT_BACKGROUND_CSS }
// The shared canvas profile: MsaaRender draws the scene into its own target
// and hands this canvas a resolved image, as in the part viewport.
const CANVAS_GL = VIEWPORT_CANVAS_GL
// `isolation: isolate` makes this div a stacking context, penning anything drei
// portals next to the canvas inside the viewport. The assembly scene draws its
// overlays in-canvas (Text/Billboard) and mounts no `<Html>` today, so this is
// the part viewport's fix (see Viewport/index.tsx) carried over so a DOM
// overlay added here cannot escape over the app's dialogs. The callout is off
// because a hold on the pane opens the app's menu, not iOS's copy sheet.
const PARENT_STYLE: React.CSSProperties = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, touchAction: 'none', isolation: 'isolate', WebkitTouchCallout: 'none' }

// What the assembly editor reaches back for. It grabs a preview of the solved
// scene on save, and it ends a live drag through the one gesture teardown here:
// the editor's undo commands the cancel, but the module-level pointer machine
// and the published gizmoDrag live in this component, so the store's own cancel
// alone would leave a gesture the adapter still believes is live.
export interface AssemblyViewportHandle {
  captureScreenshotForSaving: () => Promise<string | null>
  // A preview thumbnail: frames the standard home direction at the tighter
  // thumbnail margin, captures, then restores the live camera exactly.
  capturePreviewThumbnail: () => Promise<string | null>
  // Run `onFramed` once the first auto-fit has actually framed the assembly, or
  // immediately when it already has. The editor's first-solve thumbnail rides
  // this instead of a fixed tick, which could photograph the default camera
  // before the fit landed.
  whenFramed: (onFramed: () => void) => void
  // Disarm any pending load fit; undo/redo call this before they swap the
  // document so a deferred or retried fit never moves the camera.
  cancelPendingFit: () => void
  cancelGesture: () => void
  // The view cube's Home: the editor's view_home command reaches the fit here.
  homeView: () => void
  // The middle of the named parts as drawn, which a copy stores in its clip.
  partsCentre: (handles: readonly string[]) => Vec3 | null
  // How far a paste moves so that `centre` lands under the cursor, parallel to
  // the screen. Null when no cursor is over the 3D view.
  shiftToCursor: (centre: Vec3) => Vec3 | null
}

export interface AssemblyViewportProps {
  // Bottom-left overlay content: the measurement readout. Mirrors the part
  // viewport's `readout`.
  readout?: ReactNode
  // The viewer options button, in the cube frame's corner row beside Home;
  // same slot as the part editor's.
  viewOptions?: ReactNode
}

export default forwardRef<AssemblyViewportHandle, AssemblyViewportProps>(function AssemblyViewport({ readout, viewOptions }, ref) {
  const doc = useAssemblyStore(s => s.doc)
  const mates = useAssemblyStore(s => s.mates)
  // One subject slot instead of two independent selected fields: the part handle
  // and the mate id are read off the union, so they can never both be live.
  const subject = useAssemblyStore(s => s.subject)
  const selectedPartHandle = subject?.kind === 'part' ? subject.handle : null
  // The selected part's measured freedom: a number, so the triad memo re-runs
  // only when it changes, not on every solve status.
  const selectedFreeDof = useAssemblyStore(s => (
    selectedPartHandle === null ? undefined : partFreeDof(selectedPartHandle, s.solveStatus)
  ))
  const selectedMateId = subject?.kind === 'mate' ? subject.id : null
  const editingSubject = useAssemblyStore(s => s.editingSubject)
  const parts = useAssemblyStore(s => s.parts)
  const edgeCurves = useAssemblyStore(s => s.edgeCurves)
  const threadFaces = useAssemblyStore(s => s.threadFaces)
  const flatInstances = useAssemblyStore(s => s.flatInstances)
  const flatSheets = useAssemblyStore(s => s.sheets ?? {})
  const instances = useAssemblyStore(s => s.instances)
  const transforms = useAssemblyStore(s => s.transforms)
  // The applied-solve marker: the retry key for a load fit armed before the
  // first solved assembly has been published (see the fit intent below).
  const solveApplied = useAssemblyStore(s => s.solveApplied)
  const manipulation = useAssemblyStore(s => s.manipulation)
  const settlingOffsets = useAssemblyStore(s => s.settlingOffsets)
  const gizmoDrag = useAssemblyStore(s => s.gizmoDrag)
  const pickGeometry = useAssemblyStore(s => s.pickGeometry)
  const pickGeometryPose = useAssemblyStore(s => s.pickGeometryPose)
  const entityMateRefs = useAssemblyStore(s => s.entityMateRefs)
  const entityRevealRefs = useAssemblyStore(s => s.entityRevealRefs)
  const localAnchors = useAssemblyStore(s => s.localAnchors)
  const anchorDescriptors = useAssemblyStore(s => s.anchorDescriptors)
  const hoverHits = useAssemblyStore(s => s.hoverHits)
  const hoverLatched = useAssemblyStore(s => s.hoverLatched)
  const hoveredOrbKey = useAssemblyStore(s => s.hoveredOrbKey)
  const flipRowMateId = useAssemblyStore(s => s.flipRowMateId)
  const pickCandidates = useAssemblyStore(s => s.pickCandidates)
  const pickIndex = useAssemblyStore(s => s.pickIndex)
  const entitySelection = useAssemblyStore(s => s.entitySelection)
  const hoveredEntity = useAssemblyStore(s => s.hoveredEntity)
  const collisionDebug = useViewOptionsStore(s => s.collisionDebug)
  const shading = useViewOptionsStore(s => s.shading)
  const edges = useViewOptionsStore(s => s.edges)
  const curvature = useViewOptionsStore(s => s.curvature)
  const curvatureKind = useViewOptionsStore(s => s.curvature_kind)
  const setCurvatureAutoRange = useViewOptionsStore(s => s.setCurvatureAutoRange)
  // An armed mate chip turns the whole scene into a reference picker: a plain
  // click aims instead of grabbing, so authoring a mate never nudges a part.
  // With no chip armed the viewport is a plain B-rep selector instead (faces,
  // edges, planes for measurement), which is the part editor's normal mode.
  const activeMateField = useAssemblyStore(s => s.activeMateField)
  const mateAiming = activeMateField !== null
  // The section card's chip arms the same way: no part is grabbed and no triad
  // is drawn over the face being aimed at. Only one of the two is ever armed.
  const sectionAiming = useSectionStore(s => s.picking)
  const aiming = mateAiming || sectionAiming
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // The manipulation sessions own their pointer from the press, synchronously;
  // `orbitEnabled={!manipulating}` only lands on a React commit.
  const [pointerClaims] = useState(() => createPointerClaims())
  const pipelineRef = useRef<IdPipeline | null>(null)
  const pvRef = useRef<Pv[]>([])
  const hoverRef = useRef<Hit | null>(null)
  const snapRef = useRef<GizmoRequest | null>(null)
  const cameraRef = useRef<THREE.Camera | null>(null)
  const controlsRef = useRef<TurntableControls | null>(null)
  const glRef = useRef<THREE.WebGLRenderer | null>(null)
  const sceneRef = useRef<THREE.Scene | null>(null)
  // The Canvas's own invalidate, published by RenderOnChange. The viewport
  // draws on demand, so camera moves outside React (fit/Home, alignment, the
  // gizmo's snap) and uniform-only writes have to ask for their frame here.
  const invalidateRef = useRef<(() => void) | null>(null)
  // The load fit is armed by this viewport's mount, one viewport per document;
  // undo/redo resets interactions without touching the marker and never
  // re-arms it.
  // The latest solve publication as this render received it: the part record
  // and its applied-solve marker, which the store writes in one update. Pairing
  // them means the fit can never read a marker whose bodies have not been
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
  const raycaster = useMemo(() => new THREE.Raycaster(), [])
  // The screen-to-NDC vector is rewritten on every pointer move; one instance
  // keeps the drag loop from allocating a Vector2 per frame.
  const ndcScratch = useRef(new THREE.Vector2())
  const projectScratch = useRef(new THREE.Vector3())

  // Orbiting must stop while a part is under the pointer, or the same drag would
  // move the part and the camera. Derived from the store's manipulation session
  // rather than mirrored into React state, so the orbit lock, the render gates
  // and the pick layer follow the one owner an open, commit or cancel writes.
  const manipulating = manipulation !== null
  // Which triad handle the cursor is over, so it can light up. Viewport-local:
  // it is a drag affordance's highlight, not part of the document selection.
  const [hoveredGizmo, setHoveredGizmo] = useState<string | null>(null)
  // The section's arrow or ring under the cursor, for the same reason.
  const [hoveredSection, setHoveredSection] = useState<string | null>(null)

  const adapter = useMemo(() => createAssemblyPointerAdapter({
    beginPartManipulation: (h) => useAssemblyStore.getState().beginPartManipulation(h),
    beginPartDrag: (h, grab) => useAssemblyStore.getState().beginPartDrag(h, grab),
    setDragTarget: (t) => useAssemblyStore.getState().setDragTarget(t),
    dragPartTranslate: (d, pivot) => useAssemblyStore.getState().dragPartTranslate(d, pivot),
    rotatePartGizmo: (a, angle, pivot) => useAssemblyStore.getState().rotatePartGizmo(a, angle, pivot),
    endPartManipulation: () => useAssemblyStore.getState().endPartManipulation(),
    cancelPartManipulation: () => useAssemblyStore.getState().cancelPartManipulation(),
    selectPart: (h, options) => useAssemblyStore.getState().selectPart(h, options),
    setGizmoDrag: (d) => useAssemblyStore.getState().setGizmoDrag(d),
  }), [])

  // Same readiness story as Viewport: a fit can be armed (first geometry
  // arriving) while the scene tree has not rendered yet, so the camera is
  // still absent and the only other retry (a bodies change) has already
  // fired. The two sources stay separate: onCreated fires before the scene
  // tree in R3F, so the camera arrival is usually the later event and must
  // not be swallowed by a shared one-shot. onSceneReady needs no latch of
  // its own -- it is called from scene-tree effects (never mid-render) and
  // is one-shot per instance inside SceneController.
  const [sceneTick, setSceneTick] = useState(0)
  const onSceneReady = useCallback(() => setSceneTick(t => t + 1), [])

  // The same global brightness as the part editor, on the same demand canvas:
  // the exposure is a renderer uniform outside React, so ask for a frame.
  useSceneExposure(glRef, invalidateRef, sceneTick)

  const createdLiveRef = useRef(false)
  const onCreated = useCallback((state: { gl: THREE.WebGLRenderer; scene: THREE.Scene }) => {
    glRef.current = state.gl
    sceneRef.current = state.scene
    // Same object-level clipping switch as the part viewport.
    state.gl.localClippingEnabled = true
    // Latched: a caller may invoke onCreated while rendering, and re-entering
    // setState from there would loop renders.
    if (createdLiveRef.current) return
    createdLiveRef.current = true
    setSceneTick(t => t + 1)
  }, [])

  // Same probe as the part viewport, labelled so a console line says which
  // pane compiled the program. sceneTick is the renderer-readiness signal.
  useShaderProbe(glRef, sceneTick, 'assembly')

  // Frame the assembly once its first solved bodies land. The pending intent
  // is armed for the document's load, retried inside the frame before the
  // presenter draws (FrameFit), and held by fitGate until the applied solve is
  // published with usable body bounds and nobody is dragging. A grab or an
  // explicit camera gesture retires it rather than postponing it: a fit
  // abandoned mid-gesture must not reframe the camera out from under the user.
  // `framedRef` is the truthful half: a retired fit leaves it false, so a late
  // `whenFramed` does not mistake "the fit was abandoned" for "the assembly is
  // framed".
  const fitPendingRef = useRef(true)
  // What armed the pending fit. A Home press made before the camera is live
  // must still be forced when the frame retries it, not downgraded to a load
  // fit held by the gate.
  const fitKindRef = useRef<'auto' | 'force'>('auto')
  // An explicit camera gesture during this document's load owns the view: a
  // load fit armed later is skipped, and the first-solve thumbnail goes with
  // it (a view captured from a drag is not a preview of the document).
  const userCameraMovesRef = useRef(0)
  // A retired or abandoned load fit leaves framed false but must not let a
  // late whenFramed waiter photograph the default camera.
  const fitRetiredRef = useRef(false)
  const framedRef = useRef(false)
  // The first-solve preview's waiter for that fit, if the editor asked for one
  // before the geometry or the camera was live.
  const frameWaiterRef = useRef<(() => void) | null>(null)

  // The subject's part half as a set, which is what the render groups take so a
  // future multi-part subject widens in the one accessor rather than here. It
  // reads only `subject`, so a measurement click in the viewport (which churns
  // `entitySelection`) does not rebuild every part group.
  const selection = useMemo(() => readSelection(subject, EMPTY_ENTITIES), [subject])
  const selectedParts = selection.parts
  const subjectFrom = subject?.kind === 'part' ? subject.from : undefined
  const groups = useMemo(
    () => getAssemblyPartGroups(parts, instances, manipulation, selectedParts, settlingOffsets, {
      flatInstances,
      sheets: flatSheets,
      solvedTransforms: transforms,
      subjectFrom,
    }),
    [parts, instances, manipulation, selectedParts, settlingOffsets, flatInstances, flatSheets, transforms, subjectFrom],
  )
  // The drawn pose of every handle, the same offset the render groups carry.
  const drawnPoses = useMemo(
    () => drawnPoseTable(transforms, manipulation, settlingOffsets),
    [transforms, manipulation, settlingOffsets],
  )
  // The ID buffer follows the drawn pose, so a click in the settle window lands
  // on the entity the user sees rather than the one the old solve baked.
  const drawnPickGeometry = useMemo(
    () => offsetPickParts(pickGeometry, pickGeometryPose, drawnPoses),
    [pickGeometry, pickGeometryPose, drawnPoses],
  )
  // Only what is drawn takes a pick. Keyed on what decides that, not on `groups`,
  // which is rebuilt on every drag tick and selection. The selection highlight
  // keeps the full list: a selected mate still outlines a hidden part's face.
  const drawnIds = useMemo(
    () => drawnPartIds({ parts, instances }),
    [parts, instances],
  )
  const pickableGeometry = useMemo(
    () => drawnPickParts(drawnPickGeometry, drawnIds),
    [drawnPickGeometry, drawnIds],
  )
  // Every anchor at the drawn pose, the one table the hover balls, the committed
  // orbs, the orb click test and the roll guide read, so an orb sits on the part
  // the user sees through a settling snap or a live drag, not where the last
  // solve left it.
  const anchors = useMemo(
    () => poseAnchorTable(localAnchors, drawnPoses),
    [localAnchors, drawnPoses],
  )

  // Section cap render-order bands, one per drawn body across every part group.
  const capBands = useMemo(() => capBandsFor(groups), [groups])

  // Same scene-wide auto range as the part viewport: the component bodies each
  // know only their own field.
  useEffect(() => {
    if (!curvature) {
      setCurvatureAutoRange(null)
      return
    }
    const meshes = groups.flatMap(group => group.items.filter(item => item.visible).map(item => item.mesh))
    setCurvatureAutoRange(autoRangeFromMeshes(meshes, curvatureKind))
  }, [curvature, curvatureKind, groups, setCurvatureAutoRange])

  const builtins = useMemo(() => getAssemblyBuiltinsToRender(doc), [doc])

  // Each part's drawn world basis, for the anchor display rings, so a ring turns
  // with the part it is drawn on.
  const partBases = useMemo(() => partBasesFor(drawnPoses), [drawnPoses])

  // Nothing is drawn until the cursor rests on an entity: this is the whole of
  // the hover gate. The aimed candidate is highlighted only while it is still
  // under the cursor; moving away leaves the pick standing but undrawn.
  // The armed slot tags every candidate so its dot already wears the colour the
  // click will commit: A's editing pink or B's violet-blue. The reveal table
  // expands the first hovered entity's orbs to its boundary and corners.
  const aimedSlot = activeMateField?.field === 'ref_b' ? 'b' : activeMateField?.field === 'ref_a' ? 'a' : undefined
  const gizmos = useMemo(
    () => resolveAnchorGizmos(
      hoverHits, entityMateRefs, anchors, pickCandidates[pickIndex] ?? null, partBases, anchorDescriptors, aimedSlot,
      entityRevealRefs,
    ),
    [hoverHits, entityMateRefs, entityRevealRefs, anchors, pickCandidates, pickIndex, partBases, anchorDescriptors, aimedSlot],
  )

  // A mate whose editor is open keeps both of its references on screen in every
  // mode, so the user always sees which two features the join involves: the
  // picked entities and an orb at each drawn anchor, reference A in the
  // selected colour and reference B in the violet-blue COLOR_MATE_REF_B. This
  // must not hang off `activeMateField`: the editor's chips arm and disarm
  // while it is open, and the refs stay involved either way. It reads the
  // document's refs, so re-aiming the armed slot redraws on the same update that
  // commitAimToMateField writes.
  const editingMateId = editingSubject.kind === 'mate' ? editingSubject.id : null
  const editingMate = editingMateId ? mates.find(m => m.id === editingMateId)?.mate : undefined
  const mateRefs = useMemo(
    () => mateRefOverlay(editingMate, entityMateRefs, anchors, anchorDescriptors, partBases),
    [editingMate, entityMateRefs, anchors, anchorDescriptors, partBases],
  )
  // Committed orbs first so the hover candidates draw over them. An orb the
  // cursor also resolves is de-duplicated by reference key and keeps its
  // committed selected dot. The hover list only joins while a chip is armed:
  // disarming does not clear `hoverHits`, and a stale hover must not outlive the
  // aiming gate the old `aiming &&` render gave it.
  const orbs = useMemo(
    () => mergeAnchorGizmos(mateRefs.gizmos, mateAiming ? gizmos : []),
    [mateRefs, mateAiming, gizmos],
  )
  // The ball a plain armed click will commit: the first hover candidate, read
  // from the resolver list rather than the merged orbs so a committed orb drawn
  // ahead of it cannot steal the cue. The merged list keeps this key when the
  // same ref is also committed, so the cue lands on that ball.
  const defaultOrbKey = mateAiming ? gizmos[0]?.key ?? null : null

  const selectedMate = selectedMateId ? mates.find(m => m.id === selectedMateId)?.mate : undefined
  // Selecting a mate in the tree highlights the geometry its refs resolve to,
  // in the same colour a hover would use. When that selected mate is also the
  // one being edited, the viewport suppresses this set and draws the refs
  // through `mateRefsA`/`mateRefsB` in the editor colours instead, so one key
  // never wears two colours; selecting a different row while an editor is open
  // keeps this hover-colour set. Deps are the whole values, not sub-fields like
  // `selectedMate?.ref_a.part`: `mates` is itself memoized on `doc`
  // (useAssemblyDoc.ts), so `selectedMate`'s identity is already stable across
  // renders that do not mutate the document, and this Set must stay
  // referentially stable too -- it feeds AssemblySelectionHighlight's own
  // useMemo, and a fresh Set every render would rebuild the highlight's
  // Float32Arrays and dispose/recreate every THREE.BufferGeometry each frame.
  const mateHighlighted = useMemo(
    () => entityKeysForMate(selectedMate, entityMateRefs),
    [selectedMate, entityMateRefs],
  )
  // The mate the roll guide and the flip axis explain: the one whose card is
  // open, whose Angle and Flip rows they belong to, else the selected one.
  //
  // Both memos key on whole values that keep their identity across an unrelated
  // re-render: `mates` is memoized on `doc`, and `anchors` on the drawn poses.
  const guideMate = editingMate ?? selectedMate
  // The roll-guide arrow: only a `fixed` mate has one, drawn about ref_a's
  // anchor axis so it moves with whichever body the roll is measured against. A
  // stale ref_a, or a bare point the solve refuses, draws nothing rather than a
  // guide about an axis nothing holds.
  const rollGuideSpec = useMemo((): RollGuideSpec | null => {
    if (guideMate?.kind !== 'fixed') return null
    if (!refHasFrameAxis(anchors, guideMate.ref_a, anchorDescriptors)) return null
    const frame = refFrame(anchors, guideMate.ref_a, anchorDescriptors)
    if (!frame?.x_axis) return null
    return {
      point: [...frame.point] as Vec3,
      axis: [...frame.axis] as Vec3,
      xAxis: [...frame.x_axis] as Vec3,
      angleDeg: typeof guideMate.angle === 'number' ? guideMate.angle : 0,
    }
  }, [guideMate, anchors, anchorDescriptors])
  const flipAxis = useMemo(
    () => mateFlipAxis(guideMate, anchors, anchorDescriptors),
    [guideMate, anchors, anchorDescriptors],
  )

  const onPipelineReady = useCallback((p: IdPipeline) => { pipelineRef.current = p }, [])
  // A `fixed` part is the assembly's static frame: it selects, but it gets no
  // gizmo, because there is nothing the gizmo could move. The same holds for a
  // part the last solve measured as fully held by its mates (`canMove`).
  // Nor does any part while a pick chip is armed: the triad's arrows sit over
  // the very geometry the user is aiming at, and grabbing one would move the
  // part instead of picking it.
  const triad = useMemo(() => {
    if (aiming) return null
    const inst = instances.find(i => i.handle === selectedPartHandle)
    if (!canMove(inst, selectedFreeDof)) return null
    return gizmoFrame(selectedPartHandle, groups, drawnPoses, transforms, instances)
  }, [aiming, selectedPartHandle, selectedFreeDof, groups, drawnPoses, transforms, instances])

  const tryFit = useCallback((force = false, inFrame = false) => {
    if (!fitPendingRef.current) return
    const published = publishedRef.current
    const hasParts = Object.keys(published.parts).length > 0
    const hasPartBounds = hasPartFitBounds(published.parts)
    const decision = fitGate({
      force,
      editingSketch: false,
      solveApplied: published.solveApplied,
      hasParts,
      hasPartBounds,
      // The assembly keeps its rule that an empty assembly never auto-fits the
      // reference planes; Home is the intentional forced plane fit.
      emptyPartsFits: false,
      manipulating: useAssemblyStore.getState().manipulation !== null,
    })
    if (decision === 'hold') {
      const reason = published.solveApplied < 1
        ? 'no applied solve yet'
        : !hasPartBounds
          ? 'parts have no vertex bounds yet'
          : 'part manipulation'
      traceCamera('fit:hold', reason)
      return
    }
    const camera = cameraRef.current as THREE.OrthographicCamera | null
    if (!camera) return
    if (!fitToContent(camera, controlsRef.current, published.parts, sceneRef.current)) return
    if (!hasPartBounds) {
      // A forced Home that ran before the camera was live framed only the
      // scene fallback. Keep the load fit armed for the parts still arriving.
      if (!inFrame) invalidateRef.current?.()
      fitKindRef.current = 'auto'
      return
    }
    fitPendingRef.current = false
    framedRef.current = true
    // The fit frame draws the fitted camera itself. Anywhere else the move is
    // outside React, so it has to ask for that frame.
    if (!inFrame) invalidateRef.current?.()
    traceCamera('fit:done')
    const framed = frameWaiterRef.current
    frameWaiterRef.current = null
    framed?.()
  }, [])

  // The held fit runs inside the frame, before the presenter draws: the frame
  // that first contains the solved bodies then paints with the fitted camera.
  // The kind is carried, so a Home press made before the camera was live is
  // still forced here.
  const fitBeforeDraw = useCallback(() => {
    tryFit(fitKindRef.current === 'force', true)
  }, [tryFit])

  // Ask for that retry frame as the fit's prerequisites change: the solved
  // bodies and their marker are published, or the Canvas-owned camera becomes
  // live (sceneTick). Store writes invalidate on their own, but the sceneTick
  // render does not, and this is also what turns a fit armed after the last
  // frame into one that is attempted.
  useEffect(() => {
    if (fitPendingRef.current) invalidateRef.current?.()
  }, [parts, solveApplied, sceneTick])

  useEffect(() => {
    if (!manipulating) return
    // A grab retires the pending fit, so no thumbnail should be captured from
    // the drag view it leaves behind.
    fitPendingRef.current = false
    if (!framedRef.current) fitRetiredRef.current = true
    frameWaiterRef.current = null
  }, [manipulating])

  const cancelPendingFit = useCallback(() => {
    if (fitPendingRef.current) traceCamera('fit:cancel')
    fitPendingRef.current = false
    if (!framedRef.current) fitRetiredRef.current = true
    // A retreated fit must not hand a stale thumbnail a frame from a later,
    // unrelated fit.
    frameWaiterRef.current = null
  }, [])

  // Any explicit camera intent owns the view from here on. A load fit already
  // pending is dropped, and one armed later is skipped, so a gesture made while
  // a slow assembly solved is never undone when its parts land.
  const noteUserCameraMove = useCallback(() => {
    userCameraMovesRef.current += 1
    cancelPendingFit()
  }, [cancelPendingFit])

  // The Home button: frame the parts in the current view direction, on demand,
  // in either direction (zooming in as readily as out). Camera-only, so it
  // records no edit. It is synchronous when the camera is live; the fit's
  // camera move is outside React, so it asks the demand canvas for its frame.
  const homeFit = useCallback(() => {
    // An explicit Home press outranks a gesture made during the load and
    // restarts the gesture record with the new framing.
    userCameraMovesRef.current = 0
    const published = publishedRef.current
    const hasPartBounds = hasPartFitBounds(published.parts)
    const camera = cameraRef.current as THREE.OrthographicCamera | null
    if (!camera) {
      // A press before the Canvas camera is live stays pending as a forced fit,
      // so the frame retry frames rather than being held by the load gate.
      fitPendingRef.current = true
      fitKindRef.current = 'force'
      fitRetiredRef.current = false
      invalidateRef.current?.()
      return
    }
    if (!fitToContent(camera, controlsRef.current, published.parts, sceneRef.current)) {
      if (!hasPartBounds) {
        // Nothing measurable yet: keep the load fit armed for arriving parts.
        fitPendingRef.current = true
        fitKindRef.current = 'auto'
        fitRetiredRef.current = false
      }
      return
    }
    invalidateRef.current?.()
    if (!hasPartBounds) {
      // Framed the fallback reference planes on an empty assembly (or bodies
      // whose vertices have not arrived yet). Leave the load fit armed: the
      // arriving parts are the ones it has to frame, and the waiter still waits.
      fitPendingRef.current = true
      fitKindRef.current = 'auto'
      fitRetiredRef.current = false
      return
    }
    // A press that framed real parts retires any load fit still waiting for its
    // turn and fires the waiter.
    fitPendingRef.current = false
    fitKindRef.current = 'auto'
    fitRetiredRef.current = false
    framedRef.current = true
    const framed = frameWaiterRef.current
    frameWaiterRef.current = null
    framed?.()
  }, [])

  // A drag continues while the pointer is outside the pane, so the move/up
  // listeners live on the wrapper (which captures the pointer), not on the
  // meshes. Only the client coords are read, so a three.js pointer event serves
  // as well as a React one.
  const rayFromEvent = useCallback((e: { clientX: number; clientY: number }): Ray | null => {
    const gl = glRef.current
    const camera = cameraRef.current
    if (!gl || !camera) return null
    const rect = gl.domElement.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null
    const ndc = ndcScratch.current
    ndc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    )
    raycaster.setFromCamera(ndc, camera)
    const { origin, direction } = raycaster.ray
    return {
      origin: [origin.x, origin.y, origin.z],
      direction: [direction.x, direction.y, direction.z],
    }
  }, [raycaster])

  const cursorPosition = useCursorPosition()
  const shiftToCursor = useCallback((centre: Vec3): Vec3 | null => {
    const cursor = cursorPosition.current
    const camera = cameraRef.current
    const gl = glRef.current
    if (!cursor || !camera || !gl) return null
    // The canvas itself, not its rectangle: a panel, a card or the view cube
    // drawn over it takes the cursor, and a paste there keeps the copied pose.
    if (document.elementFromPoint(cursor.clientX, cursor.clientY) !== gl.domElement) return null
    const ray = rayFromEvent(cursor)
    if (!ray) return null
    const view = camera.getWorldDirection(new THREE.Vector3())
    return screenShiftToRay(centre, ray, [view.x, view.y, view.z])
  }, [cursorPosition, rayFromEvent])

  // The poses are the settled ones the clip copies, not `drawnPoses`: a copy
  // taken mid-drag holds the pose from before the drag, and a centre measured
  // anywhere else would land it beside the cursor.
  const partsCentre = useCallback(
    (handles: readonly string[]): Vec3 | null => (
      drawnPartsCentre(handles, groups, useAssemblyStore.getState().settledPoses(), transforms, instances)
    ),
    [groups, transforms, instances],
  )

  // One stable callback for every component that asks the demand Canvas for a
  // frame while acting through refs (the orientation cube's hover and snap, a
  // section cap's uniform write).
  const requestRender = useCallback(() => invalidateRef.current?.(), [])

  // Preview thumbnails use the standard home direction at the tighter margin
  // and put the live camera back before resolving. One at a time: a second
  // request while a capture is in flight is a miss so the snapshot and restore
  // cannot interleave with the running capture.
  const thumbnailCaptureRef = useRef(false)
  const capturePreviewThumbnail = useCallback(async (): Promise<string | null> => {
    if (thumbnailCaptureRef.current) return null
    const camera = cameraRef.current as THREE.OrthographicCamera | null
    const gl = glRef.current
    const scene = sceneRef.current
    if (!camera || !gl || !scene) return null
    thumbnailCaptureRef.current = true
    try {
      const restoreCamera = beginThumbnailCamera(camera, controlsRef.current, parts, scene)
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
    }
  }, [parts])

  // Below the callbacks the handle hands to the editor.
  useImperativeHandle(ref, () => ({
    captureScreenshotForSaving: () => captureThumbnail(glRef.current, sceneRef.current, cameraRef.current),
    capturePreviewThumbnail,
    whenFramed: (onFramed: () => void) => {
      // A user gesture during the load owns the view; a thumbnail captured from
      // it would not be a preview of the document.
      if (userCameraMovesRef.current > 0) return
      if (framedRef.current) onFramed()
      else if (!fitRetiredRef.current) frameWaiterRef.current = onFramed
    },
    cancelPendingFit,
    // The same teardown the Escape and unmount effects run: adapter.cancel()
    // clears the pointer machine and the store's manipulation and gizmoDrag, so
    // a drag abandoned from outside the viewport cannot linger as a live gesture.
    // The camera claim goes with it, or an Undo-cancelled touch drag would hold
    // the pointer forever and leave `anyClaimed()` true.
    cancelGesture: () => {
      adapter.cancel()
      pointerClaims.clear()
    },
    homeView: homeFit,
    partsCentre,
    shiftToCursor,
  }), [adapter, pointerClaims, cancelPendingFit, homeFit, partsCentre, shiftToCursor, capturePreviewThumbnail])

  // The ID buffer is read in drawing-buffer pixels; the pointer speaks CSS.
  //
  // Division of labour with the R3F raycast: a grab is geometric, so AssemblyPartMesh's
  // raycast against the drawn mesh is the grab authority. The ID buffer is the
  // entity-reference authority for mate picks and B-rep selection. Both read the
  // drawn pose now, so neither can answer "what is under this pixel" with a
  // layout the other does not have.
  const cursorFromPointer = useCallback((e: { clientX: number; clientY: number }) => {
    const gl = glRef.current
    if (!gl) return null
    const canvas = gl.domElement
    const rect = canvas.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null
    return {
      x: (e.clientX - rect.left) * (canvas.width / rect.width),
      y: (e.clientY - rect.top) * (canvas.height / rect.height),
    }
  }, [])

  const resolveHitsAtCursor = useCallback((
    cursor: { x: number; y: number },
    layers: ReadonlySet<string> = ASSEMBLY_PICK_LAYERS,
  ) => {
    const gl = glRef.current
    const pipeline = pipelineRef.current
    if (!gl || !pipeline) return []
    return pipeline.resolveAllSync(gl, cursor, { allowedLayers: layers })
  }, [])

  const resolveHitsAt = useCallback((
    e: { clientX: number; clientY: number },
    layers: ReadonlySet<string> = ASSEMBLY_PICK_LAYERS,
  ) => {
    const cursor = cursorFromPointer(e)
    return cursor ? resolveHitsAtCursor(cursor, layers) : []
  }, [cursorFromPointer, resolveHitsAtCursor])

  // Shift as of the latest move. The scheduler's onHits receives only the hits,
  // so the modifier is carried across the (short) gap between schedule and
  // resolve in a ref, only to latch the first non-empty set while Shift is held.
  const hoverShiftRef = useRef(false)

  // CSS pixels relative to the canvas, matching the pointer's client coords so
  // the orb click test uses the same coordinate space as the drawn orbs.
  const cssCursorFromPointer = useCallback((e: { clientX: number; clientY: number }) => {
    const gl = glRef.current
    if (!gl) return null
    const rect = gl.domElement.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }, [])

  // World point to CSS pixels through the live camera, the same projection the
  // viewport's worldToScreen bridge uses for the drawn scene.
  const toScreen = useCallback((point: Vec3): [number, number] | null => {
    const camera = cameraRef.current
    const gl = glRef.current
    if (!camera || !gl) return null
    const rect = gl.domElement.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null
    const v = projectScratch.current.set(point[0], point[1], point[2]).project(camera)
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) return null
    return [(v.x * 0.5 + 0.5) * rect.width, (0.5 - v.y * 0.5) * rect.height]
  }, [])

  // One GPU readback per frame at most, and the one cancellation owner for the
  // hover. The scheduler caps resolves and drops any readback a clear overtook.
  // eslint-disable-next-line react-hooks/refs -- onHits reads hoverShiftRef when a hit lands, never during render
  const hoverScheduler = useMemo(() => new HoverScheduler({
    // resolveAllSync is a blocking GPU readback, so defer even the first move of
    // a frame into the frame: the assembly does at most one readback per frame,
    // as it did before the scheduler was shared. The stale-buffer retain is the
    // scheduler's, the same rule the part editor uses: an empty hit through a
    // rebuild keeps the current highlight instead of dropping it.
    leading: false,
    resolve: (q) => resolveHitsAtCursor(q.cursor, q.allowed),
    isBufferStale: () => pipelineRef.current?.isDirty() ?? false,
    onHits: (hits) => {
      const store = useAssemblyStore.getState()
      // A Shift latch freezes the orbs and their entity highlight together; a
      // readback still in flight from before the latch must not replace them.
      if (store.activeMateField !== null && store.hoverLatched) return
      const decision = decideAssemblyHit(hits)
      setHoveredGizmo(decision.gizmoHandle)
      setHoveredSection(decision.sectionHandle)
      if (useSectionStore.getState().picking) {
        // Light only what the click would take; a curved face stays dark.
        const hit = hits[0]
        store.setHoveredEntity(hit && sectionSourceForHit(hit) !== null ? hit.entityKey : null)
        return
      }
      // Aiming reveals the hovered entity's anchor orbs; the plain selector just
      // highlights the single top entity a click would toggle. Read the mode
      // from the store, not a captured prop, so a mid-hover mode switch is never
      // one frame stale.
      if (store.activeMateField !== null) {
        store.setHoverHits(entityHitsOf(hits), hoverShiftRef.current)
        // The orbs name the refs but not the face or edge they came from, so the
        // same entity is highlighted here too. A handle on top still occludes,
        // and an entity with no mate refs is not offered as a pick, so neither
        // draws a highlight for it.
        const next = useAssemblyStore.getState()
        const key = decision.entityKey
        store.setHoveredEntity(key !== null && (next.entityMateRefs[key]?.length ?? 0) > 0 ? key : null)
      } else {
        // A gizmo handle under the cursor occludes the entity behind it exactly
        // as it does for a click, so entityKey is null there and the entity is
        // not advertised as selectable.
        store.setHoveredEntity(decision.entityKey)
      }
    },
  }), [resolveHitsAtCursor])

  // Dropping the hover means dropping the frame that would restore it. A move
  // from a fraction of a frame ago is still queued when the user grabs the part
  // or leaves the pane, and letting it land would re-draw the anchors the clear
  // was for, with nothing left to clear them again.
  const clearHover = useCallback(() => {
    hoverScheduler.clear()
    setHoveredGizmo(null)
    setHoveredSection(null)
    const store = useAssemblyStore.getState()
    store.clearHover()  // the anchor hover and its Shift latch
    store.setHoveredEntity(null)  // the B-rep highlight in either mode
  }, [hoverScheduler])

  // Shading/Edges change the ID layers; the toggle must dirty the buffer and
  // drop the hover resolved against the old ones, exactly as in the part editor.
  useLayerPipelineEffects(clearHover)
  // The store already let go of a hidden part's picks, but a readback queued
  // before the hide still reads its ids and would light it up again. Only a body
  // that left counts: `drawnIds` is also rebuilt on every live drag tick.
  const lastDrawnIds = useRef(drawnIds)
  useEffect(() => {
    const left = [...lastDrawnIds.current].some(id => !drawnIds.has(id))
    lastDrawnIds.current = drawnIds
    if (left) clearHover()
  }, [drawnIds, clearHover])
  // The section's frame, its gizmo's presses and its armed chip's clicks.
  const section = useAssemblySection({
    anchors, descriptors: anchorDescriptors, groups, pointerClaims, clearHover,
  })
  const {
    beginPress: beginSectionPress, grab: grabSection, isHeld: sectionHeld,
    tookPress: sectionTookPress, release: releaseSection, pickClick: pickSectionClick,
  } = section

  const scheduleHover = useCallback((e: React.PointerEvent) => {
    // A held button means an orbit is in progress. Every frame of it would
    // re-render the ID buffer and read it back, to answer a question the user is
    // not asking while swinging the camera around.
    if (e.buttons !== 0) {
      clearHover()
      return
    }
    const cursor = cursorFromPointer(e)
    if (!cursor) {
      clearHover()
      return
    }
    const store = useAssemblyStore.getState()
    if (store.hoverLatched) {
      // A latched hover draws the frozen orbs; moving over them only picks
      // which orb a click would take, with no ID-buffer readback.
      const css = cssCursorFromPointer(e)
      const orb = css ? orbAtCursor(orbs, toScreen, css, ANCHOR_GIZMO_PX) : null
      store.setHoveredOrbKey(orb?.key ?? null)
      return
    }
    hoverShiftRef.current = e.shiftKey
    hoverScheduler.schedule({
      cursor,
      allowed: useSectionStore.getState().picking ? SECTION_PICK_LAYERS : ASSEMBLY_PICK_LAYERS,
    })
  }, [clearHover, cssCursorFromPointer, cursorFromPointer, hoverScheduler, orbs, toScreen])

  // Unmounting mid-hover leaves the store's anchor/highlight fields behind:
  // they are module-level and only pointer events clear them, so a remount
  // would redraw a pick nothing is under until one does. clearHover also
  // cancels any readback still queued for the frame that never ran.
  useEffect(() => () => { clearHover() }, [clearHover])

  // Shift latches the hovered orbs until it is released, and the user may press
  // or release it without moving the mouse. A lost keyup (alt-tab) must not
  // leave the hover frozen, so window blur releases the latch too.
  useEffect(() => {
    const sync = (e: KeyboardEvent) => {
      if (e.key !== 'Shift') return
      const down = e.type === 'keydown'
      hoverShiftRef.current = down
      const store = useAssemblyStore.getState()
      // hoverHits can outlive a disarmed chip, so latch only while a mate field
      // is actually aiming; selector hover keeps resolving under Shift.
      store.setHoverLatch(down && store.activeMateField !== null)
    }
    const onBlur = () => {
      hoverShiftRef.current = false
      useAssemblyStore.getState().setHoverLatch(false)
    }
    window.addEventListener('keydown', sync)
    window.addEventListener('keyup', sync)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', sync)
      window.removeEventListener('keyup', sync)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  const handleGrabPart = useCallback((handle: string, point: Vec3, pointer: PointerRef) => {
    const camera = cameraRef.current
    if (!camera) return
    // The triad or the section already claimed this pointer-down in the capture
    // phase below. AssemblyPartMesh's R3F handler runs later (R3F listens
    // natively on its own canvas wrapper, which this div encloses), so without
    // this the body grab would overwrite the gesture the user actually started.
    if (adapter.isActive() || sectionHeld()) return
    // Free drag happens in the plane facing the camera through the grab point,
    // so the part follows the cursor exactly under any view direction.
    const forward = camera.getWorldDirection(new THREE.Vector3())
    if (adapter.onPartPointerDown(handle, point, [forward.x, forward.y, forward.z], pointer)) {
      // The grab owns this pointer from here on: on touch the same press is
      // also a camera gesture, and the store gate is a commit too late.
      pointerClaims.claim(pointer.id)
      // The ID buffer keeps the solved pose while the drag offsets the drawn
      // part, so anchors held over from before the grab would trail behind it.
      clearHover()
    }
  }, [adapter, clearHover, pointerClaims, sectionHeld])

  // The handles' pointer-down, run in the CAPTURE phase. React registers capture
  // listeners on its root container, an ancestor of this div, so this fires
  // while the event is still travelling down -- before it reaches the canvas
  // wrapper R3F listens on, and therefore before AssemblyPartMesh's body grab. That
  // ordering is the whole fix: the gizmo is drawn on top and now decides first
  // too, with the ID buffer's layer priority as the single arbiter of what the
  // pixel under the cursor belongs to.
  const handleGizmoPointerDownCapture = useCallback((e: React.PointerEvent) => {
    // The HUD lies over the canvas and keeps its releases to itself, so a handle
    // under the cube or an open card must not be grabbed through it: nothing
    // would ever let it go.
    if (e.target instanceof Element && e.target.closest(HUD_SELECTOR)) return
    // A second touch must not open a session over the live one. Mirror the body
    // grab's guard: the machine would refuse the foreign pointer, but the store
    // write happens first unless this returns here.
    if (adapter.isActive() || !beginSectionPress()) return
    if (e.button !== 0 || (mateAiming && e.shiftKey)) return
    const store = useSectionStore.getState()
    // An armed section chip aims at faces and planes only, so its own arrow is
    // not in the way of the next pick. A second finger never grabs: the first
    // one is a pinch or an orbit, the part dispatcher's rule.
    const sectionGrabs = sectionControlsShown(store) && !store.picking && e.isPrimary !== false
    const triadGrabs = selectedPartHandle !== null && triad !== null
    if (!sectionGrabs && !triadGrabs) return
    // A drawn anchor orb outranks a handle for an armed mate chip, as it
    // outranks every pixel under it in the press below.
    const css = mateAiming ? cssCursorFromPointer(e) : null
    if (css && orbAtCursor(orbs, toScreen, css, ANCHOR_GIZMO_PX)) return
    const hits = resolveHitsAt(e)
    if (sectionGrabs && grabSection(hits, e)) {
      clearHover()
      return
    }
    if (!triadGrabs) return
    const handle = parseGizmoHandleKey(decideAssemblyHit(hits).gizmoHandle)
    if (!handle) return
    const ray = rayFromEvent(e)
    if (!ray) return
    // The ring's swing is measured against the projected centre: a world plane
    // seen at a shallow angle carries a pixel of cursor motion many world units,
    // which is what made the snap race near the pivot. Only the ring branch
    // reads it; no sample means no screen law, and the drag falls back to the
    // plane.
    const gl = glRef.current
    const camera = cameraRef.current
    const screen = handle.kind === 'rotate' && camera && gl
      ? ringScreenSample(camera, gl.domElement, e.clientX, e.clientY) ?? undefined
      : undefined
    // The registered handles carry the part-local axis and its `u` companion;
    // the ray math works in world space, so lift both through the pose the
    // triad is drawn in. The axis NAME stays local, because that is what the
    // triad matches against GIZMO_AXES when it narrows to the grabbed handle.
    const axis = rotateVector(triad.orientation, handle.axis)
    const reference = rotateVector(triad.orientation, handle.reference)
    if (adapter.onGizmoPointerDown(
      selectedPartHandle, handle.kind, handle.name, axis, reference, triad.anchor, ray, pointerOf(e), screen,
    )) {
      pointerClaims.claim(e.pointerId)
      clearHover()  // the gizmo moves the part too; same stale-anchor trail
    }
  }, [
    adapter, beginSectionPress, clearHover, cssCursorFromPointer, grabSection, mateAiming, orbs, pointerClaims,
    rayFromEvent, resolveHitsAt, selectedPartHandle, toScreen, triad,
  ])

  // A stationary right release and a touch or pen hold are the same request:
  // the part menu under the pointer, with the clicked part selected first so
  // Hide/Fix/Delete visibly name the highlighted row. A part already inside the
  // tree's row selection keeps that range, so the menu's Hide/Show writes the
  // batch it was opened on. Empty space opens the viewport board instead (Show
  // all parts) and selects nothing. Every orbit ends here and the hit resolve is
  // a GPU sync, so only the stationary release pays for it.
  const openPartMenuAt = useCallback((x: number, y: number, longPress: boolean) => {
    // A touch hold on the section's arrow or ring is a grab, not a menu request.
    if (sectionTookPress()) return
    const store = useAssemblyStore.getState()
    const subject = rightClickMenuSubject(adapter.clickState, resolveHitsAt({ clientX: x, clientY: y }), {
      aiming: store.activeMateField !== null || useSectionStore.getState().picking,
      dragging: store.manipulation !== null,
      longPress,
    })
    if (subject === null) return
    if (subject.kind === 'part' && !readRowSelection(store.rowSelection, 'part').has(subject.handle)) {
      store.selectPart(subject.handle, { from: 'viewport' })
    }
    store.openContextMenu([x, y], subject)
  }, [adapter, resolveHitsAt, sectionTookPress])

  // The press arrives in the capture phase: a part's own R3F handler opens the
  // body grab for the same press on the canvas wrapper inside this div, and the
  // capture runs before it. The HUD is a control surface of its own, never the
  // pane, so a hold there opens nothing.
  const longPress = useLongPress({
    pressIgnoreSelector: HUD_SELECTOR,
    onHold: ([x, y]) => openPartMenuAt(x, y, true),
  })

  // R3F's mesh handlers run on the canvas, whose events bubble here. Capturing
  // the pointer once a gesture has started keeps a drag alive when the cursor
  // grazes the pane edge, and guarantees the release reaches us wherever it
  // lands, otherwise a session would hang with the camera locked.
  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    // The section took this press in the capture phase, or holds another
    // pointer: either way it opens no part gesture and no click.
    if (sectionHeld()) {
      if (pointerClaims.isClaimed(e.pointerId)) e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    // A stale claim for this id must not survive into a press that opens no
    // session. A live one is left alone: a body grab or a gizmo press already
    // claimed it in the target or capture phase of this very event.
    if (!adapter.isActive()) pointerClaims.release(e.pointerId)
    // Record before the active-gesture early-out: the mesh handler has already
    // opened the grab by the time this bubbles up, so an early return here would
    // lose the down position a plain select needs.
    // The false return means a pointer already owns the gesture: a second touch
    // must neither capture nor fall through to the aim branch.
    if (!adapter.pointerDown(pointerOf(e), e.clientX, e.clientY)) return
    if (adapter.isActive()) {
      e.currentTarget.setPointerCapture(e.pointerId)
      return
    }
    // A click while a mate chip is armed aims a reference instead of grabbing
    // the part (AssemblyPartMesh declines the grab for the same aiming guard).
    // A drawn orb under the cursor wins, latched or not, with no readback;
    // Shift+click on a latched orb uses the same branch. Off every orb the pixel
    // decides, and landing on the set's pixel advances the cycle.
    // The section chip's click is not one of these: it is read on the release,
    // so a drag that starts over a part can still orbit.
    if (e.button === 0 && !sectionAiming && mateAiming) {
      const store = useAssemblyStore.getState()
      const css = cssCursorFromPointer(e)
      const orb = css ? orbAtCursor(orbs, toScreen, css, ANCHOR_GIZMO_PX) : null
      if (orb) {
        store.pickOrb(orb.key, orb.ref)
        return
      }
      const hits = resolveHitsAt(e)
      // A handle on top makes the pixel a drag affordance, never a mate
      // reference, so it cannot aim either. Handles are also stripped from the
      // list handed on, so the one decision is the only handle gate the picker
      // relies on.
      const decision = decideAssemblyHit(hits)
      if (decision.gizmoHandle === null && decision.sectionHandle === null) {
        store.pickFromHitsOrCycle(entityHitsOf(hits))
      }
    }
  }, [adapter, cssCursorFromPointer, mateAiming, orbs, pointerClaims, resolveHitsAt, sectionAiming, sectionHeld, toScreen])

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    // The section handle follows the pointer through its own window listeners.
    if (sectionHeld()) return
    // Latch the travel as it happens: an orbit that swings out and comes back
    // would read as a stationary click if only the two end points were compared.
    // The pointer id rides along so a second touch cannot latch the opener's
    // tracker and turn its stationary release into a dropped click.
    adapter.pointerMove(pointerOf(e), e.clientX, e.clientY)
    if (!adapter.isActive()) {
      scheduleHover(e)
      return
    }
    const ray = rayFromEvent(e)
    if (!ray) return
    // The very scale TriadGizmo's useScreenScale(GIZMO_PIXELS) applies, read
    // fresh each move: the ring drag gates its snapping on the cursor being
    // inside the DRAWN circle, and the camera may dolly mid-drag. Reading it
    // here rather than caching it is what keeps the gate and the ring the user
    // is aiming at the same circle.
    const camera = cameraRef.current
    const gl = glRef.current
    // Only a ring drag measures in screen space; the other gestures keep the
    // ray math and pay no projection.
    const screen = useAssemblyStore.getState().gizmoDrag?.kind === 'ring' && camera && gl
      ? ringScreenSample(camera, gl.domElement, e.clientX, e.clientY) ?? undefined
      : undefined
    adapter.onPointerMove(ray, camera ? GIZMO_PIXELS * p2w(camera) : undefined, screen)
  }, [adapter, rayFromEvent, scheduleHover, sectionHeld])

  // The cursor left the pane, so nothing is under it. Gizmos drawn from the last
  // hover would sit there advertising a pick the pointer can no longer make.
  const handlePointerLeave = useCallback(() => { clearHover() }, [clearHover])

  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    // The section's own release selects nothing, clears nothing and opens no
    // menu. Another pointer's release under a held handle does nothing visible
    // either, but the gesture machine must hear it: a pointer it still counts as
    // the opener would refuse every later press.
    if (sectionHeld()) {
      if (!releaseSection(e.pointerId)) adapter.onPointerUp(pointerOf(e), e.clientX, e.clientY)
      else if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
      return
    }
    // A release that does not own the gesture (another button, another pointer)
    // ends nothing: it must not commit a pose the user is still holding, and it
    // must not drop the pointer capture the live drag still needs. On the owned
    // release the machine also closes the click tracker, and the click event
    // that decides whether to deselect arrives later and reads its verdict.
    const outcome = adapter.onPointerUp(pointerOf(e), e.clientX, e.clientY)
    if (!outcome.owned) return
    pointerClaims.release(e.pointerId)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    // A stationary right release opens the part menu under the cursor, the same
    // items the tree's tridot shows. The verdict comes from the click tracker
    // the adapter already keeps for the orbit a right press starts: Chrome on
    // Linux fires `contextmenu` on the press itself, so the event cannot tell a
    // menu click from an orbit.
    if (e.button === 2) {
      openPartMenuAt(e.clientX, e.clientY, false)
      return
    }
    // A touch or pen hold is the same menu on release, and it opens from the
    // long-press gesture after this handler returns. It is not a measurement
    // select on top of that.
    if (longPress.isHolding()) return
    // Selection mode: a left click that never became a drag toggles the top
    // entity under the cursor into the measurement set. Which gestures are still
    // a click is gestureAllowsSelect's call, not this handler's: a triad handle
    // click and a drag that moved the part both end here and neither selects.
    // Aiming clicks are the mate picker's, handled on pointer-down, so they
    // never fall through here.
    if (!gestureAllowsSelect(outcome)) return
    const store = useAssemblyStore.getState()
    if (store.activeMateField !== null || e.button !== 0) return
    const click = adapter.clickState
    if (click.button !== 0 || click.wasDrag) return
    if (useSectionStore.getState().picking) {
      pickSectionClick(resolveHitsAt(e, SECTION_PICK_LAYERS))
      return
    }
    const target = decideAssemblyHit(resolveHitsAt(e)).entityKey
    if (target !== null) store.toggleSelection(target)
  }, [
    adapter, longPress, openPartMenuAt, pickSectionClick, pointerClaims, releaseSection, resolveHitsAt, sectionHeld,
  ])

  // The browser tore the gesture away (a touch became a scroll, the pointer was
  // lost). Abandon it rather than commit a pose the user never released on.
  // The pending click verdict goes with it: a stale origin left open here would
  // pair with the NEXT release (or feed onPointerMissed a verdict from a
  // gesture the browser cancelled). The machine's pointerCancel routes through
  // the one cancel transition and only for the opener, so a secondary pointer
  // going away cannot abandon the primary's gesture.
  const handlePointerCancel = useCallback((e: React.PointerEvent) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    // The browser tore the gesture away: the claim goes with it, or the camera
    // could stay locked with no pointerup left to release it.
    pointerClaims.release(e.pointerId)
    if (releaseSection(e.pointerId)) return
    adapter.pointerCancel(pointerOf(e))
  }, [adapter, pointerClaims, releaseSection])

  // Unmounting mid-drag means the pointerup never arrives, and both the session
  // and the published gizmoDrag live outside React (a closure and a module-level
  // store), so they would survive into the next mount: the triad would come back
  // narrowed to a handle nobody is holding, with GizmoPickLayer still registering
  // all nine, leaving eight invisible handles that still take clicks.
  useEffect(() => () => {
    adapter.cancel()
    pointerClaims.clear()
  }, [adapter, pointerClaims])

  // Escape abandons the gesture: the part snaps back to its solved pose and no
  // re-solve runs, the standard out for a drag started by mistake.
  useEffect(() => {
    if (!manipulating) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      adapter.cancel()
      pointerClaims.clear()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [adapter, manipulating, pointerClaims])

  const onPointerMissed = useCallback(() => {
    // The click that follows a recognised hold belongs to the menu it opened;
    // it is not a miss behind the menu.
    if (longPress.suppressClick()) return
    // The section took this press, as a grab or as its chip's pick. The click
    // tracker never saw a grab, so its verdict below would be an older click's.
    if (sectionTookPress()) return
    // R3F counts `contextmenu` as a click event, and Chrome on Linux fires it on
    // the pointer-DOWN that starts a right-button orbit -- so this handler runs
    // at the very start of every camera rotation, with a travel distance of zero
    // that R3F's own delta guard cannot reject. Deferring to the gesture (which
    // knows the orbit opened on the right button) is what keeps the camera from
    // wiping the selection.
    if (!missClearsSelection(adapter.clickState, adapter.isActive())) return
    const store = useAssemblyStore.getState()
    // Read the aiming flag before the clears below, so the B-rep selection is
    // only wiped when the click was NOT a mate pick aiming at nothing.
    const plan = missClearPlan(store.activeMateField !== null)
    // A miss deselects both layers (the one subject and the tree's row
    // selection: rows left highlighted behind a click on empty space would keep
    // feeding the row menu), and disarms an armed field just as the old
    // two-field clear did.
    store.selectPart(null)
    store.setActiveMateField(null)
    if (plan.clearEntitySelection) store.clearSelection()
  }, [adapter, longPress, sectionTookPress])

  const handleContextMenu = useCallback((e: React.MouseEvent) => { e.preventDefault() }, [])

  // The hold starts here, in the capture phase: a part's mesh handler stops the
  // bubble, so the bubble-phase press below never sees a press on a part.
  const handlePointerDownCapture = useCallback((e: React.PointerEvent) => {
    longPress.onPointerDown(e)
    handleGizmoPointerDownCapture(e)
  }, [handleGizmoPointerDownCapture, longPress])

  return (
    <div
      style={PARENT_STYLE}
      onPointerDownCapture={handlePointerDownCapture}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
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
        // that feeds it changed (RenderOnChange, the reconciler's own instance
        // invalidations, the camera paths), never once per display refresh. The
        // presenter hands the browser a single-sampled resolved image.
        frameloop="demand"
        onCreated={onCreated}
        onPointerMissed={onPointerMissed}
      >
        <RenderOnChange invalidateRef={invalidateRef} />
        <MsaaRender kind="assembly" />

        <SceneController
          key="scene-ctrl"
          gizmoCanvasRef={canvasRef}
          pvRef={pvRef}
          hoverRef={hoverRef}
          snapRef={snapRef}
          cameraRef={cameraRef}
          controlsRef={controlsRef}
          orbitEnabled={!manipulating}
          pointerClaims={pointerClaims}
          onReady={onSceneReady}
          onUserCameraMove={noteUserCameraMove}
        />

        {/* The load-time fit runs here, at the start of a frame and before the
            presenter draws, so the first frame with the solved bodies is
            already framed. */}
        <FrameFit onFrame={fitBeforeDraw} />

        <IdPickingDriver onReady={onPipelineReady} />
        <AssemblyPickLayers parts={pickableGeometry} showFaces={shading} showEdges={edges} />
        {collisionDebug && <IdDebugOverlay />}

        <Suspense fallback={null}>
          <Environment files={ENV_HDR_URL} background={false} environmentIntensity={ENV_INTENSITY} />
          <ShaderWarmup
            kind="assembly"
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

        {builtins.map(b => <AssemblyBuiltin key={b.id} item={b} />)}

        {groups.map(g => (
          <group key={g.handle} position={g.position} quaternion={g.quaternion}>
            {g.items.map(item => (
              <AssemblyPartMesh
                key={item.key}
                item={item}
                curves={edgeCurves[item.partId] ?? EMPTY_CURVES}
                // A flat display swaps the mesh, so its face indices no longer
                // name the bundle's faces: a flat instance is drawn plain.
                threads={flatInstances?.has(g.handle) ? undefined : threadFaces?.[item.partId]}
                selected={g.selected}
                aiming={aiming}
                onGrab={(point, event) => handleGrabPart(g.handle, point, pointerOf(event))}
                showFaces={shading}
                showEdges={edges}
                capBand={capBands.get(item.key) ?? 0}
              />
            ))}
          </group>
        ))}

        {/* Red where two bodies claim the same cut face, as in the part editor. */}
        {shading && <SectionOverlapCap invalidate={requestRender} />}

        {/* Hover draws in both modes: aiming writes the entity its anchor orbs
            came from, so the face or edge under the cursor still lights up. The
            measurement selection set is selector-mode only, because a click
            aims instead of selecting while a chip is armed; an armed section
            chip lights the face it holds in that place. The open mate's
            refs are a separate, persistent layer: A in the selected colour and B
            in the violet-blue, so they survive the aiming gate; when the tree's
            selected mate IS that edited mate its refs are not also painted in
            the hover colour (one key, one colour, the stronger one). Both are
            held off mid-drag, where the raycast owns the gesture. Pick bodies
            use the drawn pose, so the highlight follows a settle instead of
            hanging at the old solved pose. */}
        {!manipulating && (
          <AssemblySelectionHighlight
            pickParts={drawnPickGeometry}
            selection={aiming ? section.heldKeys : entitySelection}
            hovered={hoveredEntity}
            mateHighlighted={selectedMateId !== null && selectedMateId === editingMateId ? EMPTY_ENTITIES : mateHighlighted}
            mateRefsA={mateRefs.entityKeysA}
            mateRefsB={mateRefs.entityKeysB}
          />
        )}

        {/* Anchor triads are the dock-connector picker while a mate field is
            armed; an open mate editor's two refs keep theirs without one, so the
            user can see the committed anchors before the first pick. Both are
            held off mid-drag like every highlight, and a stale hover must still
            draw nothing outside aiming mode. */}
        {!manipulating && (mateAiming || orbs.length > 0) && (
          <AnchorGizmos gizmos={orbs} hoveredKey={hoverLatched ? hoveredOrbKey : defaultOrbKey} />
        )}
        <RollGuideGizmo spec={rollGuideSpec} />
        {flipAxis && <FlipAxisGizmo axis={flipAxis} lit={flipRowMateId !== null && flipRowMateId === editingMateId} />}

        {triad && (
          <>
            <TriadGizmo origin={triad.anchor} orientation={triad.orientation} hovered={hoveredGizmo} drag={gizmoDrag} />
            <GizmoPickLayer origin={triad.anchor} orientation={triad.orientation} enabled={!manipulating} />
          </>
        )}

        {section.controlsShown && (
          <SectionPlaneHandle
            frame={section.frame}
            modelBounds={section.modelBounds}
            hoveredKey={hoveredSection}
          />
        )}
      </Canvas>

      <div className="viewport-hud">
        {/* Home and the `f` key are one path: view_home comes back to homeFit
            through the handle. */}
        <GizmoFrame viewOptions={viewOptions} onHome={() => executeCommand('view_home')}>
          <CubeGizmoCanvas
            canvasRef={canvasRef}
            pvRef={pvRef}
            hoverRef={hoverRef}
            snapRef={snapRef}
            cameraRef={cameraRef}
            onRequestRender={requestRender}
          />
        </GizmoFrame>
      </div>
      <div className="viewport-readout">{readout}</div>
    </div>
  )
})
