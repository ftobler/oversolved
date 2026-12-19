import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import Dialog from '@/components/dialogs/Dialog'
import { Spinner } from '@/components/shared/Spinner'
import { SegmentThumb, useSegmentThumb } from '@/components/shared/SegmentThumb'
import { defaultExportFileName, ensureExtension, sanitizeBaseName, swapExtension } from '@/utils/core/exportFileName'
import { LENGTH_UNIT_LABEL, lengthUnitOf } from '@/utils/lengthUnit'
import type { LengthUnit } from '@/types/cad'
import { isDevBuild } from '@/kernel/isDevBuild'
import {
  DEFAULT_TESSELLATION_PRESET,
  TESSELLATION_PRESET_ORDER,
  type TessellationPreset,
} from '@/kernel/tessellationPresets'
import {
  DEFAULT_EXPORT_SELECTION,
  exportHasOutput,
  type ExportBundle,
  type ExportPart,
  type ExportScope,
  type ExportSelection,
} from '@/utils/exportSelection'
import '@/components/dialogs/ExportDialog.css'

export type ExportFormat = 'step' | 'stl' | 'yaml' | 'dxf_flat' | 'svg' | 'pdf' | 'dxf'

/** Everything the user chose, handed to the caller in one object. */
export interface ExportRequest {
  format: ExportFormat
  // STL mesh quality; the caller forwards it to the kernel (STEP ignores it).
  tessellation: TessellationPreset
  fileName: string
  // Which parts to cover and how to bundle them. The full document for YAML.
  selection: ExportSelection
  // The document unit to leave the document in, when the caller shows the
  // control. The caller applies it after a successful download; absent means
  // the caller has no live document to write (an assembly, a workspace row).
  documentUnit?: LengthUnit
  // The body a flat DXF names. Only a sheet part offers the format; the dialog
  // shows a picker when the part has several bodies.
  sheetPartId?: string
  // The sheet an SVG or DXF drawing export names. PDF exports every sheet.
  sheet?: string
}

export interface ExportDialogProps {
  isOpen: boolean
  defaultName: string
  onDownload: (request: ExportRequest) => void | Promise<void>
  onCancel: () => void
  /**
   * The parts the caller can export. Omitted when the caller has no part list
   * to offer (a workspace row, a part whose solve published no bodies): the
   * scope controls are hidden and the export covers everything.
   */
  parts?: readonly ExportPart[]
  /**
   * The parts selected in the document before this dialog opened. The dialog
   * never edits this selection: the modal hides the viewport, so the choice is
   * a snapshot. Omitted or empty disables "Selected Parts"; the option stays
   * visible so the user can see why.
   */
  selectedPartIds?: readonly string[]
  /**
   * Which scope starts selected when there is a multi-part list. The body
   * context menu opens the dialog already aimed at that body; the toolbar
   * export starts from All Parts.
   */
  defaultScope?: ExportScope
  /**
   * The formats offered, in display order; the first is the one selected when
   * the current pick is not offered. An assembly exported from the workspace
   * list only offers its source, since the list never runs the mate solve; each
   * caller names what it can actually produce rather than presenting a broken
   * option.
   */
  formats?: readonly ExportFormat[]
  /**
   * The part document's length unit. Providing it shows the unit control, which
   * is a document property rather than a file option: the numbers keep their
   * values and are read in the picked unit, so the part's real size changes.
   * Omitted by callers with no live document to write (an assembly, a workspace
   * row).
   */
  documentUnit?: LengthUnit
  /**
   * The sheet bodies a "Flat pattern (DXF)" can name. Empty/absent hides the
   * format; one body needs no picker and several do. A body still tracked or
   * ended (frozen or final) is listed; an untracked body has no flat.
   */
  sheetParts?: readonly ExportSheetPart[]
  // A drawing's sheets, in document order. The SVG and DXF tabs offer the
  // picker; PDF exports every sheet and shows a note instead.
  sheets?: readonly ExportSheetOption[]
  // The sheet a drawing caller starts on: usually the one selected in the editor.
  defaultSheetId?: string
}

export interface ExportSheetOption {
  id: string
  name: string
}

export interface ExportSheetPart {
  id: string
  name: string
  status: 'tracked' | 'ended_frozen' | 'ended_final'
}

const ALL_FORMATS: readonly ExportFormat[] = ['step', 'stl', 'yaml']
const FORMAT_LABEL: Record<ExportFormat, string> = {
  step: 'STEP', stl: 'STL', yaml: 'YAML', dxf_flat: 'DXF flat', svg: 'SVG', pdf: 'PDF', dxf: 'DXF',
}
const FORMAT_EXTENSION: Record<ExportFormat, string> = {
  step: 'step', stl: 'stl', yaml: 'yaml', dxf_flat: 'dxf', svg: 'svg', pdf: 'pdf', dxf: 'dxf',
}
const PRESET_LABEL: Record<TessellationPreset, string> = { fine: 'Fine', normal: 'Normal', coarse: 'Coarse' }
const BUNDLE_LABEL: Record<ExportBundle, string> = { consolidated: 'One file', zip: 'ZIP archive' }

interface FormatTabsProps {
  formats: readonly ExportFormat[]
  format: ExportFormat
  disabled: boolean
  tabRefs: { current: Array<HTMLButtonElement | null> }
  tabPanelId: string
  onSelect: (format: ExportFormat) => void
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, index: number) => void
}

function FormatTabs({
  formats, format, disabled, tabRefs, tabPanelId, onSelect, onKeyDown,
}: FormatTabsProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  useSegmentThumb(trackRef, formats.findIndex(option => option === format))
  return (
    <div
      ref={trackRef}
      className="segment-track export-dialog-tabs"
      role="tablist"
      aria-label="Export format"
    >
      <SegmentThumb />
      {formats.map((option, index) => (
        <button
          key={option}
          ref={element => { tabRefs.current[index] = element }}
          type="button"
          role="tab"
          className="segment-item export-dialog-tab"
          aria-label={FORMAT_LABEL[option]}
          aria-selected={format === option}
          aria-controls={tabPanelId}
          id={`${tabPanelId}-tab-${option}`}
          tabIndex={format === option ? 0 : -1}
          disabled={disabled}
          onClick={() => onSelect(option)}
          onKeyDown={event => onKeyDown(event, index)}
        >
          {FORMAT_LABEL[option]}
        </button>
      ))}
    </div>
  )
}

interface SegmentedChoiceOption<T extends string> {
  value: T
  label: string
  ariaLabel?: string
  disabled?: boolean
  trailing?: ReactNode
}

interface SegmentedChoicesProps<T extends string> {
  name: string
  value: T
  options: readonly SegmentedChoiceOption<T>[]
  disabled?: boolean
  onChange: (value: T) => void
}

// One radio group on the shared sliding-thumb track. It mounts with the group
// it draws, so a group that appears with a format starts without motion.
function SegmentedChoices<T extends string>({
  name, value, options, disabled = false, onChange,
}: SegmentedChoicesProps<T>) {
  const trackRef = useRef<HTMLDivElement>(null)
  useSegmentThumb(trackRef, options.findIndex(option => option.value === value))
  return (
    <div ref={trackRef} className="segment-track export-dialog-choices">
      <SegmentThumb />
      {options.map(option => (
        <label className="segment-item export-dialog-choice" key={option.value}>
          <input
            type="radio"
            name={name}
            value={option.value}
            aria-label={option.ariaLabel}
            checked={option.value === value}
            disabled={disabled || (option.disabled ?? false)}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}</span>
          {option.trailing}
        </label>
      ))}
    </div>
  )
}

export default function ExportDialog({
  isOpen,
  defaultName,
  onDownload,
  onCancel,
  parts,
  selectedPartIds = [],
  defaultScope = 'all',
  formats = ALL_FORMATS,
  documentUnit,
  sheetParts = [],
  sheets = [],
  defaultSheetId,
}: ExportDialogProps) {
  const [picked, setFormat] = useState<ExportFormat>(formats[0])
  // Derived rather than reset in an effect: one mounted dialog serves callers
  // with different format sets, and a pick the current caller cannot produce
  // falls back to its first format on the very render it would have shown.
  const format = formats.includes(picked) ? picked : formats[0]
  const [tessellation, setTessellation] = useState<TessellationPreset>(DEFAULT_TESSELLATION_PRESET)
  const [selection, setSelection] = useState<ExportSelection>(DEFAULT_EXPORT_SELECTION)
  const [unit, setUnit] = useState<LengthUnit>(lengthUnitOf(documentUnit))
  const [fileName, setFileName] = useState(() => defaultExportFileName(defaultName, FORMAT_EXTENSION[format]))
  const [sheetPartId, setSheetPartId] = useState<string>(() => sheetParts[0]?.id ?? '')
  const [sheetId, setSheetId] = useState<string>(() => defaultSheetId ?? sheets[0]?.id ?? '')
  const [isExporting, setIsExporting] = useState(false)
  // Starts false, not `isOpen`: a caller that mounts the dialog already open
  // must still take the opening snapshot once, like one that opens it later.
  const wasOpen = useRef(false)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const tabPanelId = useId()

  // The dialog stays mounted between exports, so the document name only reaches
  // it after the first open. Re-seed the field and the part choice on every
  // open, but never while it is open: that would wipe whatever the user typed or
  // chose. The selected ids are captured here, not read live: the viewport that
  // made the selection is covered by this modal.
  useEffect(() => {
    if (isOpen && !wasOpen.current) {
      const ids = [...selectedPartIds]
      setFileName(defaultExportFileName(defaultName, FORMAT_EXTENSION[format]))
      setSelection({
        ...DEFAULT_EXPORT_SELECTION,
        scope: defaultScope === 'selected' && ids.length > 0 ? 'selected' : 'all',
        selectedIds: ids,
      })
      setUnit(lengthUnitOf(documentUnit))
      // A body context-menu export aimed at a sheet keeps that body; otherwise
      // the first sheet the solve reported is the safe default.
      setSheetPartId(
        sheetParts.find(part => ids.includes(part.id))?.id ?? sheetParts[0]?.id ?? '',
      )
      setSheetId(
        sheets.find(sheet => sheet.id === defaultSheetId)?.id ?? sheets[0]?.id ?? '',
      )
    }
    wasOpen.current = isOpen
  }, [isOpen, defaultName, format, defaultScope, selectedPartIds, documentUnit, sheetParts, sheets, defaultSheetId])

  // Read the captured ids, never the live prop: once the modal is up, the
  // document selection behind it is no longer the user's answer to this
  // question. Parts still have to exist in this caller's list so a stale id
  // from another document cannot keep "Selected Parts" available.
  const selectedIdSet = new Set(selection.selectedIds)
  const validSelectedIds = parts
    ? parts.filter(part => selectedIdSet.has(part.id)).map(part => part.id)
    : []
  const isFlat = format === 'dxf_flat'
  const isDrawing = format === 'svg' || format === 'pdf' || format === 'dxf'
  const showScope = !isFlat && !isDrawing && format !== 'yaml' && !!parts && parts.length > 1
  const showBundle = !isFlat && !isDrawing && format !== 'yaml' && !!parts && parts.length > 1
  const selectedCount = validSelectedIds.length
  // Even when the caller offers only one part (so the scope controls are
  // hidden), a body context-menu export still starts on its explicit target.
  // The request keeps that narrower scope rather than widening it to All Parts.
  const scope: ExportScope = selection.scope === 'selected' && selectedCount > 0
    ? 'selected'
    : 'all'
  const bundle: ExportBundle = showBundle ? selection.bundle : 'consolidated'

  const sheetPart = sheetParts.find(part => part.id === sheetPartId) ?? sheetParts[0]
  const sheet = sheets.find(option => option.id === sheetId) ?? sheets[0]
  // The flat file names its body: `<part>-<body>-flat.dxf`. Recomputing it on a
  // format or body change keeps the download from claiming the wrong part, while
  // the user's own edit survives until the next change.
  const flatName = (part: ExportSheetPart | undefined): string =>
    `${sanitizeBaseName(defaultName)}-${sanitizeBaseName(part?.name ?? 'part')}-flat.dxf`

  const handleFormatChange = (newFormat: ExportFormat) => {
    // A click on the active tab (or Home/End landing on it) is not a format
    // change: swapping the extension would mangle a hand-typed file name. Still
    // pin the shown format, which can be a fallback when the last pick is not in
    // this caller's set.
    if (newFormat === format) {
      setFormat(newFormat)
      return
    }
    setFormat(newFormat)
    setFileName(prev => newFormat === 'dxf_flat' ? flatName(sheetPart) : swapExtension(prev, FORMAT_EXTENSION[newFormat]))
  }

  const handleSheetPartChange = (id: string) => {
    setSheetPartId(id)
    if (format === 'dxf_flat') {
      setFileName(flatName(sheetParts.find(part => part.id === id)))
    }
  }

  // A tablist is expected to move with the arrow keys, not only Tab and click.
  // Roving tabIndex keeps one stop in the tab order while the arrows walk the
  // formats that this caller actually offers.
  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = index
    if (event.key === 'ArrowRight') next = (index + 1) % formats.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + formats.length) % formats.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = formats.length - 1
    else return
    event.preventDefault()
    handleFormatChange(formats[next])
    tabRefs.current[next]?.focus()
  }

  const requestSelection: ExportSelection = format === 'yaml' || isFlat || isDrawing
    ? { ...DEFAULT_EXPORT_SELECTION }
    : {
        scope,
        bundle,
        selectedIds: scope === 'selected' ? validSelectedIds : [],
      }
  // YAML carries the whole document, unit included, so a unit pick has no place
  // in that request; callers without a document offer nothing to apply. A
  // drawing is paper millimetres whatever the document's length unit is.
  const requestUnit = documentUnit === undefined || format === 'yaml' || isDrawing ? undefined : unit

  // The worker rebuild + tessellation + STEP/STL serialisation can take seconds on
  // a heavy body. Freeze the whole dialog for the duration: there is no way to
  // abort an in-flight worker export, so a cancel would only desync the UI.
  const handleDownload = async () => {
    if (isExporting) return
    const name = ensureExtension(fileName, FORMAT_EXTENSION[format])  // the user may have deleted the extension
    setFileName(name)
    setIsExporting(true)
    try {
      const request: ExportRequest = {
        format,
        tessellation,
        fileName: name,
        selection: requestSelection,
        // Only the callers that showed the control have a unit to apply; an
        // absent property is not the same as one picked as millimetres.
        ...(requestUnit !== undefined ? { documentUnit: requestUnit } : {}),
        ...(isFlat && sheetPart !== undefined ? { sheetPartId: sheetPart.id } : {}),
        ...(isDrawing && format !== 'pdf' && sheet !== undefined ? { sheet: sheet.id } : {}),
      }
      await onDownload(request)
    } catch (e) {
      // The parent surfaces the failure; log it only under a dev build so the
      // dialog can still reset its busy state without prod console chatter.
      if (isDevBuild()) console.error('Export failed:', e)
    } finally {
      setIsExporting(false)
    }
  }

  const handleCancel = () => {
    if (isExporting) return
    onCancel()
  }

  // No resolvable part means nothing to write; the caller owns the outcome, so
  // the button is held down rather than letting an empty export through. The
  // scope falls back to All Parts when no captured id resolves, so this is a
  // last guard rather than a normal path.
  const nothingToExport = isFlat
    ? sheetParts.length === 0
    : isDrawing
      ? sheets.length === 0
      : showScope && !exportHasOutput(parts!, requestSelection)

  return (
    <Dialog
      isOpen={isOpen}
      title="Export Model"
      icon="download"
      onClose={handleCancel}
      onConfirm={handleDownload}
      confirmLabel={isExporting ? (
        <>
          <Spinner className="export-dialog-spinner" />
          <span>Generating...</span>
        </>
      ) : 'Download'}
      busy={isExporting}
      confirmDisabled={nothingToExport}
      className="export-dialog"
    >
      <FormatTabs
        formats={formats}
        format={format}
        disabled={isExporting}
        tabRefs={tabRefs}
        tabPanelId={tabPanelId}
        onSelect={handleFormatChange}
        onKeyDown={handleTabKeyDown}
      />

      <div
        className="export-dialog-panel"
        role="tabpanel"
        id={tabPanelId}
        aria-labelledby={`${tabPanelId}-tab-${format}`}
      >
        {isFlat ? (
          <div className="export-dialog-section">
            <span className="export-dialog-label">Sheet body</span>
            {sheetParts.length > 1 ? (
              <SegmentedChoices
                name="export-sheet-body"
                value={sheetPart?.id ?? ''}
                disabled={isExporting}
                options={sheetParts.map(part => ({ value: part.id, label: part.name }))}
                onChange={handleSheetPartChange}
              />
            ) : (
              <p className="export-dialog-note">{sheetPart?.name ?? 'no sheet body'}</p>
            )}
            <p className="export-dialog-hint">
              A DXF of the flat pattern on OUTLINE, HOLES, BEND_UP, BEND_DOWN, BEND_CENTRE,
              FORMS and RIPS layers. An End set to final is recognized on the finished body
              when this file is written.
            </p>
          </div>
        ) : isDrawing ? (
          format === 'pdf' ? (
            <p className="export-dialog-note">
              PDF exports every sheet as its own page, in sheet order, with Helvetica text.
            </p>
          ) : (
            <div className="export-dialog-section">
              <span className="export-dialog-label">Sheet</span>
              {sheets.length > 1 ? (
                <SegmentedChoices
                  name="export-sheet"
                  value={sheet?.id ?? ''}
                  disabled={isExporting}
                  options={sheets.map(option => ({ value: option.id, label: option.name }))}
                  onChange={setSheetId}
                />
              ) : (
                <p className="export-dialog-note">{sheet?.name ?? 'no sheet'}</p>
              )}
              <p className="export-dialog-hint">
                {format === 'svg'
                  ? 'The sheet as a standalone SVG, 1:1 paper millimetres.'
                  : 'AC1015 DXF, 1:1 paper millimetres, one file per sheet; every style layer is a DXF layer.'}
              </p>
            </div>
          )
        ) : format === 'yaml' ? (
          <p className="export-dialog-note">
            {documentUnit === undefined
              // An assembly has no length unit, so the note must not promise one
              // the document does not carry.
              ? 'YAML exports the complete document as saved. Part options do not apply.'
              : 'YAML exports the complete document, unit included. Part options do not apply.'}
          </p>
        ) : (
          <>
            {documentUnit !== undefined && (
              <div className="export-dialog-section">
                <span className="export-dialog-label">Length unit</span>
                <SegmentedChoices
                  name="export-length-unit"
                  value={unit}
                  disabled={isExporting}
                  options={(['mm', 'inch'] as const).map(option => ({
                    value: option,
                    label: LENGTH_UNIT_LABEL[option],
                  }))}
                  onChange={setUnit}
                />
                <p className="export-dialog-hint">
                  A document property: the stored numbers keep their values and are read in this
                  unit. Downloading exports the file and switches the document to this unit; undo
                  restores it.
                </p>
              </div>
            )}

            {format === 'stl' && (
              <div className="export-dialog-section">
                <span className="export-dialog-label">Tessellation</span>
                <SegmentedChoices
                  name="tessellation"
                  value={tessellation}
                  disabled={isExporting}
                  options={TESSELLATION_PRESET_ORDER.map(preset => ({
                    value: preset,
                    label: PRESET_LABEL[preset],
                  }))}
                  onChange={setTessellation}
                />
              </div>
            )}

            {showScope && (
              <div className="export-dialog-section">
                <span className="export-dialog-label">Parts</span>
                <SegmentedChoices
                  name="export-scope"
                  value={scope}
                  disabled={isExporting}
                  options={[
                    { value: 'all', label: 'All Parts', ariaLabel: 'All Parts' },
                    {
                      value: 'selected',
                      label: 'Selected Parts',
                      ariaLabel: 'Selected Parts',
                      disabled: selectedCount === 0,
                      trailing: (
                        <span className="export-dialog-count" aria-hidden="true">{selectedCount}</span>
                      ),
                    },
                  ] as const}
                  onChange={value => setSelection(prev => ({ ...prev, scope: value }))}
                />
                {selectedCount === 0 && (
                  <p className="export-dialog-hint">Select parts in the document before opening Export.</p>
                )}
              </div>
            )}

            {showBundle && (
              <div className="export-dialog-section">
                <span className="export-dialog-label">Output</span>
                <SegmentedChoices
                  name="export-bundle"
                  value={bundle}
                  disabled={isExporting}
                  options={(Object.keys(BUNDLE_LABEL) as ExportBundle[]).map(option => ({
                    value: option,
                    label: BUNDLE_LABEL[option],
                    ariaLabel: BUNDLE_LABEL[option],
                  }))}
                  onChange={value => setSelection(prev => ({ ...prev, bundle: value }))}
                />
                <p className="export-dialog-hint">
                  One file holds every chosen part. ZIP downloads one archive with an entry per part.
                </p>
              </div>
            )}
          </>
        )}
      </div>

      <div className="export-dialog-filename">
        <span className="export-dialog-label">File</span>
        <input
          className="export-dialog-filename-input"
          value={fileName}
          disabled={isExporting}
          onChange={e => setFileName(e.target.value)}
        />
      </div>
    </Dialog>
  )
}
