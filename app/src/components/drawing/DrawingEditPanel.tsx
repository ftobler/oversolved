import { useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  DimensionDef,
  DrawingDoc,
  DrawingFeature,
  HlrAlgo,
  NamedView,
  ProjectedSide,
  SheetSize,
  Side,
  TangentEdges,
} from '@/types/generated/drawing'
import type { DrawingSession } from '@/drawing/session'
import type { DrawingPartChoice } from '@/session/drawingCommandSpecs'
import { annotationStatusRefs, rollUpViewStatus, statusMark, type DrawingViewStatus } from '@/drawing/status'
import { anchorElementLabel, featureById, featureKindName, featureLabel, noteTarget, noteTargetIsSheet } from '@/drawing/viewModel'
import '@/components/layout/Glass.css'
import { CardHeader } from '@/components/shared/CardHeader'
import { Icon } from '@/components/shared/Icon'
import { SelectMenu, type SelectMenuOption } from '@/components/shared/SelectMenu'
import { StatusPanel } from '@/components/shared/StatusPanel'
import { QuickDocContent } from '@/components/shared/QuickDocTip'
import { quickDocFor } from '@/registry/featureQuickDocs'
import { Switch } from '@/components/shared/Switch'
import { VectorFieldRows } from '@/components/shared/VectorFieldRows'
import { PickChip } from '@/components/sketch/PickChip'
import { TabsField } from '@/components/editors/widgets/TabsField'
import { InlineFieldHint } from '@/components/editors/widgets/InlineFieldHint'
import type { SelectFieldDef } from '@/components/editors/widgets/fieldTypes'
import drawingSheetIcon from '@/assets/icons/drawing-sheet.svg'
import drawingBaseViewIcon from '@/assets/icons/drawing-base-view.svg'
import drawingProjectedViewIcon from '@/assets/icons/drawing-projected-view.svg'
import drawingNoteIcon from '@/assets/icons/drawing-note.svg'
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
  // The red dimension's repair path: start collecting an anchor for slot a/b.
  onRepick: (dimensionId: string, which: 'a' | 'b') => void
  // Re-pick a note leader's target through the same reattach flow.
  onRepickNote: (noteId: string) => void
  // Re-pick a centre mark's target through the same reattach flow.
  onRepickCentreMark: (markId: string) => void
  // The field to focus and select: a note's 'text' (a freshly placed or
  // double-clicked note), or a title-block field named by a double-clicked
  // title cell. `seq` changes on every request, so a repeat still refocuses.
  focus?: { field: string; seq: number } | null
}

const SHEET_SIZES = ['A0', 'A1', 'A2', 'A3', 'A4', 'AnsiA', 'AnsiB', 'AnsiC', 'AnsiD', 'AnsiE'] as const satisfies readonly SheetSize[]
const NAMED_VIEWS: NamedView[] = ['front', 'back', 'top', 'bottom', 'left', 'right', 'iso']
const RATIOS: Array<[number, number]> = [[1, 1], [1, 2], [1, 5], [1, 10], [2, 1], [5, 1], [10, 1]]
const VECTOR_AXES = ['X', 'Y', 'Z'] as const
const PLANE_AXES = ['X', 'Y'] as const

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
// The model-axis direction names an engine-drawn linear dimension reads as.
const MODEL_AXIS_NAMES: readonly string[] = ['X', 'Y', 'Z']

/** "linear X" for a linear dimension along a model axis, "linear" for any
 *  other direction, and the kind's own words otherwise. */
function dimensionKindLabel(dimension: DimensionDef): string {
  if (dimension.kind !== 'linear' || dimension.along === undefined) return dimension.kind
  const axis = dimension.along.findIndex(component => Math.abs(Math.abs(component) - 1) <= 1e-9)
  return axis >= 0 ? `linear ${MODEL_AXIS_NAMES[axis]}` : 'linear'
}
const ALGO_OPTIONS: SelectMenuOption[] = [
  { value: 'exact', label: 'Exact' },
  { value: 'poly', label: 'Polygonal' },
]
// A source or anchor chip opens a picker or re-arms the canvas instead of
// holding a removable reference, so its X is hidden and this is never called.
const noRemove = () => undefined

function iconFor(feature: DrawingFeature): string {
  switch (feature.kind) {
    case 'sheet': return drawingSheetIcon
    case 'base_view': return drawingBaseViewIcon
    case 'projected_view': return drawingProjectedViewIcon
    case 'section_view': return drawingProjectedViewIcon
    case 'detail_view': return drawingProjectedViewIcon
    case 'note': return drawingNoteIcon
    case 'dimension': return drawingDimensionIcon
    case 'centre_mark': return drawingCentreMarkIcon
  }
}

function scaleValue(value: [number, number] | undefined): string {
  return value ? `${value[0]}:${value[1]}` : 'sheet'
}

function parseRatio(text: string): [number, number] | null {
  const [num, den] = text.split(':').map(Number)
  if (!Number.isInteger(num) || !Number.isInteger(den) || num < 1 || den < 1) return null
  return [num, den]
}

function SelectRow({ label, value, options, onChange }: {
  label: string
  value: string
  options: readonly SelectMenuOption[]
  onChange: (value: string) => void
}) {
  return (
    <div className="feature-field-row">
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

function TextField({ label, value, onChange, focusKey = null }: {
  label: string
  value: string
  onChange: (value: string) => void
  focusKey?: number | null
}) {
  const ref = useFocusRequest<HTMLInputElement>(focusKey)
  return (
    <label className="feature-field-row">
      <span className="feature-field-label">{label}</span>
      <input
        ref={ref}
        type="text"
        className="feature-field-input"
        value={value}
        onChange={event => onChange(event.target.value)}
      />
    </label>
  )
}

function NoteTextarea({ value, onChange, focusKey }: {
  value: string
  onChange: (value: string) => void
  focusKey: number | null
}) {
  const ref = useFocusRequest<HTMLTextAreaElement>(focusKey)
  return (
    <textarea
      ref={ref}
      rows={3}
      className="feature-field-input feature-field-textarea"
      value={value}
      onChange={event => onChange(event.target.value)}
    />
  )
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => { setText(String(value)) }, [value])
  return (
    <label className="feature-field-row">
      <span className="feature-field-label">{label}</span>
      <input
        type="number"
        step="any"
        className="feature-field-input"
        value={text}
        onChange={event => {
          setText(event.target.value)
          const parsed = Number(event.target.value)
          if (event.target.value.trim() !== '' && Number.isFinite(parsed)) onChange(parsed)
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
  onRepick,
  onRepickNote,
  onRepickCentreMark,
  focus,
}: DrawingEditPanelProps) {
  if (!doc || !editingId || !session) return null
  const feature = featureById(doc, editingId)
  if (!feature) return null
  const name = featureLabel(doc, feature)
  // The same row source the tree reads, so the card and the row mark cannot
  // disagree; pending and note rows carry no mark in the card either.
  const mark = statusMark(rollUpViewStatus(statuses, feature.id, annotationStatusRefs(doc)))
  const execute = (mutation: unknown) => { session.execute(mutation) }
  const target = `@${feature.id}`
  const quickDoc = quickDocFor(feature.kind)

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
          label="Scale"
          value={sheet.scale}
          allowSheet={false}
          onChange={value => execute({ type: 'set_sheet_field', target, field: 'scale', value })}
        />
        {(['title', 'number', 'revision', 'material', 'drawn_by', 'checked_by', 'date', 'company'] as const).map(field => (
          <TextField
            key={field}
            label={field.replace('_', ' ').replace(/\b\w/g, c => c.toUpperCase())}
            value={sheet.title_block[field] ?? ''}
            focusKey={focus?.field === field ? focus.seq : null}
            onChange={value => execute({ type: 'set_title_block_field', target, field, value })}
          />
        ))}
      </div>,
    )
  }

  if (feature.kind === 'base_view') {
    const view = feature.base_view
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
    return header(
      <div className="plane-editor">
        <div className="feature-field-row feature-field-row--stacked">
          <span className="feature-field-label">Part</span>
          <PickChip
            values={[nameOf(view.source.doc_id) ?? 'Missing part']}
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
          label="Scale"
          value={view.scale}
          allowSheet
          onChange={value => execute({ type: 'set_view_field', target, field: 'scale', value })}
        />
        <SwitchRow
          label="Hidden lines"
          checked={view.hidden_lines !== false}
          onChange={next => execute({ type: 'set_view_field', target, field: 'hidden_lines', value: next })}
        />
        <SegmentedRow
          featureId={feature.id}
          label="Tangent edges"
          value={view.tangent_edges ?? 'thin'}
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
    return header(
      <div className="plane-editor">
        <ReadOnlyRow label="From" value={sheetSideLabel(view.from)} />
        <SwitchRow
          label="Hidden lines"
          checked={view.hidden_lines !== false}
          onChange={next => execute({ type: 'set_view_field', target, field: 'hidden_lines', value: next })}
        />
        <SelectRow
          label="Tangent edges"
          value={view.tangent_edges ?? 'thin'}
          options={TANGENT_EDGES_OPTIONS}
          onChange={value => execute({ type: 'set_view_field', target, field: 'tangent_edges', value: value as TangentEdges })}
        />
      </div>,
    )
  }

  if (feature.kind === 'section_view') {
    const view = feature.section_view
    const orientation = view.line.orientation
    return header(
      <div className="plane-editor">
        <ReadOnlyRow label="Parent" value={featureKindNameById(doc, view.parent)} />
        <ReadOnlyRow label="Line" value={orientation} />
        <SelectRow
          label="From"
          value={view.from}
          options={(['left', 'right', 'above', 'below'] as const).map(side => ({
            value: side,
            label: side[0].toUpperCase() + side.slice(1),
          }))}
          onChange={(value) => execute({ type: 'set_section_field', target, field: 'from', value: { from: value as Side } })}
        />
        <TextField
          label="Letter"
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
          checked={view.hidden_lines === true}
          onChange={next => execute({ type: 'set_section_field', target, field: 'hidden_lines', value: next })}
        />
      </div>,
    )
  }

  if (feature.kind === 'detail_view') {
    const view = feature.detail_view
    return header(
      <div className="plane-editor">
        <ReadOnlyRow label="Parent" value={featureKindNameById(doc, view.parent)} />
        <NumberField
          label="Radius"
          value={view.radius}
          onChange={value => execute({ type: 'set_detail_field', target, field: 'radius', value: { radius: value } })}
        />
        <ScaleFields
          label="Scale"
          value={view.scale}
          allowSheet={false}
          onChange={value => value && execute({ type: 'set_detail_field', target, field: 'scale', value: { scale: value } })}
        />
        <VectorRows
          label="Position"
          axes={PLANE_AXES}
          values={view.at}
          onChange={(index, value) => execute({
            type: 'set_detail_field',
            target,
            field: 'at',
            value: { at: [index === 0 ? value : view.at[0], index === 1 ? value : view.at[1]] },
          })}
        />
        <TextField
          label="Letter"
          value={view.letter ?? ''}
          onChange={value => execute({
            type: 'set_detail_field',
            target,
            field: 'letter',
            value: value === '' ? null : { letter: value },
          })}
        />
      </div>,
    )
  }

  if (feature.kind === 'dimension') {
    const dimension = feature.dimension
    const row = session.handle.dimensions().find(candidate => candidate.id === feature.id)
    const status = row?.status === 'ok'
      ? row.text ?? String(row.value ?? '')
      : row?.message ?? 'Not measured yet'
    return header(
      <div className="plane-editor">
        {(dimension.kind === 'radius' || (dimension.kind === 'diameter' && dimension.b === undefined)) ? (
          <SelectRow
            label="Kind"
            value={dimension.kind}
            options={[
              { value: 'radius', label: 'Radius' },
              { value: 'diameter', label: 'Diameter' },
            ]}
            onChange={value => execute({
              type: 'set_dimension_field',
              target,
              field: 'kind',
              value,
            })}
          />
        ) : (
          <ReadOnlyRow label="Kind" value={dimensionKindLabel(dimension)} />
        )}
        <ReadOnlyRow label="Value" value={status} />
        {row !== undefined && (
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
          onChange={value => execute({
            type: 'set_dimension_field',
            target,
            field: 'text',
            value: value === '' ? null : value,
          })}
        />
        <NumberField
          label="Decimals"
          value={dimension.precision ?? 2}
          onChange={value => execute({
            type: 'set_dimension_field',
            target,
            field: 'precision',
            value: Math.max(0, Math.round(value)),
          })}
        />
        {row?.status === 'error' && (
          <>
            <div className="feature-field-row feature-field-row--stacked">
              <span className="feature-field-label">Reference</span>
              <div className="feature-field-row">
                <PickChip
                  values={['Re-pick A']}
                  isPicking={false}
                  removable={false}
                  onActivate={() => onRepick(feature.id, 'a')}
                  onRemove={noRemove}
                />
                {dimension.b !== undefined && (
                  <PickChip
                    values={['Re-pick B']}
                    isPicking={false}
                    removable={false}
                    onActivate={() => onRepick(feature.id, 'b')}
                    onRemove={noRemove}
                  />
                )}
              </div>
            </div>
          </>
        )}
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
            <PickChip
              values={['Re-pick']}
              isPicking={false}
              removable={false}
              onActivate={() => onRepickCentreMark(feature.id)}
              onRemove={noRemove}
            />
          </div>
        </div>
      </div>,
    )
  }

  // Note
  const note = feature.note
  return header(
    <div className="plane-editor">
      <label className="feature-field-row feature-field-row--stacked">
        <span className="feature-field-label">Text</span>
        <NoteTextarea
          value={note.text}
          focusKey={focus?.field === 'text' ? focus.seq : null}
          onChange={value => execute({ type: 'set_note_field', target, field: 'text', value })}
        />
      </label>
      <NumberField
        label="Height"
        value={note.height ?? 3.5}
        onChange={value => execute({ type: 'set_note_field', target, field: 'height', value })}
      />
      <ReadOnlyRow
        label="Attached to"
        value={noteTargetIsSheet(feature) ? 'Sheet' : featureKindNameById(doc, noteTarget(feature))}
      />
      {note.leader !== undefined && (
        <div className="feature-field-row feature-field-row--stacked">
          <span className="feature-field-label">Leader</span>
          <div className="feature-field-row">
            <span className="feature-field-value">{anchorElementLabel(note.leader.anchor)}</span>
            <PickChip
              values={['Re-pick']}
              isPicking={false}
              removable={false}
              onActivate={() => onRepickNote(feature.id)}
              onRemove={noRemove}
            />
            <PickChip
              values={['Remove']}
              isPicking={false}
              removable={false}
              onActivate={() => execute({ type: 'set_note_field', target, field: 'leader', value: null })}
              onRemove={noRemove}
            />
          </div>
        </div>
      )}
    </div>,
  )
}

function featureKindNameById(doc: DrawingDoc, id: string): string {
  const feature = featureById(doc, id)
  return feature ? featureKindName(feature) : 'a missing row'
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

function ScaleFields({ label, value, allowSheet, onChange }: {
  label: string
  value: [number, number] | undefined
  allowSheet: boolean
  onChange: (value: [number, number] | null) => void
}) {
  const text = scaleValue(value)
  // A draft only while the custom field is being typed: the doc value is the
  // truth every other moment, so no effect has to copy it into state.
  const [draft, setDraft] = useState<string | null>(null)
  const custom = draft ?? (text === 'sheet' ? '1:1' : text)
  const customVisible = !RATIOS.some(([n, d]) => `${n}:${d}` === text) && text !== 'sheet'
  return (
    <>
      <SelectRow
        label={label}
        value={RATIOS.some(([n, d]) => `${n}:${d}` === text) ? text : text === 'sheet' ? 'sheet' : 'custom'}
        options={[
          ...(allowSheet ? [{ value: 'sheet', label: 'Sheet scale' }] : []),
          ...RATIOS.map(([n, d]) => ({ value: `${n}:${d}`, label: `${n}:${d}` })),
          { value: 'custom', label: 'Custom' },
        ]}
        onChange={(next) => {
          if (next === 'sheet') onChange(null)
          else if (next === 'custom') {
            const ratio = parseRatio(custom)
            if (ratio) onChange(ratio)
          } else {
            const ratio = parseRatio(next)
            if (ratio) onChange(ratio)
          }
        }}
      />
      {customVisible && (
        <label className="feature-field-row">
          <span className="feature-field-label">Ratio</span>
          <input
            type="text"
            className="feature-field-input"
            value={custom}
            onChange={event => setDraft(event.target.value)}
            onBlur={() => {
              const ratio = parseRatio(custom)
              setDraft(null)
              if (ratio) onChange(ratio)
            }}
          />
        </label>
      )}
    </>
  )
}
