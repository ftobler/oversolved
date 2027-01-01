// Stage 7.5: what the assembly draws when the cursor rests on an entity.
//
// Anchor counts are high: a cube carries 54 across its 6 faces once its edges
// and corners are counted, so anchors are never all-rendered. Nothing is drawn
// by default; hovering an entity reveals every reference it offers around it
// (the reveal table: a face's own anchor plus its boundary edges and corners, an
// edge's own anchors plus its ends), which is a superset of the pixel's own-ref
// candidates. Holding Shift latches that drawn set in place so the cursor can
// travel to one orb and click it, and what is drawn can be clicked; unlatched,
// the default candidate (the first ref a plain click commits) wears the same
// hover cue the latched orb under the cursor gets.
//
// Pure: no three.js, no store, no ID buffer. It maps resolver-ordered entity
// hits to positioned anchor balls through a posed anchor table: the viewport
// poses the solve's part-local anchors at the drawn pose (kernel/anchorPose.ts).

import type { AnchorPose } from '@/kernel/partBundle'
import { anchorIdByDescriptor, anchorKindHasAxis } from '@/kernel/partBundle'
import type { MateAnchorDescriptor, MateRef } from '@/types/cad'
import {
  refKey,
  resolveRevealCandidates,
  type EntityMateRefs,
} from '@/utils/anchorCandidates'
import { ASSEMBLY_BUILTIN_ANCHORS, ASSEMBLY_HANDLE } from '@/utils/assemblyBuiltins'
import { cross, dot, normalize } from '@/utils/gizmoMath'
import type { Vec3 } from '@/utils/transform3d'

/** Part handle -> anchor id -> pose, including the assembly's own frame. */
export type AnchorTable = Record<string, Record<string, AnchorPose>>

/** Part handle -> anchor id -> the descriptor that id was minted from. */
export type AnchorDescriptorTable = Record<string, Record<string, MateAnchorDescriptor>>

export interface AnchorGizmo {
  // Stable per-reference key: `refKey`, so a borrowed axis source is part of it.
  key: string
  ref: MateRef
  point: Vec3
  // Primary axis first, then the two derived display axes.
  axes: [Vec3, Vec3, Vec3]
  // Whether the ball's light octants draw in the aimed colour rather than the
  // rest grey: an armed chip's aimed candidate, or a reference an open mate
  // editor has already committed. That colour is the selected one unless slot
  // is B.
  aimed: boolean
  // The mate reference slot this orb belongs to: an aimed A ball's light
  // octants take the editing pink, B's the violet-blue COLOR_MATE_REF_B.
  // Absent outside the mate editor.
  slot?: 'a' | 'b'
}

/**
 * The part anchors plus the assembly's static built-in frame, under the
 * reserved handle. Folding them into one table is what lets the pick and render
 * paths stay ignorant of which side of `ASSEMBLY_HANDLE` a reference came from.
 */
export function buildAnchorTable(partAnchors: Record<string, Record<string, AnchorPose>>): AnchorTable {
  return { ...partAnchors, [ASSEMBLY_HANDLE]: ASSEMBLY_BUILTIN_ANCHORS }
}

/**
 * The id a reference resolves to in the current table: its own id when the
 * table carries it, else the id its descriptor re-finds (a persisted ref whose
 * anchor was re-minted after its geom_hash moved). Undefined when neither names
 * a live anchor, which is also the stale-ref case.
 */
export function resolvedAnchorId(
  table: Readonly<AnchorTable>,
  ref: MateRef,
  descriptors?: Readonly<AnchorDescriptorTable>,
): string | undefined {
  if (table[ref.part]?.[ref.anchor]) return ref.anchor
  if (!ref.anchor_descriptor || !descriptors) return undefined
  const id = anchorIdByDescriptor(descriptors[ref.part] ?? {}, ref.anchor_descriptor)
  return id !== undefined && table[ref.part]?.[id] ? id : undefined
}

/**
 * The pose a reference names. A direct id hit is the normal path. When the id
 * misses (a persisted ref whose anchor was re-minted after its geom_hash moved)
 * and the ref carries a descriptor, re-find the current id by descriptor and
 * index the table with that. `descriptors` is the solve's authoring-only table,
 * keyed like the anchor table; without it a stale ref degrades to no gizmo
 * rather than a gizmo at the origin.
 */
export function lookupAnchor(
  table: Readonly<AnchorTable>,
  ref: MateRef,
  descriptors?: Readonly<AnchorDescriptorTable>,
): AnchorPose | undefined {
  const id = resolvedAnchorId(table, ref, descriptors)
  return id === undefined ? undefined : table[ref.part]?.[id]
}

/** The anchor a reference borrows its axis from, if it names a live one. */
function lookupAxisSource(
  table: Readonly<AnchorTable>,
  ref: MateRef,
  descriptors?: Readonly<AnchorDescriptorTable>,
): AnchorPose | undefined {
  if (!ref.axis_anchor) return undefined
  return lookupAnchor(
    table,
    { part: ref.part, anchor: ref.axis_anchor, ...(ref.axis_descriptor && { anchor_descriptor: ref.axis_descriptor }) },
    descriptors,
  )
}

/**
 * The frame a reference commits: `point` (and `kind`) from its own anchor,
 * `axis` and `x_axis` from its borrowed `axis_anchor` when it names one. The
 * one composition every frame reader goes through (capture, snap, gizmo,
 * overlay, measurement), so what the ball shows is what the solve receives.
 * Undefined when either id no longer resolves: a stale ref draws nothing
 * rather than a frame about an invented axis.
 */
export function refFrame(
  table: Readonly<AnchorTable>,
  ref: MateRef,
  descriptors?: Readonly<AnchorDescriptorTable>,
): AnchorPose | undefined {
  const own = lookupAnchor(table, ref, descriptors)
  if (!own || !ref.axis_anchor) return own
  const source = lookupAxisSource(table, ref, descriptors)
  if (!source) return undefined
  // A source without an axis lends nothing, the same rule the solve applies.
  if (!anchorKindHasAxis(source.kind)) return own
  return {
    kind: own.kind,
    point: own.point,
    axis: source.axis,
    ...(source.x_axis && { x_axis: source.x_axis }),
  }
}

/**
 * Whether a reference's frame carries a real axis: its own anchor's, or a
 * resolved `axis_anchor`'s. A bare point still has an `axis` field, but it is a
 * placeholder the solve refuses on the axis kinds, so a mark drawn along it
 * would show a direction nothing holds. The assembly frame's origin is the
 * exception the solve makes too: it stands for the whole frame.
 */
export function refHasFrameAxis(
  table: Readonly<AnchorTable>,
  ref: MateRef,
  descriptors?: Readonly<AnchorDescriptorTable>,
): boolean {
  const own = lookupAnchor(table, ref, descriptors)
  if (!own) return false
  if (ref.part === ASSEMBLY_HANDLE || anchorKindHasAxis(own.kind)) return true
  const source = lookupAxisSource(table, ref, descriptors)
  return source !== undefined && anchorKindHasAxis(source.kind)
}

const WORLD_AXES: readonly Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

/** Copied, not shared: a caller owns the arms it is handed and may write to them. */
function worldFrame(): [Vec3, Vec3, Vec3] {
  return [[...WORLD_AXES[0]], [...WORLD_AXES[1]], [...WORLD_AXES[2]]] as [Vec3, Vec3, Vec3]
}

/**
 * A display frame around the anchor's primary axis. The two secondary axes are
 * derived from the least-aligned reference axis, so the same anchor always
 * draws the same display frame. They carry no meaning and never enter the solve
 * (v1 takes roll from the mate's seed frame, not from an anchor-side tangent);
 * they exist only to orient the gizmo. Passing the part's own basis as `refAxes`
 * makes the secondary axes turn with the part rather than staying world-locked,
 * so the checker ball reads as attached to the part. The default world basis is
 * right for the assembly's own frame, whose anchors carry no part rotation.
 *
 * A degenerate axis (a vertex anchor's placeholder, a zeroed direction) falls
 * back to the world frame rather than emitting NaNs into the render tree.
 */
export function deriveAnchorFrame(axis: Vec3, refAxes: readonly Vec3[] = WORLD_AXES): [Vec3, Vec3, Vec3] {
  const primary = normalize(axis)
  if (!primary) return worldFrame()

  let least = refAxes[0]
  let leastDot = Infinity
  for (const w of refAxes) {
    const d = Math.abs(dot(primary, w))
    if (d < leastDot) { leastDot = d; least = w }
  }
  const second = normalize(cross(primary, least))
  if (!second) return worldFrame()
  return [primary, second, cross(primary, second)]
}

/** Radius of the drawn anchor ball in CSS pixels. Constant in pixels, so an orb
 *  reads the same at any zoom. */
export const ANCHOR_BALL_PX = 8

/** Click radius of an anchor orb in CSS pixels: the drawn ball plus a few pixels
 *  of slack. Kept beside ANCHOR_BALL_PX so the drawn and hit sizes cannot drift
 *  apart. */
export const ANCHOR_GIZMO_PX = ANCHOR_BALL_PX + 6

/** Every drawn orb under the cursor, nearest first; a tie keeps the earlier
 *  gizmo, the candidate order a hidden orb behind another at the same location
 *  is reached in. Repeated clicks at one cluster cycle this list. */
export function orbsAtCursor<T extends { key: string; point: Vec3 }>(
  gizmos: readonly T[],
  toScreen: (point: Vec3) => readonly [number, number] | null,
  cursor: { x: number; y: number },
  radiusPx: number,
): T[] {
  const limit = radiusPx * radiusPx
  const hits: { gizmo: T; dist: number; order: number }[] = []
  gizmos.forEach((gizmo, order) => {
    const screen = toScreen(gizmo.point)
    if (!screen) return
    const dx = screen[0] - cursor.x
    const dy = screen[1] - cursor.y
    const dist = dx * dx + dy * dy
    if (!Number.isFinite(dist) || dist > limit) return
    hits.push({ gizmo, dist, order })
  })
  hits.sort((a, b) => a.dist - b.dist || a.order - b.order)
  return hits.map((hit) => hit.gizmo)
}

/** The screen point of a drawn orb under the cursor, if any. Nearest wins and
 *  a tie keeps the earlier gizmo. */
export function orbAtCursor<T extends { key: string; point: Vec3 }>(
  gizmos: readonly T[],
  toScreen: (point: Vec3) => readonly [number, number] | null,
  cursor: { x: number; y: number },
  radiusPx: number,
): T | null {
  return orbsAtCursor(gizmos, toScreen, cursor, radiusPx)[0] ?? null
}

/** Where the cursor cluster walk stands after its last click. */
export interface OrbCycleState {
  keys: string
  index: number
}

/** The orb a hover cue and a click agree on for one cursor cluster, plus the
 *  cycle state that click records. A newly met cluster starts at its nearest
 *  orb; meeting the same cluster again advances through its coincident sites,
 *  so every orb hidden behind another stays reachable. */
export function nextOrbHit<T extends { key: string }>(
  hits: readonly T[],
  previous: OrbCycleState | null,
): { hit: T; cycle: OrbCycleState } | null {
  if (hits.length === 0) return null
  const keys = hits.map(hit => hit.key).join('\n')
  const index = previous?.keys === keys ? (previous.index + 1) % hits.length : 0
  const hit = hits[index]
  return hit === undefined ? null : { hit, cycle: { keys, index } }
}

/**
 * The committed mate-reference orbs plus the hover candidates, one orb per
 * reference. The committed orbs come first so the candidates a user is choosing
 * between draw over them, and a reference that is both keeps the committed orb's
 * selected colour while the cursor's copy contributes only its live aim. Without
 * the key pass an A orb that is also under the cursor would be drawn twice.
 */
export function mergeAnchorGizmos(
  persistent: readonly AnchorGizmo[],
  hover: readonly AnchorGizmo[],
): AnchorGizmo[] {
  if (persistent.length === 0) return [...hover]
  if (hover.length === 0) return [...persistent]
  const out = [...persistent]
  const slot = new Map(persistent.map((g, i) => [g.key, i]))
  for (const candidate of hover) {
    const i = slot.get(candidate.key)
    if (i === undefined) {
      out.push(candidate)
      continue
    }
    const committed = out[i]
    if (candidate.aimed && !committed.aimed) {
      out[i] = { ...committed, aimed: true, ...(candidate.slot ? { slot: candidate.slot } : {}) }
    }
  }
  return out
}

/**
 * The anchor balls to draw for the entities under the cursor. An empty hit list
 * draws nothing, which is the default state: anchors appear only on hover.
 *
 * `revealRefs` expands the FIRST hit's entity only (a face's boundary, an
 * edge's ends); every other hit contributes its own refs as a plain pick
 * would, so a corner pixel does not pull in three faces' boundaries. Omitting
 * it keeps the old own-refs behavior.
 *
 * A candidate whose anchor is missing from the table is dropped rather than
 * drawn at the origin. It can only come from a table and an index that
 * disagree, and a gizmo floating at (0,0,0) would invite a pick the solver
 * cannot resolve.
 */
export function resolveAnchorGizmos(
  hits: readonly { entityKey: string }[],
  entityMateRefs: Readonly<EntityMateRefs>,
  table: Readonly<AnchorTable>,
  aimedRef?: MateRef | null,
  basisByPart?: Readonly<Record<string, readonly Vec3[]>>,
  descriptors?: Readonly<AnchorDescriptorTable>,
  aimedSlot?: 'a' | 'b',
  revealRefs?: Readonly<EntityMateRefs>,
): AnchorGizmo[] {
  const out: AnchorGizmo[] = []
  const aimedKey = aimedRef ? refKey(aimedRef) : undefined
  // The table stamps each candidate's axis context, so a ball on a hovered
  // face is oriented by (and aims) the face normal its click would commit.
  for (const ref of resolveRevealCandidates(hits, entityMateRefs, revealRefs, table)) {
    const anchor = refFrame(table, ref, descriptors)
    if (!anchor) continue
    const key = refKey(ref)
    out.push({
      key,
      ref,
      point: [...anchor.point] as Vec3,
      axes: deriveAnchorFrame([...anchor.axis] as Vec3, basisByPart?.[ref.part]),
      aimed: aimedKey === key,
      // The armed chip's slot tags every candidate so an aimed ball's light
      // octants show the colour the click will commit; unaimed candidates keep
      // the rest tones.
      ...(aimedSlot ? { slot: aimedSlot } : {}),
    })
  }
  return out
}
