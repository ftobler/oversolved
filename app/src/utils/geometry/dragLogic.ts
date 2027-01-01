// PURE LOGIC -- no Three.js, no React refs, no R3F hooks.
// This file must be importable in a plain vitest test without a DOM.
// See docs/viewport.md "Layer Contracts" and feature/feature_headless_viewport.md.
import type { Mutation } from '@/types/cad'
import type { DragMember, VertexOrEdgeDrag } from '@/types/drag'
import type { SnapTarget, SnapCandidate, EntityCandidate } from '@/utils/geometry/snapDetection'
import type { CircleDragMode } from '@/kernel/features/circleDragMode'
import { findSnapTarget, collectEntityCandidatesFlat } from '@/utils/geometry/snapDetection'
import { isPureClick, CLICK_THRESHOLD_PX } from '@/utils/pointerAbstraction'
import { planProjectedOperand, type PlannedProjection, type RecordedProjection } from '@/tools/operandProjection'
import { brepOperandProblem } from '@/utils/constraintProblems'
import { VERTEX_POINT_KEY_SUFFIXES } from '@/types/vertexKeys'
import { resolveVertexRef } from '@/types/vertexRef'

// Drag snap radii in screen pixels. The vertex pull zone is deliberately larger
// than the entity body's: dragging near an endpoint must always catch the
// vertex, never the curve under it. Both are plain pixel sizes, computed here
// because the snap math is the only consumer.
export const DRAG_SNAP_VERTEX_RADIUS_PX = 20
export const DRAG_SNAP_ENTITY_RADIUS_PX = 8

export interface DragMoveResult {
  snapTarget: SnapTarget | null
  // Effective position for this frame (snap > raw cursor).
  effectivePosition: [number, number]
}

/** The snap candidates one drag must ignore. A vertex drag's point group moves
 *  with the dragged vertex. An entity that owns one of those points passes
 *  through the dragged point by construction (its partner coincides with it), so
 *  a snap onto that body pulls the point back onto a line it already lies on and
 *  only authors a rank-redundant point-on-line row (the twist-state bug). The
 *  same holds for an entity a constraint already pins the dragged point to. */
export interface DragSnapSkips {
  // Composite vertex ids that move with the dragged point group (exact match).
  vertexIds: Set<string>
  // `featureId:entityId` values for the entity candidates.
  entityIds: Set<string>
}

/** The constraint fields the skip scan reads: the pair refs and the midpoint's
 *  semantic line/point pair. */
type SnapConstraintRow = {
  kind?: string
  a?: unknown
  b?: unknown
  line?: unknown
  point?: unknown
}

const compositeVertexId = (featureId: string, entityId: string, vertexKey: string) =>
  `vertex:${featureId}:${entityId}:${vertexKey}`

const isAnchorMember = (drag: VertexOrEdgeDrag, member: DragMember): boolean =>
  member.entityId === drag.entityId && member.vertexKey === drag.vertexKey

/** Every real member of the pressed point group, including held/projected
 *  members that cannot be written. Snap skips and the drag preview follow the
 *  whole group even when only a subset is writable. */
function fullPointGroupMembers(drag: VertexOrEdgeDrag): DragMember[] {
  const raw = drag.pointGroupMembers !== undefined && drag.pointGroupMembers.length > 0
    ? drag.pointGroupMembers
    : drag.pointMembers
  const members = (raw ?? []).filter(m => m.vertexKey !== 'edge')
  const out: DragMember[] = []
  const seen = new Set<string>()
  const push = (member: DragMember): void => {
    const key = `${member.entityId}\u0000${member.vertexKey}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(member)
  }
  if (!members.some(m => isAnchorMember(drag, m))) {
    push({ entityId: drag.entityId, vertexKey: drag.vertexKey })
  }
  for (const member of members) push(member)
  return out
}

/** Collect the local entity ids a constraint row names so `resolveVertexRef` can
 *  read both the object and string ref forms. The full bare `$<eid>` is always a
 *  candidate so a whole-entity id ending in a vertex key (e.g. `$blend`) is not
 *  split; a `$<eid><key>` vertex ref also contributes its stripped entity id. */
function knownEntityIds(
  constraints: ReadonlyArray<SnapConstraintRow> | undefined,
  featureId: string,
  drag: VertexOrEdgeDrag,
): Set<string> {
  const known = new Set<string>([drag.entityId])
  const strong = new Set<string>([drag.entityId])
  for (const member of fullPointGroupMembers(drag)) {
    known.add(member.entityId)
    strong.add(member.entityId)
  }
  // Object-form refs and qualified composite refs name their entity directly.
  for (const c of constraints ?? []) {
    for (const ref of [c.a, c.b, c.line, c.point]) {
      if (ref && typeof ref === 'object') {
        const entity = (ref as { entity?: unknown }).entity
        if (typeof entity === 'string') {
          known.add(entity)
          strong.add(entity)
        }
        continue
      }
      if (typeof ref !== 'string') continue
      const parts = ref.split(':')
      if (parts[1] !== featureId) continue
      if ((parts[0] === 'vertex' || parts[0] === 'entity') && parts[2] !== undefined) {
        known.add(parts[2])
        strong.add(parts[2])
      }
    }
  }
  const addRef = (ref: unknown): void => {
    if (typeof ref !== 'string' || !ref.startsWith('$')) return
    const bare = ref.slice(1)
    if (bare.length === 0) return
    const split: string[] = []
    for (const key of VERTEX_POINT_KEY_SUFFIXES) {
      if (bare.length > key.length && bare.endsWith(key)) {
        split.push(bare.slice(0, bare.length - key.length))
      }
    }
    // A known entity with this whole id wins as resolveVertexRef's wire-format
    // rule says. Otherwise a stripped id already known from the drag group is
    // the vertex ref; adding the whole bare id there would shadow it.
    if (strong.has(bare)) {
      known.add(bare)
      return
    }
    const knownSplit = split.filter(prefix => strong.has(prefix))
    if (knownSplit.length > 0) {
      for (const prefix of knownSplit) known.add(prefix)
      return
    }
    known.add(bare)
    for (const prefix of split) known.add(prefix)
  }
  for (const c of constraints ?? []) {
    addRef(c.a)
    addRef(c.b)
    addRef(c.line)
    addRef(c.point)
  }
  return known
}

/** What a vertex drag must exclude from snapping. The dragged entity is always
 *  out; so is every entity owning a vertex of the dragged point group, because
 *  that line passes through the dragged point and the snap would author a row
 *  already implied by the group's coincidence. */
export function dragSnapSkips(
  constraints: ReadonlyArray<SnapConstraintRow> | undefined,
  featureId: string,
  drag: VertexOrEdgeDrag,
): DragSnapSkips {
  const vertexIds = new Set<string>()
  const entityIds = new Set<string>()
  // Edge drags never snap, so they have nothing to exclude.
  if (drag.type !== 'vertex') return { vertexIds, entityIds }
  entityIds.add(`${featureId}:${drag.entityId}`)
  const anchorId = compositeVertexId(featureId, drag.entityId, drag.vertexKey)
  vertexIds.add(anchorId)
  // Skip every member of the full point group, including held/projected
  // members omitted from the writable commit list; otherwise the drag can snap
  // onto a partner that moves with it or is pinned in place.
  for (const member of fullPointGroupMembers(drag)) {
    vertexIds.add(compositeVertexId(featureId, member.entityId, member.vertexKey))
    entityIds.add(`${featureId}:${member.entityId}`)
  }
  // A row that pins one point onto a whole entity means the dragged point is
  // already on that body, so snapping there adds nothing. `coincident` and
  // `colinear` (point + line) lower to the same point-on-line row; a midpoint's
  // line/point form pins the line's midpoint to the point, so the point is on
  // that line too. A line-on-line colinear names no point and is ignored.
  const known = knownEntityIds(constraints, featureId, drag)
  const holdLineOf = (pointRef: unknown, lineRef: unknown) => {
    const point = resolveVertexRef(known, pointRef)
    const line = resolveVertexRef(known, lineRef)
    if (point?.point === undefined || line === null || line.point !== undefined) return
    if (!vertexIds.has(compositeVertexId(featureId, point.entity, point.point))) return
    entityIds.add(`${featureId}:${line.entity}`)
  }
  for (const c of constraints ?? []) {
    if (c.kind === 'coincident' || c.kind === 'colinear') {
      holdLineOf(c.a, c.b)
      holdLineOf(c.b, c.a)
    } else if (c.kind === 'midpoint') {
      holdLineOf(c.point, c.line)
    }
  }
  return { vertexIds, entityIds }
}

/** Determine whether a pending drag should transition to active drag.
 *  Returns true when pixel movement equals or exceeds CLICK_THRESHOLD_PX. */
export function shouldActivateDrag(
  startClient: readonly [number, number],
  currentClient: readonly [number, number],
): boolean {
  return Math.hypot(currentClient[0] - startClient[0], currentClient[1] - startClient[1]) >= CLICK_THRESHOLD_PX
}

/** True when the document holds every element the drag would move: an edge drag
 *  on a held entity, or a group whose every member is held. The preview stays
 *  frozen then (the fallback and the WASM solve both hold the entity), so the
 *  release must commit nothing rather than record a dead translate. A mixed
 *  group is not held: its free members still move. A vertex drag is never
 *  dropped: a fixed point can still be pivoted about by the live solver, and
 *  its preview is that solve, not the whole-entity translation. */
export function dragIsHeld(drag: VertexOrEdgeDrag, held: ReadonlySet<string>): boolean {
  if (drag.group && drag.group.length > 1) {
    return drag.group.every(member => held.has(member.entityId))
  }
  return drag.type === 'edge' && held.has(drag.entityId)
}

/** Compute snap target and effective position for the current drag.
 *  pixelsPerUnit = p2w(camera) -- the caller extracts this from Three.js and passes it in as
 *  a plain number so this function has zero Three.js dependencies.
 *
 *  vertexCandidates and entityCandidates are the pre-built flat arrays from the adapter layer.
 *  `skips` is dragSnapSkips' verdict: the point group's vertices and the entity
 *  bodies the drag must not latch onto. The dragged entity's own vertices stay
 *  out too, so a drag cannot snap onto the other end of the line it is moving. */
export function computeDragMove(
  localPoint: readonly [number, number],
  vertexCandidates: SnapCandidate[],
  entityCandidates: EntityCandidate[],
  skips: DragSnapSkips,
  drag: VertexOrEdgeDrag,
  pixelsPerUnit: number,
): DragMoveResult {
  const [x, y] = localPoint

  if (drag.type !== 'vertex' || drag.group) {
    // Edge drag and any group drag: no snap. A group is a translation of
    // several members, and snapping one vertex of it to a point is a different
    // gesture (the plain vertex drag) that would also author a constraint the
    // rest of the group does not share.
    return {
      snapTarget: null,
      effectivePosition: [x, y],
    }
  }

  // Snap detection
  const ownEntity = `:${drag.featureId}:${drag.entityId}:`
  const filteredVertices = vertexCandidates.filter(t =>
    !skips.vertexIds.has(t.id) && !t.id.includes(ownEntity))
  const filteredEntities = collectEntityCandidatesFlat(entityCandidates, skips.entityIds)
  const snapTarget = findSnapTarget(
    filteredVertices,
    filteredEntities,
    'vertex',
    x, y,
    DRAG_SNAP_VERTEX_RADIUS_PX * pixelsPerUnit,
    DRAG_SNAP_ENTITY_RADIUS_PX * pixelsPerUnit,
  )
  const snapPosition: [number, number] | null = snapTarget?.position ?? null

  return {
    snapTarget,
    effectivePosition: snapPosition ?? [x, y],
  }
}

/** The single anchor mutation for one drag (no point-group siblings). Returns
 *  null for a pure click or for a locked/radiusless edge outcome. */
export function computeDragMutation(
  endClient: readonly [number, number],
  drag: VertexOrEdgeDrag,
  snapTarget: SnapTarget | null,
  lastDragSolve?: { featureId: string; geometry?: Record<string, number[]>; mode?: CircleDragMode } | null,
): Mutation | null {
  // Click-vs-drag: pixel distance from pointer-down to pointer-up
  if (isPureClick(drag.startClient, endClient)) return null

  const solvedGeometry =
    lastDragSolve && lastDragSolve.featureId === drag.featureId
      ? lastDragSolve.geometry
      : undefined

  // A drag that started on a selected element moves the whole selection by the
  // cursor delta. This comes before the snap branches on purpose: a group drag
  // authors no constraint, and one group is one undo entry. A latched locked
  // group (every member fixed or projected) commits nothing, exactly as a locked
  // circle does, so no junk undo entry is recorded.
  if (drag.group && drag.group.length > 1) {
    const lastForFeature =
      lastDragSolve && lastDragSolve.featureId === drag.featureId ? lastDragSolve : undefined
    if (lastForFeature?.mode === 'locked') return null
    const delta: [number, number] = [
      drag.currentWorld[0] - drag.startWorld[0],
      drag.currentWorld[1] - drag.startWorld[1],
    ]
    return { type: 'move_sketch_group', featureId: drag.featureId, members: drag.group, delta, solvedGeometry }
  }

  if (drag.type === 'edge') {
    // The mode is resolved once at drag activation and latched for the gesture;
    // it rides along on the last drag-solve entry published by the rAF loop.
    // A mode published for a different feature (stale registry) is ignored, as
    // the absent-mode case below is -- the guard is the featureId match.
    const lastForFeature =
      lastDragSolve && lastDragSolve.featureId === drag.featureId ? lastDragSolve : undefined

    // Locked: neither the centre nor the radius can move. Emit nothing, so no
    // mutation commits and no undo entry is recorded (closes the junk-undo bug
    // for a fully constrained circle drag).
    if (lastForFeature?.mode === 'locked') return null

    // Radius (centre pinned): resize the circle to the solved radius. The radius
    // is read from the last drag frame's solved geometry, which already reflects
    // the rim-follows-cursor solve.
    if (lastForFeature?.mode === 'radius') {
      const radius = solvedGeometry ? solvedGeometry[drag.entityId]?.[2] : undefined
      if (radius === undefined) return null
      return { type: 'resize_circle', featureId: drag.featureId, entityId: drag.entityId, radius, solvedGeometry }
    }

    // Translate (mode 'translate' or absent, the default for every other kind):
    // translate the whole entity by the cursor delta.
    const delta: [number, number] = [
      drag.currentWorld[0] - drag.startWorld[0],
      drag.currentWorld[1] - drag.startWorld[1],
    ]
    return { type: 'move_entity', featureId: drag.featureId, entityId: drag.entityId, delta, solvedGeometry }
  }

  if (snapTarget?.partSource) {
    // A body snap without the projection context is the position-only fallback.
    // The prod commit goes through computeDragMutations, which plans it.
    return {
      type: 'move_vertex',
      featureId: drag.featureId,
      entityId: drag.entityId,
      vertexKey: drag.vertexKey,
      to: snapTarget.position,
      solvedGeometry,
    }
  }

  if (snapTarget?.kind === 'vertex') {
    return {
      type: 'move_vertex_with_constraint',
      featureId: drag.featureId,
      entityId: drag.entityId,
      vertexKey: drag.vertexKey,
      to: snapTarget.position,
      constraintKind: snapTarget.constraintKind,
      snapVertexId: snapTarget.vertexId,
      solvedGeometry,
    }
  }

  if (snapTarget?.kind === 'entity') {
    return {
      type: 'move_vertex_with_constraint',
      featureId: drag.featureId,
      entityId: drag.entityId,
      vertexKey: drag.vertexKey,
      to: snapTarget.position,
      constraintKind: snapTarget.constraintKind,
      snapEntityRef: snapTarget.entityRef,
      solvedGeometry,
    }
  }

  return {
    type: 'move_vertex',
    featureId: drag.featureId,
    entityId: drag.entityId,
    vertexKey: drag.vertexKey,
    to: drag.currentWorld,
    solvedGeometry,
  }
}

/** What a body snap release needs to plan the projection it binds to: the
 *  sketch's recorded projections (reuse), the id source, and the pending plans
 *  of an earlier release in the same gesture. */
export interface DragSnapPlanContext {
  recorded?: readonly RecordedProjection[]
  pending?: PlannedProjection[]
  newEntityId: () => string
}

/** The anchor mutation(s) a drag release commits, including the planned body
 *  projection when the snap needs one. */
function anchorDragMutations(
  endClient: readonly [number, number],
  drag: VertexOrEdgeDrag,
  snapTarget: SnapTarget | null,
  lastDragSolve: { featureId: string; geometry?: Record<string, number[]>; mode?: CircleDragMode } | null | undefined,
  plan: DragSnapPlanContext | undefined,
): Mutation[] {
  const source = snapTarget?.partSource
  if (!source || drag.type !== 'vertex' || drag.group) {
    const single = computeDragMutation(endClient, drag, snapTarget, lastDragSolve)
    return single === null ? [] : [single]
  }
  const solvedGeometry = lastDragSolve && lastDragSolve.featureId === drag.featureId
    ? lastDragSolve.geometry
    : undefined
  const plain: Mutation = {
    type: 'move_vertex',
    featureId: drag.featureId,
    entityId: drag.entityId,
    vertexKey: drag.vertexKey,
    to: snapTarget.position,
    solvedGeometry,
  }
  const vertexRole = source.role === 'point'
  // The snap states "same point" or "on that curve": coincident both ways. A
  // body pick that cannot take it moves the point without a row instead.
  if (plan === undefined
    || brepOperandProblem('coincident', [
      { source: 'body', kind: source.role === 'line' ? source.kind : 'point' },
      { source: 'sketch', kind: 'point' },
    ]) !== null) {
    return [plain]
  }
  const projected = planProjectedOperand({
    query: source.query,
    featureId: drag.featureId,
    sketch: null,
    recorded: plan.recorded,
    pending: plan.pending,
    isVertexPick: vertexRole,
    projectedKind: vertexRole ? null : source.kind,
    newEntityId: plan.newEntityId,
  })
  plan.pending?.push(projected)
  // A centre snap names the projected circle's centre vertex; a vertex or edge
  // snap names the projected point's xy or the projected entity itself.
  const target = source.role === 'center'
    ? `${projected.target.replace(/^entity:/, 'vertex:')}:center`
    : projected.target
  const move: Mutation = {
    type: 'move_vertex_with_constraint',
    featureId: drag.featureId,
    entityId: drag.entityId,
    vertexKey: drag.vertexKey,
    to: snapTarget.position,
    constraintKind: 'coincident',
    ...(source.role === 'line' ? { snapEntityRef: target } : { snapVertexId: target }),
    solvedGeometry,
  }
  return [...projected.mutations, move]
}

/**
 * The mutations a drag release commits. A point-group drag moves every writable
 * member to the same target: the anchor mutation (which may carry the one snap
 * constraint) plus a plain `move_vertex` for every other member. A snap onto
 * body geometry additionally plans its projection, one undo entry for the whole
 * release. A snap the applicability rule refuses, or one the caller cannot plan,
 * still moves the point (position only) and authors nothing; a drag never fails.
 *
 * The solved drag frame is attached to the first mutation that can adopt it
 * (the anchor move), never to the later member moves: `adopt_solved_frame`
 * rewrites every entity from the frame, so re-attaching it after a member's
 * target was written would erase that target on the next mutation.
 */
export function computeDragMutations(
  endClient: readonly [number, number],
  drag: VertexOrEdgeDrag,
  snapTarget: SnapTarget | null,
  lastDragSolve?: { featureId: string; geometry?: Record<string, number[]>; mode?: CircleDragMode } | null,
  plan?: DragSnapPlanContext,
): Mutation[] {
  if (isPureClick(drag.startClient, endClient)) return []
  if (drag.group && drag.group.length > 1) {
    return anchorDragMutations(endClient, drag, snapTarget, lastDragSolve, plan)
  }
  if (drag.type !== 'vertex') {
    return anchorDragMutations(endClient, drag, snapTarget, lastDragSolve, plan)
  }

  const target: [number, number] = snapTarget ? snapTarget.position : drag.currentWorld
  const hasPointList = drag.pointMembers !== undefined
  const members: DragMember[] = hasPointList
    ? drag.pointMembers!
    : [{ entityId: drag.entityId, vertexKey: drag.vertexKey }]
  const seen = new Set<string>()
  const uniqueMembers: DragMember[] = []
  for (const member of members) {
    if (member.vertexKey === 'edge') continue
    const key = `${member.entityId}\u0000${member.vertexKey}`
    if (seen.has(key)) continue
    seen.add(key)
    uniqueMembers.push(member)
  }
  // All members held/projected: nothing is writable, so the release commits
  // nothing rather than writing a held point.
  if (hasPointList && uniqueMembers.length === 0) return []
  const pressedAnchorIncluded = !hasPointList || uniqueMembers.some(m => isAnchorMember(drag, m))
  // When the pressed anchor is held/projected and omitted from the writable
  // list, the canonical writable member carries the snap constraint and the
  // anchor position for the release, instead of silently dropping the snap.
  const effectiveAnchor: DragMember = pressedAnchorIncluded
    ? { entityId: drag.entityId, vertexKey: drag.vertexKey }
    : uniqueMembers[0]
  const effectiveDrag: VertexOrEdgeDrag = pressedAnchorIncluded
    ? drag
    : {
      ...drag,
      entityId: effectiveAnchor.entityId,
      vertexKey: effectiveAnchor.vertexKey,
      vertexId: compositeVertexId(drag.featureId, effectiveAnchor.entityId, effectiveAnchor.vertexKey),
    }
  const extras = uniqueMembers.filter(m =>
    !(m.entityId === effectiveAnchor.entityId && m.vertexKey === effectiveAnchor.vertexKey))

  const mutations: Mutation[] = []
  mutations.push(...anchorDragMutations(endClient, effectiveDrag, snapTarget, lastDragSolve, plan))
  const solvedGeometry = lastDragSolve && lastDragSolve.featureId === drag.featureId
    ? lastDragSolve.geometry
    : undefined
  let adoptedFrame = mutations.some(m =>
    m.type === 'move_vertex' || m.type === 'move_vertex_with_constraint' || m.type === 'move_entity'
    || m.type === 'resize_circle' || m.type === 'move_sketch_group')
  for (const member of extras) {
    const plain: Mutation = {
      type: 'move_vertex',
      featureId: drag.featureId,
      entityId: member.entityId,
      vertexKey: member.vertexKey,
      to: target,
    }
    if (!adoptedFrame && solvedGeometry !== undefined) {
      plain.solvedGeometry = solvedGeometry
      adoptedFrame = true
    }
    mutations.push(plain)
  }
  return mutations
}
