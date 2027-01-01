// The drawing host's assembly poses: the leaves of an assembly at the world
// transforms the assembly editor would show, with every reachable document
// keyed by its recursive content closure.
//
// The drawing never solves mates itself and never stores a pose (R2). This
// module reuses the assembly solve the editor uses: rigid sub-assemblies are
// flattened through `resolveSubassemblyBundles` (one child solve per distinct
// content key), then the parent solve composes each child leaf's transform into
// the top-level frame (`solveAssembly`'s `leaves`). A handle path
// `top/child/...` is the identity a drawing anchor names.

import type { AssemblyDoc, PartDoc, Transform3D } from '@/types/cad'
import type { DocGraph } from '@/workspace/docRefs'
import { assemblyHashes } from '@/kernel/assemblyGraph'
import { createCompositeMemo, resolveSubassemblyBundles, type CompositeSolvePayload } from '@/kernel/assemblyComposite'
import { partInstances } from '@/utils/assemblyMutations'
import { mateSpecs, partSpecs } from '@/utils/assemblySolveInput'
import type { MateSpec } from '@/kernel/solveAssembly'
import type { PartInputSpec } from '@/kernel/worker/solverProtocol'
import type { AssemblyProjectionPart } from '@/kernel/drawing/types'
import { MISSING_PART_ERROR } from '@/kernel/partBundle'
import { NO_PARTS_TO_PLACE } from '@/utils/partRefs'

/** One part leaf at its composed world pose. */
export interface AssemblyPoseLeaf {
  path: string
  docId: string
  partId?: string
  label: string
  transform: Transform3D
  visible: boolean
}

export interface AssemblyPoseResult {
  // The visible leaves as the projection request's placed parts.
  parts: AssemblyProjectionPart[]
  leaves: AssemblyPoseLeaf[]
  // handle path -> display label, kept so a lost instance's anchor can be
  // named after the assembly no longer holds it.
  labels: ReadonlyMap<string, string>
  // A non-fatal verdict: the solve failed and the poses are the last solved.
  note?: string
}

/** The workspace facts the walk needs, all bound to one document graph. */
export interface AssemblyPoseSource extends DocGraph {
  readAssembly(docId: string): Promise<AssemblyDoc | null>
  partDoc(docId: string): PartDoc | undefined
  // The part manifest of a part document, used for labels and missing-part
  // detection. Optional so kernel-free fixtures can omit it; undefined means
  // the resolver has no build available and the legacy labelling applies.
  partRefsOf?(docId: string): Promise<import('@/utils/partRefs').PartRef[] | undefined>
  nameOf(docId: string): string
}

export interface AssemblyPoseContext {
  source: AssemblyPoseSource
  solve(
    docId: string,
    parts: PartInputSpec[],
    mates: MateSpec[],
    hashes: Record<string, string>,
  ): Promise<CompositeSolvePayload | null>
  memo?: ReturnType<typeof createCompositeMemo>
}

/** The solve verdict as the view note the plan names. */
function solveNote(status: CompositeSolvePayload['status']): string | undefined {
  if (!status) return undefined
  if (status.verdict !== 'failed' && status.verdict !== 'unavailable' && status.verdict !== 'overconstrained') {
    return undefined
  }
  const detail = status.error ? `: ${status.error}` : ''
  return `the assembly did not solve${detail}; poses are the last solved`
}

/**
 * Solve one assembly source and flatten its visible leaves. Throws by name when
 * an instance cannot be resolved; a failed mate solve is a note, not an error,
 * because its transforms are still the last solved poses.
 */
export async function assemblyPoses(
  assemblyId: string,
  doc: AssemblyDoc,
  ctx: AssemblyPoseContext,
): Promise<AssemblyPoseResult> {
  const entry = ctx.source.entry(assemblyId)
  if (entry === null || entry.trashed || entry.kind !== 'assembly') {
    throw new Error(`the assembly '${ctx.source.nameOf(assemblyId)}' is missing`)
  }
  const { hashes, complete } = await assemblyHashes(partInstances(doc), ctx.source)

  const memo = ctx.memo ?? createCompositeMemo()
  const resolution = await resolveSubassemblyBundles(doc, {
    kindOf: (docId) => {
      const child = ctx.source.entry(docId)
      if (!child || child.trashed) return undefined
      return child.kind === 'assembly' ? 'assembly' : 'part'
    },
    readAssembly: docId => ctx.source.readAssembly(docId),
    contentHashOf: docId => ctx.source.entry(docId)?.contentHash,
    hashes,
    memo,
    solve: (docId, parts, mates) => ctx.solve(docId, parts, mates, hashes),
    nameOf: docId => ctx.source.nameOf(docId),
  })
  const failures = Object.values(resolution.failures)
  if (failures.length > 0) {
    throw new Error(`cannot resolve ${failures.join('; ')}`)
  }
  if (!complete) {
    const missing = await unresolvedInstances(doc, ctx.source)
    throw new Error(missing.length > 0
      ? `cannot resolve the instance${missing.length === 1 ? '' : 's'} ${missing.join(', ')}`
      : 'the assembly references an instance whose content cannot be resolved')
  }

  const solveParts = partSpecs(doc).map(part => (
    resolution.overrides[part.handle] === undefined
      ? part
      : { ...part, bundle: resolution.overrides[part.handle] }
  ))
  const payload = await ctx.solve(assemblyId, solveParts, mateSpecs(doc), hashes)
  if (payload === null) throw new Error('the assembly solver is unavailable')

  const leaves: AssemblyPoseLeaf[] = []
  const counts = new Map<string, number>()
  const refsCache = new Map<string, import('@/utils/partRefs').PartRef[] | null>()
  const refsOf = async (docId: string): Promise<import('@/utils/partRefs').PartRef[] | null> => {
    if (refsCache.has(docId)) return refsCache.get(docId) ?? null
    const resolved = ctx.source.partRefsOf === undefined
      ? undefined
      : await ctx.source.partRefsOf(docId)
    refsCache.set(docId, resolved ?? null)
    return resolved ?? null
  }
  const resolvePartId = async (
    docId: string,
    explicit: string | undefined,
    label: string,
  ): Promise<{ partId?: string; partName?: string; multi: boolean }> => {
    const refs = await refsOf(docId)
    if (refs === null) return { ...(explicit !== undefined && { partId: explicit }), multi: false }
    if (refs.length === 0) throw new Error(`${label}: ${NO_PARTS_TO_PLACE}`)
    if (explicit !== undefined) {
      const found = refs.find(ref => ref.partId === explicit)
      if (found === undefined) throw new Error(`${label}: ${MISSING_PART_ERROR}`)
      return { partId: explicit, partName: found.name, multi: refs.length > 1 }
    }
    if (refs.length === 1) return { partId: refs[0].partId, partName: refs[0].name, multi: false }
    throw new Error(`${label}: This part document has ${refs.length} parts; replace this instance with one part.`)
  }
  for (const inst of partSpecs(doc)) {
    const solved = payload.leaves?.[inst.handle] ?? []
    const add = async (
      docId: string,
      explicit: string | undefined,
      transform: Transform3D,
      visible: boolean,
      relative?: string,
    ) => {
      const resolved = await resolvePartId(docId, explicit, ctx.source.nameOf(docId) || docId)
      if (!visible) return
      const key = `${docId}\u0000${resolved.partId ?? ''}`
      const count = (counts.get(key) ?? 0) + 1
      counts.set(key, count)
      const docName = ctx.source.nameOf(docId) || docId
      const base = resolved.multi && resolved.partName !== undefined
        ? `${docName}: ${resolved.partName}`
        : docName
      leaves.push({
        path: relative === undefined ? inst.handle : `${inst.handle}/${relative}`,
        docId,
        ...(resolved.partId !== undefined && { partId: resolved.partId }),
        label: count === 1 ? base : `${base} (${count})`,
        transform,
        visible,
      })
    }
    if (solved.length === 0) {
      await add(
        inst.doc_id,
        inst.part_id,
        payload.transforms[inst.handle] ?? inst.transform,
        inst.visible !== false,
      )
      continue
    }
    for (const leaf of solved) {
      await add(
        leaf.doc_id,
        leaf.part_id ?? inst.part_id,
        leaf.transform,
        leaf.visible && inst.visible !== false,
        leaf.path,
      )
    }
  }

  const labels = new Map(leaves.map(leaf => [leaf.path, leaf.label]))
  const parts: AssemblyProjectionPart[] = leaves.map(leaf => {
    const part = ctx.source.partDoc(leaf.docId)
    if (part === undefined) {
      throw new Error(`the part '${leaf.label}' is missing`)
    }
    return {
      path: leaf.path,
      label: leaf.label,
      ...(leaf.partId !== undefined && { partId: leaf.partId }),
      spec: { ...part, id: leaf.docId },
      transform: leaf.transform,
    }
  })

  return {
    parts,
    leaves,
    labels,
    ...(solveNote(payload.status) !== undefined && { note: solveNote(payload.status) }),
  }
}

/** The display names of instances whose document has no resolvable content. */
async function unresolvedInstances(
  doc: AssemblyDoc,
  source: AssemblyPoseSource,
  stack: ReadonlySet<string> = new Set(),
  out: string[] = [],
): Promise<string[]> {
  for (const inst of partInstances(doc)) {
    const entry = source.entry(inst.doc_id)
    if (entry === null || entry.trashed) {
      out.push(source.nameOf(inst.doc_id) || inst.doc_id)
      continue
    }
    if (entry.kind !== 'assembly' || stack.has(inst.doc_id)) continue
    const child = await source.readAssembly(inst.doc_id)
    if (child) await unresolvedInstances(child, source, new Set([...stack, inst.doc_id]), out)
  }
  return out
}

/** Labels for one path, preferring this solve's name and falling back to the
 *  name the host last saw (a deleted instance must still read as "Bracket (2)"). */
export function leafLabel(
  path: string,
  labels: ReadonlyMap<string, string>,
  known: ReadonlyMap<string, string>,
): string {
  return labels.get(path) ?? known.get(path) ?? path
}
