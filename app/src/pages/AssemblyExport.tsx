import { forwardRef, useImperativeHandle, useMemo, useState } from 'react'
import { stringify as stringifyYaml } from 'yaml'
import ExportDialog from '@/components/dialogs/ExportDialog'
import type { ExportFormat, ExportRequest } from '@/components/dialogs/ExportDialog'
import { useAssemblyStore } from '@/stores/assemblyStore'
import { useToast } from '@/contexts/ToastContext'
import { exportAssemblyViaWorker } from '@/kernel/worker/solverClient'
import { fileIdsMissingFromWorker } from '@/kernel/worker/workerFiles'
import { getFileRegistry } from '@/persistence/fileRegistry'
import { resolveFilesSessionFirst } from '@/persistence/fileRegistry/resolve'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { downloadBlob } from '@/utils/core/downloadBlob'
import { instanceLabel, MISSING_PART_LABEL, type PartRefsByDoc } from '@/utils/instanceLabel'
import { partInstances } from '@/utils/assemblyMutations'
import { swapExtension } from '@/utils/core/exportFileName'
import {
  buildExportPartsFromLeaves,
  collectExportFileIds,
  exportableInstances,
  flattenExportLeaves,
  loadPartContents,
} from '@/utils/assemblyExport'
import { planExport, zipExportFiles, type ExportPart } from '@/utils/exportSelection'
import type { TessellationPreset } from '@/kernel/tessellationPresets'
import type { AssemblyDoc, PartInstance, Transform3D } from '@/types/cad'

// The editor holds the solved poses and part documents, so it offers every
// format the part editor does. An assembly exported from the workspace list
// offers its source only: the list never runs the mate solve.
const ASSEMBLY_FORMATS: readonly ExportFormat[] = ['step', 'stl', 'yaml']

export interface AssemblyExportHandle {
  openExport: () => void
}

interface AssemblyExportProps {
  doc: AssemblyDoc | null
  docName: string | null
  // Part doc id -> display name, so the parts list names an instance the way the
  // tree does rather than by its raw doc id.
  docNames?: Record<string, string>
  // Part manifests, so multi-part labels and missing parts read like the tree.
  partRefs?: PartRefsByDoc
}

/**
 * The assembly's export dialog. STEP and STL both rehydrate each leaf part's
 * B-rep on the OCC worker and place the solids at their solved poses; STEP
 * writes the compound, STL meshes it at the dialog's tessellation preset. YAML
 * writes the assembly document itself. See `utils/assemblyExport.ts`.
 *
 * The parts choice comes from the document: the selection made in the tree or
 * viewport before the dialog opened, or every visible instance. Multiple parts
 * can become one consolidated file or a zip with an entry per part.
 */
const AssemblyExport = forwardRef<AssemblyExportHandle, AssemblyExportProps>(
  function AssemblyExport({ doc, docName, docNames = {}, partRefs }, ref) {
    const toast = useToast()
    const [isOpen, setIsOpen] = useState(false)
    const subject = useAssemblyStore(s => s.subject)

    useImperativeHandle(ref, () => ({ openExport: () => setIsOpen(true) }))

    const instances = doc ? exportableInstances(doc) : []
    const allInstances = doc ? partInstances(doc) : []
    const exportParts: ExportPart[] = instances.map(inst => ({
      id: inst.handle,
      name: instanceLabel(allInstances, docNames, inst.handle, partRefs)
        ?? docNames[inst.doc_id]
        ?? MISSING_PART_LABEL,
    }))
    const selectedPartIds = useMemo(
      () => subject?.kind === 'part' ? [subject.handle] : [],
      [subject],
    )

    const handleDownload = async (request: ExportRequest) => {
      const { format, fileName, selection, tessellation } = request
      if (!doc) return
      if (format === 'yaml') {
        // The source is the assembly document itself, serialised exactly as the
        // save path stores it, so the file re-imports as this assembly and the
        // bytes match the workspace list's export of the same row.
        try {
          downloadBlob(new Blob([stringifyYaml(doc)], { type: 'application/yaml' }), fileName)
        } catch (e) {
          console.error('Assembly export error:', e)
          toast.reject(`Could not export: ${e instanceof Error ? e.message : e}`)
        } finally {
          setIsOpen(false)
        }
        return
      }
      if (instances.length === 0) {
        toast.reject('Could not export: the assembly has no visible parts')
        setIsOpen(false)
        return
      }
      if (format === 'dxf_flat') {
        // The assembly dialog never offers a flat DXF: a flat is one part body,
        // exported from its own editor.
        toast.reject('Could not export: a flat DXF is a part export')
        setIsOpen(false)
        return
      }
      if (format === 'svg' || format === 'pdf' || format === 'dxf') {
        toast.reject('Could not export: a drawing format is not an assembly export')
        setIsOpen(false)
        return
      }
      const plan = planExport(exportParts, selection, format, fileName)
      if (plan.length === 0) {
        toast.reject('Could not export: no parts selected')
        setIsOpen(false)
        return
      }
      try {
        const poses = useAssemblyStore.getState().settledPoses()
        const bytesFor = (ids: string[]): Promise<Uint8Array | null> =>
          buildBytes(format, tessellation, subsetInstances(instances, ids), poses)

        if (selection.bundle === 'zip') {
          // One archive, always: a single chosen part still arrives as a
          // one-entry zip rather than a bare file.
          const files = await Promise.all(plan.map(async entry => {
            const bytes = await bytesFor(entry.partIds)
            if (!bytes) throw new EmptyAssemblyError()
            return { name: entry.name, bytes }
          }))
          const zip = await zipExportFiles(files)
          downloadBlob(new Blob([zip as BlobPart], { type: 'application/zip' }), swapExtension(fileName, 'zip'))
        } else {
          // All Parts and Selected Parts both collapse into one file here; the
          // plan names the subset when the scope is selected.
          const bytes = await bytesFor(plan[0].partIds)
          if (!bytes) throw new EmptyAssemblyError()
          downloadBlob(new Blob([bytes as BlobPart], { type: exportMime(format) }), plan[0].name)
        }
      } catch (e) {
        if (e instanceof EmptyAssemblyError) {
          toast.reject('Could not export: no solid geometry to export')
          return
        }
        console.error('Assembly export error:', e)
        toast.reject(`Could not export: ${e instanceof Error ? e.message : e}`)
      } finally {
        setIsOpen(false)
      }
    }

    return (
      <ExportDialog
        isOpen={isOpen}
        defaultName={docName || 'assembly'}
        formats={ASSEMBLY_FORMATS}
        parts={exportParts.length > 0 ? exportParts : undefined}
        selectedPartIds={selectedPartIds}
        onDownload={handleDownload}
        onCancel={() => setIsOpen(false)}
      />
    )
  }
)

// A no-geometry result is a normal outcome (empty doc, invisible part), not a
// crash; its own type lets the caller word it as such.
class EmptyAssemblyError extends Error {}

function subsetInstances(instances: PartInstance[], ids: string[]): PartInstance[] {
  const wanted = new Set(ids)
  return instances.filter(inst => wanted.has(inst.handle))
}

function exportMime(format: 'step' | 'stl'): string {
  return format === 'step' ? 'application/step' : 'model/stl'
}

/**
 * Serialise a subset of the placed instances on the worker. Both formats rebuild
 * each leaf part's B-rep, so a rigid sub-assembly is flattened to its leaves at
 * their composed poses first; STL additionally meshes at the chosen preset. The
 * solved bundle meshes are no use here: they are tessellated for drawing, at a
 * finer deflection than any preset, so re-encoding them would ignore the choice.
 */
async function buildBytes(
  format: 'step' | 'stl',
  tessellation: TessellationPreset,
  instances: PartInstance[],
  poses: Record<string, Transform3D>,
): Promise<Uint8Array | null> {
  const store = useAssemblyStore.getState()
  const leaves = flattenExportLeaves(instances, store.leaves ?? {}, poses)
  const parts = buildExportPartsFromLeaves(leaves, await loadPartContents(leaves))
  const session = useWorkspaceSessionStore.getState().session
  const fileIds = fileIdsMissingFromWorker(collectExportFileIds(parts))
  const files = fileIds.length ? await resolveFilesSessionFirst(session, getFileRegistry(), fileIds) : undefined
  return exportAssemblyViaWorker(parts, format === 'stl' ? { format, tessellation } : { format }, files)
}

export default AssemblyExport
