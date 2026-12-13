// The reveal clock behind a constraint tile grid, one clock per joint. Pure: no
// React, no three.js, no timers. The hook next door owns the single timeout and
// feeds this machine, so the reveal rule keeps passing its tests with the
// Viewport deleted.
//
// A joint is the unit: every tile anchored at one point shows and hides
// together. A clock moves through three phases:
//
//   sourceEnter          500 ms           leave / tileLeave      3000 ms
//   ------------> pending ---------> held ---------------------> idle
//                  |                  ^  <---- tileEnter/sourceEnter
//                  | leave            |
//                  +-----------------> idle     (cancel before the show)
//
// "held" means the pointer rests on a source (the geometry) or on one of the
// joint's tiles, so a user who keeps hovering never loses the tiles. A joint
// with no entry is idle and its grid is not mounted at all.
export const TILE_SHOW_DELAY_MS = 500
export const TILE_HIDE_DELAY_MS = 3000

export type TileRevealPhase = 'showPending' | 'held' | 'counting'

export interface TileRevealEntry {
  phase: TileRevealPhase
  // When the clock next acts: the show deadline while pending, the hide
  // deadline while counting. A held joint has none.
  deadline: number | null
}

export interface TileRevealState {
  readonly joints: ReadonlyMap<string, TileRevealEntry>
}

export type TileRevealEvent =
  | { type: 'sourceEnter'; joint: string; now: number }
  | { type: 'sourceLeave'; joint: string; now: number }
  | { type: 'tileEnter'; joint: string; now: number }
  | { type: 'tileLeave'; joint: string; now: number }
  /** A selection holds the joint: show it at once, no 500 ms wait, because a
   *  tap on a touch screen cannot hover first. */
  | { type: 'hold'; joint: string; now: number }
  | { type: 'tick'; now: number }
  | { type: 'reset' }

export function createTileReveal(): TileRevealState {
  return { joints: new Map() }
}

function put(state: TileRevealState, joint: string, entry: TileRevealEntry): TileRevealState {
  const joints = new Map(state.joints)
  joints.set(joint, entry)
  return { joints }
}

function drop(state: TileRevealState, joint: string): TileRevealState {
  if (!state.joints.has(joint)) return state
  const joints = new Map(state.joints)
  joints.delete(joint)
  return { joints }
}

function entryFor(state: TileRevealState, joint: string): TileRevealEntry | undefined {
  return state.joints.get(joint)
}

/** Apply one input event and return the next state. Unchanged states keep their
 *  identity, so the hook's timeout effect only re-runs when a clock moved. */
export function tileRevealStep(state: TileRevealState, event: TileRevealEvent): TileRevealState {
  switch (event.type) {
    case 'reset':
      return state.joints.size === 0 ? state : createTileReveal()

    case 'tick': {
      let next = state
      for (const [joint, entry] of state.joints) {
        if (entry.deadline === null || event.now < entry.deadline) continue
        // The show deadline always lands in held: a pointer that had left every
        // source would have cancelled the pending entry instead.
        if (entry.phase === 'showPending') next = put(next, joint, { phase: 'held', deadline: null })
        else if (entry.phase === 'counting') next = drop(next, joint)
      }
      return next
    }

    case 'sourceEnter': {
      const entry = entryFor(state, event.joint)
      if (!entry) return put(state, event.joint, { phase: 'showPending', deadline: event.now + TILE_SHOW_DELAY_MS })
      // A second source of the same joint, or a return during the 500 ms, leaves
      // the show deadline standing: mousing along a line must not postpone it.
      if (entry.phase === 'showPending' || entry.phase === 'held') return state
      return put(state, event.joint, { phase: 'held', deadline: null })
    }

    case 'sourceLeave': {
      const entry = entryFor(state, event.joint)
      if (!entry) return state
      if (entry.phase === 'showPending') return drop(state, event.joint)
      if (entry.phase === 'counting') return state
      return put(state, event.joint, { phase: 'counting', deadline: event.now + TILE_HIDE_DELAY_MS })
    }

    case 'tileEnter': {
      const entry = entryFor(state, event.joint)
      if (!entry) return state
      if (entry.phase === 'held') return state
      return put(state, event.joint, { phase: 'held', deadline: null })
    }

    case 'hold': {
      const entry = entryFor(state, event.joint)
      if (entry?.phase === 'held') return state
      return put(state, event.joint, { phase: 'held', deadline: null })
    }

    case 'tileLeave': {
      const entry = entryFor(state, event.joint)
      if (!entry) return state
      if (entry.phase === 'showPending') return state
      // Leaving a tile always starts a fresh 3000 ms, whether the clock was
      // running or we were held.
      return put(state, event.joint, { phase: 'counting', deadline: event.now + TILE_HIDE_DELAY_MS })
    }
  }
}

/** The joints whose grid is mounted: pending joints are not drawn. */
export function visibleTileJoints(state: TileRevealState): ReadonlySet<string> {
  const visible = new Set<string>()
  for (const [joint, entry] of state.joints) {
    if (entry.phase !== 'showPending') visible.add(joint)
  }
  return visible
}

/** The earliest moment the clock next acts, or null when every joint rests. */
export function nextTileDeadline(state: TileRevealState): number | null {
  let next: number | null = null
  for (const entry of state.joints.values()) {
    if (entry.deadline === null) continue
    if (next === null || entry.deadline < next) next = entry.deadline
  }
  return next
}

// ─── source id mapping ───
// The canvas and a tile spell one entity differently: the hover store holds
// `entity:<feature>:<id>` and `vertex:<feature>:<id>:<key>`, while a tile's
// highlightIds hold `<id>` and `<id>:<key>`. One helper converts each spelling
// into the bare ids a joint's source set is built from, so no component
// compares raw strings.

export interface JointSources {
  entityIds: ReadonlySet<string>
  vertexIds: ReadonlySet<string>
  // The hovered vertex's position, so a joint anchored on it counts as that
  // vertex's joint even when its highlight set names only the whole entity.
  anchor: readonly [number, number] | null
}

function emptySources(): { entityIds: Set<string>; vertexIds: Set<string>; anchor: readonly [number, number] | null } {
  return { entityIds: new Set(), vertexIds: new Set(), anchor: null }
}

function addCanvasId(featureId: string, id: string, sources: ReturnType<typeof emptySources>): void {
  const entityPrefix = `entity:${featureId}:`
  const vertexPrefix = `vertex:${featureId}:`
  if (id.startsWith(entityPrefix)) {
    sources.entityIds.add(id.slice(entityPrefix.length))
    return
  }
  if (!id.startsWith(vertexPrefix)) return  // a constraint id names no geometry of its own
  const rest = id.slice(vertexPrefix.length)
  // An entity id may itself hold a colon; the vertex key never does, so the
  // last separator is the only one that splits the two.
  const cut = rest.lastIndexOf(':')
  if (cut <= 0) return
  const entityId = rest.slice(0, cut)
  const vertexKey = rest.slice(cut + 1)
  sources.entityIds.add(entityId)
  sources.vertexIds.add(`${entityId}:${vertexKey}`)
}

/** What the canvas hover currently points at, in joint source spelling. */
export function canvasHoverSources(
  featureId: string,
  hoveredSelectionId: string | null,
  hoveredVertexId: string | null,
  hoveredVertexPosition: readonly [number, number] | null,
): JointSources {
  const sources = emptySources()
  if (hoveredSelectionId) addCanvasId(featureId, hoveredSelectionId, sources)
  if (hoveredVertexId) {
    addCanvasId(featureId, hoveredVertexId, sources)
    // A vertex of another sketch (or a stale hover of this one) must not reveal
    // a joint that happens to be anchored at the same point.
    if (hoveredVertexId.startsWith(`vertex:${featureId}:`)) sources.anchor = hoveredVertexPosition
  }
  return sources
}

/** What a normal selection holds, in joint source spelling. Constraint ids are
 *  ignored here: a selected constraint is matched by its own key instead. */
export function selectionSources(featureId: string, selection: ReadonlySet<string>): JointSources {
  const sources = emptySources()
  for (const id of selection) addCanvasId(featureId, id, sources)
  return sources
}

/** The constraint ids a normal selection holds, without the `constraint:<feature>:`
 *  prefix, ready to match a tile's key. */
export function selectedConstraintKeys(featureId: string, selection: ReadonlySet<string>): Set<string> {
  const prefix = `constraint:${featureId}:`
  const keys = new Set<string>()
  for (const id of selection) {
    if (id.startsWith(prefix)) keys.add(id.slice(prefix.length))
  }
  return keys
}

export interface HighlightIds {
  entityIds: string[]
  vertexIds: string[]
}

/**
 * A joint's source set from its tiles' highlightIds plus the entities at its
 * anchor. A highlight id is a vertex marker when it is not itself a sketch row
 * and carries a colon, so the owning entity keeps the joint reachable from the
 * line as well as from the point.
 */
export function jointSourceIds(
  highlightIds: readonly string[],
  anchorEntityIds: readonly string[],
  isSketchEntity: (id: string) => boolean,
): HighlightIds {
  const entityIds = new Set(anchorEntityIds)
  const vertexIds = new Set<string>()
  for (const id of highlightIds) {
    if (isSketchEntity(id)) {
      entityIds.add(id)
      continue
    }
    const cut = id.lastIndexOf(':')
    if (cut > 0) {
      entityIds.add(id.slice(0, cut))
      vertexIds.add(id)
    } else {
      entityIds.add(id)
    }
  }
  return { entityIds: [...entityIds], vertexIds: [...vertexIds] }
}

export interface TileRevealJoint {
  key: string
  entityIds: readonly string[]
  vertexIds: readonly string[]
  at: readonly [number, number]
}

const ANCHOR_DECIMALS = 1000

function sameAnchor(a: readonly [number, number], b: readonly [number, number]): boolean {
  return Math.round(a[0] * ANCHOR_DECIMALS) === Math.round(b[0] * ANCHOR_DECIMALS)
    && Math.round(a[1] * ANCHOR_DECIMALS) === Math.round(b[1] * ANCHOR_DECIMALS)
}

/** Whether any of this joint's sources is live in `sources`. */
export function jointHasSource(joint: TileRevealJoint, sources: JointSources): boolean {
  if (joint.entityIds.some(id => sources.entityIds.has(id))) return true
  if (joint.vertexIds.some(id => sources.vertexIds.has(id))) return true
  return sources.anchor !== null && sameAnchor(joint.at, sources.anchor)
}
