// Stage 7's pick contract: an ID-buffer hit resolves to a SET of mate
// references, not to one.
//
// The part editor can assume one hit means one selection because its entities
// are disjoint on screen. An assembly cannot: a single pixel at a box corner
// covers three faces, three edges and a vertex, each carrying its own anchor,
// and any of the seven may be the mate reference the user meant. So the pick
// returns them all, ordered as the resolver ranked them (highest-priority layer
// first, nearest pixel first), and the user cycles or picks an orb.
//
// Nothing here knows about three.js, the ID buffer, or the store. It maps
// opaque entity keys to `MateRef`s through a lookup the bundle authored.

import type { AnchorKind } from '@/kernel/partBundle'
import { anchorKindHasAxis } from '@/kernel/partBundle'
import type { MateRef } from '@/types/cad'
import { ASSEMBLY_HANDLE } from '@/utils/assemblyBuiltins'

/** The picked-entity classes an assembly bundle indexes anchors by. */
export type AssemblyEntityKind = 'face' | 'edge' | 'vertex'

/**
 * Entity pick id for one B-rep entity of one part instance. `partIndex` and
 * `index` are positions in the bundle's arrays, which is what the ID layers
 * register and what `EntityAnchorIndex` is keyed by. The part handle leads so
 * two instances of the same part never share a pick id.
 */
export function assemblyEntityKey(
  handle: string, partIndex: number, kind: AssemblyEntityKind, index: number,
): string {
  return `${handle}|${partIndex}|${kind}|${index}`
}

/** Entity pick id for an assembly built-in (its origin, its 3 planes). */
export function assemblyBuiltinEntityKey(builtinId: string): string {
  return `__builtin|${builtinId}`
}

/**
 * Entity pick id -> the mate references it offers, one-to-many by construction.
 * An entity with no matable anchor (a freeform face, a spline edge) is absent
 * or maps to an empty list; that is not an error, it simply cannot be mated.
 */
export type EntityMateRefs = Record<string, MateRef[]>

/**
 * The identity of a reference as the pick paths compare it. A borrowed axis is
 * part of it: one corner picked from two different faces commits two different
 * frames, so the two must not dedupe, cycle or aim as one. Anchor ids never
 * contain `|` (`a_<hash>`, the frame and built-in names), so the key splits
 * back without ambiguity (`refFromKey`).
 */
export function refKey(ref: Pick<MateRef, 'part' | 'anchor' | 'axis_anchor'>): string {
  return ref.axis_anchor ? `${ref.part}|${ref.anchor}|${ref.axis_anchor}` : `${ref.part}|${ref.anchor}`
}

/** The bare reference a `refKey` names, or undefined for a malformed key. */
export function refFromKey(key: string): MateRef | undefined {
  const [part, anchor, axisAnchor, ...rest] = key.split('|')
  if (!part || !anchor || rest.length > 0 || axisAnchor === '') return undefined
  return axisAnchor === undefined ? { part, anchor } : { part, anchor, axis_anchor: axisAnchor }
}

/** Part handle -> anchor id -> its kind; any anchor table (local or posed) fits. */
export type AnchorKindTable = Readonly<Record<string, Readonly<Record<string, { kind: AnchorKind }>>>>

function refHasAxis(ref: MateRef, kinds: AnchorKindTable): boolean {
  const kind = kinds[ref.part]?.[ref.anchor]?.kind ?? ref.anchor_descriptor?.kind as AnchorKind | undefined
  return kind !== undefined && anchorKindHasAxis(kind)
}

/** The first of an entity's own refs whose anchor carries an axis. */
function entityAxisRef(refs: readonly MateRef[], kinds: AnchorKindTable): MateRef | undefined {
  return refs.find(ref => ref.part !== ASSEMBLY_HANDLE && refHasAxis(ref, kinds))
}

function borrowAxis(ref: MateRef, source: MateRef): MateRef {
  return {
    ...ref,
    axis_anchor: source.anchor,
    ...(source.anchor_descriptor && { axis_descriptor: source.anchor_descriptor }),
  }
}

/**
 * The inference rule for a reference's axis, the one place it lives. A point
 * has no axis of its own, so a pick borrows one from the entity the user was
 * on: the OWNER is `hits[0]`, and its axis source is the first of its own refs
 * whose anchor has an axis (a face's surface anchor, an edge's primary anchor).
 *
 * 1. A ref the owner revealed but does not own (a face's edge midpoints and
 *    corners, an edge's ends) borrows the owner's axis, even when it has its
 *    own: on a hovered plane every ball takes the plane's normal.
 * 2. An owner's own ref without an axis (an arc's mid-sweep point) borrows the
 *    owner's axis; an own ref with an axis stays as it is.
 * 3. A later hit's ref without an axis borrows from the first hit, in resolver
 *    order, that offers an axis on the same part (a corner pixel: the vertex
 *    takes the face under it).
 * 4. Nothing offers one: the ref stays bare and the solve refuses it with a
 *    message that says how to pick it.
 *
 * The axis always stays on the ref's own part, and assembly built-ins are never
 * stamped (their axes are authored).
 */
export function stampAxisContext(
  refsByHit: readonly (readonly MateRef[])[],
  ownByHit: readonly (readonly MateRef[])[],
  kinds: AnchorKindTable,
): MateRef[][] {
  const sources = ownByHit.map(own => entityAxisRef(own, kinds))
  const ownerSource = sources[0]
  const ownerOwn = new Set((ownByHit[0] ?? []).map(ref => refKey(ref)))
  return refsByHit.map((refs, hitIndex) => refs.map(ref => {
    if (ref.part === ASSEMBLY_HANDLE || ref.axis_anchor) return ref
    if (hitIndex === 0 && ownerSource && ownerSource.part === ref.part) {
      if (!ownerOwn.has(refKey(ref))) return borrowAxis(ref, ownerSource)
      if (!refHasAxis(ref, kinds)) return borrowAxis(ref, ownerSource)
      return ref
    }
    if (refHasAxis(ref, kinds)) return ref
    const source = sources.find(candidate => candidate?.part === ref.part)
    return source ? borrowAxis(ref, source) : ref
  }))
}

// Flatten per-hit ref lists in hit order, dropping repeats by `refKey`.
function dedupeRefs(refsByHit: readonly (readonly MateRef[])[]): MateRef[] {
  const out: MateRef[] = []
  const seen = new Set<string>()
  for (const refs of refsByHit) {
    for (const ref of refs) {
      const k = refKey(ref)
      if (seen.has(k)) continue
      seen.add(k)
      out.push(ref)
    }
  }
  return out
}

/**
 * The candidate set under the cursor, in the order the chip should cycle it.
 *
 * `hits` must arrive resolver-ordered; this preserves that order and dedupes,
 * so the first candidate is the one a singleton pick would have returned.
 * With `kinds` every candidate carries the axis its pick would commit
 * (`stampAxisContext`); without it the refs stay as the table authored them.
 */
export function resolveCandidates(
  hits: readonly { entityKey: string }[],
  entityMateRefs: Readonly<EntityMateRefs>,
  kinds?: AnchorKindTable,
): MateRef[] {
  const own = hits.map(hit => entityMateRefs[hit.entityKey] ?? [])
  return dedupeRefs(kinds ? stampAxisContext(own, own, kinds) : own)
}

/**
 * The references drawn for an ordered hit list: the FIRST hit's entity reveals
 * its whole boundary through `revealRefs` (a face's edges and corners, an edge's
 * endpoints), while every other hit contributes only its own refs as a plain
 * pick would. Without a reveal table this is `resolveCandidates`, so a legacy
 * or test caller keeps the old own-refs behavior. `kinds` stamps the axis
 * context exactly as `resolveCandidates` does.
 */
export function resolveRevealCandidates(
  hits: readonly { entityKey: string }[],
  entityMateRefs: Readonly<EntityMateRefs>,
  revealRefs?: Readonly<EntityMateRefs>,
  kinds?: AnchorKindTable,
): MateRef[] {
  if (revealRefs === undefined) return resolveCandidates(hits, entityMateRefs, kinds)
  const own = hits.map(hit => entityMateRefs[hit.entityKey] ?? [])
  const drawn = hits.map((hit, index) =>
    (index === 0 ? revealRefs[hit.entityKey] : undefined) ?? own[index])
  return dedupeRefs(kinds ? stampAxisContext(drawn, own, kinds) : drawn)
}

/** Advance a cycle index, wrapping. An empty set stays at -1 (nothing to commit). */
export function cycleIndex(length: number, index: number): number {
  if (length <= 0) return -1
  return (index + 1) % length
}

/**
 * Whether two resolutions name the same references in the same order. Another
 * armed click on the pixel that produced the current set means "advance the
 * cycle"; one on a different pixel means "aim somewhere else" (Ctrl is not
 * special in the assembly mate aim path). Without this the two are
 * indistinguishable and a user could never leave a corner.
 */
export function sameCandidateSet(a: readonly MateRef[], b: readonly MateRef[]): boolean {
  if (a.length !== b.length) return false
  return a.every((ref, i) => refKey(ref) === refKey(b[i]))
}
