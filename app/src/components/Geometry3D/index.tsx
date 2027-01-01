import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import type { Sketch, Constraints, Topology, PlaneTransform, EntityStatus, PartEntityDef, PartFeature, SketchFeature, DroppedSketchConstraint } from '@/types/cad'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'

// Vertex/point rendering
import { VertexDot, VertexHighlight } from '@/components/Geometry3D/VertexDots'

// Entity geometry rendering
import { EntityLines } from '@/components/Geometry3D/EntityLines'
import { SketchVertexDots } from '@/components/Geometry3D/SketchVertexDots'
import { sketchExtent } from '@/utils/geometry/drawGeometry'
import { sketchPointGroups } from '@/utils/geometry/sketchPointGroups'

// Constraint display
import { ConstraintOverlays } from '@/components/Geometry3D/Constraints'
import { DimensionPreview } from '@/components/Geometry3D/dimensions/Preview'

// Topology surface rendering
import { TopologySurfaces } from '@/components/Geometry3D/Surfaces'

// Dragging
import { DragPlane, DragSnapIndicator } from '@/components/Geometry3D/Dragging'

// Inferred contact points: tangencies + curve-curve intersections (lazy inferred materialization)
import { InferredContactMarkers } from '@/components/Geometry3D/InferredContactMarkers'
import { SplitMarker } from '@/components/Geometry3D/SplitMarker'
import { TrimPreview } from '@/components/Geometry3D/TrimPreview'
import { ExtendPreview } from '@/components/Geometry3D/ExtendPreview'
import { inferredContactCandidates } from '@/utils/geometry/snapDetection'
import { buildFilletCornerMap } from '@/utils/geometry/filletCorner'

// Edge drag preview: frontend-only translation of the dragged entity's vertices.
// No constraint resolution -- the WASM hard solve handles that on pointer-up.
import { edgeDragPreview, isTranslationDrag } from '@/utils/geometry/edgeDragPreview'

// Drag-time topology staleness gate: while a drag is in progress OR the
// held-preview geometry has not yet been rebuilt by the cold solve, the
// `topology` prop still represents the PRE-drag sketch -- rendering it would
// draw a self-intersecting area fill and offer stale `isect:` ids for the
// snap scan / ID picker. `topologyStale` is a single boolean shared by the
// renderer, the ID-buffer registration, the snap scan and the constraint
// overlays (tiles + dimensions) so the four cannot drift. See
// feature/drag-topology-staleness.md.
import { topologyStale } from '@/components/Geometry3D/dragTopologyGate'

// WASM drag solve: runs the real solver on every drag frame.
import { useWasmDragSolve } from '@/hooks/useWasmDragSolve'
import { resolvedKindsOfSketch } from '@/kernel/features/sketch'
import { heldEntityIds } from '@/kernel/features/projectionMembers'

// Drawing tools
import { DrawPreview, DrawPlane } from '@/components/Geometry3D/Drawing'

// Utilities
import { planeRotationFromTransform } from '@/components/Geometry3D/utils'
import { sketchFrame, type RememberedSketchFrame } from '@/utils/geometry/sketchFrame'

// Colors
import { entityStatusColor, sketchStatusColor } from '@/utils/core/entityStatusColor'
import { brokenProjections, type BrokenProjectionReport } from '@/utils/core/brokenProjections'
import { nextHeldPreview, sketchToDisplay, type HeldPreviewState } from '@/utils/geometry/heldPreview'

// ID-buffer registration
import { useSketchIdRegistration, useSketchSurfaceIdRegistration, publishProbeSketchPlane } from '@/picking'
import { sketchPickRegistrationEnabled } from '@/registry/toolPickConfig'

// The fallback origin keeps a stable identity where the read is not a frame.
const ZERO_ORIGIN: [number, number] = [0, 0]

export interface Geometry3DProps {
  featureId: string
  solved: Sketch
  entities?: Array<{ id: string; kind: string; construction?: boolean }>
  // The last solve's face-projection report, so the drag preview lowers the
  // derived wire and a constraint naming a member survives.
  projectionMembers?: Record<string, import('@/types/cad').ProjectionMemberReportData>
  constraints?: Constraints
  topology?: Topology
  activeFeatureId?: string
  plane?: string
  /** This solve's result for the sketch, or undefined when none has landed.
   *  The frame rule reads it as a whole: a result that ran with no transform
   *  (a failed pick) ranks its stored edit frame first, while no result at all
   *  ranks the session's remembered frame first. Passing a fabricated object
   *  here would silently pick the wrong order. */
  result?: { plane_transform?: PlaneTransform; originLocal?: [number, number] } & BrokenProjectionReport
  /** The last frame this sketch resolved to, with the plane it was solved for.
   *  Used only while this solve carries no transform and the plane still
   *  matches: a re-pick never draws the sketch on the old plane. */
  rememberedFrame?: RememberedSketchFrame
  /** The frame stored when this sketch's edit last ended. A solve that ran but
   *  found no plane (the pick broke) draws here, so the user can still see
   *  where the sketch was and re-pick its plane. */
  editFrame?: PlaneTransform
  solveStatus?: string
  entityStatus?: EntityStatus
  otherSketches?: Record<string, Sketch>
  featureDef?: SketchFeature
  /** Every feature of the document, so a broken projection can say whether its
   *  source was deleted or only not found. */
  documentFeatures?: readonly PartFeature[]
  /** The authored constraints this sketch's solve could not use; each draws a
   *  red, selectable tile so the dead row can be found and deleted. */
  droppedConstraints?: readonly DroppedSketchConstraint[]
  /** Whether the viewport draws this sketch (the folded visibility set from
   *  featureVisibility.ts). Required: the caller already filtered, so passing it
   *  is a no-op today, and the helper is the second gate for callers that do
   *  not filter. Only a drawn sketch may register pick ids. */
  visible: boolean
  /** The document's suppression flag. A suppressed sketch never registers:
   *  the solve produced no geometry for it. Required for the same reason as
   *  `visible`. */
  suppressed: boolean
  // A constraint tile's own right-click; the tile owns a DOM overlay the canvas
  // listener never sees, so it hands the picked selection id and cursor to the
  // page.
  onSelectionContextMenu?: (selectionId: string, pos: [number, number]) => void
}

export default function Geometry3D({ featureId, solved, entities, projectionMembers, constraints, topology, activeFeatureId, plane, result, rememberedFrame, editFrame, solveStatus, entityStatus, otherSketches, featureDef, documentFeatures, droppedConstraints, visible, suppressed, onSelectionContextMenu }: Geometry3DProps) {
  const groupRef = useRef<THREE.Group>(null)
  const drag = useSketchEditorStore(s => s.drag)
  // Whether the gesture that just ended dispatched a mutation. Read here (not
  // inferred from a status flag) because it decides whether a frozen preview has
  // a fresh solve coming to replace it; see the held-preview tracker below.
  const dragCommitted = useSketchEditorStore(s => s.dragCommitted)
  // Read here rather than inside the registration block below because the
  // inactive-sketch pick rule is the tool's policy, not the sketch's.
  const activeTool = useSketchEditorStore(s => s.activeTool)
  const isDraggingThis = !!drag && drag.featureId === featureId
  const isEditing = featureId === activeFeatureId

  const frame = useMemo(
    () => sketchFrame(result, rememberedFrame, plane, editFrame, isEditing),
    [result, rememberedFrame, plane, editFrame, isEditing],
  )
  const resolvedPlaneTransform: PlaneTransform | undefined = frame?.plane_transform

  // Document origin (0,0,0) expressed in this sketch's local 2D frame: this
  // solve's own origin, else the remembered frame's, else the builtin plane's.
  // The frame memo keeps the pair stable across renders.
  const dragOrigin = frame?.originLocal ?? ZERO_ORIGIN

  // The last solve's resolved kinds, from the render sketch. A projected entity
  // can render as a kind the document does not store (a circle seen edge-on is
  // a line); the drag preview lowers the stored feature, so it needs this to
  // read the baked params in the kind they were written as. Keyed on `solved`
  // so the identity is stable across a drag's frames (the memo key above warns
  // that a fresh object per render would rebuild the context mid-drag). With no
  // last solve this is empty, and the document's pick-time kind is the honest
  // answer for the preview: the params are still the ones the document holds.
  const resolvedKinds = useMemo(() => resolvedKindsOfSketch(solved), [solved])
  const derivedMembers = useMemo(
    () => Object.values(projectionMembers ?? {}).flatMap(report => report.entities),
    [projectionMembers],
  )
  // Projected and fixed entities are held by the solve, so the fallback
  // translation and the release both leave them out; the WASM path gets the
  // same set from pinProjectionTargets plus its own lift of the fixed rows.
  const dragHeldIds = useMemo(
    () => (featureDef ? heldEntityIds(featureDef) : undefined),
    [featureDef],
  )

  // WASM drag solve for vertex drags (runs the real solver per frame with
  // warm-start continuity and rAF throttling). engaged=false for edge/dim_label
  // drags, unmapped vertices, or while the main-thread solver is still loading.
  const wasmDrag = useWasmDragSolve({
    featureId, featureDef, drag, isDraggingThis, originLocal: dragOrigin, resolvedKinds, derivedMembers,
  })

  // During drag on this feature: vertex drags and group drags use WASM; a single
  // edge drag (and a group drag before the WASM engages) uses a simple
  // translation preview (no constraint resolution -- the hard solve handles it
  // on pointer-up). While WASM is engaged but before the first frame lands (at
  // most one rAF tick), preview is null and displaySketch falls through to
  // `solved` -- no disagreement with the first WASM frame. Hard solve fires on
  // pointer-up via onMutation (unchanged).
  const preview = useMemo(
    () => {
      if (!drag || drag.featureId !== featureId) return null
      if (drag.type === 'dim_label') return solved
      if (drag.type === 'vertex' || drag.type === 'edge') {
        if (wasmDrag.engaged) return wasmDrag.sketch
        // A group drag pressed on a vertex is a translation too, so it takes the
        // same fallback; a single vertex drag has none (its preview is the WASM
        // solve, and without it the sketch stays static).
        if (isTranslationDrag(drag)) {
          return edgeDragPreview(solved, drag, dragHeldIds)
        }
      }
      return null
    },
    // Depend on the result fields, not the result object: the hook returns a
    // fresh object every render, which would defeat the memo.
    [solved, drag, featureId, wasmDrag.engaged, wasmDrag.sketch, dragHeldIds],
  )

  // On pointer-up the committed mutation re-solves asynchronously. Until the
  // fresh `solved` arrives we keep showing the last drag preview, so the geometry
  // doesn't snap back to its pre-drag position for the solver round-trip.
  // Only a gesture that dispatched a mutation may freeze a preview: a no-commit
  // gesture (a locked, fully constrained circle) has no solve coming, so it
  // leaves no hold and falls straight back to `solved` -- otherwise the stale
  // gate below would stay on forever, hiding the area fill, picking, dimensions
  // and tiles until the next document edit.
  // Derived synchronously via the "adjust state during render" pattern (no effect,
  // so no one-frame revert). The rule is pure and tested in utils/geometry/heldPreview.
  const [heldState, setHeldState] = useState<HeldPreviewState<Sketch>>({ solved, preview, held: null })
  const heldPreview = nextHeldPreview(heldState, solved, preview, dragCommitted)
  if (heldPreview !== heldState) setHeldState(heldPreview)
  const nextHeld = heldPreview.held

  // During drag: preview, falling back to `solved` for the engaged-but-first-
  // frame-pending window. After drag: the held preview until a fresh solve.
  const displaySketch = sketchToDisplay(solved, preview, nextHeld, isDraggingThis)

  // Topology staleness gate: the WASM drag fast-path rewrites only per-entity
  // geometry each rAF; the Rust area builder runs only on the cold solve. So
  // `topology` is stale during a vertex/edge drag and through the post-drag
  // pre-solve window where `nextHeld` (a held preview) is showing geometry the
  // fresh solve has not yet rebuilt topology for. While stale:
  //  - TopologySurfaces / useSketchSurfaceIdRegistration are suppressed
  //    (area fill would render at the pre-drag footprint, self-intersecting
  //    the moved entity lines).
  //  - InferredContactMarkers is unmounted while stale, so it sees nothing; the
  //    dock: half stays offered only through ID registration and the DragPlane
  //    snap scan (the `isect:` half is live-derived and would otherwise sit at
  //    its pre-drag position).
  //  - DragPlane snap scan sees topology=undefined (the load-bearing pin:
  //    see feature/drag-topology-staleness.md -- a coincident snap to a stale
  //    `isect:` id at the pre-drag crossing position would commit a
  //    constraint against a position that visually no longer exists).
  //  - ConstraintOverlays hides the whole solve-derived overlay: the symbol
  //    tiles, the dropped-constraint error tiles and the dimensions (extension
  //    lines, arrows, arcs). A dimension's geometry is baked into that solve, so
  //    it would float at pre-drag coordinates; the tile set and its verdicts are
  //    the solve's too, and hiding them with the dimensions avoids a mixed
  //    live/frozen set while the preview moves the geometry.
  // The single gate is shared by renderer + ID + snap + overlays so they cannot
  // drift.
  //
  // `dim_label` drags do NOT move geometry (the preview is `solved` itself),
  // so they are excluded: the area fill, inferred-contact markers and the
  // dimension being repositioned must stay visible while the user moves a
  // label.
  const isGeometryDragging = isDraggingThis && drag?.type !== 'dim_label'
  const stale = topologyStale(isGeometryDragging, nextHeld, solved)

  // The inferred-contact walk is O(docks x vertices + isects x (docks + vertices))
  // and the parent re-renders on solve commits, status changes, drag start/end
  // and active-feature switches. Memoize it here (all inputs are identity-stable)
  // rather than recomputing inside the marker component on every render.
  const inferredCandidates = useMemo(() => {
    if (!displaySketch || stale) return []
    return inferredContactCandidates(
      displaySketch, featureId, featureDef?.constraints ?? [], topology, 'active_sketch',
    )
  }, [displaySketch, featureId, featureDef?.constraints, stale, topology])

  // One coordinate point-group index shared by the drawn dot marks, the
  // inferred rings and the pick-side predicates. Inferred handles enter only
  // when the markers are mounted, so an invisible handle never changes a
  // real point's hover or pick state.
  const pointGroups = useMemo(
    () => sketchPointGroups(
      featureId,
      displaySketch,
      isEditing && !stale
        ? inferredCandidates.map(c => ({ id: c.id, position: [c.position[0], c.position[1]] as const }))
        : [],
    ),
    [featureId, displaySketch, isEditing, stale, inferredCandidates],
  )

  const extent = useMemo(() => sketchExtent(displaySketch), [displaySketch])

  const rot = resolvedPlaneTransform
    ? planeRotationFromTransform(resolvedPlaneTransform)
    : [0, 0, 0] as [number, number, number]
  const pos = resolvedPlaneTransform?.origin as [number, number, number] | undefined
  const kindMap = useMemo(() =>
    Object.fromEntries((entities ?? []).map(e => [e.id, e.kind])),
    [entities]
  )

  // The scene probe's sketchToScreen needs the active sketch frame; publish it
  // while this feature is the edit target and clear it on exit. One sketch is
  // active at a time (isEditing follows activeFeatureId), so the publish and
  // clear pair cannot race a sibling.
  useEffect(() => {
    if (!isEditing) return
    publishProbeSketchPlane(resolvedPlaneTransform ?? null)
    return () => publishProbeSketchPlane(null)
  }, [isEditing, resolvedPlaneTransform])

  const setEntityKindMap = useSketchEditorStore(s => s.setEntityKindMap)
  const setActiveOriginLocal = useSketchEditorStore(s => s.setActiveOriginLocal)
  // Publish the document origin in this sketch's local frame while it is the
  // active edit target, so the origin snap can land a draw click on the document
  // origin rather than the plane-frame origin (a different 3D point on a
  // face-based plane). Cleared on exit so a stale plane origin cannot survive.
  useEffect(() => {
    if (!isEditing) return
    setActiveOriginLocal(dragOrigin)
    return () => setActiveOriginLocal([0, 0])
  }, [isEditing, dragOrigin, setActiveOriginLocal])
  useEffect(() => {
    if (!isEditing) return
    const compositeMap: Record<string, string> = {}
    for (const [eid, kind] of Object.entries(kindMap)) {
      compositeMap[`entity:${featureId}:${eid}`] = kind
    }
    setEntityKindMap(compositeMap)
    return () => setEntityKindMap({})
  }, [isEditing, featureId, kindMap, setEntityKindMap])
  const setConstructionEntityKeys = useSketchEditorStore(s => s.setConstructionEntityKeys)
  useEffect(() => {
    if (!isEditing) return
    const keys = (entities ?? []).filter(e => e.construction === true).map(e => `entity:${featureId}:${e.id}`)
    setConstructionEntityKeys(new Set(keys))
    return () => setConstructionEntityKeys(new Set())
  }, [isEditing, featureId, entities, setConstructionEntityKeys])
  const setFaceProjectionMemberKeys = useSketchEditorStore(s => s.setFaceProjectionMemberKeys)
  useEffect(() => {
    if (!isEditing) return
    // Face-projection members are not document rows, so the toolbar cannot read
    // them off `entities`; the constraint's member map is where they live.
    const keys = new Set<string>()
    for (const c of featureDef?.constraints ?? []) {
      if (c.kind !== 'projection' || c.target !== undefined) continue
      for (const memberId of Object.values(c.members ?? {})) keys.add(`entity:${featureId}:${memberId}`)
    }
    setFaceProjectionMemberKeys(keys)
    return () => setFaceProjectionMemberKeys(new Set())
  }, [isEditing, featureId, featureDef?.constraints, setFaceProjectionMemberKeys])
  const setFilletCornerMap = useSketchEditorStore(s => s.setFilletCornerMap)
  useEffect(() => {
    if (!isEditing) return
    // The corner map is built from authored params, the same blocks the applier
    // trims, not from the solved display geometry.
    const defs: Array<Pick<PartEntityDef, 'id' | 'kind' | 'construction'>> =
      featureDef?.entities ?? entities ?? []
    const projectionTargets = new Set(
      (featureDef?.constraints ?? [])
        .filter(c => c.kind === 'projection' && typeof c.target === 'string')
        .map(c => String(c.target).replace(/^\$/, '')),
    )
    const sides = defs.map(entity => ({
      id: entity.id,
      kind: entity.kind,
      params: featureDef?.initial?.[entity.id] ?? [],
      construction: entity.construction === true,
      heldByProjection: projectionTargets.has(entity.id),
    }))
    setFilletCornerMap(buildFilletCornerMap(featureId, sides, featureDef?.constraints ?? []))
    return () => setFilletCornerMap({})
  }, [isEditing, featureId, featureDef, entities, setFilletCornerMap])

  // Register the held-or-solved sketch, NOT displaySketch: displaySketch is
  // replaced every drag tick, which would unregister/re-allocate per frame.
  // The ID buffer doesn't need mid-drag accuracy because selection is disabled
  // during drag. But after pointer-up the real solver's held preview can be
  // far from `solved` (whole constraint chains move), so re-register from the
  // held sketch once at drag end -- hover/pick then matches what is on screen
  // while the commit solve is in flight.
  // Inactive sketches stay inert so a click inside one sketch never selects
  // another's line; the one exception is a tool that declares
  // picksInactiveSketches (project), which needs a foreign sketch's ids to use
  // it as a projection source. The edited sketch registers under every tool but
  // project, which declares picksEditedSketch false: it can never target its
  // own sketch, and its ids would paint over the B-rep the click is aiming at.
  // When no sketch is being edited, all drawn sketches register so they stay
  // pickable in the part viewport. The rule lives in the pure helper.
  const pickRegistrationEnabled = sketchPickRegistrationEnabled({
    activeFeatureId, isEditing, activeTool, visible, suppressed,
  })
  useSketchIdRegistration({
    featureId,
    sketch: nextHeld ?? solved,
    planeTransform: resolvedPlaneTransform,
    enabled: pickRegistrationEnabled && resolvedPlaneTransform !== undefined,
    constraints: featureDef?.constraints,
    // Treat topology as absent while stale: drops the `isect:` half of the
    // inferred-contact ID registration (pre-drag crossings), keeps the
    // `dock:` half (live-derived from `sketch + constraints + params`).
    topology: stale ? undefined : topology,
    // Only the edited sketch renders the inferred-contact markers, so only it
    // offers their ids: an invisible handle on an inactive sketch could win the
    // project click over the line under it.
    inferredContacts: isEditing,
  })

  useSketchSurfaceIdRegistration({
    featureId,
    topology,
    planeTransform: resolvedPlaneTransform,
    // Suppress the area-fill ID layer while stale: a surface query resolved at
    // the pre-drag footprint can otherwise be picked/consumed during the
    // held-preview window. Areas are decoration in the first place (see the
    // crossLayerSelection.test.ts inert contract); hiding the layer mid-drag
    // is the safe choice.
    // An inactive sketch's area layer stays inert even under project: the
    // project preset excludes sketchSurface, so the click path has nothing to
    // resolve there. The area keeps the historical "edited sketch or part view"
    // gate on top of pick registration, so an inactive sketch's area never
    // registers. Under project the edited sketch registers nothing at all, so
    // its area is not drawn into the pick buffer and the B-rep behind it
    // answers the click.
    enabled: pickRegistrationEnabled && resolvedPlaneTransform !== undefined
      && (!activeFeatureId || isEditing) && !stale,
  })

  const broken = useMemo(
    () => (isEditing ? brokenProjections(featureDef, result, documentFeatures) : []),
    [isEditing, featureDef, result, documentFeatures],
  )
  const sourceMissing = new Set(broken.flatMap(projection => projection.entityIds))
  const getEntityColor = (entityId: string): string =>
    entityStatusColor(entityStatus?.[entityId], solveStatus, isEditing, sourceMissing.has(entityId))

  const baseColor = sketchStatusColor(solveStatus, isEditing)

  // No frame, no sketch. A face sketch whose very first solve failed (or whose
  // face is missing on load) has nothing to draw on: drawing it at the origin
  // was the spring-back itself, and mounting DrawPlane/DragPlane there would
  // write Front-local points into the document as if they were the face's. The
  // tree already marks the sketch failed, which is the one failure surface.
  if (!resolvedPlaneTransform) return null

  // R3F EVENT OWNERSHIP STACK (highest to lowest, by raycast z-depth). This is
  // event ownership only: selection and hover resolve through the ID buffer
  // (docs/viewport.md), so entity lines, vertex dots and body meshes carry no
  // R3F handlers at all.
  //   1. DragPlane mesh          (z=0, mounted only when drag != null - owns all move/up events during drag)
  //   2. Sketch topology surfaces (z=0 in plane space; onClick is stopPropagation only, so a surface click never reaches the DrawPlane backplane while the fill is drawn)
  //   3. DrawPlane mesh          (z=-0.002, mounted for select/drag/dimension - the click-on-empty backplane)
  //   4. Reference/user planes   (no handlers; picked via the ID buffer)
  //   5. B-rep faces/edges       (no handlers; picked via the ID buffer)
  //   6. TurntableControls      (renderer canvas level, suppressed during drag)
  //
  // New R3F event consumers must fit into this stack via z-positioning.
  // Drag-time snap uses findSnapTarget() in Dragging.tsx (full scan, dragged element hidden).
  // Draw-time snap resolves the ID buffer at the press pixel (Drawing.tsx); the
  // hover only feeds the preview, which draws to the same resolved point.
  return (
    <group ref={groupRef} rotation={rot} position={pos ?? [0, 0, 0]}>
      {topology && !stale && <TopologySurfaces topology={topology} isEditing={isEditing} activeFeatureId={activeFeatureId} />}
      <EntityLines sketch={displaySketch} featureId={featureId} color={entityStatus || broken.length > 0 ? getEntityColor : baseColor} lineWidth={2} isEditing={isEditing} />
      <SketchVertexDots pointGroups={pointGroups} color={entityStatus || broken.length > 0 ? getEntityColor : baseColor} isEditing={isEditing} />
      {(constraints || droppedConstraints?.length || broken.length > 0) && isEditing && <ConstraintOverlays constraints={constraints ?? {}} sketch={displaySketch} extent={extent} featureId={featureId} planeTransform={resolvedPlaneTransform} droppedConstraints={droppedConstraints} brokenProjections={broken} authoredConstraints={featureDef?.constraints} onSelectionContextMenu={onSelectionContextMenu} geometryStale={stale} />}
      {isEditing && !stale && <InferredContactMarkers candidates={inferredCandidates} pointGroups={pointGroups} />}
      {isEditing && <DragPlane featureId={featureId} sketch={displaySketch} sketchGroupRef={groupRef} otherSketches={otherSketches} constraints={featureDef?.constraints} heldIds={dragHeldIds} topology={stale ? undefined : topology} />}
      {isEditing && <DragSnapIndicator />}
      <DrawPreview featureId={featureId} activeFeatureId={activeFeatureId} sketch={displaySketch} otherSketches={otherSketches} />
      {isEditing && <SplitMarker featureId={featureId} activeFeatureId={activeFeatureId} feature={featureDef} inferredCandidates={inferredCandidates} />}
      {isEditing && !stale && <TrimPreview featureId={featureId} activeFeatureId={activeFeatureId} feature={featureDef} solved={solved} />}
      {isEditing && !stale && <ExtendPreview featureId={featureId} activeFeatureId={activeFeatureId} feature={featureDef} solved={solved} />}
      <DrawPlane featureId={featureId} activeFeatureId={activeFeatureId} sketch={displaySketch} sketchGroupRef={groupRef} otherSketches={otherSketches} />
      {isEditing && <DimensionPreview featureId={featureId} activeFeatureId={activeFeatureId} sketch={displaySketch} planeTransform={resolvedPlaneTransform} />}
    </group>
  )
}

// Re-export components for external use if needed
export { VertexDot, VertexHighlight }
export { EntityLines }
export { SketchVertexDots }
export { ConstraintOverlays }
export { TopologySurfaces }
export { DragPlane, DragSnapIndicator }
export { DrawPreview, DrawPlane }
