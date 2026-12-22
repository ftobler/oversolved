// Selecting a mate in the feature tree, or opening its editor, must highlight
// the geometry it references, exactly as hovering that geometry would.
// `EntityMateRefs` maps entity key -> the mate refs it offers (Stage 7's pick
// lookup); this is the reverse of that lookup, going from a mate's two refs back
// to whichever entity keys resolve to them.
//
// A ref can be offered by more than one entity (its list may carry several, and
// a corner's seven entities all sit under one pixel), but a mate names the
// entity the user picked, not its neighbours: the highlight takes the entity
// whose own offered list LEADS with that ref, its primary owner.
//
// Pure and viewport-free: a mate can name an anchor no longer offered by the
// current bundle (a rebuild dropped it, or the ref was never completed), and
// that ref simply contributes no entity key and no gizmo rather than throwing.

import type { MateFeatureDef, MateRef } from '@/types/cad'
import { refKey, type EntityMateRefs } from '@/utils/anchorCandidates'
import {
  deriveAnchorFrame,
  refFrame,
  resolvedAnchorId,
  type AnchorDescriptorTable,
  type AnchorGizmo,
  type AnchorTable,
} from '@/utils/anchorGizmos'
import { isMateRefEmpty } from '@/utils/mateKinds'
import type { Vec3 } from '@/utils/transform3d'

/**
 * Whether two refs name one anchor. The ids are the usual answer. A persisted
 * ref whose anchor was re-minted after its geom_hash moved keeps its old id but
 * carries the descriptor it was picked from, so two refs agreeing on that
 * identity (geom_hash and kind) name the same element while one id is stale. A
 * descriptor counts only when BOTH sides carry one; a bare id can never match a
 * descriptor'd ref of the same part.
 */
function sameRef(a: MateRef, b: MateRef): boolean {
  if (a.part !== b.part) return false
  if (a.anchor === b.anchor) return true
  const da = a.anchor_descriptor
  const db = b.anchor_descriptor
  return da !== undefined && db !== undefined &&
    da.geom_hash === db.geom_hash && da.kind === db.kind
}

// Shared instance for the no-highlight case (no mate selected, or a selected
// mate whose refs are stale/unresolved). Handing back the same reference lets
// a caller's own memoization (AssemblyViewport keys a useMemo on this return
// value) recognize "still nothing to highlight" across a re-solve that
// otherwise hands back a fresh `entityMateRefs` object every time, instead of
// rebuilding the highlight's geometry buffers for no visible change.
const EMPTY_KEYS: ReadonlySet<string> = new Set()

/**
 * The one entity key a ref highlights. Every entity whose list contains the ref
 * is a candidate; the primary owner is the first such entity (in the table's own
 * order, which is the bundle's entity order) whose list LEADS with it. A ref no
 * entity leads with falls back to the first entity that merely offers it, so a
 * payload that always appends its anchors keeps a highlight; no candidate at all
 * is the stale-ref case.
 */
function primaryEntityKey(ref: MateRef, entityMateRefs: Readonly<EntityMateRefs>): string | null {
  let fallback: string | null = null
  for (const [entityKey, offered] of Object.entries(entityMateRefs)) {
    if (offered.length === 0 || !offered.some(o => sameRef(ref, o))) continue
    if (sameRef(ref, offered[0])) return entityKey
    if (fallback === null) fallback = entityKey
  }
  return fallback
}

function entityKeysForRefs(
  refs: readonly MateRef[],
  entityMateRefs: Readonly<EntityMateRefs>,
): ReadonlySet<string> {
  const out = new Set<string>()
  for (const ref of refs) {
    if (isMateRefEmpty(ref)) continue
    const entityKey = primaryEntityKey(ref, entityMateRefs)
    if (entityKey !== null) out.add(entityKey)
  }
  return out.size > 0 ? out : EMPTY_KEYS
}

/** The entity one reference highlights, as a set for the highlight layer. */
export function entityKeysForRef(
  ref: MateRef | undefined,
  entityMateRefs: Readonly<EntityMateRefs>,
): ReadonlySet<string> {
  return ref ? entityKeysForRefs([ref], entityMateRefs) : EMPTY_KEYS
}

/**
 * The entity keys that draw a mate's highlight: the primary owner of `ref_a` and
 * the primary owner of `ref_b`. An empty or stale ref matches none -- both are
 * expected, not errors.
 */
export function entityKeysForMate(
  mate: MateFeatureDef | undefined,
  entityMateRefs: Readonly<EntityMateRefs>,
): ReadonlySet<string> {
  if (!mate) return EMPTY_KEYS
  return entityKeysForRefs([mate.ref_a, mate.ref_b], entityMateRefs)
}

/** What one mate's persistent on-screen reference layer draws. */
export interface MateRefOverlay {
  // The entities of reference A, drawn in the editing pink. One per resolvable
  // ref; a key both refs name stays here.
  entityKeysA: ReadonlySet<string>
  // The entities of reference B, drawn in the mate-reference violet-blue. One
  // per resolvable ref, never a key already drawn for A.
  entityKeysB: ReadonlySet<string>
  // One display-only orb per resolvable ref, at the pose the table carries (the
  // viewport hands it the drawn pose).
  gizmos: AnchorGizmo[]
}

// The empty overlay is shared for the same memoization reason as EMPTY_KEYS.
const EMPTY_OVERLAY: MateRefOverlay = {
  entityKeysA: EMPTY_KEYS,
  entityKeysB: EMPTY_KEYS,
  gizmos: [],
}

/**
 * The persistent reference layer for a mate whose editor is open: both refs, at
 * all times, whether a pick chip is armed or not. An empty slot draws nothing; a
 * ref whose anchor is missing from the anchor table draws nothing either (the
 * chip's own stale mark tells that story) rather than an orb at the origin.
 *
 * The gizmo is the exact display geometry a hover candidate draws
 * (deriveAnchorFrame), marked aimed and tagged with its reference slot so its
 * centre dot takes A's editing pink or B's violet-blue: these refs are
 * committed, not candidates.
 */
export function mateRefOverlay(
  mate: MateFeatureDef | undefined,
  entityMateRefs: Readonly<EntityMateRefs>,
  anchors: Readonly<AnchorTable>,
  descriptors?: Readonly<AnchorDescriptorTable>,
  basisByPart?: Readonly<Record<string, readonly Vec3[]>>,
): MateRefOverlay {
  if (!mate) return EMPTY_OVERLAY
  const entityKeysA = new Set<string>()
  const entityKeysB = new Set<string>()
  const gizmos: AnchorGizmo[] = []
  const slots: readonly [('a' | 'b'), MateRef][] = [['a', mate.ref_a], ['b', mate.ref_b]]
  for (const [slot, ref] of slots) {
    if (isMateRefEmpty(ref)) continue
    // The orb names the id the solve ACTUALLY resolved to, not the id the mate
    // persisted: after a re-mint the hover candidate carries the new id, and
    // keying on the stale one would draw the same anchor twice.
    // A borrowed axis source is re-resolved the same way, so the key matches
    // the hover candidate that names the source by its current id.
    const anchorId = resolvedAnchorId(anchors, ref, descriptors)
    if (anchorId === undefined) continue
    const axisId = ref.axis_anchor === undefined ? undefined : resolvedAnchorId(
      anchors,
      { part: ref.part, anchor: ref.axis_anchor, ...(ref.axis_descriptor && { anchor_descriptor: ref.axis_descriptor }) },
      descriptors,
    )
    if (ref.axis_anchor !== undefined && axisId === undefined) continue
    const resolvedRef: MateRef = {
      ...ref,
      anchor: anchorId,
      ...(axisId !== undefined && { axis_anchor: axisId }),
    }
    const anchor = refFrame(anchors, resolvedRef, descriptors)
    if (!anchor) continue
    const key = refKey(resolvedRef)
    // Two slots naming one anchor draw one orb: the gizmo list is keyed on the
    // reference, and a duplicate key would remount the same orb and warn. A
    // comes first, so the shared orb keeps A's slot and colour.
    if (!gizmos.some(g => g.key === key)) {
      gizmos.push({
        key,
        ref: resolvedRef,
        point: [...anchor.point] as Vec3,
        axes: deriveAnchorFrame([...anchor.axis] as Vec3, basisByPart?.[ref.part]),
        aimed: true,
        slot,
      })
    }
    const entityKey = primaryEntityKey(resolvedRef, entityMateRefs)
    if (entityKey === null) continue
    if (slot === 'a') entityKeysA.add(entityKey)
    else if (!entityKeysA.has(entityKey)) entityKeysB.add(entityKey)
  }
  if (gizmos.length === 0) return EMPTY_OVERLAY
  return {
    entityKeysA: entityKeysA.size > 0 ? entityKeysA : EMPTY_KEYS,
    entityKeysB: entityKeysB.size > 0 ? entityKeysB : EMPTY_KEYS,
    gizmos,
  }
}
