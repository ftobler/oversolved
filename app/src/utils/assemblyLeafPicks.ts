// Map an assembly pick onto the leaf part build the kernel Worker can answer.
//
// The bundle adapter reads a pick analytically from the solved composite, so a
// sub-assembly face is fine there. A kernel cell has to rebuild an actual part
// document, and a composite body belongs to one leaf inside the sub-assembly:
// `leafPath` names that leaf in the solved tree and `leafBody` is its body index
// in the leaf's own build. The Worker takes part instances and picks naming their
// own handles, so this helper turns a top-level pick into the leaf instance and
// its world pose. Pure: no store, no Worker.
import type { AssemblyLeaf } from '@/kernel/assemblyBundle'
import type { MeasureAssemblyPick } from '@/kernel/worker/solverProtocol'
import type { Transform3D } from '@/types/cad'
import { composeTransforms, relativeTransform } from '@/utils/transform3d'

/** One leaf part the Worker must build and place: its own handle and world pose. */
export interface LeafPickTarget {
  handle: string
  doc_id: string
  part_id?: string
  transform: Transform3D
}

/** A composite element's leaf identity, keyed by its solved part id. */
export interface CompositeLeafIdentity {
  leafPath?: string
  leafBody?: number
  leafPartId?: string
}

export interface LeafPickContext {
  // Top-level instance transforms, keyed by handle (the drawn/solved poses).
  transforms: Readonly<Record<string, Transform3D>>
  // Per top-level handle, the solved leaves at WORLD poses (`assemblyStore.leaves`).
  leaves: Readonly<Record<string, readonly AssemblyLeaf[]>>
  // The solved poses the leaves and baked geometry were taken at
  // (`assemblyStore.pickGeometryPose`): the delta onto `transforms` carries a
  // settling offset or live drag onto every leaf under that handle.
  baseTransforms?: Readonly<Record<string, Transform3D>>
  // Composite element identities keyed like the store's parts (`<handle>:body_<i>`).
  // Direct part entries carry no leaf identity.
  identities?: Readonly<Record<string, CompositeLeafIdentity | undefined>>
}

/** One leaf pick: a direct part, or one element of a composite leaf. */
export interface ResolvedLeafPick extends LeafPickTarget {
  kind: 'face' | 'edge' | 'vertex' | 'body'
  partIndex?: number
  index?: number
}

/** A whole composite resolved to every visible leaf it draws. */
export interface ResolvedLeafGroup {
  kind: 'group'
  handles: string[]
  leaves: LeafPickTarget[]
}

export type LeafPickResolution = ResolvedLeafPick | ResolvedLeafGroup

function leafKey(handle: string, partIndex: number): string {
  return `${handle}:body_${partIndex}`
}

function isCompositeLeaves(leaves: readonly AssemblyLeaf[]): boolean {
  return leaves.some(leaf => leaf.path !== undefined)
}

function leafHandle(topHandle: string, leaf: AssemblyLeaf): string {
  return leaf.path === undefined ? topHandle : `${topHandle}/${leaf.path}`
}

function drawnDelta(
  handle: string,
  ctx: LeafPickContext,
): Transform3D | null {
  const base = ctx.baseTransforms?.[handle]
  const drawn = ctx.transforms[handle]
  return base !== undefined && drawn !== undefined ? relativeTransform(drawn, base) : null
}

function leafTransform(
  handle: string,
  leaf: AssemblyLeaf,
  ctx: LeafPickContext,
): Transform3D {
  const delta = drawnDelta(handle, ctx)
  return delta === null ? leaf.transform : composeTransforms(delta, leaf.transform)
}

/**
 * Resolve one assembly measurement pick to the leaf part(s) its kernel cell
 * needs. A direct part pick passes through with the same handle, part index,
 * kind and index, gaining its document and world pose. A composite element pick
 * maps through its body's `leafPath`/`leafBody` to that leaf's document, pose
 * and body index. A whole-instance pick on a composite becomes a group over
 * every visible leaf (the child's own hidden leaves are left out), so the Worker
 * compounds the whole sub-assembly. Null when the pick names nothing resolvable.
 */
export function resolveLeafPick(
  pick: MeasureAssemblyPick,
  ctx: LeafPickContext,
): LeafPickResolution | null {
  if (pick.kind === 'group') return null
  const topLeaves = ctx.leaves[pick.handle]
  if (!topLeaves || topLeaves.length === 0) return null
  const composite = isCompositeLeaves(topLeaves)

  if (!composite) {
    const leaf = topLeaves[0]
    const delta = drawnDelta(pick.handle, ctx)
    const direct: ResolvedLeafPick = {
      handle: pick.handle,
      doc_id: leaf.doc_id,
      ...(leaf.part_id !== undefined && { part_id: leaf.part_id }),
      transform: delta === null
        ? (ctx.transforms[pick.handle] ?? leaf.transform)
        : composeTransforms(delta, leaf.transform),
      kind: pick.kind,
      ...(pick.partIndex !== undefined && { partIndex: pick.partIndex }),
      ...(pick.index !== undefined && { index: pick.index }),
    }
    return direct
  }

  if (pick.kind === 'body') {
    const leaves: LeafPickTarget[] = []
    const handles: string[] = []
    for (const leaf of topLeaves) {
      if (leaf.visible === false) continue
      const handle = leafHandle(pick.handle, leaf)
      handles.push(handle)
      leaves.push({
        handle,
        doc_id: leaf.doc_id,
        ...(leaf.part_id !== undefined && { part_id: leaf.part_id }),
        transform: leafTransform(pick.handle, leaf, ctx),
      })
    }
    if (handles.length === 0) return null
    return { kind: 'group', handles, leaves }
  }

  if (pick.partIndex === undefined) return null
  const identity = ctx.identities?.[leafKey(pick.handle, pick.partIndex)]
  if (!identity || identity.leafPath === undefined || identity.leafBody === undefined) return null
  const leaf = topLeaves.find(candidate => candidate.path === identity.leafPath)
  if (!leaf) return null
  return {
    handle: `${pick.handle}/${identity.leafPath}`,
    doc_id: leaf.doc_id,
    ...(leaf.part_id !== undefined && { part_id: leaf.part_id }),
    transform: leafTransform(pick.handle, leaf, ctx),
    partIndex: identity.leafBody,
    kind: pick.kind,
    ...(pick.index !== undefined && { index: pick.index }),
  }
}

/** The leaf parts one resolved pick's Worker build needs. */
export function leafTargetsOf(resolved: LeafPickResolution): LeafPickTarget[] {
  if (resolved.kind === 'group') return resolved.leaves
  return [{
    handle: resolved.handle,
    doc_id: resolved.doc_id,
    ...(resolved.part_id !== undefined && { part_id: resolved.part_id }),
    transform: resolved.transform,
  }]
}

/** The Worker protocol pick for one resolved pick. */
export function workerPickOf(resolved: LeafPickResolution): MeasureAssemblyPick {
  if (resolved.kind === 'group') return { kind: 'group', handles: resolved.handles }
  return {
    handle: resolved.handle,
    kind: resolved.kind,
    ...(resolved.partIndex !== undefined && { partIndex: resolved.partIndex }),
    ...(resolved.index !== undefined && { index: resolved.index }),
  }
}

export interface LeafPickPlan {
  // One part per distinct leaf handle, in first-seen order.
  parts: LeafPickTarget[]
  picks: MeasureAssemblyPick[]
}

/**
 * Resolve every pick of a measurement selection, deduping the leaf parts so two
 * element picks on one leaf build it once. Null when any pick does not resolve.
 */
export function planLeafPicks(
  picks: readonly MeasureAssemblyPick[],
  ctx: LeafPickContext,
): LeafPickPlan | null {
  const parts = new Map<string, LeafPickTarget>()
  const resolvedPicks: MeasureAssemblyPick[] = []
  for (const pick of picks) {
    const resolved = resolveLeafPick(pick, ctx)
    if (resolved === null) return null
    resolvedPicks.push(workerPickOf(resolved))
    for (const target of leafTargetsOf(resolved)) parts.set(target.handle, target)
  }
  return { parts: [...parts.values()], picks: resolvedPicks }
}
