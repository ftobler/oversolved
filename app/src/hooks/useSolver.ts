import { useState, useCallback, useRef, useEffect } from 'react'
import type { PartDoc, SketchData, EntityStatus, BuildResponse, PartResult, RebuildValidation, FeatureHandleData } from '@/types/cad'
import { useSolverStore } from '@/stores/solverStore'
import { editorState, clampRollback } from '@/stores/editorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import { unflattenGeometry } from '@/utils/geometry/geometryMapping'
import { applyEditFrame, applyGeometryToFeature, shouldBakeSketchGeometry } from '@/utils/yamlMutations/solveResult'
import {
  planEmptyProjectionRemoval, pulledByRemoval,
  type EmptyProjectionPolicy, type EmptyProjectionRemoval, type RemovedProjection,
} from '@/utils/yamlMutations/emptyProjections'
import { applyPortedMutation } from '@/session/partMutationBridge'
import type { RememberedSketchFrame } from '@/utils/geometry/sketchFrame'
import { SKETCH_NEEDS_PLANE_STATUS } from '@/utils/core/sketchStatus'

import { BUILTIN_FEATURE_IDS } from '@/hooks/useDocumentState'
import { failLoud } from '@/stores/stateInvariants'
import { isDocFullyPorted, unportedKinds } from '@/kernel/builder'
import { reconcilePartStyle } from '@/utils/core/partStyle'
import { carryPartObjects, meshSetChanged } from '@/hooks/carryPartObjects'
import { solveViaWorker, cancelSolver } from '@/kernel/worker/solverClient'
import { fileIdsMissingFromWorker } from '@/kernel/worker/workerFiles'
import { SUPERSEDED_ERROR } from '@/kernel/worker/solverProtocol'
import { getFileRegistry } from '@/persistence/fileRegistry'
import { resolveFilesSessionFirst } from '@/persistence/fileRegistry/resolve'
import { refsInSpec } from '@/workspace/docRefs'
import { workspaceDeriveClosure } from '@/workspace/deriveSources'
import type { DerivedSourceRequest } from '@/kernel/derivedSourceTypes'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useDevSettingsStore } from '@/stores/devSettingsStore'
import { isDevBuild } from '@/kernel/isDevBuild'

const SKETCH_KINDS = new Set(['sketch', 'plane'])

/**
 * Drop frame-memory entries whose feature is no longer in the document. The
 * frame belongs to the sketch/plane row, not to one solve, so it survives a roll
 * to 0 or a solve that did not report it; only removing the feature removes it.
 * Returns the same map when nothing was dropped, so the store sees no change.
 */
function framesStillInDoc(
  frames: Record<string, RememberedSketchFrame>,
  doc: PartDoc,
): Record<string, RememberedSketchFrame> {
  const liveIds = new Set((doc.features ?? []).map(f => f.id))
  let next: Record<string, RememberedSketchFrame> | null = null
  for (const id of Object.keys(frames)) {
    if (liveIds.has(id)) continue
    next ??= { ...frames }
    delete next[id]
  }
  return next ?? frames
}
// Solve failures that are not document errors and must not reach the error
// toast: the user cancelled, a Worker trap (the crash itself or its cooldown
// backoff), or a newer solve flushed this one out of the Worker queue before it
// ran. The trap is crash noise, not a document failure: the console error
// already surfaced it, and every reSolve inside the cooldown rejects with the
// backoff string purely by design. A watchdog timeout is NOT here: it names the
// feature the solve stuck in, which is the document's problem to show.
const BENIGN_SOLVE_FAILURES = new Set([
  'solve cancelled',
  'solver worker crashed',
  'solver worker crashed (backoff)',
  SUPERSEDED_ERROR,
])
// Frozen so the one shared instance is structurally immutable: WorldState hands
// it out verbatim in the 'full' world, so an accidental write would otherwise
// poison every world state of every hook instance.
const EMPTY_PICK_PARTS: Readonly<Record<string, PartResult>> = Object.freeze({})

/**
 * Dev-only: emit one `solve.apply` performance measure, from the reply's arrival
 * to the next animation frame after `setWorld`. The worker's build phases stop
 * at its reply, so this is the only read of what the main thread then pays to
 * install it. Off unless the debug drawer's toggle says otherwise, and a probe
 * must never turn an applied solve into an error: a host without rAF or
 * PerformanceMeasureOptions is skipped, and a measure that throws is swallowed.
 */
function markSolveApplyMeasure(start: number): void {
  if (!useDevSettingsStore.getState().measureSolveApply) return
  if (typeof requestAnimationFrame !== 'function') return
  requestAnimationFrame(() => {
    try {
      performance.measure('solve.apply', { start, end: performance.now() })
    } catch {
      // Nothing a probe fails to record can be worth failing the solve over.
    }
  })
}

/**
 * Discriminated union over the dual-world invariant:
 * - `'full'`: normal mode, no pick bodies (compile-time absent from type)
 * - `'editing'`: feature edit mode, both worlds active
 * - `'settling'`: the edit closed and its exit solve has not applied yet. The
 *   editing pair is held verbatim so the viewport keeps the frame it was
 *   drawing; publishing the truncated `parts` as a full model is the flash of a
 *   bare stack before the later features return. Only an applied solve (or a
 *   failure releasing the hold) leaves this arm.
 *
 * The union guarantees that pickBodies can never be set or read outside the
 * two-world variants. Any code that accesses `world.pickBodies` without first
 * narrowing `world.status` to `'editing'` or `'settling'` is a type error.
 *
 * `generation` is the solve the bodies belong to: the token a kernel
 * measurement names, so a readout can never describe geometry the pick was not
 * made on. Null when the solve carried none (an old or OCC-less reply).
 */
type WorldState =
  | { status: 'full'; parts: Record<string, PartResult>; generation: string | null }
  | {
    status: 'editing'
    parts: Record<string, PartResult>
    pickParts: Readonly<Record<string, PartResult>>
    generation: string | null
  }
  | {
    status: 'settling'
    parts: Record<string, PartResult>
    pickParts: Readonly<Record<string, PartResult>>
    generation: string | null
  }

// The pure reconcile lives in utils/core/partStyle so the node CLI can apply the
// same write-back without importing this hook module; re-exported here to keep
// the hook's existing importers working.
export { pickPartColor, reconcilePartStyle } from '@/utils/core/partStyle'

export interface SolveWriteBackPort {
  // The one non-recording doc write. Present in the editor and the headless
  // CLI; absent in the solver suites that drive `setDoc` directly.
  applyDerived?: (doc: PartDoc, baseVersion: number, removal: EmptyProjectionRemoval['mutation'] | null) => boolean
  // The live engine version captured when a solve is requested.
  docVersion?: () => number
  // What the session lets a write-back do with the projections that never had
  // geometry. A host without it leaves them alone.
  emptyProjectionPolicy?: () => EmptyProjectionPolicy
  // Called once after such a removal landed, when the solve that found it is
  // finished: the host tells the user and solves the shorter document.
  onProjectionsRemoved?: (removed: readonly RemovedProjection[]) => void
}

export function useSolver(
  uuid: string | undefined,
  { onFirstSolve, onSolveApplied }: { onFirstSolve?: () => void; onSolveApplied?: (featureIds: string[]) => void } = {},
  docRef: React.MutableRefObject<PartDoc | null>,
  setDoc: React.Dispatch<React.SetStateAction<PartDoc | null>>,
  writeBack?: SolveWriteBackPort,
) {
  const [solveResults, setSolveResults] = useState<Record<string, SketchData>>({})
  // The last frame each sketch (and plane) resolved to, beside the result map
  // rather than inside it. A prune removes a result's geometry; it must not take
  // the frame along, or a face sketch springs back to Front for the solve's
  // duration. Frame memory is reset only when its feature leaves the document.
  const [sketchFrames, setSketchFrames] = useState<Record<string, RememberedSketchFrame>>({})
  // The build reply's per-tracked-body sheet state. Runtime only, surfaced for
  // the sheet card; never part of a body result or the mesh-reuse stamp.
  const [sheets, setSheets] = useState<Record<string, SheetResult>>({})
  // Single state atom for the dual-world invariant: the part geometry in normal
  // mode, the pair (parts + pickParts) during feature editing, and that same
  // pair held as 'settling' from the edit's close until its exit solve applies.
  // The WorldState union enforces at compile time that pickParts only exist
  // inside the two two-world variants; reading them on 'full' is a type error.
  const [world, setWorld] = useState<WorldState>({ status: 'full', parts: {}, generation: null })
  // How many solves have been applied to the world, empty ones included. It
  // rides the publication so the viewport can tell "this document has no part"
  // from "the part has not arrived": the unforced zoom-to-fit holds until this
  // is non-zero. The hook publishes the initial empty state on mount too, which
  // is why this is the solver's count rather than a publication count.
  const [solveApplied, setSolveApplied] = useState(0)
  // The world the viewport is showing, readable from callbacks that must not
  // enter the dependency list (the solve apply). Assigned every render, and
  // synchronously when a solve installs one, so back-to-back replies chain their
  // body identity without waiting for a paint.
  const worldRef = useRef(world)
  worldRef.current = world
  const parts: Record<string, PartResult> = world.parts
  const pickParts: Readonly<Record<string, PartResult>> = world.status === 'full' ? EMPTY_PICK_PARTS : world.pickParts
  // True once a solve carrying pick bodies has landed for an OPEN edit. Entering
  // an edit flips the store's editing flags immediately, but the two worlds only
  // exist after that solve returns -- a ghost preview drawn before it has no
  // "before" state to subtract, so it paints the entire model as new (pink)
  // geometry. Settling is not an open edit (the panel is gone), so this stays
  // false there and the published `worldStatus` carries the exit hold instead.
  const pickStateReady = world.status === 'editing'
  const [solving, setSolving] = useState(false)
  const [featureTimings, setFeatureTimings] = useState<Record<string, number>>({})
  const [solveTime, setSolveTime] = useState<number | null>(null)
  const [solveError, setSolveError] = useState<string | null>(null)
  const [validation, setValidation] = useState<RebuildValidation | null>(null)
  const firstSolveDone = useRef(false)
  const requestIdRef = useRef(0)
  // The request id the world was at when it entered 'settling'. A solve
  // requested after that edge owns the transition; a hold that never got one
  // (a dead undo move, a refused add after the editor closed) can only be
  // released by the adapter.
  const settleRequestIdRef = useRef(0)
  const cancelledRef = useRef(false)
  // What the write-back being applied removed, for the end of its reSolve.
  const removedRef = useRef<readonly RemovedProjection[]>([])

  const applySolveResult = useCallback((d: PartDoc, data: BuildResponse, solveTimeMs?: number, baseVersion = 0, requestEditingId: string | null = null, fullSolve = false): PartDoc => {
    const result = data.result as Record<string, {
      geometry?: Record<string, number[]>
      entity_moved?: string[]
      resolved_kinds?: Record<string, string>
      status?: string
      features?: Record<string, { status?: string }>
      topology?: import('@/types/cad').Topology
      originLocal?: [number, number]
      plane_transform?: import('@/types/cad').PlaneTransform
      constraints?: Record<string, { residual: number; render: import('@/types/cad').ConstraintRender; superfluous?: boolean; held?: boolean; culprit?: boolean; at_extreme?: boolean; driven?: boolean }>
      plane?: { origin: number[]; x_axis: number[]; y_axis: number[]; normal: number[] }
      body_id?: string
      body_ids?: string[]
      value?: number
      thickness?: number
      bend_radius?: number
      exception?: string
      solver_warning?: string
      solver_note?: string
      sheet_note?: string
      mesh_warning?: string
      unresolved_edges?: string[]
      failed_edges?: string[]
      unresolved_faces?: string[]
      failed_faces?: string[]
      handle?: FeatureHandleData
      handles?: FeatureHandleData[]
      resolved_axis_origin?: number[]
      resolved_axis_direction?: number[]
      helix?: Record<string, number>
      curve?: import('@/types/cad').EdgeDataSpline
      thread?: import('@/types/cad').ThreadDisplayData
      surface_mark?: import('@/types/cad').SurfaceMarkReportData
      edge_starts?: [number, number, number][]
      solve_ms?: number
      projection_errors?: string[]
      projection_unpositioned?: string[]
      projection_empty?: string[]
      projection_dormant?: string[]
      projection_members?: Record<string, import('@/types/cad').ProjectionMemberReportData>
      dropped_constraints?: import('@/types/cad').DroppedSketchConstraint[]
      duplicate_entities?: SketchData['duplicate_entities']
      dof?: number
      free_entities?: string[]
      degenerate_entities?: { id: string; reason: string }[]
    }>

    const emptyPolicy = fullSolve ? writeBack?.emptyProjectionPolicy?.() ?? 'leave' : 'leave'
    // Decided first: a sketch that loses rows does not store this solve.
    const planned = planEmptyProjectionRemoval(d, result, emptyPolicy)
    const cloned: PartDoc = structuredClone(d)
    const results: Record<string, SketchData> = {}
    for (const [id, feature] of Object.entries(result)) {
      const featureDef = (cloned.features ?? []).find(f => f.id === id)
      // Only a sketch solve publishes entities/constraints/initial; for every
      // other kind the authored sketch view of the result stays empty.
      const sketchDef = featureDef?.kind === 'sketch' ? featureDef : undefined
      // Suppression is the kernel's hard skip: it emits a bare result and no
      // geometry at all. The branches below must not fill that gap from the
      // document (the generic branch would hand the viewport the stored
      // `initial` seed), or a suppressed sketch stays drawn and pickable.
      if (feature.status === 'suppressed') {
        results[id] = { solved: {}, status: 'suppressed' }
        continue
      }
      // An unplaced sketch was skipped before the solver: no geometry, no
      // frame, and its authored seed must not be published as solved geometry.
      if (feature.status === SKETCH_NEEDS_PLANE_STATUS) {
        results[id] = {
          solved: {},
          status: SKETCH_NEEDS_PLANE_STATUS,
          ...(feature.solver_warning !== undefined && { solver_warning: feature.solver_warning }),
        }
        continue
      }
      if (feature.geometry) {
        // A failed solve still renders below, but it must not move the
        // document: `initial` holds the last satisfied solve. The projection
        // facts still install, because a resolving face's cast is derived from
        // the source, not from the compromise (see applyGeometryToFeature).
        // The solver's per-entity moved report: an entity it did not move keeps
        // the authored array by reference. A payload without one (an older
        // cached result) has no report, so every entity has to pass the exact
        // no-op test on its own.
        const moved = Array.isArray(feature.entity_moved) ? new Set(feature.entity_moved) : undefined
        applyGeometryToFeature(cloned, id, feature.geometry, moved, {
          resolvedKinds: feature.resolved_kinds,
          projectionMembers: feature.projection_members,
          dormant: feature.projection_dormant ?? [],
        }, shouldBakeSketchGeometry(feature) && !pulledByRemoval(planned, id))
        // A projection can resolve to a different kind than was declared at pick
        // time (a tilted circle -> ellipse, a partial ellipse -> spline). The
        // write-back adopts that kind on the document row; this render list
        // additionally carries the derived face-projection members, which are
        // not rows at all and must come from the solve report.
        const derived = Object.values(feature.projection_members ?? {})
          .flatMap(report => report.entities.map(e => ({ id: e.id, kind: e.kind })))
        const baseEntities = [...(sketchDef?.entities ?? []), ...derived]
        const resolvedEntities = feature.resolved_kinds
          ? baseEntities.map(e => ({ ...e, kind: feature.resolved_kinds?.[e.id] ?? e.kind }))
          : baseEntities
        const solved = unflattenGeometry(feature.geometry, resolvedEntities)
        const docPosById = new Map(
          (sketchDef?.constraints ?? [])
            .filter(c => c.pos)
            .map(c => [c.id, c.pos!])
        )
        // Superfluous (redundant) constraints stay visible and flagged instead
        // of being written out of the doc; the flag is what the cleanup command
        // reads. A held row's verdict rides beside it so the overlay can name a
        // configuration hold rather than a non-driver. A culprit flag rides
        // alongside for an unsatisfied solve, so the overlays can paint the
        // constraints that carry the miss.
        const constraints: import('@/types/cad').Constraints | undefined = feature.constraints
          ? Object.fromEntries(
              Object.entries(feature.constraints).map(([cid, c]) => {
                const pos = docPosById.get(cid)
                const render = pos ? { ...c.render, pos } : c.render
                return [cid, {
                  render,
                  residual: c.residual,
                  ...(c.superfluous ? { superfluous: true } : {}),
                  ...(c.held ? { held: true } : {}),
                  ...(c.culprit ? { culprit: true } : {}),
                  ...(c.at_extreme ? { at_extreme: true } : {}),
                  ...(c.driven ? { driven: true } : {}),
                }]
              })
            )
          : undefined
        const entityStatus = feature.features
          ? (Object.fromEntries(
              Object.entries(feature.features).map(([eid, e]) => [eid, (e as { status?: string }).status || 'underconstrained'])
            ) as EntityStatus)
          : undefined
        results[id] = {
          solved,
          topology: feature.topology,
          status: feature.status,
          ...(constraints && { constraints }),
          ...(entityStatus && { features: entityStatus }),
          ...(feature.originLocal && { originLocal: feature.originLocal }),
          ...(feature.plane_transform && { plane_transform: feature.plane_transform }),
          ...(feature.projection_errors?.length && { projection_errors: feature.projection_errors }),
          ...(feature.projection_unpositioned?.length && { projection_unpositioned: feature.projection_unpositioned }),
          ...(feature.projection_empty?.length && { projection_empty: feature.projection_empty }),
          ...(feature.projection_dormant?.length && { projection_dormant: feature.projection_dormant }),
          ...(feature.projection_members && { projection_members: feature.projection_members }),
          // The constraints the solve had to ignore: the editor tiles and the
          // cleanup command read them. Solve-time facts like projection_errors,
          // so they are never written into the doc.
          ...(feature.dropped_constraints?.length && { dropped_constraints: feature.dropped_constraints }),
          ...(feature.duplicate_entities && { duplicate_entities: feature.duplicate_entities }),
          // The sketch's constraint law: the tree and the open editor read this
          // row through featureFailure, so dropping the warning here left the
          // app unmarked while the MCP reply showed yellow.
          ...(feature.solver_warning !== undefined && { solver_warning: feature.solver_warning }),
          ...(feature.dof !== undefined && { dof: feature.dof }),
          // The free ids beside the readable warning: a debug surface reads them
          // here, the drive reply from the raw solve result.
          ...(feature.free_entities?.length && { free_entities: feature.free_entities }),
          // The structured degenerate list: the status card counts it for its
          // brief line, so dropping it here leaves the card showing the full
          // degenerate prose while only the machine surfaces stay short.
          ...(feature.degenerate_entities?.length && { degenerate_entities: feature.degenerate_entities }),
        }
      } else if (feature.plane) {
        const planeRaw = feature.plane as { x_axis: number[]; y_axis: number[]; normal: number[]; origin: number[] }
        const plane = {
          origin: planeRaw.origin as [number, number, number],
          x_axis: planeRaw.x_axis as [number, number, number],
          y_axis: planeRaw.y_axis as [number, number, number],
          normal: planeRaw.normal as [number, number, number],
        }
        results[id] = {
          solved: {},
          status: feature.status,
          plane,
          plane_transform: {
            rotation: [
              ...plane.x_axis,
              ...plane.y_axis,
              ...plane.normal,
            ],
            origin: plane.origin,
          },
        }
      } else {
        results[id] = {
          solved: unflattenGeometry(sketchDef?.initial, sketchDef?.entities),
          status: feature.status ?? 'exception',
          ...(feature.body_id !== undefined && { body_id: feature.body_id }),
          // `body_ids` and `value` are read by the feature tree and were being
          // dropped here, so both consumers silently saw undefined: the
          // split-sibling mesh-error check fell back to `body_id` alone, and a
          // variable's inline `name = 100` never rendered.
          ...(feature.body_ids !== undefined && { body_ids: feature.body_ids }),
          ...(feature.value !== undefined && { value: feature.value }),
          // The completed sheet deductions the editor form shows: the solved
          // thickness and the radius a sheet feature used. Dropped here, both
          // read as "deduced" with no number in the panel.
          ...(feature.thickness !== undefined && { thickness: feature.thickness }),
          ...(feature.bend_radius !== undefined && { bend_radius: feature.bend_radius }),
          ...(feature.exception !== undefined && { exception: feature.exception }),
          // The feature status and the pick chips read these; this seam is
          // where they were lost (see useSolver.resultFields.test.ts).
          ...(feature.solver_warning !== undefined && { solver_warning: feature.solver_warning }),
          // An informational note (the tangent chain a blend ran along) is
          // copied so the value is not dropped at this seam; the tree ignores
          // it, because it is not a failure and `StatusLevel` has no
          // informational level yet.
          ...(feature.solver_note !== undefined && { solver_note: feature.solver_note }),
          // A sheet recognition note marks the tree yellow: the build is valid,
          // but the sheet took a named workaround the author must see.
          ...(feature.sheet_note !== undefined && { sheet_note: feature.sheet_note }),
          ...(feature.mesh_warning !== undefined && { mesh_warning: feature.mesh_warning }),
          ...(feature.unresolved_edges !== undefined && { unresolved_edges: feature.unresolved_edges }),
          ...(feature.failed_edges !== undefined && { failed_edges: feature.failed_edges }),
          ...(feature.unresolved_faces !== undefined && { unresolved_faces: feature.unresolved_faces }),
          ...(feature.failed_faces !== undefined && { failed_faces: feature.failed_faces }),
          ...(feature.handle !== undefined && { handle: feature.handle }),
          ...(feature.handles !== undefined && { handles: feature.handles }),
          // The resolved axis the viewport guide draws while the editor is open.
          ...(feature.resolved_axis_origin !== undefined && { resolved_axis_origin: feature.resolved_axis_origin }),
          ...(feature.resolved_axis_direction !== undefined && { resolved_axis_direction: feature.resolved_axis_direction }),
          // A helix's solved curve (the viewport draws it) and derived values.
          ...(feature.curve !== undefined && { curve: feature.curve }),
          ...(feature.helix !== undefined && { helix: feature.helix }),
          // The cosmetic threads this feature tapped, copied or moved (the bores
          // the viewport shades).
          ...(feature.thread !== undefined && { thread: feature.thread }),
          ...(feature.surface_mark !== undefined && { surface_mark: feature.surface_mark }),
          // An edge flange's picked-edge start markers for the open editor.
          ...(feature.edge_starts !== undefined && { edge_starts: feature.edge_starts }),
          ...(feature.plane_transform && { plane_transform: feature.plane_transform }),
        }
      }
    }
    // The stored edit-time frame. An open edit of a sketch (at request time)
    // records every resolving solve; outside an edit the field is only seeded
    // when absent, so a later upstream move never rewrites what the user last
    // saw while editing.
    for (const [id, feature] of Object.entries(result)) {
      applyEditFrame(cloned, id, feature.plane_transform, requestEditingId)
    }
    // Frame memory outlives this solve: a result that carries no transform (an
    // exception, a suppressed sketch) leaves the previous frame in place, and an
    // entry is dropped only when its feature is no longer in the document. The
    // prune in DocSession never sees this map, so deleting a line in a face
    // sketch cannot take its frame down for the solve's duration.
    setSketchFrames(prev => {
      const next: Record<string, RememberedSketchFrame> = { ...framesStillInDoc(prev, cloned) }
      for (const [id, feature] of Object.entries(result)) {
        if (!feature.plane_transform) continue
        // The plane this frame belongs to, read from the solved document's own
        // row: a later re-pick to another plane must not draw the sketch on the
        // old one. A row without a plane never carries a frame.
        const row = (cloned.features ?? []).find(candidate => candidate.id === id)
        const plane = row?.kind === 'sketch' && typeof row.plane === 'string' ? row.plane : undefined
        next[id] = {
          plane_transform: feature.plane_transform,
          ...(feature.originLocal && { originLocal: feature.originLocal }),
          ...(plane !== undefined && { plane }),
        }
      }
      return next
    })
    if (data.bodies) {
      reconcilePartStyle(cloned, data.bodies)
    }
    setSolveResults(results)
    setSheets(data.sheets ?? {})
    // A re-tessellation can shift a primitive's pickKey index onto a different
    // primitive, so a solve whose bodies changed clears the per-primitive
    // claims and the hover identity. A clean rebuild (a visibility or view
    // toggle) reuses every mesh_rev; its generation still moves, so the mesh
    // tokens are the signal, and the selection keeps its claims when they are
    // unchanged. click-select and hover-highlight are one mechanism.
    // hoveredFaceNormal/hoveredFaceCenter are left alone -- they are recomputed
    // on the next hover resolve, and clearing them here would flicker the
    // "Normal to" readout on every solve.
    const previous = worldRef.current
    const nextEditing = editorState.getState().pickBoundary !== null && data.pick_bodies !== undefined
    const partsChanged = meshSetChanged(data.bodies ?? {}, previous.parts)
      || (nextEditing
        ? previous.status === 'full'
          || meshSetChanged(data.pick_bodies ?? {}, previous.pickParts)
        : previous.status !== 'full')
    if (partsChanged) {
      const editorStore = editorState.getState()
      editorStore.clearSelectedPicks()
      editorStore.setHover(null, null)
    }
    // A fresh result for a feature supersedes any retained pre-delete snapshot
    // of it (usePartDoc's undo stash). Only an APPLIED solve reaches this point
    // (the request-id staleness guard runs before applyBuildResponse calls us),
    // so a stale or failing solve never clears the stash.
    onSolveApplied?.(Object.keys(results))
    const timings: Record<string, number> = {}
    for (const [id, feature] of Object.entries(result)) {
      if (typeof feature.solve_ms === 'number') {
        timings[id] = feature.solve_ms
      }
    }
    setFeatureTimings(timings)
    const removal = emptyPolicy === 'remove' ? planned : null
    if (removal !== null) applyPortedMutation(cloned, removal.mutation)
    // A solve only re-derives geometry from the authored spec, so when nothing
    // in the doc actually changed the write-back must not mint a fresh doc
    // object: every user edit installs a new doc and the save identity guard
    // (useDocumentState / useAssemblyDoc) clears the dirty flag only while
    // docRef identity is untouched. A re-solve that bakes identical geometry
    // keeps the prior object, so a save overlapping it still clears dirty
    // instead of being defeated by an unrelated re-solve.
    //
    // The compare is exact, so the write-back must not manufacture a change out
    // of an unchanged re-solve. applyGeometryToFeature keeps the authored
    // `initial` arrays by reference for every entity the solver did not move,
    // and rounds a fresh array only when the write would change the stored
    // bytes. So identity swaps here exactly when there was a real change.
    if (!(docRef.current !== null && JSON.stringify(cloned) === JSON.stringify(docRef.current))) {
      // The editor and the headless CLI route the write through the Rust
      // session, which bumps its version and records no entry. The solver
      // suites pass no port and keep the direct setDoc shape they pin.
      if (writeBack?.applyDerived) {
        const landed = writeBack.applyDerived(cloned, baseVersion, removal?.mutation ?? null)
        if (landed && removal !== null) removedRef.current = removal.removed
      } else {
        setDoc(cloned)
        docRef.current = cloned
      }
    }
    setSolveError(null)
    if (solveTimeMs !== undefined) {
      setSolveTime(solveTimeMs)
    }
    return cloned
  }, [docRef, setDoc, onSolveApplied, writeBack])

  const applyBuildResponse = useCallback((d: PartDoc, data: BuildResponse, solveTimeMs?: number, expectedRequestId?: number, baseVersion = 0, requestEditingId: string | null = null, fullSolve = false): PartDoc | null => {
    // Stale-guard: if a newer reSolve has been issued, discard this response.
    if (expectedRequestId !== undefined && expectedRequestId !== requestIdRef.current) return null
    const cloned = applySolveResult(d, data, solveTimeMs, baseVersion, requestEditingId, fullSolve)
    // Single set, the world transitions atomically.
    // Every solve requested with an in-range pick_boundary carries pick_bodies,
    // {} when the checkpoint is unavailable or the boundary is 0 (the empty doc
    // before the first feature), so the world enters 'editing'. Out-of-range
    // boundaries (only possible via direct build() calls) still omit the key.
    // Otherwise it goes to 'full' and pickBodies is structurally absent from
    // the type.
    const wasEditing = editorState.getState().pickBoundary !== null
    const generation = data.generation ?? null
    // A body whose mesh token matches one in the world the viewport already
    // shows is the same mesh object worker-side (kernel/builderMeshReuse.ts), so
    // keep the previous body: every Part3D memo and the face/edge/vertex
    // registration keyed on `mesh`/`edges` then hits instead of rebuilding the
    // body's GPU buffers. The pick world is a source too: the Worker may serve
    // the final and pick bodies from one mesh object.
    const previousWorlds = worldRef.current.status === 'full'
      ? [worldRef.current.parts]
      : [worldRef.current.parts, worldRef.current.pickParts]
    const nextParts = carryPartObjects(data.bodies ?? {}, previousWorlds)
    const next: WorldState = wasEditing && data.pick_bodies !== undefined
      ? {
        status: 'editing',
        parts: nextParts,
        pickParts: carryPartObjects(data.pick_bodies, previousWorlds),
        generation,
      }
      : { status: 'full', parts: nextParts, generation }
    worldRef.current = next
    setWorld(next)
    // The world and its marker commit together, so a publication can never
    // report an applied solve whose part record is still the previous one.
    setSolveApplied(n => n + 1)
    return cloned
  }, [applySolveResult])

  /**
   * Failure releases the exit hold: a solve that never applies a result must not
   * leave the viewport frozen on the held preview. The held parts become the
   * full model, the same object references, so nothing re-tessellates and the
   * user can keep working while the error toast explains what happened.
   */
  const releaseWorldHold = useCallback(() => {
    const current = worldRef.current
    if (current.status !== 'settling') return
    const next: WorldState = { status: 'full', parts: current.parts, generation: current.generation }
    worldRef.current = next
    setWorld(next)
  }, [])

  /**
   * Release a hold no solve will ever resolve. The adapter calls this on the
   * teardown paths that clear the pick boundary without requesting a solve (a
   * dead history move, a refused mutation after the add path closed the editor).
   * Narrow on purpose: a solve requested since the boundary cleared owns the
   * transition, so a real exit solve still holds until it applies.
   */
  const releaseStaleWorldHold = useCallback(() => {
    const current = worldRef.current
    if (current.status !== 'settling') return
    if (requestIdRef.current !== settleRequestIdRef.current) return
    const next: WorldState = { status: 'full', parts: current.parts, generation: current.generation }
    worldRef.current = next
    setWorld(next)
  }, [])

  const reSolve = useCallback(async (
    d: PartDoc,
    opts?: { validate?: boolean; bypassCache?: boolean; dragAnchor?: { featureId: string; entityId: string }; _suppressFirstSolve?: boolean; _restoreSolveResults?: Record<string, SketchData> },
  ) => {
    setSolving(true)
    setSolveTime(null)
    const startTime = performance.now()

    const currentRequestId = ++requestIdRef.current
    // The session version the solve was requested against; the write-back is
    // refused if an edit landed first, the same staleness the request id sees.
    const baseVersion = writeBack?.docVersion?.() ?? 0
    const isStale = () => currentRequestId !== requestIdRef.current
    const isCurrent = () => currentRequestId === requestIdRef.current && !cancelledRef.current
    // The first solve to land claims the first-solve slot whether or not the
    // caller suppressed the fit: a suppressed solve has still SERVED the first
    // solve, so the only thing suppressed is the camera fit and the thumbnail.
    // Latching on the firing path alone left the flag clear while a mutation's
    // re-solve superseded a slow load solve, and the next solve that passed no
    // options -- an undo's -- then jumped the camera for a keystroke that only
    // moved history.
    const markFirstSolve = (solveOpts?: { _suppressFirstSolve?: boolean }) => {
      if (firstSolveDone.current) return
      firstSolveDone.current = true
      if (!solveOpts?._suppressFirstSolve && onFirstSolve) {
        setTimeout(onFirstSolve, 0)
      }
    }
    // handleMutation prunes solveResults optimistically for content-removing
    // edits; on a failing solve that prune would leave the affected features as
    // ghosts. Restore the pruned entries so the last known geometry stays
    // visible. A stale failure skips this because a newer solve owns the record.
    const restorePrunedResults = () => {
      const restored = opts?._restoreSolveResults
      if (restored && isCurrent()) {
        setSolveResults(prev => ({ ...prev, ...restored }))
      }
    }
    try {
      const allFeatures = d.features ?? []

      // Read the editor FSM live: a solve may run across a tool switch or an
      // edit entry, and the payload must describe the state at request time.
      const store = editorState.getState()
      const storeRollback = store.rollbackPosition
      const pickBoundary = store.pickBoundary
      const editingFeatureId = store.editingFeatureId
      // The store is the live bar, but a load/restore solve can run before the
      // page mirrors the doc into it. Until then the doc's parked `rollback` is
      // authoritative; a null store still means "bar at the end" when the doc
      // carries no key. A non-null store always wins (a swap re-derives it from
      // the swapped doc, which may legitimately disagree with the stale doc).
      const docRollback = typeof d.rollback === 'number' ? clampRollback(d) : null
      const unmirroredRollback = storeRollback === null ? docRollback : null
      const effectiveRollback = storeRollback ?? unmirroredRollback ?? allFeatures.length

      let solveFeatures = allFeatures.slice(0, effectiveRollback).filter(f => !BUILTIN_FEATURE_IDS.has(f.id))
      const dragAnchor = opts?.dragAnchor
      if (dragAnchor) {
        // Transient hint: tells the solver which entity was just dragged so it can
        // anchor it firmly at the dropped position. Attached only to the payload
        // clone, never persisted to the doc or cache key.
        solveFeatures = solveFeatures.map(f =>
          f.id === dragAnchor.featureId ? { ...f, drag_anchor: dragAnchor.entityId } : f,
        )
      }
      const adjustedRollback = solveFeatures.length
      const isPreview = storeRollback !== null || unmirroredRollback !== null || pickBoundary !== null

      // A preview, a rolled-back stack or a drag's solve does not describe the
      // whole document at rest, so none of them may remove a row from it.
      const fullSolve = pickBoundary === null && dragAnchor === undefined
        && (writeBack?.emptyProjectionPolicy?.() ?? 'leave') !== 'leave'

      assertEditingInvariant(editingFeatureId, allFeatures, effectiveRollback, pickBoundary)

      const solvePayload: Record<string, unknown> = {
        ...d,
        ...(uuid ? { id: uuid } : {}),
        features: solveFeatures,
        rollback_position: adjustedRollback,
        request_version: currentRequestId,
        is_preview: isPreview,
      }

      if (pickBoundary !== null) {
        solvePayload.pick_boundary = pickBoundary
      }

      if (opts?.validate) {
        solvePayload._validate = true
      }

      // Empty solve window: rollback at 0, or a document with nothing solvable.
      // Clear the result/body state so the viewport empties, but keep frame
      // memory for every feature that is still in the document: rolling the bar
      // back to 0 and forward again must not spring the sketch to Front before
      // the re-solve lands.
      if (solveFeatures.length === 0) {
        if (isStale()) return
        setSolveResults({})
        setSketchFrames(prev => framesStillInDoc(prev, d))
        setSheets({})
        const empty: WorldState = { status: 'full', parts: {}, generation: null }
        worldRef.current = empty
        setWorld(empty)
        // An empty document's solve is still an applied solve: it carries no
        // part, and the viewport's fit must be allowed to frame its planes.
        setSolveApplied(n => n + 1)
        setSolveError(null)
        markFirstSolve(opts)
        if (!cancelledRef.current) setSolving(false)
        return
      }

      // The browser TS/WASM kernel is the only solver. A doc with an unported
      // feature kind cannot be solved locally; surface that instead of failing
      // silently (the Python WebSocket fallback was removed with the daemon).
      if (!isDocFullyPorted(solveFeatures)) {
        const missing = [...unportedKinds(solveFeatures)].join(', ')
        const msg = `Cannot solve: unported feature kinds: ${missing}`
        setSolveError(msg)
        restorePrunedResults()
        releaseWorldHold()
        if (!cancelledRef.current) setSolving(false)
        return
      }

      // The solver Worker owns the cross-solve checkpoint cache (persistent
      // HandleTable + last BuildState, keyed by doc id) so incremental rebuild
      // reuses the clean prefix; the work runs off the main thread so a long
      // solve never freezes the UI.
      // Import bytes are resolved here, on the main thread, and ride the request
      // as a side channel; the Kernel stays blind to storage. The open workspace
      // session is authoritative (a STEP adopted from a folder/zip/.oversolved
      // lives there), with C1's flat registry as the staging fallback. Ids the
      // live worker already holds are skipped, so a drag burst reads each file
      // once per generation rather than per tick.
      const session = useWorkspaceSessionStore.getState().session
      let derivedSources: DerivedSourceRequest[] | undefined
      let derivedFileIds: string[] = []
      if (session) {
        try {
          const entries = await session.listEntries()
          const hostName = entries.find(entry => entry.id === uuid)?.name ?? ''
          const closure = await workspaceDeriveClosure(
            solvePayload, uuid ?? null, hostName, entries, id => session.readEntry(id),
          )
          if (closure.sources.length > 0) derivedSources = closure.sources
          derivedFileIds = closure.fileIds
        } catch {
          // A list/read failure leaves the closure empty: a derive then shows
          // the missing-source red instead of hiding the document failure.
        }
      }
      const hostFileIds = refsInSpec(solvePayload).files
      const fileIds = fileIdsMissingFromWorker([...new Set([...hostFileIds, ...derivedFileIds])])
      const files = fileIds.length ? await resolveFilesSessionFirst(session, getFileRegistry(), fileIds) : undefined
      if (isStale() || cancelledRef.current) return
      const local = await solveViaWorker(solvePayload, {
        pickBoundary: pickBoundary ?? null,
        rollbackPosition: adjustedRollback,
        validate: opts?.validate,
        bypassCache: opts?.bypassCache,
        // The reuse parity oracle, on for every mesh a solve serves from an
        // earlier build while the app is a dev build: a stale reuse fails that
        // solve loudly instead of painting a body nobody can explain. Off in a
        // production build, where it would double the render.
        verifyMeshReuse: isDevBuild(),
      }, files, derivedSources)
      // A stale solve must exit before any setState: a newer reSolve owns the
      // toast and the spinner, so a stale null must not paint "Local solver
      // unavailable" nor clear solving under the newer solve. An unmounted hook
      // must exit too: no newer reSolve ever bumps the request id, so only the
      // cancelled flag can see the component is gone. StrictMode's remount
      // resets cancelledRef before any live solve can start, so this cannot
      // drop a solve that is still owned.
      if (isStale() || cancelledRef.current) return
      if (!local) {
        const msg = 'Local solver unavailable (OCC.js failed to load)'
        setSolveError(msg)
        restorePrunedResults()
        releaseWorldHold()
        if (!cancelledRef.current) setSolving(false)
        return
      }
      const endTime = performance.now()
      const solveTimeMs = Math.round((endTime - startTime) * 100) / 100
      // The reply has arrived: from here to the frame that paints it is the main
      // thread's own share, invisible to every worker-side phase. Taken before
      // the validation write so the span starts at arrival, not after it.
      const applyStart = performance.now()
      if (local._validation) setValidation(local._validation)
      // applyBuildResponse sets bodies (the preview/result state) and, when a
      // pick_boundary was requested, pick_bodies (the "before" state). The TS
      // kernel tessellates the pick checkpoint's bodies, so pick_bodies carry
      // real mesh/edge geometry to pick against while editing.
      removedRef.current = []
      applyBuildResponse(d, local as BuildResponse, solveTimeMs, currentRequestId, baseVersion, editingFeatureId, fullSolve)
      markSolveApplyMeasure(applyStart)
      markFirstSolve(opts)
      if (!cancelledRef.current) setSolving(false)
      // Last, because the host requests the follow-up solve from here and that
      // solve owns the spinner from then on.
      const removed = removedRef.current
      removedRef.current = []
      if (removed.length > 0) writeBack?.onProjectionsRemoved?.(removed)
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e)
      // Every failure restores the pruned entries (guarded against a stale
      // failure); the error toast stays suppressed for the benign kinds.
      restorePrunedResults()
      // A stale non-benign failure (e.g. a crash surfaced after dropWorker
      // rejected a superseded solve) must not toast either: the newer solve's
      // outcome owns the toast, and its benign result will never clear it.
      if (isStale()) return
      // A failure with no applied result must not leave the exit hold frozen on
      // the preview; the held parts become the model and the toast reports why.
      releaseWorldHold()
      if (!BENIGN_SOLVE_FAILURES.has(reason)) {
        setSolveError(String(e))
      }
    } finally {
      if (isCurrent()) setSolving(false)
    }
  }, [onFirstSolve, uuid, applyBuildResponse, releaseWorldHold, writeBack])

  // The applied-solve count belongs to one document. The part editor is keyed by
  // entry, but the legacy route can swap the doc under a live hook, and the
  // viewport's fit hold must not inherit the previous document's marker. Frame
  // memory belongs to the document too: the same ids in a new document must not
  // inherit the old one's frames.
  useEffect(() => {
    setSolveApplied(0)
    setSketchFrames({})
  }, [uuid])

  useEffect(() => {
    cancelledRef.current = false
    return () => { cancelledRef.current = true }
  }, [])

  useEffect(() => {
    useSolverStore.getState().setOnCancelSolve(() => {
      cancelSolver()
    })
    return () => {
      useSolverStore.getState().setOnCancelSolve(null)
    }
  }, [])

  useEffect(() => {
    return () => {
      useSolverStore.getState().setIsSolving(false)
    }
  }, [])

  // Subscribe to pickBoundary cleared -> hold the editing pair for the exit
  // solve. The old world's parts are the edit-time preview (the stack up to the
  // edited feature); promoting them to a full model is the flash of a bare
  // extrude before the later features return. The next applied solve leaves
  // 'settling' with its own parts, and a failure releases the hold.
  useEffect(() => {
    return editorState.subscribe((state, prev) => {
      if (prev.pickBoundary === null || state.pickBoundary !== null) return
      const current = worldRef.current
      // Without a two-world frame there is nothing to hold; a full world stays
      // full and a second falling edge keeps the pair it already holds.
      if (current.status === 'full') return
      const next: WorldState = {
        status: 'settling',
        parts: current.parts,
        pickParts: current.pickParts,
        generation: current.generation,
      }
      settleRequestIdRef.current = requestIdRef.current
      worldRef.current = next
      setWorld(next)
    })
  }, [])

  // The solver is the single writer of the solve facts the viewport, the
  // feature tree and the pick fields read. Published here once per applied
  // result, where the old mirror copied them out of this hook through
  // setSnapshot.
  useEffect(() => {
    usePartEditorStore.getState().publishSolve({
      solveResults,
      sketchFrames,
      parts: world.parts,
      pickParts: world.status === 'full' ? {} : { ...world.pickParts },
      worldStatus: world.status,
      sheets,
      featureTimings,
      validation,
      solveApplied,
    })
  }, [solveResults, sketchFrames, world, sheets, featureTimings, validation, solveApplied])

  return {
    solveResults,
    sketchFrames,
    setSolveResults,
    bodies: parts,
    pickBodies: pickParts,
    pickStateReady,
    // The solve the rendered bodies belong to, and which set a pick is in: the
    // request a kernel measurement names. A pick made while a feature edit is
    // open, or while its exit is still settling, is into the pick-boundary
    // bodies drawn on the ghost layer, not the final ones.
    generation: world.generation,
    measureSet: world.status === 'full' ? 'final' as const : 'pick' as const,
    solving,
    solveTime,
    solveError,
    setSolveError,
    featureTimings,
    reSolve,
    releaseStaleWorldHold,
    validation,
    clearValidation: () => setValidation(null),
  }
}

// Exported for the bug-report pick suite, which pins that a report pick leaves
// an open feature edit's rollback/pickBoundary contract untouched even though
// the report writes neither field.
export function assertEditingInvariant(
  editingFeatureId: string | null,
  allFeatures: PartDoc['features'],
  rollback: number,
  pickBoundary: number | null,
): void {
  if (editingFeatureId === null) return
  const features = allFeatures ?? []
  const idx = features.findIndex(f => f.id === editingFeatureId)
  if (idx < 0) return  // edit FSM hasn't synced to doc yet (e.g. add+enter)
  const feature = features[idx]
  if (SKETCH_KINDS.has(feature.kind)) return  // sketches/planes don't use pick_boundary

  const expectedRollback = idx + 1
  const nonBuiltIns = features.filter(f => !BUILTIN_FEATURE_IDS.has(f.id))
  const expectedPickBoundary = nonBuiltIns.findIndex(f => f.id === editingFeatureId)

  if (rollback !== expectedRollback) {
    failLoud(
      `[invariant] editingFeatureId='${editingFeatureId}' (idx=${idx}, kind=${feature.kind}) `
      + `expected rollback=${expectedRollback}, got ${rollback}`,
    )
  }
  if (pickBoundary !== expectedPickBoundary) {
    failLoud(
      `[invariant] editingFeatureId='${editingFeatureId}' (idx=${idx}, kind=${feature.kind}) `
      + `expected pick_boundary=${expectedPickBoundary}, got ${pickBoundary}`,
    )
  }
}
