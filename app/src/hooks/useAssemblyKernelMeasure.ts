// The assembly's kernel readout: the cells the bundle adapter cannot answer
// analytically (a spline length, a freeform face area, an instance volume, an
// instance clearance).
//
// The anchor solver holds meshes only, so the request is resolved through
// `resolveLeafPick` to the leaf part document and world pose the OCC worker can
// rebuild, then sent there. That makes the request self-describing: the key
// below names the resolved leaf selection, its poses and the workspace revision,
// and `useKernelAsk` drops a reply whose key the selection has moved past.
// Nothing here writes the document or records undo.
import { useMemo } from 'react'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useAssemblyStore } from '@/stores/assemblyStore'
import { workspaceStoreRevision } from '@/workspace/storeEvents'
import { fileIdsMissingFromWorker } from '@/kernel/worker/workerFiles'
import { getFileRegistry } from '@/persistence/fileRegistry'
import { resolveFilesSessionFirst } from '@/persistence/fileRegistry/resolve'
import { measureAssemblyViaWorker, type MeasureReply } from '@/kernel/worker/solverClient'
import { collectExportFileIds, loadPartContents, buildPlacedPartSpecs } from '@/utils/assemblyExport'
import { planLeafPicks, type CompositeLeafIdentity, type LeafPickTarget } from '@/utils/assemblyLeafPicks'
import type { AssemblyDoc, PartInstance, PartResult, Transform3D } from '@/types/cad'
import type { MeasureAssemblyPick } from '@/kernel/worker/solverProtocol'
import type { AssemblyMeasureAsk } from '@/utils/assemblyMeasurements'
import { formatKernelReadout, type KernelMeasureState } from './useKernelMeasure'
import { useKernelAsk } from './useKernelAsk'

function picksKey(picks: readonly MeasureAssemblyPick[]): string {
  return picks
    .map((pick) => pick.kind === 'group'
      ? `group:${[...pick.handles].sort().join('+')}`
      : pick.kind === 'body'
        ? `${pick.handle}/body`
        : `${pick.handle}/${pick.partIndex}/${pick.kind}/${pick.index}`)
    .join(',')
}

/**
 * A pose as a key fragment. Rounded because the key must change when the part
 * moves, not on every floating-point wobble a solve leaves behind.
 */
function poseKey(t: Transform3D | undefined): string {
  if (!t) return '-'
  const round = (v: number) => v.toFixed(6)
  return [t.tx, t.ty, t.tz, t.qx, t.qy, t.qz, t.qw].map(round).join(',')
}

type AssemblyKernelReply =
  | { ok: true; reply: MeasureReply }
  | { ok: false; error: string }

/**
 * Load the leaf documents and build their placed specs. A leaf that cannot be
 * read fails the row by name rather than leaving it silently empty.
 */
async function loadLeafSpecs(leaves: readonly LeafPickTarget[]) {
  const instances: PartInstance[] = leaves.map((leaf) => ({
    handle: leaf.handle,
    doc_id: leaf.doc_id,
    ...(leaf.part_id !== undefined && { part_id: leaf.part_id }),
    doc_rev: 0,
    transform: leaf.transform,
  }))
  const transforms: Record<string, Transform3D> = {}
  for (const leaf of leaves) transforms[leaf.handle] = leaf.transform
  const byDoc = new Map<string, PartInstance>()
  for (const instance of instances) {
    if (!byDoc.has(instance.doc_id)) byDoc.set(instance.doc_id, instance)
  }
  const loaded = new Map<string, Parameters<typeof buildPlacedPartSpecs>[2][string]>()
  await Promise.all([...byDoc].map(async ([docId, instance]) => {
    try {
      const contents = await loadPartContents([instance])
      loaded.set(docId, contents[docId])
    } catch {
      throw new Error(`cannot read ${docId}`)
    }
  }))
  const contents = Object.fromEntries(loaded)
  return { instances, parts: buildPlacedPartSpecs(instances, transforms, contents) }
}

/**
 * Ask the OCC worker for one assembly kernel cell. `ask` is the pure core's
 * question (null when the bundle's analytic facts answered), `doc` the document
 * whose instances the picks name and `drawn` the settled poses the viewport
 * draws.
 */
export function useAssemblyKernelMeasure(
  ask: AssemblyMeasureAsk | null,
  doc: AssemblyDoc | null,
  drawn: Readonly<Record<string, Transform3D>>,
): KernelMeasureState {
  const leaves = useAssemblyStore(s => s.leaves ?? {})
  const parts = useAssemblyStore(s => s.parts)
  const baseTransforms = useAssemblyStore(s => s.pickGeometryPose)

  // Composite part -> leaf identity, keyed like the store's solved parts.
  const leafIdentities = useMemo(() => {
    const out: Record<string, CompositeLeafIdentity> = {}
    for (const [id, part] of Object.entries(parts as Record<string, PartResult>)) {
      if (part.leaf_path === undefined && part.leaf_body === undefined && part.leaf_part_id === undefined) continue
      out[id] = {
        ...(part.leaf_path !== undefined && { leafPath: part.leaf_path }),
        ...(part.leaf_body !== undefined && { leafBody: part.leaf_body }),
        ...(part.leaf_part_id !== undefined && { leafPartId: part.leaf_part_id }),
      }
    }
    return out
  }, [parts])

  const plan = useMemo(() => {
    if (ask === null) return null
    return planLeafPicks(ask.picks, {
      transforms: drawn,
      baseTransforms,
      leaves,
      identities: leafIdentities,
    })
  }, [ask, drawn, baseTransforms, leaves, leafIdentities])

  const resolvable = ask !== null && doc !== null && plan !== null

  const key = !resolvable || ask === null || plan === null
    ? null
    : [
        ask.op,
        picksKey(plan.picks),
        plan.parts.map((leaf) => `${leaf.handle}@${poseKey(leaf.transform)}`).join(';'),
        plan.parts.map((leaf) => `${leaf.doc_id}:${leaf.part_id ?? ''}`).join(','),
        String(workspaceStoreRevision()),
      ].join('|')

  const request = ask === null || plan === null || doc === null
    ? null
    : async (): Promise<AssemblyKernelReply | null> => {
        let loaded: Awaited<ReturnType<typeof loadLeafSpecs>>
        try {
          loaded = await loadLeafSpecs(plan.parts)
        } catch (e) {
          // Only a leaf that cannot be read is named in the row; a worker
          // refusal stays silent like the part editor's kernel cell.
          return { ok: false, error: e instanceof Error ? e.message : String(e) }
        }
        const { instances, parts: placed } = loaded
        if (placed.length !== instances.length) {
          return { ok: false, error: 'cannot read a leaf part' }
        }
        const session = useWorkspaceSessionStore.getState().session
        const fileIds = fileIdsMissingFromWorker(collectExportFileIds(placed))
        const files = fileIds.length
          ? await resolveFilesSessionFirst(session, getFileRegistry(), fileIds)
          : undefined
        const reply = await measureAssemblyViaWorker(
          placed.map(({ handle, spec, transform, partId }) => ({
            handle, spec, transform, ...(partId !== undefined && { partId }),
          })),
          ask.op,
          plan.picks,
          files,
        )
        return reply === null ? null : { ok: true, reply }
      }

  return useKernelAsk(key, request, (result) => {
    if (ask === null) return []
    return result.ok
      ? formatKernelReadout(ask.op, result.reply, 'mm')
      : [result.error]
  })
}
