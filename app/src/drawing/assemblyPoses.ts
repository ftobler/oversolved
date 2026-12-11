// The drawing host's assembly poses: the leaves of an assembly at the world
// transforms the assembly editor would show, keyed by their recursive content
// closure.
//
// The drawing never solves mates itself and never stores a pose (R2). This
// module reuses the assembly solve the editor uses: rigid sub-assemblies are
// flattened through `resolveSubassemblyBundles` (one child solve per distinct
// content key), then the parent solve composes each child leaf's transform into
// the top-level frame (`solveAssembly`'s `leaves`). A handle path
// `top/child/...` is the identity a drawing anchor names.

import type { AssemblyDoc, PartDoc, Transform3D } from '@/types/cad'
import { assemblyBundleKey } from '@/workspace/contentHash'
import { assemblyHashes, type AssemblyGraphSource } from '@/kernel/assemblyGraph'
import { createCompositeMemo, resolveSubassemblyBundles, type CompositeSolvePayload } from '@/kernel/assemblyComposite'
import { partInstances } from '@/utils/assemblyMutations'
import { mateSpecs, partSpecs } from '@/utils/assemblySolveInput'
import type { MateSpec } from '@/kernel/solveAssembly'
import type { PartInputSpec } from '@/kernel/worker/solverProtocol'
import type { AssemblyProjectionPart } from '@/kernel/drawing/types'

/** One part leaf at its composed world pose. */
export interface AssemblyPoseLeaf {
  path: string
  docId: string
  label: string
  transform: Transform3D
  visible: boolean
}

export interface AssemblyPoseResult {
  // Recursive content closure, the projection cache's invalidation key.
  key: string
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
export interface AssemblyPoseSource {
  entry(docId: string): { kind: 'part' | 'assembly'; contentHash: string; fileHashes?: string[] } | null
  readAssembly(docId: string): Promise<AssemblyDoc | null>
  partDoc(docId: string): PartDoc | undefined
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

function graphSource(source: AssemblyPoseSource): AssemblyGraphSource {
  return {
    entry(docId) {
      const entry = source.entry(docId)
      if (entry === null) return null
      return entry.kind === 'part'
        ? { kind: 'part', contentHash: entry.contentHash, fileHashes: entry.fileHashes ?? [] }
        : { kind: 'assembly', contentHash: entry.contentHash }
    },
    readAssembly: docId => source.readAssembly(docId),
  }
}

/**
 * The projection cache's closure for one assembly, computed without solving:
 * the recursive content key over every part, sub-assembly and file hash.
 */
export async function assemblyContentKey(
  assemblyId: string,
  doc: AssemblyDoc,
  source: AssemblyPoseSource,
): Promise<string> {
  const entry = source.entry(assemblyId)
  if (entry === null || entry.kind !== 'assembly') {
    throw new Error(`the assembly '${source.nameOf(assemblyId)}' is missing`)
  }
  const { hashes, complete } = await assemblyHashes(partInstances(doc), graphSource(source))
  if (!complete) {
    const missing = await unresolvedInstances(doc, source)
    throw new Error(missing.length > 0
      ? `cannot resolve the instance${missing.length === 1 ? '' : 's'} ${missing.join(', ')}`
      : 'the assembly references an instance whose content cannot be resolved')
  }
  return assemblyBundleKey(entry.contentHash, Object.values(hashes))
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
  if (entry === null || entry.kind !== 'assembly') {
    throw new Error(`the assembly '${ctx.source.nameOf(assemblyId)}' is missing`)
  }
  const graph = graphSource(ctx.source)
  const { hashes, complete } = await assemblyHashes(partInstances(doc), graph)

  const memo = ctx.memo ?? createCompositeMemo()
  const resolution = await resolveSubassemblyBundles(doc, {
    kindOf: (docId) => ctx.source.entry(docId)?.kind,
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
  for (const inst of partSpecs(doc)) {
    const solved = payload.leaves?.[inst.handle] ?? []
    const add = (docId: string, transform: Transform3D, visible: boolean, relative?: string) => {
      if (!visible) return
      const count = (counts.get(docId) ?? 0) + 1
      counts.set(docId, count)
      const base = ctx.source.nameOf(docId) || docId
      leaves.push({
        path: relative === undefined ? inst.handle : `${inst.handle}/${relative}`,
        docId,
        label: count === 1 ? base : `${base} (${count})`,
        transform,
        visible,
      })
    }
    if (solved.length === 0) {
      add(inst.doc_id, payload.transforms[inst.handle] ?? inst.transform, inst.visible !== false)
      continue
    }
    for (const leaf of solved) {
      add(leaf.doc_id, leaf.transform, leaf.visible && inst.visible !== false, leaf.path)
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
      spec: { ...part, id: leaf.docId },
      transform: leaf.transform,
    }
  })

  return {
    key: assemblyBundleKey(entry.contentHash, Object.values(hashes)),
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
    if (entry === null) {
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
