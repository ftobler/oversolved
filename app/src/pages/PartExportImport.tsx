import { forwardRef, useState, useImperativeHandle } from 'react'
import { stringify as stringifyYaml } from 'yaml'
import ExportDialog from '@/components/dialogs/ExportDialog'
import type { ExportFormat, ExportRequest, ExportSheetPart } from '@/components/dialogs/ExportDialog'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useToast } from '@/contexts/ToastContext'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { downloadBlob } from '@/utils/core/downloadBlob'
import { swapExtension } from '@/utils/core/exportFileName'
import { LENGTH_UNIT_NAME, lengthUnitOf } from '@/utils/lengthUnit'
import { EmptyExportError, exportMime, exportPartBytes, partExportSpec, type PartExportOptions } from '@/utils/partExport'
import { planExport, zipExportFiles, type ExportPart, type ExportScope } from '@/utils/exportSelection'
import { isWholePartSelectionId } from '@/utils/query/selectionId'
import { partDisplayName } from '@/utils/core/partDisplayName'
import { flatDxfViaWorker } from '@/kernel/worker/solverClient'
import { useEditorState } from '@/hooks/useEditorState'
import { applySetLengthUnit } from '@/utils/yamlMutations'
import type { LengthUnit, PartDoc } from '@/types/cad'

interface PartExportImportProps {
  uuid: string
  // The unit is a document field, so the export dialog hands the pick here and
  // the page records it as the usual `set_length_unit` mutation.
  onSetLengthUnit: (unit: LengthUnit) => void
}

export interface PartExportImportHandle {
  openExport: (partId?: string | null, defaultName?: string) => void
}

const PartExportImport = forwardRef<PartExportImportHandle, PartExportImportProps>(
  function PartExportImport({ uuid, onSetLengthUnit }, ref) {
    const doc = usePartEditorStore(s => s.doc)
    const lengthUnit = lengthUnitOf(doc?.length_unit)
    const toast = useToast()

    const [exportDialogOpen, setExportDialogOpen] = useState(false)
    const [exportDefaultName, setExportDefaultName] = useState('export')
    // Snapshot taken when the dialog opens: the modal covers the parts list and
    // viewport where the user makes the selection, so the dialog must not read
    // the live selection back.
    const [exportParts, setExportParts] = useState<readonly ExportPart[]>([])
    const [exportSelectedIds, setExportSelectedIds] = useState<readonly string[]>([])
    const [exportDefaultScope, setExportDefaultScope] = useState<ExportScope>('all')
    const [exportSheetParts, setExportSheetParts] = useState<readonly ExportSheetPart[]>([])

    useImperativeHandle(ref, () => ({
      openExport: (partId, defaultName) => {
        // The header export is disabled while an edit is open because the
        // document is half authored; the body context menu reaches this same
        // dialog, so it takes the same gate instead of reading the draft.
        if (useEditorState.getState().editingFeatureId !== null) {
          toast.reject('Cannot export while an edit is open: finish the edit first.')
          return
        }
        const name = defaultName ?? 'export'
        // The store map is the solve's live parts; `parts` is the export
        // selection this dialog builds from it.
        const solveParts = usePartEditorStore.getState().parts
        const labels = usePartEditorStore.getState().partLabels
        const parts: ExportPart[] = Object.keys(solveParts).map((id) => ({
          id,
          name: partDisplayName(id, labels, Object.keys(solveParts)),
        }))
        // A body context-menu export can name a body the current solve has not
        // published yet. Keep it as the one available part rather than losing
        // the explicit target.
        if (partId && !parts.some(part => part.id === partId)) {
          parts.unshift({ id: partId, name })
        }
        setExportParts(parts)
        setExportSelectedIds(partId ? [partId] : selectedPartIds(useSketchEditorStore.getState().normalSelection, parts))
        setExportDefaultScope(partId ? 'selected' : 'all')
        setExportDefaultName(name)
        // The sheets map is the solve's live sheet bodies; a body carries its
        // status, so an ended one is still exportable.
        setExportSheetParts(
          Object.entries(usePartEditorStore.getState().sheets).map(([id, sheet]) => ({
            id,
            name: partDisplayName(id, labels, Object.keys(solveParts)),
            status: sheet.status,
          })),
        )
        setExportDialogOpen(true)
      },
    }))

    const handleExportDownload = async ({
      format, tessellation, fileName, selection, documentUnit: requestedUnit, sheetPartId,
    }: ExportRequest) => {
      if (!doc?.features) return
      // The dialog's pick wins; a caller that does not offer the control passes
      // nothing and the document's own unit is used.
      const unit = requestedUnit ?? lengthUnit
      // A cancel or a failed export must not reinterpret the document behind
      // the dialog, so the pick persists only with the bytes. The download can
      // take seconds, so re-read the live unit: a document swap or an undo
      // during the export must not be overwritten by this stale pick.
      const recordUnit = () => {
        if (unit === lengthUnit) return
        const live = usePartEditorStore.getState().doc
        if (!live?.features || lengthUnitOf(live.length_unit) !== lengthUnit) {
          // The unit moved during the download (an undo, a document swap), so
          // applying this stale pick would overwrite a newer decision.
          toast.warn('Document unit unchanged: the document changed during the export')
          return
        }
        onSetLengthUnit(unit)
        toast.succeed(`Document unit set to ${LENGTH_UNIT_NAME[unit]}`)
      }
      // A flat DXF is one body's pattern, written by the Rust export in the
      // Worker. There is no document change and no unit reinterpretation: the
      // file states the unit the stored numbers are in.
      if (format === 'dxf_flat') {
        const partId = sheetPartId ?? exportSheetParts[0]?.id
        if (partId === undefined) {
          toast.reject('Could not export: the part has no sheet body')
          setExportDialogOpen(false)
          return
        }
        const partFileName = exportSheetParts.find(part => part.id === partId)?.name ?? partId
        try {
          const bytes = await flatDxfViaWorker(partId, {
            partName: exportDefaultName,
            bodyName: partFileName,
            unit,
            includeBendTable: true,
          })
          if (bytes === null) {
            toast.reject('Could not export: the solver worker is not available')
            return
          }
          downloadBlob(
            new Blob([bytes as BlobPart], { type: 'application/dxf' }),
            fileName.endsWith('.dxf') ? fileName : swapExtension(fileName, 'dxf'),
          )
          recordUnit()
        } catch (e) {
          toast.reject(`Could not export: ${e instanceof Error ? e.message : e}`)
        } finally {
          setExportDialogOpen(false)
        }
        return
      }
      // The YAML source is the document itself, so it needs no kernel round-trip
      // and no geometry: serialise the in-memory doc exactly as `saveDoc` stores
      // it, builtins included, so the file re-imports as the same document.
      if (format === 'yaml') {
        try {
          const blob = new Blob([stringifyYaml(doc)], { type: 'application/yaml' })
          downloadBlob(blob, fileName || `${exportDefaultName}.yaml`)
        } catch (e) {
          console.error('Export error:', e)
          toast.reject(`Could not export: ${e instanceof Error ? e.message : e}`)
        } finally {
          setExportDialogOpen(false)
        }
        return
      }
      if (format === 'svg' || format === 'pdf' || format === 'dxf') {
        toast.reject('Could not export: a drawing format is not a part export')
        setExportDialogOpen(false)
        return
      }
      // Export runs entirely in the WASM kernel (the same builder that solves the
      // doc). The Worker rebuilds the document, resolves the export shape (the
      // chosen bodies, or the compound of the whole part), and serialises it to
      // STEP/STL bytes. The build spec carries the picked unit, so the bytes are
      // right even though the document is only updated once the download lands.
      const spec = partExportSpec(withLengthUnit(doc, unit) as Record<string, unknown>, uuid)
      const plan = exportParts.length > 0
        ? planExport(exportParts, selection, format, fileName)
        : [{ name: fileName, partIds: [] }]
      if (plan.length === 0) {
        toast.reject('Could not export: no parts selected')
        setExportDialogOpen(false)
        return
      }
      try {
        const session = useWorkspaceSessionStore.getState().session
        // Consolidated All Parts keeps the pre-existing whole-document path:
        // the parts list mirrors the current rollback/preview solve, while a
        // document export covers the authored document. The explicit id path
        // is reserved for a narrower selected set and for per-part zip entries.
        const wholeDocument = selection.scope === 'all' && selection.bundle !== 'zip'
        const bytesFor = (partIds: readonly string[]) =>
          exportPartBytes(spec, exportOptions(format, tessellation, partIds, wholeDocument), session)

        if (selection.bundle === 'zip' && exportParts.length > 0) {
          // A zip needs one body id per entry, so it follows the parts list
          // above rather than the whole-document path.
          const files = await Promise.all(plan.map(async entry => ({
            name: entry.name,
            bytes: await bytesFor(entry.partIds),
          })))
          const zip = await zipExportFiles(files)
          downloadBlob(new Blob([zip as BlobPart], { type: 'application/zip' }), swapExtension(fileName, 'zip'))
        } else {
          const bytes = await bytesFor(plan[0].partIds)
          downloadBlob(new Blob([bytes as BlobPart], { type: exportMime(format) }), plan[0].name)
        }
        recordUnit()
      } catch (e) {
        if (e instanceof EmptyExportError) {
          toast.reject(`Could not export: ${e.message}`)
          return
        }
        console.error('Export error:', e)
        toast.reject(`Could not export: ${e instanceof Error ? e.message : e}`)
      } finally {
        setExportDialogOpen(false)
      }
    }

    return (
      <ExportDialog
        isOpen={exportDialogOpen}
        defaultName={exportDefaultName}
        parts={exportParts.length > 0 ? exportParts : undefined}
        selectedPartIds={exportSelectedIds}
        defaultScope={exportDefaultScope}
        documentUnit={lengthUnit}
        formats={exportFormats(exportSheetParts)}
        sheetParts={exportSheetParts}
        onDownload={handleExportDownload}
        onCancel={() => setExportDialogOpen(false)}
      />
    )
  }
)

/** The formats a solve can actually produce: a flat DXF joins STEP/STL/YAML
 *  only when the part has a sheet body. */
function exportFormats(sheets: readonly ExportSheetPart[]): readonly ExportFormat[] {
  return sheets.length > 0
    ? ['step', 'stl', 'yaml', 'dxf_flat']
    : ['step', 'stl', 'yaml']
}

/** The body ids the document had selected, in the parts list's order. Face and
 *  edge picks name geometry inside a body, not the body itself, so only a plain
 *  `@<bodyId>` entry counts. */
function selectedPartIds(
  selection: ReadonlySet<string>,
  parts: readonly ExportPart[],
): string[] {
  const selected = new Set<string>()
  for (const id of selection) {
    if (isWholePartSelectionId(id)) selected.add(id.slice(1))
  }
  return parts.filter(part => selected.has(part.id)).map(part => part.id)
}

function exportOptions(
  format: 'step' | 'stl',
  tessellation: PartExportOptions['tessellation'],
  partIds: readonly string[],
  wholeDocument: boolean,
): PartExportOptions {
  if (wholeDocument || partIds.length === 0) return { format, bodyId: null, tessellation }
  if (partIds.length === 1) return { format, bodyId: partIds[0], tessellation }
  return { format, bodyId: null, bodyIds: [...partIds], tessellation }
}

/** The export spec's unit, on a clone so the live document keeps meaning what
 *  it meant until the download succeeds. */
function withLengthUnit(doc: PartDoc, unit: LengthUnit): PartDoc {
  const spec: PartDoc = { ...doc }
  applySetLengthUnit(spec, unit)
  return spec
}

export default PartExportImport
