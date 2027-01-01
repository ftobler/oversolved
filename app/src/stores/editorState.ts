// PURE LOGIC -- no Three.js, no React refs, no R3F hooks.
// This file must be importable in a plain vitest test without a DOM.
// See docs/viewport.md "Layer Contracts" and feature/feature_headless_viewport.md.
//
// L2 editor state: the one owner of the part editor's rollback/editing FSM
// (rollbackPosition, pickBoundary, editingFeatureId), the sketch editor's
// selection/tool/draw state and the derived viewport fields that are not solve
// results. Solve results, bodies, timings and validation are session/solver
// data and live in their own publication store (partEditorStore); nothing here
// copies them. The store is vanilla (zustand/vanilla) so L1-adjacent code and
// tests can drive it without React; the React binding lives in
// hooks/useEditorState.ts, and the historical name `useSketchEditorStore` is a
// re-export of that binding from stores/sketchEditorStore.ts.
import { createStore } from 'zustand/vanilla'
import type { LinearAxis, Mutation, PartDoc, PartStyleEntry } from '@/types/cad'
import type { DimensionPick } from '@/registry'
import { resolveDimension, CONSTRAINT_BY_KIND, constraintOperandProblem } from '@/registry'
import { tangentKindProblem } from '@/utils/constraintApplicability'
import { computeNaturalDimensionValue, computeAnchorRelativePos, computeDimensionSign, computeAnglePlacementIsSupplement } from '@/utils/geometry/dimensionNaturalValue'
import { placedDimensionStyle, placedDimensionTargets } from '@/utils/geometry/dimensionPlacementRegion'
import { deriveSelectionDomain, devOnly, testMode, failLoud, isPlaneSelectionId } from './stateInvariants'
import { withoutEdgeEnds } from '@/kernel/query'
import { isDrawingTool } from '@/registry/toolRegistry'
import { getToolPickConfig } from '@/registry/toolPickConfig'
import {
  freezeRowsForDelete, PROJECTION_NOT_FROZEN_TITLE, projectionNoRowsToFreezeMessage,
  projectionNotFrozenMessage, projectionsFreezingNothing,
} from '@/kernel/features/projectionMembers'
import { freezeSelectionPlan } from '@/utils/yamlMutations/freezeProjection'
import { planBrepDimensionPick, planProjectedOperand, classifyBrepOperand, refreshProjectedPickKinds, type PlannedProjection, type PlannedProjectionMutation } from '@/tools/operandProjection'
import { commitDrawGesture } from '@/tools/commitDrawGesture'
import { computeDrawFinish } from '@/utils/geometry/drawFinish'
import { randomId, canonicalLineDistanceTargets, isPointLikeEntityKind, pointDistanceZeroProblem, uniqueConstraintId } from '@/utils/yamlMutations/helpers'
import { groupMembersFromSelection } from '@/utils/groupMembers'
import { COLINEAR_SHAPE_REASON, colinearShapeProblem, distanceShapeProblem, wholeEntitySide } from '@/utils/constraintOperands'
import { brepOperandProblem, isConstraintOperandRef, type ConstraintBrepOperand } from '@/utils/constraintProblems'
import { isConstraintKindName } from '@/wasm-kernel/codec'
import { dimensionPromptLabel } from '@/registry/constraintRegistry'
import type { SketchEditorState } from './sketchEditorTypes'
import { filletSelectionPlan, mirrorSelectionPlan, patternSelectionPlan } from '@/utils/geometry/selectionPlans'
import { sketchCallbacks, isRefusedResult, requireMutation, dispatchWithheldDelete, pickProjectionEntityId, CANNOT_APPLY_TITLE, type PendingConstraint } from './sketchEditorCallbacks'
import { samePoint, validateWithRepair, prunePickClaims } from './sketchEditorHelpers'
import { activateTool, deactivateTool } from './sketchEditorToolLifecycle'
import { clampRollbackPosition } from '@/session/DocSession'
import { dimensionEditorAvailable, openDimensionEditor } from './dimensionEditor'
// The redundancy wording lives with the other authoring refusals so the
// placement gate, the command door and the driven toggle all say one thing.
import { overconstrainReason, DRIVEN_LOCK_HINT } from '@/utils/core/constraintRefusals'

export { filletSelectionPlan, mirrorSelectionPlan, patternSelectionPlan } from '@/utils/geometry/selectionPlans'
export type { FilletSelectionPlan, MirrorSelectionPlan } from '@/utils/geometry/selectionPlans'
// The created ids of a session Result, or null when the sink does not report
// one (a store test's `vi.fn`, a headless port). Only a reported empty list
// means the insert was refused.
function createdIdsOfResult(result: unknown): string[] | null {
  if (result === null || typeof result !== 'object') return null
  const r = result as { ok?: unknown; createdIds?: unknown }
  if (r.ok !== true) return []
  return Array.isArray(r.createdIds) ? r.createdIds as string[] : []
}

// The sketch-half of a Delete selection: entity, vertex and constraint targets
// that belong to the active sketch. deleteSelected consumes exactly these and
// ignores the rest, so `@feature`/body ids in a mixed selection survive here for
// another consumer. Exported so the page's Delete handler can compute the same
// half -- to fold a mixed sketch + 3D delete into a single undo entry -- without
// re-deriving the prefix/split rules. Keep this and deleteSelected's own use of
// it as one definition.
export function sketchOwnedDeleteTargets(selection: Set<string>, activeFeatureId: string | null): string[] {
  return [...selection].filter(target => {
    if (target.startsWith('entity:') || target.startsWith('vertex:') || target.startsWith('constraint:')) {
      return target.split(':')[1] === activeFeatureId
    }
    return false
  })
}

/** The one delete mutation for a sketch selection, with a face projection's
 *  solved member rows folded in. Every delete entry point (the store action,
 *  the page's mixed selection, the action-matrix harness) uses this so the
 *  freeze bytes cannot be forgotten on one path.
 *
 *  The editor freezes the LAST PUBLISHED solve, deliberately: that is what the
 *  user sees, so a delete never surprises them by settling to a state they have
 *  not seen. The drive flushes first instead (a script's freeze is a document
 *  act); this asymmetry is intentional. */
export function deleteMutationFor(
  activeFeatureId: string | null,
  targets: readonly string[],
): { mutation: Mutation; frozenNothing?: string[] } {
  const targetsCopy = [...targets]
  const emptyMutation: Mutation = { type: 'delete', targets: targetsCopy }
  if (activeFeatureId === null) return { mutation: emptyMutation }
  const feature = (sketchCallbacks.getDoc?.()?.features ?? []).find(candidate => candidate.id === activeFeatureId)
  if (feature?.kind !== 'sketch') return { mutation: emptyMutation }
  const reports = sketchCallbacks.getProjectionMembers?.(activeFeatureId) ?? null
  const rows = freezeRowsForDelete(activeFeatureId, feature, targets, reports)
  // A mixed selection can freeze some projections and leave another unresolved;
  // the note must fire for that one even when rows exist.
  const empty = projectionsFreezingNothing(activeFeatureId, feature, targets, reports)
  return {
    mutation: rows === undefined
      ? emptyMutation
      : { type: 'delete', targets: targetsCopy, materialize: rows },
    ...(empty.length > 0 ? { frozenNothing: empty } : {}),
  }
}

// The part-side editor FSM fields this store owns. Declared here rather than in
// sketchEditorTypes.ts because they are not sketch state: they are the
// rollback/edit contract the page and the session's editor facts read.
export interface PartEditorFsm {
  rollbackPosition: number | null
  pickBoundary: number | null
  editingFeatureId: string | null
  setRollbackPosition: (pos: number | null) => void
  setPickBoundary: (pos: number | null) => void
  setEditingFeatureId: (id: string | null) => void
}

// Derived viewport inputs that are not solve results: the page computes them
// from the live doc and edit session and publishes them here so the viewport
// reads one owner instead of a React mirror. Solve results, bodies and timings
// stay in their own store; they are never copied into this one.
export interface ViewportDerivedState {
  ghostMode: boolean
  partColors: Record<string, string>
  partStyle: Record<string, PartStyleEntry>
  activeSketchFeatureId: string | null
  setViewportDerived: (derived: { ghostMode: boolean; partColors: Record<string, string>; partStyle: Record<string, PartStyleEntry> }) => void
  setActiveSketchFeatureId: (id: string | null) => void
}

export interface EditorState extends SketchEditorState, PartEditorFsm, ViewportDerivedState {
  // A history restore rewound the doc: the bar clamps to the restored feature
  // list, and the open editor the move consumed comes down. One unit, so an
  // undo can never leave a stale editing id over a restored doc.
  restoreHistory: (doc: PartDoc) => void
  // The in-session twin: the move stayed inside the open sketch, so the editor
  // keeps its feature and pick boundary and only the bar is re-derived, just
  // past the edited feature as enterEditFeature parks it.
  restoreHistoryInSession: (doc: PartDoc) => void
  // The transient sweep an in-session move needs: everything the restored doc
  // may have invalidated (selection, hover, gesture, drag, projection
  // bookkeeping) goes, while the open sketch, its armed tool and an armed pick
  // field stay.
  resetSessionTransients: () => void
  // The unmount reset: drops every field this store owns that describes the
  // previous document, leaving the sketch-transient reset to resetTransientState.
  resetEditorState: () => void
}

// The rollback bar after a restore, clamped to the restored feature list exactly
// as the page clamps a loaded doc. Pure, so the L2 handling below and its tests
// derive the value from an event doc without a store in hand.
export function clampRollback(doc: PartDoc): number {
  return clampRollbackPosition(doc)
}

// A whole-document seam (open, recovery restore, a swap) carries its own parked
// bar. Write it into the store BEFORE the first solve: reSolve reads the store
// live, and on a fresh session a null there means "bar at the end", which would
// rebuild the very features the document rolled back.
export function syncRollbackFromDoc(doc: PartDoc): void {
  editorState.getState().setRollbackPosition(clampRollback(doc))
}

// The values the unmount reset restores for the part-side fields.
export const DEFAULT_EDITOR_STATE = {
  rollbackPosition: null,
  pickBoundary: null,
  editingFeatureId: null,
  ghostMode: false,
  partColors: {} as Record<string, string>,
  partStyle: {} as Record<string, PartStyleEntry>,
  activeSketchFeatureId: null,
} as const

// Every hover field a pointer can leave behind, in one list. Shared by the full
// selection wipe and the project-disarm transition so neither can forget one: a
// foreign sketch's endpoint hover is the same invisible target as its line once
// project stops registering the sketch's ids.
function hoverReset() {
  return {
    hoveredSelectionId: null,
    hoveredPickKey: null,
    hoveredConstraintEntityIds: new Set<string>(),
    hoveredVertexId: null,
    hoveredVertexPosition: null,
    hoveredSnapKind: null,
    hoveredFaceNormal: null,
    hoveredFaceCenter: null,
  }
}

/** The member of `selection` that means the clicked element: the id itself, or an
 *  edge pick that differs only in what the edge ended at when it was stored. */
function selectedAs(id: string, selection: ReadonlySet<string>): string {
  if (selection.has(id)) return id
  const element = withoutEdgeEnds(id)
  for (const held of selection) if (held.startsWith('?') && withoutEdgeEnds(held) === element) return held
  return id
}

export const editorState = createStore<EditorState>((set, get) => ({
  // Part-side FSM
  ...DEFAULT_EDITOR_STATE,
  // Sketch editor state moved from stores/sketchEditorStore.ts. UI prefs
  // (showConstraintTiles, ngonSides) and the pending value dialog
  // stay in that store; entityKindMap is here because applyConstraint reads it.
  normalSelection: new Set(),
  selectedPicks: new Map(),
  selectionDomain: 'sketch_2d',
  hoveredSelectionId: null,
  hoveredPickKey: null,
  isPointerDown: false,
  alignmentSnapPoint: null,
  alignmentSnapKind: null,
  drag: null,
  dragStartClient: null,
  dragPending: null,
  dragSnap: null,
  dragCommitted: false,
  isRotating: false,
  entityKindMap: {},
  constructionEntityKeys: new Set(),
  faceProjectionMemberKeys: new Set(),
  filletCornerMap: {},
  hoveredConstraintEntityIds: new Set(),
  hoveredVertexId: null,
  hoveredFaceNormal: null,
  hoveredFaceCenter: null,
  hoveredVertexPosition: null,
  hoveredSnapKind: null,
  activeTool: null,
  activeFeatureId: null,
  activeOriginLocal: [0, 0],
  drawPoints: [],
  drawHover: null,
  drawSnapRefs: [],
  drawConstruction: false,
  dimensionPicks: [],
  pendingBrepProjectionIds: [],
  pendingPlacementConstraintId: null,
  pendingPlacementAdopted: false,
  dimensionCursorWorld: null,
  splitPreview: null,
  splitPending: null,
  trimPreview: null,
  extendPreview: null,
  modeStack: [],
  activePickField: null,
  chipOwnedSelection: new Set(),

  pushMode: (kind: string) => set(s => ({
    modeStack: [...s.modeStack, kind],
  })),

  popMode: (expectedKind?: string) => {
    const state = get()
    if (state.modeStack.length === 0) {
      failLoud(`[popMode] stack is empty${expectedKind ? ` (expected '${expectedKind}')` : ''}`)
      return
    }
    const top = state.modeStack[state.modeStack.length - 1]
    if (expectedKind !== undefined && top !== expectedKind) {
      failLoud(`[popMode] expected '${expectedKind}' but top is '${top}'`)
    }
    const next = state.modeStack.slice(0, -1)
    set({ modeStack: next })
    // When stack becomes empty, validate all transient state is clean
    if (next.length === 0 && (devOnly || testMode)) {
      validateWithRepair(get, set)
    }
  },

  // One action for the pair: no subscriber can ever observe the query with the
  // previous primitive's pick key. The equality guard keeps a repeated hover
  // from waking every subscriber in the scene, which is load-bearing on a
  // pointer move (the teardown-then-apply cycle re-delivers null otherwise).
  setHover: (id, key) => set(s => {
    if (s.hoveredSelectionId === id && s.hoveredPickKey === key) return s
    return { hoveredSelectionId: id, hoveredPickKey: key }
  }),

  setIsPointerDown: (down: boolean) => set({ isPointerDown: down }),

  clearNormalSelection: () => set({ normalSelection: new Set(), selectedPicks: new Map(), chipOwnedSelection: new Set(), selectionDomain: 'sketch_2d' }),

  // The post-delete wipe, shared by every path that removes entities so their
  // post-conditions cannot drift: the store's own deleteSelected and the page's
  // mixed Delete handler (Part.handleDeleteSelectedFeatures) both land here.
  // clearNormalSelection covers the selection half only; deleting an entity
  // also retires the constraint-tile hover that names it, and the mixed branch
  // used to stop short of that, stranding hoveredConstraintEntityIds on
  // geometry that had just been deleted.
  clearSelectionAfterDelete: () => set({
    normalSelection: new Set(),
    selectedPicks: new Map(),
    chipOwnedSelection: new Set(),
    selectionDomain: 'sketch_2d',
    hoveredConstraintEntityIds: new Set(),
  }),

  clearSelectionAndHover: () => set({
    normalSelection: new Set(),
    selectedPicks: new Map(),
    chipOwnedSelection: new Set(),
    selectionDomain: 'sketch_2d',
    ...hoverReset(),
  }),

  // Guarded so a solve that has nothing to clear does not mint a fresh map and
  // notify subscribers: this runs on every applied solve, and most solves carry
  // no claims at all.
  clearSelectedPicks: () => {
    if (get().selectedPicks.size === 0) return
    set({ selectedPicks: new Map() })
  },

  claimPick: (id, pickKey) => {
    if (!get().normalSelection.has(id)) return
    set({ selectedPicks: new Map(get().selectedPicks).set(id, new Set([pickKey])) })
  },

  // Delegates the drag/pointer fields to clearDragState so the two lists
  // cannot drift apart the way applyUndoRedo's hand-listed reset once did
  // (see useAssemblyUndoRedo.ts) -- this is the canonical list they both draw
  // from. The in-session sweep is the base; this full wipe adds the arming and
  // document-ownership fields it deliberately keeps.
  resetTransientState: () => {
    get().resetSessionTransients()
    set({
      activeTool: null,
      activeFeatureId: null,
      modeStack: [],
      activePickField: null,
      drawConstruction: false,
    })
  },

  // The unit of selection is one PRIMITIVE, not one query. When the click
  // carries a pickKey the (query, pickKey) pair is what toggles, so two distinct
  // primitives that share an ancestral query hold independent selection state
  // instead of evicting each other. The query stays in normalSelection until its
  // last claiming primitive is deselected.
  toggleNormalSelection: (clicked, pickKey) =>
    set(s => {
      // A stored edge pick can hold other ends than the edge has now; the click
      // on that edge is a click on the pick.
      const id = selectedAs(clicked, s.normalSelection)
      const next = new Set(s.normalSelection)
      const nextPicks = new Map(s.selectedPicks)
      const claims = nextPicks.get(id)

      // No per-primitive identity (sketch entities, planes, origin), or a
      // query-only selection left over from a re-solve: the query IS the whole
      // selection, so toggle it wholesale.
      if (pickKey === undefined || (next.has(id) && claims === undefined)) {
        if (next.has(id)) {
          next.delete(id)
          nextPicks.delete(id)
        } else {
          next.add(id)
        }
        return { normalSelection: next, selectedPicks: nextPicks, selectionDomain: deriveSelectionDomain(next) }
      }

      if (claims === undefined) {
        next.add(id)
        nextPicks.set(id, new Set([pickKey]))
      } else if (claims.has(pickKey)) {
        const remaining = new Set(claims)
        remaining.delete(pickKey)
        // The durable entry outlives an individual primitive: it only leaves
        // normalSelection once nothing claims it any more.
        if (remaining.size === 0) {
          nextPicks.delete(id)
          next.delete(id)
        } else {
          // Re-assert the query on any outcome short of a full deselect, the
          // way the colliding-sibling branch below does: a multi-key claim left
          // behind by another writer must heal back into normalSelection rather
          // than shrink under a query nobody has selected.
          next.add(id)
          nextPicks.set(id, remaining)
        }
      } else {
        // A colliding sibling: additive, never a replacement. This is the click
        // that used to silently un-select whatever already held this query.
        // Re-assert the query too, so a claim left behind by another writer (an
        // orphan) cannot grow under a query that is no longer selected.
        next.add(id)
        nextPicks.set(id, new Set(claims).add(pickKey))
      }
      return { normalSelection: next, selectedPicks: nextPicks, selectionDomain: deriveSelectionDomain(next) }
    }),

  // The range is replacing a previous range, not growing one: the caller drops
  // the rows its last span added and keeps the plain clicks, so a re-span from
  // the same anchor reads like a file manager's. Rows the replacement keeps
  // still keep their pick claims; a dropped row takes its claim with it, the
  // same way a toggle-deselect does, or the claim would resurrect as a ghost
  // highlight on the next solve.
  selectRange: (ids, replaceRange) =>
    set(s => {
      const next = new Set(s.normalSelection)
      let changed = false
      for (const id of replaceRange) {
        if (ids.includes(id)) continue
        if (next.delete(id)) changed = true
      }
      for (const id of ids) {
        if (next.has(id)) continue
        next.add(id)
        changed = true
      }
      if (!changed) return s
      return {
        normalSelection: next,
        selectedPicks: prunePickClaims(s.selectedPicks, next),
        selectionDomain: deriveSelectionDomain(next),
      }
    }),

  // Add-only selection mutation. Puts `id` into normalSelection and touches
  // nothing else: selectedPicks is left standing, so a pick persisted earlier
  // is not evicted. Pair it with clearNormalSelection when the caller wants
  // replace semantics (callers today: Constraints.tsx).
  addToNormalSelection: (id) =>
    set(s => {
      if (s.normalSelection.has(id)) return s
      const next = new Set(s.normalSelection)
      next.add(id)
      return { normalSelection: next, selectionDomain: deriveSelectionDomain(next) }
    }),

  // Replace semantics for a fresh rubber band. Unlike toggleNormalSelection a
  // box never deselects a covered entity and never accumulates outside it: the
  // boxed set IS the whole selection. Claims are dropped the way
  // clearNormalSelection drops them, because a box resolves queries without
  // pickKeys and the old per-primitive claims would otherwise resurrect as
  // ghost highlights (see computeHighlight).
  setNormalSelection: (ids) =>
    set(s => {
      const next = new Set(ids)
      // No-change guard: a box covering exactly the current selection with no
      // claims or chip-owned entries standing must not mint fresh maps and
      // notify. Returning `s` lets zustand skip the update entirely, like
      // addToNormalSelection's guard. The selectionDomain is a pure function of
      // the boxed set, so it is already consistent when the content matches.
      const sameSelection = next.size === s.normalSelection.size
        && [...next].every(v => s.normalSelection.has(v))
      if (sameSelection && s.selectedPicks.size === 0 && s.chipOwnedSelection.size === 0) {
        return s
      }
      return {
        normalSelection: next,
        selectedPicks: new Map(),
        chipOwnedSelection: new Set(),
        selectionDomain: deriveSelectionDomain(next),
      }
    }),

  dropFromNormalSelection: (ids) =>
    set(s => {
      const next = new Set(s.normalSelection)
      let changed = false
      for (const id of ids) {
        if (next.delete(id)) changed = true
      }
      if (!changed) return s
      return {
        normalSelection: next,
        selectedPicks: prunePickClaims(s.selectedPicks, next),
        selectionDomain: deriveSelectionDomain(next),
      }
    }),

  setAlignmentSnap: (point, kind) => set({ alignmentSnapPoint: point, alignmentSnapKind: kind }),

  // The drag and its commit verdict are ONE state write on purpose: the
  // held-preview tracker must see `drag: null` and the verdict together. Two
  // writes would let a render observe the cleared drag with the previous
  // verdict and freeze (or drop) the wrong preview. Any write without an
  // explicit verdict is uncommitted: a drag start, a per-frame update, or a
  // gesture dropped by clearDragState.
  setDrag: (drag, committed = false) => set({ drag, dragCommitted: committed }),
  setDragStartClient: (pos) => set({ dragStartClient: pos }),
  setDragPending: (pending) => set({ dragPending: pending }),
  setDragSnap: (snap) => set({ dragSnap: snap }),

  clearDragState: () => set({
    drag: null,
    dragPending: null,
    dragStartClient: null,
    dragSnap: null,
    dragCommitted: false,
    alignmentSnapPoint: null,
    alignmentSnapKind: null,
    isPointerDown: false,
    isRotating: false,
  }),

  setIsRotating: (rotating: boolean) => set({ isRotating: rotating }),

  setActiveTool: (tool) => {
    const prevTool = get().activeTool
    const previousDrawConstruction = get().drawConstruction

    // Switching tools abandons any in-flight dimension placement: the
    // projections and the inserted constraint were scratch work for that
    // gesture. Cancelled before the deactivate below, the order
    // setActivePickField already uses, so the pending bookkeeping is empty by
    // the time the old tool's mode entry pops and the store revalidates on an
    // empty stack.
    if (get().pendingBrepProjectionIds.length > 0 || get().pendingPlacementConstraintId !== null) {
      get().cancelPlacementGesture()
    }

    // Deactivate previous tool (lifecycle hook)
    deactivateTool(get, set, prevTool)

    // Entering a tool that doesn't conflict with an open pick field (currently
    // only the passive select/drag tool) must not steal the field: leave
    // activeTool exactly as it is (null while a pick is open) and skip arming
    // the tool, so the chip keeps routing face clicks through usePickField even
    // after the user clicks empty canvas. Drawing/dimension tools still reset it.
    const cur = get()
    const keepsPickField = tool !== null && cur.activePickField !== null && !isDrawingTool(tool) && !getToolPickConfig(tool).clearsSelectionOnEnter

    const nextTool = keepsPickField ? cur.activeTool : tool
    // Draw mode survives a move between draw tools, and dies the moment no
    // draw tool is armed. It is never part of the document, so it cannot ride
    // undo; the same arm/reset boundary covers every other tool switch.
    const keepDrawConstruction = previousDrawConstruction
      && prevTool !== null && isDrawingTool(prevTool)
      && nextTool !== null && isDrawingTool(nextTool)
    set(state => {
      const updates: Record<string, unknown> = {
        activeTool: nextTool,
        drawPoints: [],
        drawHover: null,
        drawSnapRefs: [],
        drawConstruction: keepDrawConstruction,
      }
      // Reset leftover dimension placement state on every tool switch so the
      // first click in any tool starts a fresh gesture.
      updates.dimensionPicks = []
      updates.dimensionCursorWorld = null
      updates.splitPreview = null
      updates.splitPending = null
      updates.trimPreview = null
      updates.extendPreview = null
      // Leaving project unregisters the inactive sketches it made pickable, so
      // the hover it left on one has no rendered target any more. Clear the whole
      // hover bundle, vertex and face fields included: a hovered endpoint is the
      // same invisible target as a hovered line. The dispatcher's own tool-change
      // cleanup keeps a hover whose layer the new tool still allows, and
      // sketchEntity/sketchVertex are both allowed, so the store must drop it.
      if (prevTool === 'project' && tool !== 'project') Object.assign(updates, hoverReset())
      // A tool whose config requests it (currently only dimension) wipes the
      // current normal selection on enter so the picks the user makes inside
      // the tool aren't contaminated by a pre-existing selection. (Spec: "user
      // clicks 'd', everything de-selects.") Driven by ToolPickConfig so the
      // per-tool rule lives with the tool's policy, not buried here.
      if (getToolPickConfig(tool).clearsSelectionOnEnter) {
        updates.normalSelection = new Set<string>()
        updates.selectedPicks = new Map<string, Set<string>>()
      }
      // Clear stale pick-field state when entering a tool, but only for tools
      // that genuinely conflict with an open pick field. The passive select
      // (drag) tool must leave activePickField intact so a face click after
      // wandering the canvas still routes through usePickField. Drawing tools
      // and the dimension tool (clearsSelectionOnEnter) still reset it.
      if (tool !== null && state.activePickField !== null && (isDrawingTool(tool) || getToolPickConfig(tool).clearsSelectionOnEnter)) {
        updates.activePickField = null
        updates.chipOwnedSelection = new Set<string>()
        const baseNormal = (updates.normalSelection as Set<string> | undefined) ?? state.normalSelection
        const nextNormal = new Set(baseNormal)
        for (const v of state.chipOwnedSelection) nextNormal.delete(v)
        updates.normalSelection = nextNormal
        // Prune by the surviving queries rather than wiping wholesale, matching
        // syncChipSelection/clearChipSelection: an entry that outlives the
        // switch keeps the claim that names which primitive it is.
        updates.selectedPicks = prunePickClaims(state.selectedPicks, nextNormal)
        if (state.modeStack[state.modeStack.length - 1] === 'pick') {
          updates.modeStack = state.modeStack.slice(0, -1)
        }
      }
      // The domain is a pure function of normalSelection, so whichever branch
      // above rewrote it owes a fresh derivation. Doing it once here keeps the
      // two branches from each having to remember.
      if (updates.normalSelection !== undefined) {
        updates.selectionDomain = deriveSelectionDomain(updates.normalSelection as Set<string>)
      }
      return updates
    })

    // Activate new tool (lifecycle hook). Skipped when the field is kept, since
    // arming the drag tool would push a 'tool:drag' mode that conflicts with the
    // open pick field's 'pick' mode.
    if (!keepsPickField) {
      activateTool(get, tool)
    }

    if (devOnly || testMode) {
      validateWithRepair(get, set)
    }
  },

  setActiveFeatureId: (id) => {
    const state = get()
    // Leaving the sketch abandons any in-flight dimension placement, same as a
    // tool switch. Runs outside the set updater below because it rewinds the
    // placement transaction (a side effect, and StrictMode must not replay it).
    if (state.activeFeatureId !== null && id === null
      && (state.pendingBrepProjectionIds.length > 0 || state.pendingPlacementConstraintId !== null)) {
      state.cancelPlacementGesture()
    }
    // Leaving the sketch disarms the tool through its lifecycle hook rather than
    // by nulling the field below: a plain write strands the tool's `tool:<id>`
    // entry on the mode stack, and since the store outlives the editor mount the
    // leak accumulates over enter/exit cycles.
    if (state.activeFeatureId !== null && id === null) {
      deactivateTool(get, set, get().activeTool)
    }
    // Entering/exiting a sketch is never a continuation of a drag gesture (the
    // active feature does not change mid-drag), so any leftover drag/dragPending
    // here is stuck state from a lost gesture -- e.g. a load race that remounts
    // the DragPlane mid-press and loses its pointerup cleanup. Orbit is derived
    // as `!drag && !dragPending` (SceneController), so clearing it on every real
    // edit transition guarantees the camera re-enables the instant you press Edit.
    // Delegated to clearDragState rather than an inline field list so the reset
    // cannot drift from the canonical one when its field set grows.
    if (state.activeFeatureId !== id) {
      get().clearDragState()
    }
    // Leaving a feature retires its selection and hover. A sketch-scoped query
    // (entity:S1:l1) that outlives the sketch resolves against nothing:
    // deleteSelected filters on parts[1] === activeFeatureId (now null) so
    // Delete silently no-ops and, dispatching no mutation, does not even clear
    // the selection as a side effect; a stale hovered face normal could still
    // feed the "Normal to" context-menu item for a face that is gone.
    // Unconditional for the same reason the undo path routes through
    // resetTransientState: re-resolving every query against the new context on
    // each exit is worse than a clean slate. A null -> feature transition is
    // exempt: a selection made in part view before pressing Edit is a valid
    // carry-in.
    if (state.activeFeatureId !== null && state.activeFeatureId !== id) {
      get().clearSelectionAndHover()
    }
    // On a null -> feature transition (the editor only passes a sketch id) a
    // plane picked in part view cannot be used by a sketch command and is
    // hidden once the sketch opens, so carrying it in leaves the user with a
    // selection they cannot see (the bugreport's host plane became an operand).
    // The rest of the carry-in stays: a B-rep pick is what it exists for.
    if (state.activeFeatureId === null && id !== null) {
      const planes = new Set([...state.normalSelection].filter(isPlaneSelectionId))
      if (planes.size > 0) {
        const next = new Set(state.normalSelection)
        for (const plane of planes) next.delete(plane)
        set({
          normalSelection: next,
          selectedPicks: prunePickClaims(state.selectedPicks, next),
          chipOwnedSelection: new Set([...state.chipOwnedSelection].filter(entry => !planes.has(entry))),
          selectionDomain: deriveSelectionDomain(next),
        })
      }
    }
    set(state => {
      if (state.activeFeatureId !== null && id === null) {
        return {
          activeFeatureId: id, activeTool: null, drawPoints: [], drawHover: null, drawSnapRefs: [],
          drawConstruction: false, activeOriginLocal: [0, 0],
        }
      }
      return { activeFeatureId: id }
    })
  },

  setEntityKindMap: (map) => set({ entityKindMap: map }),
  setConstructionEntityKeys: (keys) => set({ constructionEntityKeys: keys }),
  setFaceProjectionMemberKeys: (keys) => set({ faceProjectionMemberKeys: keys }),
  setFilletCornerMap: (map) => set({ filletCornerMap: map }),

  // Reflects the document origin in the active sketch's local frame. Published by
  // Geometry3D while its feature is being edited, and cleared back to [0,0] when
  // the sketch is left so a stale plane origin can never outlive its sketch.
  setActiveOriginLocal: (p) => set({ activeOriginLocal: p }),

  // Returns the state object untouched when nothing changes, which makes zustand
  // skip the notification entirely. Load-bearing for pointer performance: every
  // pointer move tears the hover down before applying the new one, so without
  // the guard each move woke every subscriber in the scene (and
  // clearAllPartHover did it once per registered body) to re-deliver null.
  // setHover above carries the same guard for the query/pick-key pair.
  setHoveredVertex: (id, position, snapKind) => set(s => {
    const kind = snapKind ?? null
    if (s.hoveredVertexId === id && s.hoveredSnapKind === kind
      && samePoint(s.hoveredVertexPosition, position)) return s
    return { hoveredVertexId: id, hoveredVertexPosition: position, hoveredSnapKind: kind }
  }),
  setHoveredConstraintEntities: (ids) => set({ hoveredConstraintEntityIds: ids }),
  setHoveredFaceGeometry: (normal, center) => set(s => {
    if (samePoint(s.hoveredFaceNormal, normal) && samePoint(s.hoveredFaceCenter, center)) return s
    return { hoveredFaceNormal: normal, hoveredFaceCenter: center }
  }),

  applyConstraint: (kind) => {
    const { normalSelection: selection, activeFeatureId, entityKindMap } = get()
    const onMutation = requireMutation('applyConstraint')
    if (!onMutation) return null
    if (selection.size === 0 || !activeFeatureId) return null
    // A B-rep vertex/edge pick is a constraint operand too; it is projected
    // into the sketch below rather than dropped by the sketch-only filter.
    // `apply_projection` is the one exception: its own command is what authors
    // the held entity, so projecting a non-sketch operand first would leave a
    // source-less second projection.
    const projectableOperand = (t: string): { isVertex: boolean } | null => {
      if (kind === 'projection') return null
      return t === '@builtin_origin' ? { isVertex: true } : classifyBrepOperand(t)
    }
    // A plane, a feature row or a constraint tile is not sketch geometry and is
    // ignored, so a stale carry-in cannot block the user's line pick. The
    // projection command keeps its own exception: a B-rep pick is not
    // pre-projected for it.
    const picked = [...selection]
      .filter(isConstraintOperandRef)
      .filter(t => kind !== 'projection' || classifyBrepOperand(t) === null)
    if (picked.length === 0) {
      // A lone constraint tile is not an operand, but it used to answer the
      // command's own arity or shape refusal. Keep that answer instead of a
      // silent ok; a lone plane or feature row has no such command reading and
      // stays silent. The sentence is deliberately the editor's arity/shape one
      // (the restored matrix rows pin it), not the applier's closed-list
      // "takes sketch geometry", which names a stray stored ref.
      const tiles = [...selection].filter(t => t.startsWith('constraint:')).length
      if (tiles === 0) return null
      const countProblem = constraintOperandProblem(kind, tiles)
      if (countProblem !== null) return countProblem
      if (kind === 'colinear') {
        return `${CONSTRAINT_BY_KIND.get(kind)?.label ?? kind} needs two lines or a point and a line.`
      }
      if (kind === 'midpoint') return 'Midpoint needs a line and a point, or three points.'
      return null
    }

    // The Group command reads its selection before any projection planning:
    // the origin, dock/isect handles and projected geometry are not members, and
    // a vertex marker next to its own entity is a duplicate, so none of them
    // should be projected for a group only to be refused afterwards.
    const groupPlan = kind === 'group'
      ? groupMembersFromSelection(
        picked,
        activeFeatureId,
        entityKindMap,
        new Set((sketchCallbacks.getProjectedSources?.(activeFeatureId) ?? []).map(p => p.entityId)),
      )
      : null
    if (groupPlan !== null && 'reason' in groupPlan) return groupPlan.reason
    const groupTargets = groupPlan !== null ? groupPlan.targets : null
    // A group whose selection names nothing the command can hold (a constraint
    // or handle pick) authors nothing. Emitting `targets: []` would reach the
    // applier and, if the shape rule ever let it through, store `refs: []`,
    // which the loader refuses.
    if (groupTargets !== null && groupTargets.length === 0) return null

    // The operand count is a registry fact, refused here before any projection
    // is planned: the applier's refusal is a dev-only warning the user never
    // sees, and a pair kind picked with one operand would otherwise be stored as
    // a row the solver has no residual for and the canvas can only draw as an
    // unknown tile. Projection replaces each pick one for one, so the raw
    // selection carries the count the applier will see.
    const operandProblem = constraintOperandProblem(kind, (groupTargets ?? picked).length)
    if (operandProblem !== null) return operandProblem

    // A body operand is a projection, so the solve pins it. One pure rule
    // refuses the body-only and degenerate sets before any projection is
    // planned; the solve-side operand table below then judges the live kinds.
    if (groupTargets === null) {
      const operands: ConstraintBrepOperand[] = []
      for (const t of picked) {
        const brep = projectableOperand(t)
        if (brep !== null) {
          if (brep.isVertex) {
            operands.push({ source: 'body', kind: 'point' })
          } else {
            const projected = sketchCallbacks.resolveProjectedEdge?.(t, activeFeatureId)
            operands.push({
              source: 'body',
              kind: projected?.kind ?? 'line',
              ...(projected?.degenerate === true && { degenerate: true }),
            })
          }
          continue
        }
        if (t === '@builtin_origin' || t.startsWith('vertex:')) {
          operands.push({ source: 'sketch', kind: 'point' })
          continue
        }
        const sketchKind = entityKindMap[t]
        if (sketchKind !== undefined) operands.push({ source: 'sketch', kind: sketchKind })
      }
      // Only judge a selection whose every operand kind is known: an entity the
      // viewport has not published a kind for is the operator checks' business,
      // and refusing on a transient empty map would block a real pick.
      if (operands.length === picked.length) {
        const brepProblem = brepOperandProblem(kind, operands)
        if (brepProblem !== null) return brepProblem
      }
    }

    // A constraint can only name sketch operands. The origin and a B-rep
    // vertex/edge are projected into the active sketch and the constraint names
    // the projection: the sketch keeps a visible, deletable entity instead of a
    // hidden external reference. The projected targets replace their operands
    // in place, so operand order survives (line_distance reads line first).
    const sketch = sketchCallbacks.getSketch?.(activeFeatureId) ?? null
    const recorded = sketchCallbacks.getProjectedSources?.(activeFeatureId) ?? undefined
    const planned: PlannedProjection[] = []
    const projections: PlannedProjectionMutation[] = []
    const kindByTarget = new Map<string, string>()
    const resolved = groupTargets ?? picked.map(t => {
      const brep = projectableOperand(t)
      if (brep === null) return t
      const projected = brep.isVertex ? null : sketchCallbacks.resolveProjectedEdge?.(t, activeFeatureId) ?? null
      const plan = planProjectedOperand({
        query: t,
        featureId: activeFeatureId,
        sketch,
        recorded,
        pending: planned,
        isVertexPick: brep.isVertex,
        projectedKind: projected?.kind ?? null,
        newEntityId: () => randomId(12),
      })
      projections.push(...plan.mutations)
      planned.push(plan)
      kindByTarget.set(plan.target, plan.kind)
      return plan.target
    })

    // A projected target is not in entityKindMap yet; the plan's kind stands in
    // for the operator checks below.
    const kindOf = (target: string): string | undefined =>
      entityKindMap[target] ?? kindByTarget.get(target)

    // The redundancy probe and the mutation both see the canonical order, so a
    // point-first line_distance is tested (and stored) as line-first.
    const targets = groupTargets ?? canonicalLineDistanceTargets(kind, resolved, t => {
      if (t.startsWith('vertex:')) return 'point'
      if (!t.startsWith('entity:')) return undefined
      const ek = kindOf(t)
      return ek === 'line' ? 'line' : isPointLikeEntityKind(ek) ? 'point' : undefined
    })

    const def = CONSTRAINT_BY_KIND.get(kind)
    const label = def?.label ?? kind

    // Reject operand kinds the constraint cannot represent before authoring it.
    // A parallel between two arcs (or a concentric on a line) otherwise lands in
    // the doc as a constraint the solver can't satisfy and the canvas can't
    // render -- leaving it stuck and undeletable. The registry's
    // `entityKindGroups` is the single source of truth: every entity operand's
    // kind must fall in one common group. An unknown kind (not in entityKindMap
    // yet) is tolerated so this never blocks on a transient/empty map.
    if (def?.entityKindGroups) {
      const groups = def.entityKindGroups
      const kinds = targets
        .filter(t => t.startsWith('entity:'))
        .map(t => kindOf(t))
        .filter((k): k is string => k !== undefined)
      const allOk = groups.some(g => kinds.every(k => g.includes(k)))
      if (!allOk) {
        return `${label} cannot be applied to those entity kinds (${kinds.join(', ')}).`
      }
    }

    // Tangent is heterogeneous: a pair table, not one common group. The same
    // judgement the applier and the drive read refuses an unusable pair here,
    // before the mutation exists.
    if (kind === 'tangent') {
      const kinds: string[] = []
      for (const target of targets) {
        if (target === '@builtin_origin' || target.startsWith('vertex:')) {
          kinds.push('point')
        } else if (target.startsWith('entity:')) {
          const ek = kindOf(target)
          if (ek !== undefined) kinds.push(ek)
        }
      }
      const problem = tangentKindProblem(kinds)
      if (problem !== null) return problem
    }

    if (kind === 'horizontal' || kind === 'vertical') {
      if (targets.length === 1) {
        const entityTargets = targets.filter(t => t.startsWith('entity:'))
        if (entityTargets.length === 1) {
          const ek = kindOf(entityTargets[0])
          if (ek !== undefined && ek !== 'line') {
            return `${label} applies to a line; the selected entity is a ${ek}.`
          }
        }
      }
    }

    if (kind === 'midpoint') {
      const entityTargets = targets.filter(t => t.startsWith('entity:'))
      const vertexTargets = targets.filter(t => t.startsWith('vertex:'))
      const validLinePoint = entityTargets.length === 1 && vertexTargets.length === 1
      const validThreeVertex = vertexTargets.length === 3 && entityTargets.length === 0
      if (!validLinePoint && !validThreeVertex) {
        return 'Midpoint needs a line and a point, or three points.'
      }
    }

    // A colinear has no row as anything but two lines or a point and a line
    // (partDocToSketches lowers it to the solver's coincident), and a distance
    // none between operands it cannot measure. Refusing the pick here answers
    // the command with the reason instead of the applier's dev-only warn, which
    // the user would never see.
    const operandSide = (ref: unknown) => {
      if (typeof ref !== 'string') return 'unresolved'
      if (ref === '@builtin_origin' || ref.startsWith('vertex:')) return 'point'
      // A projected pick's kind rides in kindByTarget; before that lands it is
      // unknown, and an unresolved operand is left to the applier.
      if (!ref.startsWith('entity:')) return 'unresolved'
      const ek = kindOf(ref)
      return ek === undefined ? 'unresolved' : wholeEntitySide(ek)
    }
    const distanceProblem = distanceShapeProblem(kind, targets[0], targets[1], operandSide)
    if (distanceProblem !== null) return `${distanceProblem[0].toUpperCase()}${distanceProblem.slice(1)}.`
    if (kind === 'colinear') {
      const problem = targets.length === 2
        ? colinearShapeProblem(targets[0], targets[1], operandSide)
        : COLINEAR_SHAPE_REASON
      if (problem !== null) return `${label} needs two lines or a point and a line.`
    }

    // Refuse a constraint that would make the set redundant, the "this would
    // overconstrain" of most CAD. The port runs the real solver on a draft copy
    // (Part.tsx owns the doc and the probe), so no mutation is created when the
    // add is refused; existing redundancy in a document is a solve fact, not an
    // error, and is flagged there instead. The planned projections ride along as
    // a prelude, or the probe sees a target that does not exist yet.
    const pending: PendingConstraint = { featureId: activeFeatureId, kind, targets }
    if (projections.length > 0) pending.prelude = projections
    const verdict = sketchCallbacks.checkRedundantAdd?.(pending)
    // Both redundant and unsatisfied drafts are refused before any mutation
    // exists, with the same command sentence. The solve has no culprits to
    // show for an add that never landed, so the reason names the kind here.
    if (verdict === true || verdict === 'conflict') return overconstrainReason(kind)
    // The probe drafted the prelude and the add together and found the add
    // would append nothing (a malformed operand set). Emit neither, or the
    // projection would be stranded without its constraint.
    if (verdict === null) return null
    // A redundant-but-satisfied geometric add is authored, not refused: the
    // rank walk is local and cannot see the other branch this row rules out.
    // One mutation carries the flag, so undo removes exactly the authored row.
    const held = verdict === 'hold'

    const constraint: Mutation = {
      type: 'add_constraint', featureId: activeFeatureId, kind, targets,
      ...(held && { hold: true as const }),
    }
    if (projections.length === 0) {
      onMutation(constraint)
    } else if (sketchCallbacks.onMutationBatch) {
      // Projection + constraint as one undo entry; a refused add above emitted
      // nothing, so no orphan projection is ever left in the sketch.
      sketchCallbacks.onMutationBatch([...projections, constraint])
    } else {
      // A headless port set without the batch seam: still one document act, two
      // history entries. The editor build always registers onMutationBatch.
      if (devOnly) console.warn('[editorState] applyConstraint: no onMutationBatch port; the projection and its constraint are two history entries.')
      for (const m of projections) onMutation(m)
      onMutation(constraint)
    }
    if (held) {
      const label = CONSTRAINT_BY_KIND.get(kind)?.label ?? kind
      sketchCallbacks.showMessage?.({
        title: `${label} constraint kept`,
        message: `${label} is implied locally; kept to hold this configuration.`,
        variant: 'info',
      })
    }
    // The constraint consumed the operands, so the selection goes with it. Every
    // refusal above returns before this point and keeps the picks for a retry.
    // Hover stays: the cursor is still over the geometry that was picked.
    get().clearNormalSelection()
    return null
  },

  // Offset the selected sketch entities by a signed distance. Each selected
  // entity is cloned and tied to its source by an `offset` constraint (lowered
  // to parallel/concentric + distance before solving). Negative = inward/other
  // side. A no-op when nothing solvable is selected.
  applyOffset: (distance) => {
    const { normalSelection: selection, activeFeatureId } = get()
    const onMutation = requireMutation('applyOffset')
    if (!onMutation) return
    if (selection.size === 0 || !activeFeatureId) return
    const sourceIds = [...selection]
      .filter(t => t.startsWith('entity:') && t.split(':')[1] === activeFeatureId)
      .map(t => t.split(':')[2])
    if (sourceIds.length === 0) return
    onMutation({ type: 'apply_offset', featureId: activeFeatureId, sourceIds, distance })
  },

  // Mirror the selected sketch entities across the one selected line, as
  // authored geometry (one mutation, sources and axis decided by
  // mirrorSelectionPlan). Returns the human-readable reason when the selection
  // cannot carry the mirror; null when it was authored or there was nothing
  // to act on, exactly as applyConstraint spells it.
  mirrorSelection: () => {
    const { normalSelection: selection, activeFeatureId, entityKindMap, constructionEntityKeys } = get()
    const plan = mirrorSelectionPlan(selection, activeFeatureId, entityKindMap, constructionEntityKeys)
    if ('reason' in plan) return plan.reason
    const onMutation = requireMutation('mirrorSelection')
    if (!onMutation) return null
    onMutation({ type: 'mirror_entities', featureId: activeFeatureId!, sourceIds: plan.sourceIds, line: plan.axis })
    return null
  },

  // Pattern the selection along +X in one mutation, so the whole row is one
  // undo entry. The other modes are drive-first; this is the dialog's linear
  // case. Returns the reason the selection cannot carry it, or null.
  patternEntities: (count, pitch) => {
    const { normalSelection: selection, activeFeatureId } = get()
    const plan = patternSelectionPlan(selection, activeFeatureId)
    if ('reason' in plan) return plan.reason
    const onMutation = requireMutation('patternEntities')
    if (!onMutation) return null
    onMutation({
      type: 'pattern_entities', featureId: activeFeatureId!, sourceIds: plan.sourceIds,
      mode: 'linear', count, pitch,
    })
    return null
  },

  // Fillet every selected corner in one mutation, so a four-corner rectangle is
  // one undo entry. Returns the human-readable reason when the selection cannot
  // carry the fillet; null when it was authored or there was nothing to act on.
  filletCorners: (radius) => {
    const { normalSelection: selection, activeFeatureId, filletCornerMap } = get()
    const plan = filletSelectionPlan(selection, activeFeatureId, filletCornerMap)
    if ('reason' in plan) return plan.reason
    const onMutation = requireMutation('filletCorners')
    if (!onMutation) return null
    onMutation({ type: 'fillet_corners', featureId: activeFeatureId!, radius, corners: plan.corners })
    return null
  },

  toggleConstruction: () => {
    const { normalSelection: selection } = get()
    const onMutation = requireMutation('toggleConstruction')
    if (!onMutation) return
    if (selection.size === 0) return
    const targets = [...selection].filter(t => t.startsWith('entity:'))
    if (targets.length === 0) return
    onMutation({ type: 'toggle_construction', targets })
  },

  deleteSelected: () => {
    const { normalSelection: selection, activeFeatureId } = get()
    const onMutation = requireMutation('deleteSelected')
    if (!onMutation) return
    if (selection.size === 0) return
    const targets = sketchOwnedDeleteTargets(selection, activeFeatureId)
    if (targets.length === 0) return
    const { mutation, frozenNothing } = deleteMutationFor(activeFeatureId, targets)
    onMutation(mutation)
    if (frozenNothing !== undefined) {
      sketchCallbacks.showMessage?.({
        title: PROJECTION_NOT_FROZEN_TITLE,
        message: projectionNotFrozenMessage(frozenNothing),
        variant: 'info',
      })
    }
    get().clearSelectionAfterDelete()
  },

  freezeProjection: (mode) => {
    const { normalSelection: selection, activeFeatureId } = get()
    const onMutation = requireMutation('freezeProjection')
    if (!onMutation || activeFeatureId === null || selection.size === 0) return
    const doc = sketchCallbacks.getDoc?.() ?? null
    const feature = (doc?.features ?? []).find(candidate => candidate.id === activeFeatureId)
    if (feature?.kind !== 'sketch') return
    const reports = sketchCallbacks.getProjectionMembers?.(activeFeatureId) ?? null
    const plan = freezeSelectionPlan(feature, selection, mode, reports, doc?.features ?? [])
    if (plan.mutations.length > 0) {
      const batch = sketchCallbacks.onMutationBatch
      if (plan.mutations.length === 1) onMutation(plan.mutations[0])
      else if (batch) batch(plan.mutations)
      else for (const mutation of plan.mutations) onMutation(mutation)
    }
    const parts: string[] = []
    if (plan.notFrozen.length > 0) parts.push(projectionNoRowsToFreezeMessage(plan.notFrozen))
    parts.push(...plan.refused)
    if (parts.length > 0) {
      sketchCallbacks.showMessage?.({
        title: PROJECTION_NOT_FROZEN_TITLE,
        message: parts.join(' '),
        variant: 'info',
      })
    }
  },

  toggleDrawConstruction: () => set(s => (
    s.activeTool !== null && isDrawingTool(s.activeTool)
      ? { drawConstruction: !s.drawConstruction }
      : s
  )),

  addDrawPoint: (pt) => set(s => ({ drawPoints: [...s.drawPoints, pt] })),
  setDrawPoints: (pts) => set({ drawPoints: pts }),
  setDrawHover: (pt) => set({ drawHover: pt }),
  setDrawSnap: (refs) => set({ drawSnapRefs: refs }),
  clearDraw: () => {
    set({ drawPoints: [], drawHover: null, drawSnapRefs: [] })
    if (devOnly || testMode) {
      validateWithRepair(get, set)
    }
  },

  finishDraw: () => {
    const { activeTool, activeFeatureId, drawPoints, drawSnapRefs, drawConstruction } = get()
    if (!activeTool || !activeFeatureId) return false
    const result = computeDrawFinish(
      activeTool, drawPoints, drawSnapRefs, activeFeatureId, () => randomId(12),
      { recorded: sketchCallbacks.getProjectedSources?.(activeFeatureId) ?? undefined },
      drawConstruction,
    )
    // The same commit path a click-built gesture takes: one undo batch, the
    // buffer reset, and the tool's own arming policy.
    return commitDrawGesture(result, {
      onMutation: sketchCallbacks.onMutation,
      onMutationBatch: sketchCallbacks.onMutationBatch,
      clearDraw: get().clearDraw,
      disarm: () => get().setActiveTool(null),
      staysArmedAfterCommit: getToolPickConfig(activeTool).staysArmedAfterCommit,
    }, '[editorState] finishDraw')
  },

  addDimensionPick: (pick: DimensionPick) => {
    const { dimensionPicks, activeFeatureId, pendingBrepProjectionIds } = get()
    // Cap at 2 picks: a third entity click replaces the second (lets the user
    // swap their second pick without restarting the gesture).
    const next = dimensionPicks.length >= 2
      ? [dimensionPicks[0], pick]
      : [...dimensionPicks, pick]

    // Replacing the second pick orphans the projection that pick materialised
    // on the sketch: delete it with no undo entry so neither the projection
    // nor its cleanup survives in the history. Only a projection THIS gesture
    // created is eligible -- a pick that reused a projection a committed
    // dimension already owns (the reuse path emits no mutation, so it never
    // joined pendingBrepProjectionIds) must not be deleted, or the committed
    // constraint dangles.
    if (dimensionPicks.length >= 2 && activeFeatureId) {
      const replaced = dimensionPicks[1]
      const eid = pickProjectionEntityId(replaced, activeFeatureId)
      if (eid && pendingBrepProjectionIds.includes(eid)) {
        dispatchWithheldDelete([`entity:${activeFeatureId}:${eid}`])
        set({ pendingBrepProjectionIds: pendingBrepProjectionIds.filter(id => id !== eid) })
      }
    }
    set({ dimensionPicks: next })
  },

  // A dimension constraint can only name sketch elements, so a body edge or
  // vertex picked with the dimension tool is projected into the active sketch
  // first and the pick targets that projection.
  addBrepDimensionPick: (query, { isVertexPick, sourceKind }) => {
    const { activeFeatureId } = get()
    if (!activeFeatureId) return
    const onMutation = requireMutation('addBrepDimensionPick')
    if (!onMutation) return
    // A finished placement (its insert already landed) is banked by
    // beginPlacement below. Resolve the store's copy first: otherwise its
    // marker, prompt and pending projection ids would survive the bank, a later
    // pick could delete a committed projection and the stale prompt would
    // confirm into a second entry. A projection-only gesture carries no marker
    // and must stay open: its next pick belongs to the same dimension.
    if (get().pendingPlacementConstraintId !== null) get().commitPlacementGesture()
    const dimensionPicks = get().dimensionPicks
    const sketch = sketchCallbacks.getSketch?.(activeFeatureId) ?? null
    const { mutations, pick } = planBrepDimensionPick({
      query,
      featureId: activeFeatureId,
      sketch,
      picks: dimensionPicks,
      isVertexPick,
      projectedKind: sourceKind,
      newEntityId: () => randomId(12),
    })
    if (mutations.length > 0) {
      // A new projection: its undo entry waits for the dimension commit, so
      // pick and commit read as one step.
      sketchCallbacks.beginPlacement?.()
      for (const m of mutations) onMutation(m)
      const newIds: string[] = []
      for (const m of mutations) {
        if (m.type === 'add_projected_entity' && m.entityId) newIds.push(m.entityId)
      }
      if (newIds.length > 0) {
        set({ pendingBrepProjectionIds: [...get().pendingBrepProjectionIds, ...newIds] })
      }
    }
    get().addDimensionPick(pick)
  },

  clearDimensionPicks: () => set({ dimensionPicks: [] }),

  cancelPlacementGesture: () => {
    // The transaction owns the whole gesture: cancelling it restores the doc it
    // began on, so the inserted constraint and every scratch projection go with
    // no compensating delete and no undo entry.
    sketchCallbacks.cancelPlacement?.()
    // The value prompt this gesture opened must not outlive it. This is the one
    // funnel every abort already goes through -- a tool switch, leaving the
    // sketch, arming a pick field -- and each of them just rewound the doc the
    // prompt was measuring, so a prompt that survived would let Enter address a
    // constraint the doc no longer has. Closed without running its onCancel:
    // this action IS that cancel for the dimension dialog, and re-entering it
    // from here would cancel the transaction twice; a dim label's edit prompt
    // owns an adopting gesture and is the same case. The other producers
    // (apply_offset, the feature-handle value editor) own no gesture state to
    // unwind, so dropping the prompt whole is all they need. The port is
    // optional by design: a headless abort with no dialog open is a no-op, not
    // a fault.
    sketchCallbacks.closeDialog?.()
    set({
      dimensionPicks: [],
      pendingBrepProjectionIds: [],
      pendingPlacementConstraintId: null,
      pendingPlacementAdopted: false,
    })
  },

  commitPlacementGesture: () => {
    sketchCallbacks.commitPlacement?.()
    // The prompt belongs to the gesture: a commit reached from a second pick,
    // a redo or a double-click must not leave it open over a constraint the
    // store no longer names. The dialog shell's own confirm already closes it;
    // closeDialog is idempotent.
    sketchCallbacks.closeDialog?.()
    set({ pendingBrepProjectionIds: [], pendingPlacementConstraintId: null, pendingPlacementAdopted: false })
  },

  beginValueEditGesture: (constraintId) => {
    // A placement whose prompt is still up owns the one dialog slot: resolve it
    // as accepted before the label edit takes that slot. The commit also
    // closes its prompt.
    if (get().pendingPlacementConstraintId !== null) get().commitPlacementGesture()
    // The bare id is enough, as it is for an inserted row: the gesture lives
    // inside the one open sketch and resolves before any other sketch can be
    // edited, so no write naming the id elsewhere can reach it.
    sketchCallbacks.beginPlacement?.({ adopt: [constraintId] })
    // The marker is what every abandon funnel (a tool switch, leaving the
    // sketch, arming a pick, undo) reads to resolve the gesture, so a label
    // edit is torn down exactly like a fresh placement.
    set({ pendingPlacementConstraintId: constraintId, pendingPlacementAdopted: true })
  },

  // Drops the placement bookkeeping without touching the doc: used where the
  // doc is already being replaced (undo), so a rewind would only chase a
  // transaction the session has already resolved.
  clearPlacementState: () => set({
    pendingBrepProjectionIds: [],
    pendingPlacementConstraintId: null,
    pendingPlacementAdopted: false,
  }),

  setDimensionCursorWorld: (p) => set({ dimensionCursorWorld: p }),
  setSplitPreview: (preview) => set({ splitPreview: preview }),
  setSplitPending: (pending) => set({ splitPending: pending }),
  setTrimPreview: (preview) => set({ trimPreview: preview }),
  setExtendPreview: (preview) => set({ extendPreview: preview }),

  finalizeDimensionPlacement: (clientPos) => {
    const { activeFeatureId, dimensionCursorWorld, activeOriginLocal } = get()
    if (!activeFeatureId || get().dimensionPicks.length === 0) return
    const sketch = sketchCallbacks.getSketch?.(activeFeatureId) ?? null
    // A projection picked before its solve landed carries the kind it was
    // declared with, which the lowerer may since have promoted (tilted circle
    // -> ellipse). Take the solved kind so the dim resolves against the real
    // geometry.
    const dimensionPicks = refreshProjectedPickKinds(get().dimensionPicks, sketch, activeFeatureId)
    const resolved = resolveDimension(dimensionPicks, sketch ?? undefined, activeFeatureId)
    if (!resolved) {
      // Vertex-only or otherwise undimensionable: silently drop and let the
      // user keep picking. Do not deactivate the tool. The placement point
      // belonged to this attempt; keeping it would place the next dim at an old
      // press point instead of where the user clicks.
      set({ dimensionCursorWorld: null })
      return
    }
    const onMutation = requireMutation('finalizeDimensionPlacement')
    if (!onMutation) return
    // The editor is the gesture's other half: without the dialog port the insert
    // would commit a dimension nobody can edit, behind a placement transaction
    // that would never close. Refuse before anything is written.
    if (!dimensionEditorAvailable()) {
      failLoud('[editorState] finalizeDimensionPlacement: no openDialog port registered, the value dialog cannot open (import stores/sketchEditorStore in the editor build)')
      return
    }
    // A label edit still open is a finished edit of its own: bank it before
    // anything below can abort this placement through cancelPlacementGesture,
    // which would otherwise rewind the label's live writes with it.
    if (get().pendingPlacementAdopted) get().commitPlacementGesture()
    const featureId = activeFeatureId
    let constraintKind = resolved.constraintKind
    // Canonical before the natural value, the sign and the placement all read
    // the render, and the same targets the preview drew. Two-line picks keep
    // their order; an entity clicked twice is one target.
    const targets = placedDimensionTargets(constraintKind, dimensionPicks)

    // Snapshot the placement anchor BEFORE clearing -- the cursorWorld field
    // is cleared on tool exit but we want the dispatched pos to point at where
    // the click happened, not at a later cursor position.
    const placementWorld = dimensionCursorWorld
    // A press always records this now (Drawing.tsx). A null here is a
    // programmatic finalize or a failed plane projection: keep the no-pos
    // contract rather than guessing, but say so -- otherwise the renderer's far
    // default offset is silent and reads as a placement the user made.
    if (placementWorld === null && devOnly) {
      console.warn('[editorState] finalizeDimensionPlacement: no press point; the dimension renders at the default offset')
    }

    // Two-vertex point_distance dims take their kind from where the click lands
    // against the box the two points span: straight above or below it is
    // point_distance_x (horizontal measurement), straight left or right
    // point_distance_y (vertical), inside or in a diagonal corner the direct
    // point_distance. A circle's diameter reads the same regions off the
    // circle's box: beside it the diameter is drawn linearly along that axis,
    // over it or in a corner radially. A whole circle or arc is measured at its
    // rim, and picks without a gap to it are refused with the reason. The
    // preview goes through the same helper. Once placed the style stays (later
    // label drags only move `pos`).
    let linearAxis: LinearAxis | undefined
    if (sketch) {
      const style = placedDimensionStyle(
        constraintKind, targets, sketch, featureId, placementWorld, activeOriginLocal,
      )
      if (style.problem !== undefined) {
        sketchCallbacks.showMessage?.({ title: CANNOT_APPLY_TITLE, message: style.problem, variant: 'error' })
        get().cancelPlacementGesture()
        return
      }
      constraintKind = style.kind
      linearAxis = style.linearAxis
    }

    // The measured value the insert carries. An angle label placed in a
    // supplement quadrant shows 180 - theta, so the insert carries that number
    // to match the live preview label; the applier stores it as is and flags
    // the wedge the label's `pos` names.
    const naturalValue = sketch
      ? computeNaturalDimensionValue(constraintKind, targets, sketch, featureId, activeOriginLocal)
      : null
    const isSupplement = (constraintKind === 'angle' && sketch)
      ? computeAnglePlacementIsSupplement(targets, sketch, featureId, placementWorld, activeOriginLocal)
      : false
    const displayedNatural = naturalValue !== null && isSupplement ? 180 - naturalValue : naturalValue
    // The pos written by the placement click anchors the dim label where the
    // user clicked instead of the renderer's default offset. Compute it
    // relative to the dim's natural anchor so the dimension components, which
    // interpret pos as an anchor-relative offset, render it at the requested
    // world point.
    const pos = (placementWorld && sketch)
      ? computeAnchorRelativePos(constraintKind, targets, sketch, featureId, placementWorld, activeOriginLocal)
      : null
    // Pin the side/handedness the user drew so the solver cannot mirror the
    // geometry to the other (equally valid) solution. Directional dims only;
    // null for length/radius/diameter/euclidean distance.
    const sign = sketch
      ? computeDimensionSign(constraintKind, targets, sketch, featureId, activeOriginLocal)
      : null
    const pending: PendingConstraint = {
      featureId, kind: constraintKind, targets,
      ...(displayedNatural !== null && { value: displayedNatural }),
      ...(pos && { pos }),
      ...(sign !== null && { sign }),
    }
    // The same authoring gate applyConstraint runs, now BEFORE the insert. A
    // redundant dimension is no longer a refusal here: it is authored driven,
    // so the measurement lands with the toggle already on and locked. The
    // command door (applyConstraint, no value dialog) still refuses as before.
    const verdict = sketchCallbacks.checkRedundantAdd?.(pending)
    // A dimension's own redundancy reads as "author it driven". A port can
    // never answer 'hold' here (only valueless geometric kinds are held), but
    // if it ever does, the dimension still lands driven, never with `hold`.
    // A conflicting dimension keeps this path's established behaviour: it
    // lands as a driver and the solve names the culprits; it is never held.
    const forcedDriven = verdict === true || verdict === 'hold'
    if (verdict === null) {
      // The probe found the add would append nothing: drop the gesture (and
      // its scratch projections) without authoring a dead constraint.
      get().cancelPlacementGesture()
      return
    }
    // A zero euclidean distance asks for two coincident points: the one row has
    // no direction there and would remove no degree of freedom. The editor's
    // validate refuses it with the coincident hint, but the insert happens
    // before the editor opens, so the gate answers here too. Two points are the
    // only pair left: a rim that touches has no gap, which was refused above.
    const zeroProblem = displayedNatural !== null && isConstraintKindName(constraintKind)
      ? pointDistanceZeroProblem(constraintKind, displayedNatural, 0)
      : null
    if (zeroProblem !== null) {
      sketchCallbacks.showMessage?.({
        title: CANNOT_APPLY_TITLE,
        message: zeroProblem,
        variant: 'error',
      })
      get().cancelPlacementGesture()
      return
    }

    // The id is minted here so the editor can address the row it is about to
    // open for: the insert and the prompt are one gesture, and the prompt must
    // name the exact constraint the insert created. Mint against the live
    // sketch's rows, which the solved sketch map does not carry.
    const liveFeature = sketchCallbacks.getDoc?.()?.features?.find(f => f.id === featureId)
    const liveConstraints = liveFeature?.kind === 'sketch' ? liveFeature.constraints ?? [] : []
    const cid = uniqueConstraintId(liveConstraints, constraintKind)
    // A brep pick began the placement at its projection; a sketch-only
    // placement begins here. Both share the baseline-restoring cancel and the
    // single-entry commit.
    sketchCallbacks.beginPlacement?.()
    const result: unknown = onMutation({
      type: 'add_constraint',
      id: cid,
      featureId, kind: constraintKind, targets,
      ...(displayedNatural !== null && { value: displayedNatural }),
      ...(pos && { pos }),
      ...(sign !== null && { sign }),
      ...(linearAxis && { linear_axis: linearAxis }),
      ...(forcedDriven && { driven: true as const }),
    })
    // The insert takes the gesture's picks with it: the ghost hands over to the
    // real dimension in this same commit, so nothing disappears while the
    // prompt is open.
    set({ dimensionPicks: [], dimensionCursorWorld: null })
    // A refused insert (a duplicate the probe could not see, a stale operand)
    // reports no created id; the gesture goes back to the baseline rather than
    // opening an editor for a row that does not exist. If the applier minted a
    // different id on a collision, the editor addresses the row that landed.
    const created = createdIdsOfResult(result)
    if (created !== null && created.length === 0) {
      get().cancelPlacementGesture()
      return
    }
    const effectiveCid = created !== null && !created.includes(cid) ? (created[0] ?? cid) : cid
    set({ pendingPlacementConstraintId: effectiveCid, pendingPlacementAdopted: false })

    // A directional dimension's Flip side swaps the side the value pins, then
    // commits the placement: the prompt closes on the click, so the gesture
    // must not be left open behind it.
    const directional = constraintKind === 'point_distance_x'
      || constraintKind === 'point_distance_y'
      || constraintKind === 'line_distance'
      || constraintKind === 'angle'
    const onFlip = directional && sign !== null
      ? () => {
        onMutation({ type: 'set_constraint_sign', featureId, constraintId: effectiveCid, sign: -sign })
        get().commitPlacementGesture()
      }
      : undefined

    openDimensionEditor({
      featureId,
      cid: effectiveCid,
      clientPos,
      value: displayedNatural,
      kind: constraintKind,
      // The constraint's own prompt label, the same words a label's
      // double-click shows: the "Dimension value" wording is gone.
      label: dimensionPromptLabel(CONSTRAINT_BY_KIND.get(constraintKind)?.renderKind ?? ''),
      // The freshly placed box states what it measures, the same unit the
      // double-click editor shows. Angle is the only angular dimension kind;
      // every other one (length, point distances, radius, diameter) is a length.
      quantity: constraintKind === 'angle' ? 'angle' : 'length',
      // The first typed length may scale the whole sketch about the document
      // origin, so every entity keeps its proportions and the origin-anchored
      // corner stays put. Only this fresh placement sends the centre; a later
      // double-click edit is a plain value write.
      rescaleAbout: [activeOriginLocal[0], activeOriginLocal[1]],
      onScaled: (factor, centre) => sketchCallbacks.followSketchScale?.(featureId, factor, centre),
      onFlip,
      driven: forcedDriven,
      ...(forcedDriven && { drivenLockHint: DRIVEN_LOCK_HINT }),
      onDrivenChange: (driven) => {
        // A user-chosen reference still lands as one placement entry: the
        // toggle is a field edit on the row the insert just created, inside the
        // same transaction. Its value is the measurement the box was showing,
        // so making the dimension driving again cannot move the sketch.
        return !isRefusedResult(onMutation({
          type: 'set_constraint_driven', featureId, constraintId: effectiveCid, driven,
          ...(displayedNatural !== null && { value: displayedNatural }),
        }))
      },
      placement: {
        onCommit: () => get().commitPlacementGesture(),
        onCancel: () => get().cancelPlacementGesture(),
        // A fresh placement's gesture can be banked by an outside edit too;
        // adopting its own row reopens one before the next live write.
        onBeforeWrite: () => sketchCallbacks.beginPlacement?.({ adopt: [effectiveCid] }),
      },
    })
    // The dimension tool stays armed so the user can place several dims without
    // re-pressing 'd'. They exit explicitly (Escape / different tool / tool
    // button), matching standard CAD behaviour.
  },

  setActivePickField: (field, seedSelection) => {
    // Capture the standing chip mirror before any prior-field teardown clears
    // it: a direct arm must still exclude ids owned by the previous chip, which
    // are its highlight mirror rather than the user's selection.
    const chipOwnedAtEntry = get().chipOwnedSelection
    // Leaving any prior pick: drop its mode and chip-owned mirror. The field is
    // cleared before the pop for the same reason deactivateTool clears the tool:
    // popMode revalidates on an empty stack and an armed pick field with no
    // 'pick' entry is a violation. The chip mirror is cleared before the pop
    // too: repair runs when the stack empties, and it must see a consistent
    // state instead of a transient chip-owned set it would prune with a
    // spurious set().
    const prev = get().activePickField
    if (prev !== null) {
      set({ activePickField: null })
      get().clearChipSelection()
      if (get().modeStack[get().modeStack.length - 1] === 'pick') {
        get().popMode('pick')
      }
    }

    if (field === null) {
      set({ activePickField: null })
      if (devOnly || testMode) validateWithRepair(get, set)
      return
    }

    // Entering a pick abandons any in-flight dimension placement, same as a
    // tool switch: the projections and the inserted constraint were scratch
    // work for that gesture, and leaving them open would let the next unrelated
    // mutation be swallowed as part of it. Cancel it before deactivating the
    // tool so the pending bookkeeping is empty when popMode re-validates the
    // store.
    if (get().pendingBrepProjectionIds.length > 0 || get().pendingPlacementConstraintId !== null) {
      get().cancelPlacementGesture()
    }

    // Entering a pick: deactivate any active tool first. Unguarded, like every
    // other deactivate path: an armed tool always owns the top of the stack (the
    // invariant says so), and a desync is a bug we want popMode to report rather
    // than skip silently.
    deactivateTool(get, set, get().activeTool)

    // Activating a pick field clears the existing normal selection so a stray
    // prior selection is not instantly consumed as a pick. An insert seed is the
    // one exception: write it in the same set as the arm so no subscriber sees
    // the field armed without the selection it is about to consume. Duplicates
    // collapse in first-seen order, and the domain is derived from the seed.
    const seed = new Set<string>()
    if (seedSelection !== undefined) {
      for (const id of seedSelection) {
        if (!chipOwnedAtEntry.has(id)) seed.add(id)
      }
    }
    set({
      activePickField: field,
      activeTool: null,
      drawPoints: [],
      drawHover: null,
      drawSnapRefs: [],
      normalSelection: seed,
      selectedPicks: new Map<string, Set<string>>(),
      chipOwnedSelection: new Set<string>(),
      selectionDomain: deriveSelectionDomain(seed),
    })
    get().pushMode('pick')

    if (devOnly || testMode) {
      validateWithRepair(get, set)
    }
  },

  disarmPickField: (featureId, field) => {
    const active = get().activePickField
    if (active?.featureId !== featureId || active.field !== field) return
    // setActivePickField null clears the chip mirror and pops the pick mode;
    // the normal selection and drag belong to the abandoned gesture too.
    get().setActivePickField(null)
    get().clearNormalSelection()
    get().clearDragState()
  },

  syncChipSelection: (values) => {
    const s = get()
    const nextOwned = new Set(values)
    // Bail if the set hasn't changed to avoid infinite re-render loops when
    // callers pass a fresh array reference each render. This deliberately
    // compares only against chipOwnedSelection: a chip-owned id missing from
    // normalSelection is the re-click toggle-off signal, and the chip's sync
    // effect runs before its host's consumer effect, so healing it here would
    // erase the signal before usePickField ever sees it.
    if (s.chipOwnedSelection.size === nextOwned.size
        && [...s.chipOwnedSelection].every(v => nextOwned.has(v))) {
      return
    }
    const next = new Set(s.normalSelection)
    for (const v of s.chipOwnedSelection) {
      if (!nextOwned.has(v)) next.delete(v)
    }
    for (const v of nextOwned) next.add(v)
    set({
      normalSelection: next,
      chipOwnedSelection: nextOwned,
      selectedPicks: prunePickClaims(s.selectedPicks, next),
      selectionDomain: deriveSelectionDomain(next),
    })
  },

  clearChipSelection: () => {
    const s = get()
    if (s.chipOwnedSelection.size === 0) return
    const next = new Set(s.normalSelection)
    for (const v of s.chipOwnedSelection) next.delete(v)
    set({
      normalSelection: next,
      chipOwnedSelection: new Set(),
      selectedPicks: prunePickClaims(s.selectedPicks, next),
      selectionDomain: deriveSelectionDomain(next),
    })
  },

  // ─── Part FSM + derived viewport state ───

  setRollbackPosition: (pos) => set({ rollbackPosition: pos }),
  setPickBoundary: (pos) => set({ pickBoundary: pos }),
  setEditingFeatureId: (id) => set({ editingFeatureId: id }),
  setViewportDerived: ({ ghostMode, partColors, partStyle }) => set({ ghostMode, partColors, partStyle }),
  setActiveSketchFeatureId: (id) => set({ activeSketchFeatureId: id }),

  restoreHistory: (doc) => {
    // The restored doc is the authority: clamp the bar to its feature list and
    // bring the editor the move consumed down (the undo path used to write
    // these three fields from the adapter; the store owns them now).
    set({
      rollbackPosition: clampRollback(doc),
      pickBoundary: null,
      editingFeatureId: null,
    })
  },

  restoreHistoryInSession: (doc) => {
    // The move stayed inside the open sketch: the editor, its pick boundary and
    // the armed tool keep describing the doc the user is still editing, and
    // only the bar is re-derived. It sits just past the edited feature, the
    // same rule enterEditFeature uses, so the solve rebuilds the sketch's whole
    // prefix and not past it.
    const editingFeatureId = get().editingFeatureId
    const index = editingFeatureId === null
      ? -1
      : (doc.features ?? []).findIndex(feature => feature.id === editingFeatureId)
    set({ rollbackPosition: index >= 0 ? index + 1 : clampRollback(doc) })
  },

  // The base transient sweep, shared with resetTransientState: everything here
  // is document-derived or a gesture, so a restored doc invalidates it.
  // resetSessionTransients keeps the arming (tool, pick field) and the open
  // sketch; the full wipe adds those fields on top.
  resetSessionTransients: () => {
    get().clearDragState()
    get().clearSelectionAndHover()
    set({
      // The gesture belongs to the pre-undo doc, so its points and picks go.
      // Neither arming is touched here: the tool keeps being the tool and a
      // pick field keeps being the field, because both describe the open
      // session, not the document content the move replaced. Dropping the pick
      // field would read to the page as an abandoned pick and cancel the very
      // session the move was told to keep.
      drawPoints: [],
      drawHover: null,
      drawSnapRefs: [],
      dimensionPicks: [],
      dimensionCursorWorld: null,
      splitPreview: null,
      splitPending: null,
      trimPreview: null,
      extendPreview: null,
      pendingBrepProjectionIds: [],
      pendingPlacementConstraintId: null,
      pendingPlacementAdopted: false,
      // Derived from the open document, so it belongs to the wipe for the same
      // reason the selection does: a remount or a fresh harness must not read
      // the previous document's entity kinds.
      entityKindMap: {},
      constructionEntityKeys: new Set(),
      faceProjectionMemberKeys: new Set(),
      filletCornerMap: {},
    })
  },

  resetEditorState: () => set({ ...DEFAULT_EDITOR_STATE }),
}))
