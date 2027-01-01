// Assembly export, main-thread side. Pure and viewport-free: the document, the
// solved transforms and the loaded part contents in, a worker request payload
// out.
//
// Both geometry formats are analytic: `exportAssemblyViaWorker` re-runs each
// part's feature stack on the OCC worker, places the solids at their solved
// poses, and compounds or meshes them there. STEP writes the compound; STL
// meshes it at the dialog's tessellation preset. The solved bundle meshes in
// `assemblyStore` are drawn at a finer deflection than any preset, so exporting
// them would silently override the user's choice. Heavy; exports are rare.
//
// A hidden part is absent from both formats. The export mirrors the scene the
// user is looking at, which is the only reading of "hide" that does not surprise.

import type { AssemblyDoc, PartInstance, Transform3D } from '@/types/cad'
import type { AssemblyLeaf } from '@/kernel/assemblyBundle'
import type { AssemblyExportPartSpec } from '@/kernel/worker/solverProtocol'
import { BUILTIN_FEATURE_IDS } from '@/utils/builtins'
import { backendBundle } from '@/adapters/backend'
import { docLoadErrorMessage, loadPartDocText } from '@/persistence/docSchema'
import { fileIdsInParts } from '@/persistence/fileRegistry/resolve'

/** A loaded PartDoc as the worker spec builder reads it. */
type PartContent = Record<string, unknown>
type PartContents = Record<string, Record<string, unknown>>

/** Visible part instances, in document order. */
export function exportableInstances(doc: AssemblyDoc): PartInstance[] {
  return (doc.features ?? [])
    .filter(f => f.kind === 'part_instance' && !!f.instance && f.instance.visible !== false)
    .map(f => f.instance!)
}

/** Load and validate each referenced PartDoc once, keyed by doc id, through the
 *  same loader the editors read through. A missing or invalid part rejects the
 *  whole export rather than silently omitting a body: a STEP file quietly short
 *  a component is worse than no file, and a spec that fails validation would
 *  otherwise rehydrate a half-parsed B-rep. */
export async function loadPartContents(
  instances: readonly { doc_id: string }[],
): Promise<Record<string, Record<string, unknown>>> {
  const ids = [...new Set(instances.map(i => i.doc_id))]
  const loaded = await Promise.all(ids.map(id => backendBundle.documents.load(id)))
  const out: PartContents = {}
  ids.forEach((id, i) => {
    const parsed = loadPartDocText(loaded[i].content, { name: loaded[i].name })
    if (!parsed.ok) throw new Error(`Part ${id}: ${docLoadErrorMessage(parsed.error)}`)
    out[id] = parsed.doc
  })
  return out
}

/** One leaf part at the world pose the flattened export places it at. */
export interface AssemblyExportLeaf {
  doc_id: string
  part_id?: string
  transform: Transform3D
}

/**
 * Flatten a solved assembly's instances to their leaf parts at world poses. A
 * direct instance is one leaf at its solved transform; a rigid sub-assembly
 * contributes every leaf its own solve flattened, with the composed pose the
 * worker returned. Hidden child leaves (the child document's own `visible`) are
 * omitted, matching the drawn scene.
 *
 * Falls back to the instance's seed (or its last solved pose) when the last
 * solve left no leaves (a never-solved assembly): exporting at the seed beats
 * refusing.
 */
export function flattenExportLeaves(
  instances: readonly PartInstance[],
  leaves: Readonly<Record<string, readonly AssemblyLeaf[]>>,
  solvedPoses: Record<string, Transform3D> = {},
): AssemblyExportLeaf[] {
  const out: AssemblyExportLeaf[] = []
  for (const inst of instances) {
    if (inst.visible === false) continue
    const solved = leaves[inst.handle]
    if (!solved || solved.length === 0) {
      out.push({
        doc_id: inst.doc_id,
        ...(inst.part_id !== undefined && { part_id: inst.part_id }),
        transform: solvedPoses[inst.handle] ?? inst.transform,
      })
      continue
    }
    for (const leaf of solved) {
      if (leaf.visible === false) continue
      out.push({
        doc_id: leaf.doc_id,
        ...(leaf.part_id !== undefined && { part_id: leaf.part_id }),
        transform: leaf.transform,
      })
    }
  }
  return out
}

/**
 * Worker payload for the analytic path: one entry per leaf whose PartDoc
 * content we could load, carrying its flattened world placement.
 *
 * Built-in features are stripped from the spec, as every build path does
 * (`useSolver`, `PartExportImport`): the origin and the three datum planes are
 * seeded by `initGlobalRepo`, not solved as features.
 */
export function buildExportPartsFromLeaves(
  leaves: readonly AssemblyExportLeaf[],
  contents: PartContents,
): AssemblyExportPartSpec[] {
  const out: AssemblyExportPartSpec[] = []
  for (const leaf of leaves) {
    const content = contents[leaf.doc_id]
    if (!content) continue
    const features = Array.isArray(content.features)
      ? (content.features as { id: string }[]).filter(f => !BUILTIN_FEATURE_IDS.has(f.id))
      : []
    out.push({
      spec: { ...content, id: leaf.doc_id, features },
      transform: leaf.transform,
      ...(leaf.part_id !== undefined && { partId: leaf.part_id }),
    })
  }
  return out
}

/**
 * One placed spec per instance, with the instance handle kept so the
 * measurement path can address each instance's picks; the export wire drops it.
 */
export function buildPlacedPartSpecs(
  instances: PartInstance[],
  transforms: Record<string, Transform3D>,
  contents: PartContents,
): { handle: string; spec: PartContent; transform: Transform3D; partId?: string }[] {
  const out: { handle: string; spec: PartContent; transform: Transform3D; partId?: string }[] = []
  for (const inst of instances) {
    const content = contents[inst.doc_id]
    if (!content) continue
    const features = Array.isArray(content.features)
      ? (content.features as { id: string }[]).filter(f => !BUILTIN_FEATURE_IDS.has(f.id))
      : []
    out.push({
      handle: inst.handle,
      spec: { ...content, id: inst.doc_id, features },
      transform: transforms[inst.handle] ?? inst.transform,
      ...(inst.part_id !== undefined && { partId: inst.part_id }),
    })
  }
  return out
}

/** The direct-instance form, kept for callers that have not solved (tests, a
 *  non-editor export path). It is `flattenExportLeaves` with no leaves. */
export function buildExportParts(
  instances: PartInstance[],
  transforms: Record<string, Transform3D>,
  contents: PartContents,
): AssemblyExportPartSpec[] {
  return buildPlacedPartSpecs(instances, transforms, contents)
    .map(({ spec, transform, partId }) => ({ spec, transform, ...(partId !== undefined && { partId }) }))
}

// Every import file the export parts reference, deduped. One shared map means a
// part file referenced by N instances crosses the worker boundary once.
export function collectExportFileIds(parts: AssemblyExportPartSpec[]): string[] {
  return fileIdsInParts(parts)
}
