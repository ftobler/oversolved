import { useEffect, useRef, useState, type ReactNode } from 'react'
import { TITLE_BLOCK_FIELDS } from '@/drawing/titleBlockFields'
import type {
  DrawingDoc,
  DrawingFeature,
  HlrAlgo,
  LineOrientation,
  NamedView,
  ProjectedSide,
  SheetSize,
  Side,
  TangentEdges,
} from '@/types/generated/drawing'
import type { DrawingSession } from '@/drawing/session'
import type { DrawingPartChoice } from '@/session/drawingCommandSpecs'
import { annotationStatusRefs, rollUpViewStatus, statusMark, type DrawingViewStatus } from '@/drawing/status'
import {
  anchorElementLabel,
  bareRef,
  featureById,
  featureLabel,
  setTextItemField,
  textItemDef,
} from '@/drawing/viewModel'
import '@/components/layout/Glass.css'
import { CardHeader } from '@/components/shared/CardHeader'
import { Icon } from '@/components/shared/Icon'
import { SelectMenu, type SelectMenuOption } from '@/components/shared/SelectMenu'
import { StatusPanel } from '@/components/shared/StatusPanel'
import { QuickDocContent } from '@/components/shared/QuickDocTip'
import { quickDocFor } from '@/registry/featureQuickDocs'
import { replaceDocumentLabel } from '@/utils/replaceDocumentItem'
import { refusalText } from '@/utils/core/statusMark'
import { Switch } from '@/components/shared/Switch'
import { VectorFieldRows } from '@/components/shared/VectorFieldRows'
import { PickChip } from '@/components/sketch/PickChip'
import { PickChipView } from '@/components/sketch/PickChipView'
import { TabsField } from '@/components/editors/widgets/TabsField'
import { InlineFieldHint } from '@/components/editors/widgets/InlineFieldHint'
import type { SelectFieldDef } from '@/components/editors/widgets/fieldTypes'
import drawingIcon from '@/assets/icons/drawing.svg'
import drawingBaseViewIcon from '@/assets/icons/drawing-base-view.svg'
import drawingProjectedViewIcon from '@/assets/icons/drawing-projected-view.svg'
import drawingDetailViewIcon from '@/assets/icons/drawing-detail-view.svg'
import drawingSectionViewIcon from '@/assets/icons/drawing-section-view.svg'
import drawingLocalCutIcon from '@/assets/icons/drawing-local-cut.svg'
import drawingNoteIcon from '@/assets/icons/drawing-note.svg'
import drawingTextIcon from '@/assets/icons/drawing-text.svg'
import drawingDimensionIcon from '@/assets/icons/drawing-dimension.svg'
import drawingCentreMarkIcon from '@/assets/icons/drawing-centre-mark.svg'
import renameIcon from '@/assets/icons/rename.svg'
import okIcon from '@/assets/icons/dialog-ok.svg'
import cancelIcon from '@/assets/icons/dialog-cancel.svg'

export interface DrawingEditPanelProps {
  doc: DrawingDoc | null
  editingId: string | null
  session: DrawingSession | null
  statuses: readonly DrawingViewStatus[]
  parts: readonly DrawingPartChoice[]
  nameOf: (docId: string) => string | undefined
  onPickPart: (viewId: string, currentDocId: string) => void
  onRename: (id: string, currentName: string) => void
  onCommit: () => void
  onCancel: () => void
  // The editor's refusal toast, shared with the drawing tools so a refused
  // field write names the engine's reason instead of silently reverting.
  reject: (message: string) => void
  // The field to focus and select: a note's or text's 'text' (freshly placed
  // or double-clicked), a new local cut's 'depth', or a title-block field named
  // by a double-clicked title cell. `seq` changes on every request, so a
  // repeat still refocuses.
  focus?: { field: string; seq: number } | null
  // The page's half of the Not cut field of a section or a local cut; without it
  // the field is absent.
  uncutParts?: UncutParts
}

export interface UncutParts {
  // Whether a click on the sheet picks a part for the open section or cut.
  picking: boolean
  onTogglePick: () => void
  // The name of one part of the cut's source, undefined for a lost one.
  nameOf: (cutId: string, path: string, paths: readonly string[]) => string | undefined
}

// The two ways to look at a cut. A choice stores the viewer's side and reads as
// the way the arrows point, which is away from the viewer.
const SECTION_DIRECTIONS: Record<LineOrientation, readonly SelectMenuOption[]> = {
  vertical: [{ value: 'right', label: 'Left' }, { value: 'left', label: 'Right' }],
  horizontal: [{ value: 'below', label: 'Above' }, { value: 'above', label: 'Below' }],
}
const SHEET_SIZES = ['A0', 'A1', 'A2', 'A3', 'A4', 'AnsiA', 'AnsiB', 'AnsiC', 'AnsiD', 'AnsiE'] as const satisfies readonly SheetSize[]
const NAMED_VIEWS: NamedView[] = ['front', 'back', 'top', 'bottom', 'left', 'right', 'iso']
const RATIOS: Array<[number, number]> = [[1, 1], [1, 2], [1, 5], [1, 10], [2, 1], [5, 1], [10, 1], [20, 1]]
const VECTOR_AXES = ['X', 'Y', 'Z'] as const

const ORIENTATION_OPTIONS: SelectMenuOption[] = [
  { value: 'landscape', label: 'Landscape' },
  { value: 'portrait', label: 'Portrait' },
]
const TANGENT_EDGES_OPTIONS: SelectMenuOption[] = [
  { value: 'hidden', label: 'Hidden' },
  { value: 'thin', label: 'Thin' },
  { value: 'visible', label: 'Visible' },
]
// Where a dimension's value is taken: the model in 3D, or the view's picture.
const SPACE_OPTIONS: SelectMenuOption[] = [
  { value: '3d', label: '3D' },
  { value: '2d', label: '2D' },
]
const LEADER_OPTIONS: SelectMenuOption[] = [
  { value: 'none', label: 'None' },
  { value: 'arrow', label: 'Arrow' },
  { value: 'dot', label: 'Dot' },
]
const ALGO_OPTIONS: SelectMenuOption[] = [
  { value: 'exact', label: 'Exact' },
  { value: 'poly', label: 'Polygonal' },
]
// A source or anchor chip opens a picker or re-arms the canvas instead of
// holding a removable reference, so its X is hidden and this is never called.
const noRemove = () => undefined

function iconFor(feature: DrawingFeature): string {
  switch (feature.kind) {
    case 'sheet': return drawingIcon
    case 'base_view': return drawingBaseViewIcon
    case 'projected_view': return drawingProjectedViewIcon
    case 'section_view': return drawingSectionViewIcon
    case 'detail_view': return drawingDetailViewIcon
    case 'local_cut': return drawingLocalCutIcon
    case 'note': return drawingNoteIcon
    case 'text': return drawingTextIcon
    case 'dimension': return drawingDimensionIcon
    case 'centre_mark': return drawingCentreMarkIcon
  }
}

function scaleValue(value: [number, number] | undefined): string {
  return value ? `${value[0]}:${value[1]}` : 'sheet'
}

// The sheet scale a view inherits when its own scale is unset; a sheet names
// itself here too.
function sheetScaleOf(doc: DrawingDoc, sheetRef: string): [number, number] | undefined {
  const sheet = featureById(doc, sheetRef)
  return sheet?.kind === 'sheet' ? sheet.sheet.scale : undefined
}

function parseRatio(text: string): [number, number] | null {
  const parts = text.split(':')
  if (parts.length !== 2) return null
  const numText = parts[0].trim()
  const denText = parts[1].trim()
  if (!/^\d+$/.test(numText) || !/^\d+$/.test(denText)) return null
  const num = Number(numText)
  const den = Number(denText)
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den) || num < 1 || den < 1) return null
  if (num > 0xFFFFFFFF || den > 0xFFFFFFFF) return null
  return [num, den]
}

function SelectRow({ label, value, options, onChange, onPointerDown }: {
  label: string
  value: string
  options: readonly SelectMenuOption[]
  onChange: (value: string) => void
  onPointerDown?: () => void
}) {
  return (
    <div className="feature-field-row" onPointerDown={onPointerDown}>
      <span className="feature-field-label">{label}</span>
      <SelectMenu label={label} value={value} options={options} onChange={onChange} />
    </div>
  )
}

// The segmented look comes from the part editor's TabsField; it builds a part
// feature mutation, so the adapter reads back the chosen value and lets the
// drawing card issue its own drawing-session mutation.
function SegmentedRow({ featureId, label, value, options, onChange }: {
  featureId: string
  label: string
  value: string
  options: readonly SelectMenuOption[]
  onChange: (value: string) => void
}) {
  const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_')
  const field: SelectFieldDef = {
    type: 'select',
    key,
    label,
    default: value,
    presentation: 'segmented',
    options: [...options],
  }
  return (
    <TabsField
      field={field}
      value={value}
      data={{}}
      fid={featureId}
      mutationType="drawing_field"
      onMutation={(mutation) => {
        if ('value' in mutation && typeof mutation.value === 'string') onChange(mutation.value)
      }}
    />
  )
}

function ReadOnlyRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="feature-field-row">
      <span className="feature-field-label">{label}</span>
      <span className="feature-field-value">{value}</span>
    </div>
  )
}

function SwitchRow({ label, checked, onChange }: {
  label: string
  checked: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <label className="feature-field-row">
      <span className="feature-field-label">{label}</span>
      <Switch label={label} checked={checked} onChange={onChange} />
    </label>
  )
}

// Focuses and selects the field for each new focus request. The key is the
// request's sequence number, so asking again for the field that already had
// the focus (a second double-click on the same title cell) still refocuses it.
function useFocusRequest<T extends HTMLInputElement | HTMLTextAreaElement>(focusKey: number | null) {
  const ref = useRef<T>(null)
  useEffect(() => {
    if (focusKey === null || !ref.current) return
    ref.current.focus()
    ref.current.select()
  }, [focusKey])
  return ref
}

// `evaluated` is what the typed text comes out as, shown beside the box the way
// a formula field shows its result.
function TextField({ label, value, onChange, focusKey = null, placeholder, evaluated }: {
  label: string
  value: string
  onChange: (value: string) => void
  focusKey?: number | null
  placeholder?: string
  evaluated?: string
}) {
  const ref = useFocusRequest<HTMLInputElement>(focusKey)
  return (
    <label className="feature-field-row">
      <span className="feature-field-label">{label}</span>
      <input
        ref={ref}
        type="text"
        // The row is one label element, so without this the evaluated text
        // would become part of the field's accessible name.
        aria-label={label}
        className="feature-field-input"
        value={value}
        placeholder={placeholder}
        onChange={event => onChange(event.target.value)}
      />
      {evaluated && <span className="feature-field-eval feature-field-eval--text" title={evaluated}>= {evaluated}</span>}
    </label>
  )
}

function TextItemTextarea({ value, onChange, focusKey, placeholder }: {
  value: string
  onChange: (value: string) => void
  focusKey: number | null
  placeholder?: string
}) {
  const ref = useFocusRequest<HTMLTextAreaElement>(focusKey)
  return (
    <textarea
      ref={ref}
      rows={3}
      className="feature-field-input feature-field-textarea"
      value={value}
      placeholder={placeholder}
      onChange={event => onChange(event.target.value)}
    />
  )
}

// An undefined value is an unset field: the box is empty and `placeholder` says
// what applies instead. `onClear` unsets it when the box is emptied; without it
// an emptied box is only a pause in the typing.
function NumberField({
  label,
  value,
  onChange,
  placeholder,
  onClear,
  validate,
  focusKey = null,
}: {
  label: string
  value: number | undefined
  onChange: (value: number) => void
  placeholder?: string
  onClear?: () => void
  validate?: (value: number) => string | null
  focusKey?: number | null
}) {
  const external = value === undefined ? '' : String(value)
  const [text, setText] = useState(external)
  useEffect(() => { setText(external) }, [external])
  const ref = useFocusRequest<HTMLInputElement>(focusKey)
  const parsed = text.trim() === '' ? null : Number(text)
  const reason = text === external || text.trim() === ''
    ? null
    : parsed === null || !Number.isFinite(parsed)
      ? 'cannot be read'
      : validate?.(parsed) ?? null
  const refusal = refusalText('Value', reason)
  // Leaving the box or pressing Escape drops the local draft so a refused
  // write (or half-typed text) shows the document value again.
  const release = () => setText(external)
  return (
    <label className="feature-field-row">
      <span className="feature-field-label">{label}</span>
      <input
        ref={ref}
        type="number"
        step="any"
        className={`feature-field-input${reason !== null ? ' feature-field-input--error' : ''}`}
        value={text}
        placeholder={placeholder}
        title={refusal ?? undefined}
        aria-invalid={reason !== null}
        aria-description={refusal ?? undefined}
        onBlur={release}
        onKeyDown={event => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          release()
          event.currentTarget.blur()
        }}
        // Half-typed text such as "-" also reads as '', told apart only by
        // badInput. Deleting it moves that flag and not the value, which
        // onChange never reports, so the clear listens to every input.
        onInput={event => {
          const { value: raw, validity } = event.currentTarget
          if (raw === '' && !validity.badInput && value !== undefined) onClear?.()
        }}
        onChange={event => {
          setText(event.target.value)
          const next = Number(event.target.value)
          if (event.target.value.trim() === '' || !Number.isFinite(next)) return
          if ((validate?.(next) ?? null) !== null) return
          onChange(next)
        }}
      />
    </label>
  )
}

// The assembly editor's axis rows, with the box text kept local so a partial
// keystroke such as "-" stays visible until it parses to a number.
function VectorRows({ label, axes, values, onChange }: {
  label: string
  axes: readonly string[]
  values: readonly number[]
  onChange: (index: number, value: number) => void
}) {
  const external = values.map(String)
  const key = external.join('|')
  const [text, setText] = useState(external)
  const [syncedFor, setSyncedFor] = useState(key)
  if (syncedFor !== key) {
    setSyncedFor(key)
    setText(external)
  }
  // A refused vector write leaves the document values alone, so the local
  // draft returns to them on blur or Escape.
  const release = () => setText(external)
  return (
    <VectorFieldRows
      label={label}
      axes={axes}
      values={text}
      quantity="none"
      ariaPrefix={label}
      onChange={(index, raw) => {
        setText(prev => prev.map((entry, i) => (i === index ? raw : entry)))
        if (raw.trim() === '') return
        const next = Number(raw)
        if (!Number.isFinite(next)) return
        onChange(index, next)
      }}
      onStep={(index, next) => {
        setText(prev => prev.map((entry, i) => (i === index ? String(next) : entry)))
        onChange(index, next)
      }}
      onBlur={release}
      onKeyDown={(_, event) => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        release()
        event.currentTarget.blur()
      }}
    />
  )
}

/**
 * The open feature's card: the shared CardHeader over the fields the kind
 * owns. Every field writes one `set_*` mutation through the engine inside the
 * card's open `edit` transaction, so OK banks one entry and Cancel rewinds the
 * whole card. Presentational over the session; no document state is copied.
 */
export function DrawingEditPanel({
  doc,
  editingId,
  session,
  statuses,
  parts,
  nameOf,
  onPickPart,
  onRename,
  onCommit,
  onCancel,
  reject,
  focus,
  uncutParts,
}: DrawingEditPanelProps) {
  if (!doc || !editingId || !session) return null
  const feature = featureById(doc, editingId)
  if (!feature) return null
  const name = featureLabel(doc, feature)
  // The same row source the tree reads, so the card and the row mark cannot
  // disagree; pending and note rows carry no mark in the card either.
  const mark = statusMark(rollUpViewStatus(statuses, feature.id, annotationStatusRefs(doc)))
  // A refused write leaves the document alone; report it and tell the field
  // whether it was accepted so a draft does not look committed.
  const execute = (mutation: unknown): boolean => {
    const result = session.execute(mutation)
    if (!result.ok) {
      reject(result.message)
      return false
    }
    return true
  }
  const target = `@${feature.id}`
  const quickDoc = quickDocFor(feature.kind)
  // What the view draws with, inherited and defaulted by the engine; the stored
  // field alone would show a guess for a view that never chose.
  const lineOptions = () => session.handle.viewLineOptions().find(row => row.view === feature.id)

  const header = (children: ReactNode) => (
    <>
      <div className="glass-panel feature-edit-panel drawing-edit-panel">
        <CardHeader
          icon={iconFor(feature)}
          iconAlt={quickDoc?.label}
          iconTip={quickDoc && <QuickDocContent doc={quickDoc} />}
          title={name}
          actions={(
            <>
              {/* Dimension and centre-mark labels have no UI home now that
                  their tree rows are gone; the rename mutation stays for MCP. */}
              {feature.kind !== 'dimension' && feature.kind !== 'centre_mark' && (
                <button type="button" className="feature-rename-btn" onClick={() => onRename(feature.id, name)} title="Rename" aria-label="Rename">
                  <Icon src={renameIcon} />
                </button>
              )}
              <button className="feature-ok-btn" onClick={onCommit} title="OK"><Icon src={okIcon} label="OK" /></button>
              <button className="feature-cancel-btn" onClick={onCancel} title="Cancel"><Icon src={cancelIcon} label="Cancel" /></button>
            </>
          )}
        />
        <div className="feature-edit-panel-body">{children}</div>
      </div>
      <StatusPanel mark={mark} />
    </>
  )

  if (feature.kind === 'sheet') {
    const sheet = feature.sheet
    const customSize = typeof sheet.size === 'string' ? null : sheet.size.custom
    return header(
      <div className="plane-editor">
        <SelectRow
          label="Size"
          value={typeof sheet.size === 'string' ? sheet.size : 'custom'}
          options={[
            ...SHEET_SIZES.map(size => ({ value: size, label: size })),
            { value: 'custom', label: 'Custom' },
          ]}
          onChange={(value) => {
            if (value === 'custom') {
              execute({
                type: 'set_sheet_field',
                target,
                field: 'size',
                value: { custom: customSize ?? { width: 420, height: 297 } },
              })
            } else {
              execute({ type: 'set_sheet_field', target, field: 'size', value: value as SheetSize })
            }
          }}
        />
        {customSize && (
          <>
            <NumberField
              label="Width"
              value={customSize.width}
              onChange={width => execute({ type: 'set_sheet_field', target, field: 'size', value: { custom: { ...customSize, width } } })}
            />
            <NumberField
              label="Height"
              value={customSize.height}
              onChange={height => execute({ type: 'set_sheet_field', target, field: 'size', value: { custom: { ...customSize, height } } })}
            />
          </>
        )}
        <SegmentedRow
          featureId={feature.id}
          label="Orientation"
          value={sheet.orientation}
          options={ORIENTATION_OPTIONS}
          onChange={value => execute({ type: 'set_sheet_field', target, field: 'orientation', value })}
        />
        <ScaleFields
          key={feature.id}
          label="Scale"
          value={sheet.scale}
          sheetScale={sheet.scale}
          allowSheet={false}
          onChange={value => value !== null && execute({ type: 'set_sheet_field', target, field: 'scale', value })}
        />
        {TITLE_BLOCK_FIELDS.map(({ field, label, placeholder }) => (
          <TextField
            key={field}
            label={label}
            value={sheet.title_block[field]}
            placeholder={placeholder}
            focusKey={focus?.field === field ? focus.seq : null}
            onChange={value => execute({ type: 'set_title_block_field', target, field, value })}
          />
        ))}
      </div>,
    )
  }

  if (feature.kind === 'base_view') {
    const view = feature.base_view
    const lines = lineOptions()
    const named = 'named' in view.orientation ? view.orientation.named : null
    const custom = 'dir' in view.orientation
      ? view.orientation
      : { dir: [0, 0, -1] as [number, number, number], up: [0, 1, 0] as [number, number, number] }
    const changeVector = (axis: 'dir' | 'up', index: number, value: number) => {
      const next = {
        dir: [...custom.dir] as [number, number, number],
        up: [...custom.up] as [number, number, number],
      }
      next[axis][index] = value
      execute({ type: 'set_view_field', target, field: 'orientation', value: next })
    }
    const sourceName = nameOf(view.source.doc_id) ?? 'Missing part'
    return header(
      <div className="plane-editor">
        <div className="feature-field-row feature-field-row--stacked">
          <span className="feature-field-label">Part</span>
          <PickChip
            values={[sourceName]}
            valueTitles={{ [sourceName]: replaceDocumentLabel(view.source.kind) }}
            isPicking={false}
            removable={false}
            onActivate={() => onPickPart(feature.id, view.source.doc_id)}
            onRemove={noRemove}
          />
        </div>
        <SelectRow
          label="Orientation"
          value={named ?? 'custom'}
          options={[
            ...NAMED_VIEWS.map(namedView => ({ value: namedView, label: namedView[0].toUpperCase() + namedView.slice(1) })),
            { value: 'custom', label: 'Custom' },
          ]}
          onChange={(value) => {
            if (value === 'custom') {
              execute({ type: 'set_view_field', target, field: 'orientation', value: custom })
            } else {
              execute({ type: 'set_view_field', target, field: 'orientation', value: { named: value as NamedView } })
            }
          }}
        />
        {named === null && (
          <>
            <VectorRows
              label="Direction"
              axes={VECTOR_AXES}
              values={custom.dir}
              onChange={(index, value) => changeVector('dir', index, value)}
            />
            <VectorRows
              label="Up"
              axes={VECTOR_AXES}
              values={custom.up}
              onChange={(index, value) => changeVector('up', index, value)}
            />
          </>
        )}
        <ScaleFields
          key={feature.id}
          label="Scale"
          value={view.scale}
          sheetScale={sheetScaleOf(doc, view.sheet)}
          allowSheet
          onChange={value => execute({ type: 'set_view_field', target, field: 'scale', value })}
        />
        <SwitchRow
          label="Hidden lines"
          checked={lines?.hidden_lines ?? false}
          onChange={next => execute({ type: 'set_view_field', target, field: 'hidden_lines', value: next })}
        />
        <SegmentedRow
          featureId={feature.id}
          label="Tangent edges"
          value={lines?.tangent_edges ?? ''}
          options={TANGENT_EDGES_OPTIONS}
          onChange={value => execute({ type: 'set_view_field', target, field: 'tangent_edges', value: value as TangentEdges })}
        />
        <SegmentedRow
          featureId={feature.id}
          label="Algorithm"
          value={view.algo ?? 'exact'}
          options={ALGO_OPTIONS}
          onChange={value => execute({ type: 'set_view_field', target, field: 'algo', value: value as HlrAlgo })}
        />
        {parts.length === 0 && (
          <div className="feature-field-row feature-field-row--stacked">
            <InlineFieldHint text="No part or assembly is available in this workspace." />
          </div>
        )}
      </div>,
    )
  }

  if (feature.kind === 'projected_view') {
    const view = feature.projected_view
    const lines = lineOptions()
    return header(
      <div className="plane-editor">
        <ReadOnlyRow label="From" value={sheetSideLabel(view.from)} />
        <SwitchRow
          label="Hidden lines"
          checked={lines?.hidden_lines ?? false}
          onChange={next => execute({ type: 'set_view_field', target, field: 'hidden_lines', value: next })}
        />
        <SelectRow
          label="Tangent edges"
          value={lines?.tangent_edges ?? ''}
          options={TANGENT_EDGES_OPTIONS}
          onChange={value => execute({ type: 'set_view_field', target, field: 'tangent_edges', value: value as TangentEdges })}
        />
      </div>,
    )
  }

  if (feature.kind === 'section_view') {
    const view = feature.section_view
    const lines = lineOptions()
    return header(
      <div className="plane-editor">
        <SegmentedRow
          featureId={feature.id}
          label="Direction"
          value={view.from}
          options={SECTION_DIRECTIONS[view.line.orientation]}
          onChange={(value) => execute({ type: 'set_section_field', target, field: 'from', value: { from: value as Side } })}
        />
        <TextField
          label="Label"
          value={view.letter ?? ''}
          onChange={value => execute({
            type: 'set_section_field',
            target,
            field: 'letter',
            value: value === '' ? null : { letter: value },
          })}
        />
        <SwitchRow
          label="Hidden lines"
          checked={lines?.hidden_lines ?? false}
          onChange={next => execute({ type: 'set_section_field', target, field: 'hidden_lines', value: next })}
        />
        {uncutParts && (
          <UncutField
            uncut={view.uncut ?? []}
            paths={session.handle.sectionParts(feature.id)}
            nameOf={(path, paths) => uncutParts.nameOf(feature.id, path, paths)}
            picking={uncutParts.picking}
            onToggle={uncutParts.onTogglePick}
            onChange={uncut => execute({ type: 'set_section_field', target, field: 'uncut', value: { uncut } })}
          />
        )}
      </div>,
    )
  }

  if (feature.kind === 'local_cut') {
    const cut = feature.local_cut
    const scale = session.handle.localCutUnitScale(bareRef(cut.view))
    const size = scale === null ? null : Number((cut.depth / scale).toPrecision(12))
    return header(
      <div className="plane-editor">
        {scale === null || size === null ? (
          <ReadOnlyRow label="Depth" value="Waiting for the view" />
        ) : (
          <NumberField
            label="Depth"
            value={size}
            focusKey={focus?.field === 'depth' ? focus.seq : null}
            validate={value => value > 0 ? null : 'the depth must be greater than zero'}
            onChange={value => execute({
              type: 'set_local_cut_field',
              target,
              field: 'depth',
              value: value * scale,
            })}
          />
        )}
        {uncutParts && (
          <UncutField
            uncut={cut.uncut ?? []}
            paths={session.handle.sectionParts(feature.id)}
            nameOf={(path, paths) => uncutParts.nameOf(feature.id, path, paths)}
            picking={uncutParts.picking}
            onToggle={uncutParts.onTogglePick}
            onChange={uncut => execute({ type: 'set_local_cut_field', target, field: 'uncut', value: { uncut } })}
          />
        )}
      </div>,
    )
  }

  if (feature.kind === 'detail_view') {
    const view = feature.detail_view
    return header(
      <div className="plane-editor">
        <ScaleFields
          key={feature.id}
          label="Scale"
          value={view.scale}
          sheetScale={sheetScaleOf(doc, view.sheet)}
          allowSheet={false}
          onChange={value => value !== null && execute({ type: 'set_detail_field', target, field: 'scale', value: { scale: value } })}
        />
        <TextField
          label="Label"
          value={view.letter ?? ''}
          onChange={value => execute({
            type: 'set_detail_field',
            target,
            field: 'letter',
            value: value === '' ? null : { letter: value },
          })}
        />
        <NumberField
          label="Radius"
          value={view.radius}
          onChange={value => execute({ type: 'set_detail_field', target, field: 'radius', value: { radius: value } })}
        />
      </div>,
    )
  }

  if (feature.kind === 'dimension') {
    const dimension = feature.dimension
    const row = session.handle.dimensions().find(candidate => candidate.id === feature.id)
    return header(
      <div className="plane-editor">
        {/* A lost dimension cannot be measured again, in either space. */}
        {row !== undefined && row.lost !== true && (
          <SegmentedRow
            featureId={feature.id}
            label="Source space"
            value={row.space}
            options={SPACE_OPTIONS}
            // The view's own default is stored as no override, so a later
            // change of view keeps following the view.
            onChange={value => execute({
              type: 'set_dimension_field',
              target,
              field: 'space',
              value: value === row.space_default ? null : value,
            })}
          />
        )}
        <TextField
          label="Text"
          value={dimension.text ?? ''}
          // An empty field prints the measured value, which `<>` stands for.
          placeholder="<>"
          // Absent while the dimension does not measure; what is wrong is said
          // once, by the status panel under the card.
          evaluated={row?.main_text}
          onChange={value => execute({
            type: 'set_dimension_field',
            target,
            field: 'text',
            value: value === '' ? null : value,
          })}
        />
        <NumberField
          label="Decimals"
          value={dimension.precision}
          // Unset, the engine picks the decimals from the value and the unit.
          placeholder="auto"
          onChange={value => execute({
            type: 'set_dimension_field',
            target,
            field: 'precision',
            value: Math.max(0, Math.round(value)),
          })}
          onClear={() => execute({ type: 'set_dimension_field', target, field: 'precision', value: null })}
        />
      </div>,
    )
  }

  if (feature.kind === 'centre_mark') {
    const mark = feature.centre_mark
    const anchorRole = mark.anchor.role
    const kind = anchorRole === 'axis' ? 'Centre line' : 'Centre mark'
    const view = featureById(doc, mark.view)
    return header(
      <div className="plane-editor">
        <ReadOnlyRow label="Kind" value={kind} />
        <ReadOnlyRow label="View" value={view ? featureLabel(doc, view) : 'a missing row'} />
        <div className="feature-field-row feature-field-row--stacked">
          <span className="feature-field-label">Target</span>
          <div className="feature-field-row">
            <span className="feature-field-value">{anchorElementLabel(mark.anchor)}</span>
          </div>
        </div>
      </div>,
    )
  }

  // A note or a text: the card holds the words and a note's leader style, the
  // sheet holds the rest.
  const row = feature.kind === 'note'
    ? session.handle.notes().find(candidate => candidate.id === feature.id)
    : undefined
  return header(
    <div className="plane-editor">
      <label className="feature-field-row feature-field-row--stacked">
        <span className="feature-field-label">Text</span>
        <TextItemTextarea
          value={textItemDef(feature).text ?? ''}
          placeholder={feature.kind === 'note' && textItemDef(feature).text === undefined ? 'Mark name' : undefined}
          focusKey={focus?.field === 'text' ? focus.seq : null}
          onChange={value => execute(setTextItemField(feature, { field: 'text', value }))}
        />
      </label>
      {row !== undefined && (
        <SegmentedRow
          featureId={feature.id}
          label="Leader"
          value={row.leader_style}
          options={LEADER_OPTIONS}
          // The tip's own default is stored as no override, so the symbol
          // changes when the tip is dragged from a line to a free place.
          onChange={value => execute({
            type: 'set_note_field',
            target,
            field: 'leader_style',
            value: value === row.leader_style_default ? null : value,
          })}
        />
      )}
    </div>,
  )
}

/** The parts a section or a local cut leaves whole. A source with one part has nothing to
 *  choose from, so the field only shows for more, or while parts are listed. */
function UncutField({ uncut, paths, nameOf, picking, onToggle, onChange }: {
  uncut: string[]
  // Every part of the source, or null while the parent is not drawn.
  paths: readonly string[] | null
  nameOf: (path: string, paths: readonly string[]) => string | undefined
  picking: boolean
  onToggle: () => void
  onChange: (uncut: string[]) => void
}) {
  if ((paths?.length ?? 0) < 2 && uncut.length === 0) return null
  const gone = new Set(paths === null ? [] : uncut.filter(path => !paths.includes(path)))
  return (
    <div className="feature-field-row feature-field-row--stacked">
      <span className="feature-field-label">Not cut</span>
      <PickChipView
        values={uncut}
        labels={uncut.map(path => nameOf(path, paths ?? []) ?? 'Missing part')}
        isPicking={picking}
        emptyText={picking ? 'Click a part' : 'None'}
        unresolvedValues={gone}
        onActivate={onToggle}
        onRemove={index => onChange(uncut.filter((_, entry) => entry !== index))}
      />
      {gone.size > 0 && (
        <InlineFieldHint
          text={gone.size === 1
            ? 'A listed part is no longer in the source.'
            : `${gone.size} listed parts are no longer in the source.`}
        />
      )}
    </div>
  )
}

function sheetSideLabel(side: ProjectedSide): string {
  switch (side) {
    case 'left': return 'Left'
    case 'right': return 'Right'
    case 'above': return 'Above'
    case 'below': return 'Below'
    case 'above_left': return 'Above left'
    case 'above_right': return 'Above right'
    case 'below_left': return 'Below left'
    case 'below_right': return 'Below right'
  }
}

function ScaleFields({ label, value, sheetScale, allowSheet, onChange }: {
  label: string
  value: [number, number] | undefined
  sheetScale?: [number, number]
  allowSheet: boolean
  onChange: (value: [number, number] | null) => boolean
}) {
  // Custom mode is local: choosing Custom starts a draft from the effective
  // ratio without writing, so a sheet-scale view keeps showing the sheet's
  // ratio until Enter or blur commits a pair.
  const [customMode, setCustomMode] = useState(false)
  const [draft, setDraft] = useState<string | null>(null)
  const committedRef = useRef<string | null>(null)
  const skipBlurCommit = useRef(false)
  const ratioRef = useRef<HTMLInputElement>(null)
  const storedText = scaleValue(value)
  const storedListed = value !== undefined && RATIOS.some(([n, d]) => n === value[0] && d === value[1])
  const storedSheet = value === undefined
  const effectiveText = scaleValue(value ?? sheetScale ?? [1, 1])
  const valueKey = value ? `${value[0]}:${value[1]}` : `sheet:${sheetScale?.[0] ?? ''}:${sheetScale?.[1] ?? ''}`
  const [syncedKey, setSyncedKey] = useState(valueKey)
  if (syncedKey !== valueKey) {
    // The document moved (an accepted write, undo or a sheet scale change), so
    // an old draft is stale and the field mirrors the stored value again.
    setSyncedKey(valueKey)
    setDraft(null)
  }
  useEffect(() => {
    if (!customMode) return
    ratioRef.current?.focus()
    ratioRef.current?.select()
  }, [customMode])
  const storedCustom = value !== undefined && !storedListed
  const customVisible = customMode || storedCustom
  const ratioText = draft ?? (customMode ? effectiveText : storedCustom ? storedText : effectiveText)
  const ratioReason = customVisible && parseRatio(ratioText) === null
    ? 'the scale must be a ratio of whole numbers at least one'
    : null
  const ratioRefusal = refusalText('Value', ratioReason)

  const discard = () => {
    setDraft(null)
    committedRef.current = null
    // Leaving custom mode is only safe when the select can show the stored
    // value: a listed preset or the inherited sheet scale.
    if (storedSheet ? allowSheet : storedListed) setCustomMode(false)
  }
  const commit = () => {
    const parsed = parseRatio(ratioText)
    if (parsed === null) return
    if (committedRef.current === ratioText) return
    committedRef.current = ratioText
    if (!onChange(parsed)) discard()
  }
  const selectValue = customMode
    ? 'custom'
    : storedSheet ? 'sheet' : storedListed ? storedText : 'custom'
  return (
    <>
      <SelectRow
        label={label}
        value={selectValue}
        options={[
          ...(allowSheet ? [{ value: 'sheet', label: 'Sheet scale' }] : []),
          ...RATIOS.map(([n, d]) => ({ value: `${n}:${d}`, label: `${n}:${d}` })),
          { value: 'custom', label: 'Custom' },
        ]}
        // A real pointer press blurs the focused Ratio field before the menu
        // choice runs; skip that blur commit so choosing a preset or sheet
        // scale writes once, not twice.
        onPointerDown={() => {
          if (document.activeElement === ratioRef.current) skipBlurCommit.current = true
        }}
        onChange={(next) => {
          if (next === 'sheet') {
            // Unmounting the focused Ratio field may fire its blur; the select
            // choice owns the write, so skip any stale draft commit.
            skipBlurCommit.current = true
            setCustomMode(false)
            setDraft(null)
            committedRef.current = null
            onChange(null)
          } else if (next === 'custom') {
            skipBlurCommit.current = false
            setDraft(effectiveText)
            setCustomMode(true)
            committedRef.current = null
          } else {
            const parsed = parseRatio(next)
            if (!parsed) return
            skipBlurCommit.current = true
            setCustomMode(false)
            setDraft(null)
            committedRef.current = null
            onChange(parsed)
          }
        }}
      />
      {customVisible && (
        <label className="feature-field-row">
          <span className="feature-field-label">Ratio</span>
          <input
            ref={ratioRef}
            type="text"
            className={`feature-field-input${ratioReason !== null ? ' feature-field-input--error' : ''}`}
            value={ratioText}
            title={ratioRefusal ?? undefined}
            aria-invalid={ratioReason !== null}
            aria-description={ratioRefusal ?? undefined}
            onChange={event => {
              skipBlurCommit.current = false
              committedRef.current = null
              setDraft(event.target.value)
            }}
            onBlur={() => {
              if (skipBlurCommit.current) {
                skipBlurCommit.current = false
                return
              }
              commit()
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault()
                event.stopPropagation()
                commit()
                skipBlurCommit.current = true
              } else if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                skipBlurCommit.current = true
                discard()
                event.currentTarget.blur()
              }
            }}
          />
        </label>
      )}
    </>
  )
}
