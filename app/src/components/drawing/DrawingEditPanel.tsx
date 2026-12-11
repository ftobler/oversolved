import { useEffect, useState, type ReactNode } from 'react'
import type {
  CentreMarks,
  DrawingDoc,
  DrawingFeature,
  HlrAlgo,
  NamedView,
  SheetSize,
  Side,
  TangentEdges,
} from '@/types/generated/drawing'
import type { DrawingSession } from '@/drawing/session'
import type { DrawingPartChoice } from '@/session/drawingCommandSpecs'
import { featureById, featureKindName, featureLabel, noteTarget, noteTargetIsSheet } from '@/drawing/viewModel'
import { CardHeader } from '@/components/shared/CardHeader'
import { Icon } from '@/components/shared/Icon'
import { Switch } from '@/components/shared/Switch'
import drawingSheetIcon from '@/assets/icons/drawing-sheet.svg'
import drawingBaseViewIcon from '@/assets/icons/drawing-base-view.svg'
import drawingProjectedViewIcon from '@/assets/icons/drawing-projected-view.svg'
import drawingNoteIcon from '@/assets/icons/drawing-note.svg'
import renameIcon from '@/assets/icons/rename.svg'
import okIcon from '@/assets/icons/dialog-ok.svg'
import cancelIcon from '@/assets/icons/dialog-cancel.svg'

export interface DrawingEditPanelProps {
  doc: DrawingDoc | null
  editingId: string | null
  session: DrawingSession | null
  parts: readonly DrawingPartChoice[]
  nameOf: (docId: string) => string | undefined
  onPickPart: (viewId: string, currentDocId: string) => void
  onRename: (id: string, currentName: string) => void
  onCommit: () => void
  onCancel: () => void
  // The red dimension's repair path: start collecting an anchor for slot a/b.
  onRepick: (dimensionId: string, which: 'a' | 'b') => void
}

const SHEET_SIZES = ['A0', 'A1', 'A2', 'A3', 'A4', 'AnsiA', 'AnsiB', 'AnsiC', 'AnsiD', 'AnsiE'] as const satisfies readonly SheetSize[]
const NAMED_VIEWS: NamedView[] = ['front', 'back', 'top', 'bottom', 'left', 'right', 'iso']
const RATIOS: Array<[number, number]> = [[1, 1], [1, 2], [1, 5], [1, 10], [2, 1], [5, 1], [10, 1]]

function iconFor(feature: DrawingFeature): string {
  switch (feature.kind) {
    case 'sheet': return drawingSheetIcon
    case 'base_view': return drawingBaseViewIcon
    case 'projected_view': return drawingProjectedViewIcon
    case 'section_view': return drawingProjectedViewIcon
    case 'detail_view': return drawingProjectedViewIcon
    case 'note': return drawingNoteIcon
    case 'dimension': return drawingNoteIcon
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

function section(title: string, content: ReactNode) {
  return (
    <div className="drawing-field-section">
      <div className="drawing-field-section-title">{title}</div>
      {content}
    </div>
  )
}

function TextField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="drawing-field">
      <span>{label}</span>
      <input type="text" value={value} onChange={event => onChange(event.target.value)} />
    </label>
  )
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => { setText(String(value)) }, [value])
  return (
    <label className="drawing-field">
      <span>{label}</span>
      <input
        type="number"
        step="any"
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
  parts,
  nameOf,
  onPickPart,
  onRename,
  onCommit,
  onCancel,
  onRepick,
}: DrawingEditPanelProps) {
  if (!doc || !editingId || !session) return null
  const feature = featureById(doc, editingId)
  if (!feature) return null
  const name = featureLabel(doc, feature)
  const execute = (mutation: unknown) => { session.execute(mutation) }
  const target = `@${feature.id}`

  const header = (children: ReactNode) => (
    <div className="glass-panel feature-edit-panel drawing-edit-panel">
      <CardHeader
        icon={iconFor(feature)}
        title={name}
        actions={(
          <>
            <button type="button" className="feature-rename-btn" onClick={() => onRename(feature.id, name)} title="Rename" aria-label="Rename">
              <Icon src={renameIcon} />
            </button>
            <button className="feature-ok-btn" onClick={onCommit} title="OK"><Icon src={okIcon} label="OK" /></button>
            <button className="feature-cancel-btn" onClick={onCancel} title="Cancel"><Icon src={cancelIcon} label="Cancel" /></button>
          </>
        )}
      />
      <div className="feature-edit-panel-body">{children}</div>
    </div>
  )

  if (feature.kind === 'sheet') {
    const sheet = feature.sheet
    const customSize = typeof sheet.size === 'string' ? null : sheet.size.custom
    return header(section('Sheet', (
      <>
        <label className="drawing-field">
          <span>Size</span>
          <select
            value={typeof sheet.size === 'string' ? sheet.size : 'custom'}
            onChange={event => {
              const value = event.target.value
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
          >
            {SHEET_SIZES.map(size => <option key={size} value={size}>{size}</option>)}
            <option value="custom">Custom</option>
          </select>
        </label>
        {customSize && (
          <div className="drawing-scale-row">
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
          </div>
        )}
        <label className="drawing-field">
          <span>Orientation</span>
          <select
            value={sheet.orientation}
            onChange={event => execute({ type: 'set_sheet_field', target, field: 'orientation', value: event.target.value })}
          >
            <option value="landscape">Landscape</option>
            <option value="portrait">Portrait</option>
          </select>
        </label>
        <ScaleFields
          label="Scale"
          value={sheet.scale}
          allowSheet={false}
          onChange={value => execute({ type: 'set_sheet_field', target, field: 'scale', value })}
        />
        {section('Title block', (
          <>
            {(['title', 'number', 'revision', 'material', 'drawn_by', 'checked_by', 'date', 'company'] as const).map(field => (
              <TextField
                key={field}
                label={field.replace('_', ' ').replace(/\b\w/g, c => c.toUpperCase())}
                value={sheet.title_block[field] ?? ''}
                onChange={value => execute({ type: 'set_title_block_field', target, field, value })}
              />
            ))}
          </>
        ))}
      </>
    )))
  }

  if (feature.kind === 'base_view') {
    const view = feature.base_view
    const named = 'named' in view.orientation ? view.orientation.named : null
    const custom = 'dir' in view.orientation
      ? view.orientation
      : { dir: [0, 0, -1] as [number, number, number], up: [0, 1, 0] as [number, number, number] }
    return header(section('Base view', (
      <>
        <div className="drawing-field">
          <span>Part</span>
          <button type="button" className="drawing-part-button" onClick={() => onPickPart(feature.id, view.source.doc_id)}>
            {nameOf(view.source.doc_id) ?? 'Missing part'}
          </button>
        </div>
        <label className="drawing-field">
          <span>Orientation</span>
          <select
            value={named ?? 'custom'}
            onChange={event => {
              if (event.target.value === 'custom') {
                execute({ type: 'set_view_field', target, field: 'orientation', value: custom })
              } else {
                execute({ type: 'set_view_field', target, field: 'orientation', value: { named: event.target.value as NamedView } })
              }
            }}
          >
            {NAMED_VIEWS.map(namedView => <option key={namedView} value={namedView}>{namedView}</option>)}
            <option value="custom">Custom</option>
          </select>
        </label>
        {named === null && (
          <div className="drawing-custom-frame">
            {(['dir', 'up'] as const).map(axis => (
              <div key={axis} className="drawing-triple">
                <span>{axis === 'dir' ? 'Direction' : 'Up'}</span>
                {[0, 1, 2].map(index => (
                  <NumberField
                    key={index}
                    label=""
                    value={custom[axis][index]}
                    onChange={value => {
                      const next = {
                        dir: [...custom.dir] as [number, number, number],
                        up: [...custom.up] as [number, number, number],
                      }
                      next[axis][index] = value
                      execute({ type: 'set_view_field', target, field: 'orientation', value: next })
                    }}
                  />
                ))}
              </div>
            ))}
          </div>
        )}
        <ScaleFields
          label="Scale"
          value={view.scale}
          allowSheet
          onChange={value => execute({ type: 'set_view_field', target, field: 'scale', value })}
        />
        <label className="drawing-field drawing-field--switch">
          <span>Hidden lines</span>
          <Switch
            label="Hidden lines"
            checked={view.hidden_lines !== false}
            onChange={next => execute({ type: 'set_view_field', target, field: 'hidden_lines', value: next })}
          />
        </label>
        <label className="drawing-field">
          <span>Tangent edges</span>
          <select
            value={view.tangent_edges ?? 'thin'}
            onChange={event => execute({ type: 'set_view_field', target, field: 'tangent_edges', value: event.target.value as TangentEdges })}
          >
            <option value="hidden">Hidden</option>
            <option value="thin">Thin</option>
            <option value="visible">Visible</option>
          </select>
        </label>
        <label className="drawing-field">
          <span>Algorithm</span>
          <select
            value={view.algo ?? 'exact'}
            onChange={event => execute({ type: 'set_view_field', target, field: 'algo', value: event.target.value as HlrAlgo })}
          >
            <option value="exact">Exact</option>
            <option value="poly">Polygonal</option>
          </select>
        </label>
        <label className="drawing-field">
          <span>Centre marks</span>
          <select
            value={view.centre_marks ?? 'marks_and_lines'}
            onChange={event => execute({ type: 'set_view_field', target, field: 'centre_marks', value: event.target.value as CentreMarks })}
          >
            <option value="marks_and_lines">Marks and centre lines</option>
            <option value="marks">Marks only</option>
            <option value="none">None</option>
          </select>
        </label>
        {parts.length === 0 && <p className="drawing-field-note">No part or assembly is available in this workspace.</p>}
      </>
    )))
  }

  if (feature.kind === 'projected_view') {
    const view = feature.projected_view
    return header(section('Projected view', (
      <>
        <div className="drawing-field">
          <span>From</span>
          <span className="drawing-readonly">{sheetSideLabel(view.from)}</span>
        </div>
        <label className="drawing-field drawing-field--switch">
          <span>Hidden lines</span>
          <Switch
            label="Hidden lines"
            checked={view.hidden_lines !== false}
            onChange={next => execute({ type: 'set_view_field', target, field: 'hidden_lines', value: next })}
          />
        </label>
        <label className="drawing-field">
          <span>Tangent edges</span>
          <select
            value={view.tangent_edges ?? 'thin'}
            onChange={event => execute({ type: 'set_view_field', target, field: 'tangent_edges', value: event.target.value as TangentEdges })}
          >
            <option value="hidden">Hidden</option>
            <option value="thin">Thin</option>
            <option value="visible">Visible</option>
          </select>
        </label>
        <label className="drawing-field">
          <span>Centre marks</span>
          <select
            value={view.centre_marks ?? 'inherit'}
            onChange={event => execute({
              type: 'set_view_field',
              target,
              field: 'centre_marks',
              value: event.target.value === 'inherit' ? null : event.target.value as CentreMarks,
            })}
          >
            <option value="inherit">Inherit the base view</option>
            <option value="marks_and_lines">Marks and centre lines</option>
            <option value="marks">Marks only</option>
            <option value="none">None</option>
          </select>
        </label>
      </>
    )))
  }

  if (feature.kind === 'section_view') {
    const view = feature.section_view
    const orientation = view.line.orientation
    return header(section('Section view', (
      <>
        <div className="drawing-field">
          <span>Parent</span>
          <span className="drawing-readonly">{featureKindNameById(doc, view.parent)}</span>
        </div>
        <div className="drawing-field">
          <span>Line</span>
          <span className="drawing-readonly">{orientation}</span>
        </div>
        <label className="drawing-field">
          <span>From</span>
          <select
            value={view.from}
            onChange={event => execute({ type: 'set_section_field', target, field: 'from', value: { from: event.target.value as Side } })}
          >
            {(['left', 'right', 'above', 'below'] as const).map(side => (
              <option key={side} value={side}>{side}</option>
            ))}
          </select>
        </label>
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
        <label className="drawing-field drawing-field--switch">
          <span>Hidden lines</span>
          <Switch
            label="Hidden lines"
            checked={view.hidden_lines === true}
            onChange={next => execute({ type: 'set_section_field', target, field: 'hidden_lines', value: next })}
          />
        </label>
      </>
    )))
  }

  if (feature.kind === 'detail_view') {
    const view = feature.detail_view
    return header(section('Detail view', (
      <>
        <div className="drawing-field">
          <span>Parent</span>
          <span className="drawing-readonly">{featureKindNameById(doc, view.parent)}</span>
        </div>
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
        <div className="drawing-scale-row">
          <NumberField
            label="X"
            value={view.at[0]}
            onChange={x => execute({ type: 'set_detail_field', target, field: 'at', value: { at: [x, view.at[1]] } })}
          />
          <NumberField
            label="Y"
            value={view.at[1]}
            onChange={y => execute({ type: 'set_detail_field', target, field: 'at', value: { at: [view.at[0], y] } })}
          />
        </div>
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
      </>
    )))
  }

  if (feature.kind === 'dimension') {
    const dimension = feature.dimension
    const row = session.handle.dimensions().find(candidate => candidate.id === feature.id)
    const status = row?.status === 'ok'
      ? row.text ?? String(row.value ?? '')
      : row?.message ?? 'Not measured yet'
    return header(section('Dimension', (
      <>
        <div className="drawing-field">
          <span>Kind</span>
          <span className="drawing-readonly">{dimension.kind.replace('_', ' ')}</span>
        </div>
        <div className="drawing-field">
          <span>Value</span>
          <span className="drawing-readonly">{status}</span>
        </div>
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
          <div className="drawing-field">
            <span>Reference</span>
            <div className="drawing-scale-row">
              <button type="button" className="drawing-part-button" onClick={() => onRepick(feature.id, 'a')}>
                Re-pick A
              </button>
              {dimension.b !== undefined && (
                <button type="button" className="drawing-part-button" onClick={() => onRepick(feature.id, 'b')}>
                  Re-pick B
                </button>
              )}
            </div>
          </div>
        )}
        {row?.status === 'error' && (
          <p className="drawing-field-note">Re-pick A or B, then click the element in the view.</p>
        )}
      </>
    )))
  }

  // Note
  const note = feature.note
  return header(section('Note', (
    <>
      <label className="drawing-field">
        <span>Text</span>
        <textarea
          rows={3}
          value={note.text}
          onChange={event => execute({ type: 'set_note_field', target, field: 'text', value: event.target.value })}
        />
      </label>
      <NumberField
        label="Height"
        value={note.height ?? 3.5}
        onChange={value => execute({ type: 'set_note_field', target, field: 'height', value })}
      />
      <div className="drawing-field">
        <span>Attached to</span>
        <span className="drawing-readonly">
          {noteTargetIsSheet(feature) ? 'Sheet' : featureKindNameById(doc, noteTarget(feature))}
        </span>
      </div>
    </>
  )))
}

function featureKindNameById(doc: DrawingDoc, id: string): string {
  const feature = featureById(doc, id)
  return feature ? featureKindName(feature) : 'a missing row'
}

function sheetSideLabel(side: Side): string {
  return side[0].toUpperCase() + side.slice(1)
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
  return (
    <div className="drawing-field">
      <span>{label}</span>
      <div className="drawing-scale-row">
        <select
          value={RATIOS.some(([n, d]) => `${n}:${d}` === text) ? text : text === 'sheet' ? 'sheet' : 'custom'}
          onChange={event => {
            if (event.target.value === 'sheet') onChange(null)
            else if (event.target.value === 'custom') {
              const ratio = parseRatio(custom)
              if (ratio) onChange(ratio)
            } else {
              const ratio = parseRatio(event.target.value)
              if (ratio) onChange(ratio)
            }
          }}
        >
          {allowSheet && <option value="sheet">Sheet scale</option>}
          {RATIOS.map(([n, d]) => <option key={`${n}:${d}`} value={`${n}:${d}`}>{n}:{d}</option>)}
          <option value="custom">Custom</option>
        </select>
        {!RATIOS.some(([n, d]) => `${n}:${d}` === text) && text !== 'sheet' && (
          <input
            type="text"
            value={custom}
            onChange={event => setDraft(event.target.value)}
            onBlur={() => {
              const ratio = parseRatio(custom)
              setDraft(null)
              if (ratio) onChange(ratio)
            }}
          />
        )}
      </div>
    </div>
  )
}
