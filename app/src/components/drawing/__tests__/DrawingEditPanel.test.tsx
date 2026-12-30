// @vitest-environment jsdom
// The drawing edit card shares the part editor's property rows: every label
// sits in a `.feature-field-row`, every text/number field is a
// `.feature-field-input`, references are PickChip slots and no legacy
// `.drawing-field*` markup survives. Each control still issues the same
// drawing-session mutation the card issued before the restyle.

import { describe, expect, it, vi, afterEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { DrawingDoc, DrawingFeature, LeaderStyle } from '@/types/generated/drawing'
import type { DrawingSession } from '@/drawing/session'
import type { DrawingDimensionRow, DrawingNoteRow, DrawingViewLineOptions } from '@/drawing/engine'
import type { DrawingViewStatus } from '@/drawing/status'
import { QUICK_DOCS } from '@/registry/featureQuickDocs'
import { fieldLabelOffenders } from '@/testing/fieldBudgets'
import { TITLE_BLOCK_FIELDS } from '@/drawing/titleBlockFields'
import { DrawingEditPanel } from '../DrawingEditPanel'

const EMPTY_TITLE_BLOCK = {
  title: '', subtitle: '', number: '', revision: '', material: '', tolerances: '',
  surface_finish: '', drawn_by: '', checked_by: '', approved_by: '',
}

const SHEET: DrawingFeature = {
  kind: 'sheet',
  id: 's1',
  sheet: { size: 'A4', orientation: 'landscape', scale: [1, 1], title_block: EMPTY_TITLE_BLOCK },
}

const BASE_VIEW: DrawingFeature = {
  kind: 'base_view',
  id: 'v1',
  base_view: {
    sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' },
    scale: [1, 1],
    at: [160, 180],
  },
}

const CUSTOM_BASE_VIEW: DrawingFeature = {
  kind: 'base_view',
  id: 'v1',
  base_view: {
    sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { dir: [0, 0, -1], up: [0, 1, 0] },
    at: [160, 180],
  },
}

const PROJECTED_VIEW: DrawingFeature = {
  kind: 'projected_view',
  id: 'v2',
  projected_view: { parent: '@v1', from: 'above', offset: 60 },
}

const SECTION_VIEW: Extract<DrawingFeature, { kind: 'section_view' }> = {
  kind: 'section_view',
  id: 'v3',
  section_view: {
    parent: '@v1',
    line: { type: 'at', orientation: 'vertical', position: 0 },
    from: 'left',
    offset: 80,
    letter: 'A',
  },
}

const DETAIL_VIEW: DrawingFeature = {
  kind: 'detail_view',
  id: 'v4',
  detail_view: {
    parent: '@v1',
    center: [0, 0],
    radius: 20,
    scale: [2, 1],
    sheet: '@s1',
    at: [80, 80],
    letter: 'B',
  },
}

const NOTE: DrawingFeature = {
  kind: 'note',
  id: 'n1',
  note: { attach: { sheet: '@s1' }, at: [20, 20], text: 'NOTE', leader: { at: [0, 0] } },
}

const DIMENSION: DrawingFeature = {
  kind: 'dimension',
  id: 'd1',
  dimension: {
    view: '@v1',
    kind: 'linear',
    along: [1, 0, 0],
    a: { ref: 'e:1', role: 'mid' },
    b: { ref: 'e:2', role: 'mid' },
    text_at: [20, -20],
  },
}

const CENTRE_MARK: DrawingFeature = {
  kind: 'centre_mark',
  id: 'm1',
  centre_mark: {
    view: '@v1',
    anchor: { ref: 'q1', role: 'center' },
  },
}

function docWith(feature: DrawingFeature): DrawingDoc {
  const features = feature.kind === 'centre_mark'
    ? [SHEET, BASE_VIEW, feature]
    : [SHEET, feature]
  return { oversolved: 1, kind: 'drawing', features }
}

function renderPanel(
  feature: DrawingFeature,
  dimensionRows: DrawingDimensionRow[] = [],
  statuses: readonly DrawingViewStatus[] = [],
  parts: Array<{ id: string; name: string }> = [{ id: 'part-1', name: 'Bracket' }],
  lines: Omit<DrawingViewLineOptions, 'view'> = { hidden_lines: true, tangent_edges: 'thin' },
  noteRows: DrawingNoteRow[] = [],
) {
  const execute = vi.fn(() => ({ ok: true }))
  const session = {
    execute,
    handle: {
      dimensions: () => dimensionRows,
      notes: () => noteRows,
      viewLineOptions: () => [{ view: feature.id, ...lines }],
    },
  } as unknown as DrawingSession
  const onPickPart = vi.fn()
  const reject = vi.fn()
  const utils = render(
    <DrawingEditPanel
      doc={docWith(feature)}
      editingId={feature.id}
      session={session}
      statuses={statuses}
      parts={parts}
      nameOf={id => (id === 'part-1' ? 'Bracket' : undefined)}
      onPickPart={onPickPart}
      onRename={vi.fn()}
      onCommit={vi.fn()}
      onCancel={vi.fn()}
      reject={reject}
    />,
  )
  const panel = utils.container.querySelector('.drawing-edit-panel') as HTMLElement
  return { ...utils, panel, execute, reject, onPickPart }
}

afterEach(() => { vi.useRealTimers() })

function noteRow(style: LeaderStyle, byDefault: LeaderStyle): DrawingNoteRow {
  return { id: 'n1', status: 'ok', leader_style: style, leader_style_default: byDefault }
}

function leaderButtons(panel: HTMLElement): HTMLElement[] {
  const row = within(panel).getByText('Leader').closest('.feature-field-row') as HTMLElement
  return within(row).getAllByRole('button')
}

// The shared row invariant the restyle is for.
function expectSharedRows(panel: HTMLElement): void {
  const labels = [...panel.querySelectorAll('.feature-field-label')]
  expect(labels.length).toBeGreaterThan(0)
  for (const label of labels) {
    expect(label.closest('.feature-field-row'), label.textContent ?? '').not.toBeNull()
  }
  for (const control of panel.querySelectorAll<HTMLElement>('input[type="text"], input[type="number"], textarea')) {
    expect(control.classList.contains('feature-field-input'), control.outerHTML).toBe(true)
  }
  expect(panel.querySelector('[class*="drawing-field"]')).toBeNull()
}

describe('DrawingEditPanel property rows', () => {
  it('draws the sheet fields as shared rows and issues each sheet mutation', () => {
    const { panel, execute } = renderPanel(SHEET)
    expectSharedRows(panel)
    expect(within(panel).getByText('Size')).toHaveClass('feature-field-label')
    expect(within(panel).getByText('Orientation')).toHaveClass('feature-field-label')
    expect(within(panel).getByText('Title')).toHaveClass('feature-field-label')

    fireEvent.click(within(panel).getByRole('combobox', { name: 'Size' }))
    fireEvent.click(screen.getByRole('option', { name: 'A3' }))
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_sheet_field', target: '@s1', field: 'size', value: 'A3',
    })

    fireEvent.click(within(panel).getByRole('button', { name: 'Portrait' }))
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_sheet_field', target: '@s1', field: 'orientation', value: 'portrait',
    })

    fireEvent.click(within(panel).getByRole('combobox', { name: 'Scale' }))
    fireEvent.click(screen.getByRole('option', { name: '1:2' }))
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_sheet_field', target: '@s1', field: 'scale', value: [1, 2],
    })

    for (const { field, label } of TITLE_BLOCK_FIELDS) {
      fireEvent.change(within(panel).getByLabelText(label), { target: { value: `new ${field}` } })
      expect(execute).toHaveBeenCalledWith({
        type: 'set_title_block_field', target: '@s1', field, value: `new ${field}`,
      })
    }
    expect(TITLE_BLOCK_FIELDS.map(({ field }) => field).sort()).toEqual(Object.keys(EMPTY_TITLE_BLOCK).sort())
    fireEvent.change(within(panel).getByLabelText('Title'), { target: { value: 'Bracket' } })
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_title_block_field', target: '@s1', field: 'title', value: 'Bracket',
    })
  })

  it('draws the base view source as a PickChip and keeps its view controls', () => {
    const { panel, execute, onPickPart } = renderPanel(BASE_VIEW)
    expectSharedRows(panel)
    const chip = panel.querySelector('.feature-pick-chip') as HTMLElement
    expect(chip).not.toBeNull()
    expect(chip).toHaveTextContent('Bracket')
    expect(chip.querySelector('.feature-pick-chip-item-remove')).toBeNull()
    expect(within(chip).getByTitle('Replace part')).toHaveTextContent('Bracket')
    fireEvent.click(within(chip).getByText('Bracket'))
    expect(onPickPart).toHaveBeenCalledWith('v1', 'part-1')

    fireEvent.click(within(panel).getByRole('combobox', { name: 'Scale' }))
    fireEvent.click(screen.getByRole('option', { name: '1:5' }))
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v1', field: 'scale', value: [1, 5],
    })

    fireEvent.click(within(panel).getByRole('switch', { name: 'Hidden lines' }))
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v1', field: 'hidden_lines', value: false,
    })

    fireEvent.click(within(panel).getByRole('button', { name: 'Visible' }))
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v1', field: 'tangent_edges', value: 'visible',
    })

    fireEvent.click(within(panel).getByRole('button', { name: 'Polygonal' }))
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v1', field: 'algo', value: 'poly',
    })

    expect(within(panel).queryByRole('combobox', { name: 'Centre marks' })).toBeNull()
    expect(within(panel).queryByText('Centre marks')).toBeNull()
  })

  it('draws a custom orientation as vector rows and commits each axis', () => {
    const { panel, execute } = renderPanel(CUSTOM_BASE_VIEW)
    expectSharedRows(panel)
    const directionX = within(panel).getByLabelText('Direction X') as HTMLInputElement
    expect(directionX.value).toBe('0')
    fireEvent.change(directionX, { target: { value: '1' } })
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field',
      target: '@v1',
      field: 'orientation',
      value: { dir: [1, 0, -1], up: [0, 1, 0] },
    })
    const upY = within(panel).getByLabelText('Up Y') as HTMLInputElement
    fireEvent.change(upY, { target: { value: '2' } })
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field',
      target: '@v1',
      field: 'orientation',
      value: { dir: [0, 0, -1], up: [0, 2, 0] },
    })
  })

  it('draws the projected view read-only fields, switch and selects as shared rows', () => {
    const { panel, execute } = renderPanel(PROJECTED_VIEW)
    expectSharedRows(panel)
    expect(panel.querySelector('.feature-field-value')).toHaveTextContent('Above')
    expect(within(panel).getByText('From')).toHaveClass('feature-field-label')

    fireEvent.click(within(panel).getByRole('switch', { name: 'Hidden lines' }))
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v2', field: 'hidden_lines', value: false,
    })

    fireEvent.click(within(panel).getByRole('combobox', { name: 'Tangent edges' }))
    fireEvent.click(screen.getByRole('option', { name: 'Hidden' }))
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v2', field: 'tangent_edges', value: 'hidden',
    })

    expect(within(panel).queryByRole('combobox', { name: 'Centre marks' })).toBeNull()
    expect(within(panel).queryByText('Centre marks')).toBeNull()
  })

  it('shows the line options the engine reports, not the stored field', () => {
    // Neither view stores a choice; the engine inherited both from a base view.
    const lines = { hidden_lines: false, tangent_edges: 'hidden' } as const
    const projected = renderPanel(PROJECTED_VIEW, [], [], undefined, lines)
    expect(within(projected.panel).getByRole('switch', { name: 'Hidden lines' })).not.toBeChecked()
    expect(within(projected.panel).getByRole('combobox', { name: 'Tangent edges' })).toHaveTextContent('Hidden')
    fireEvent.click(within(projected.panel).getByRole('switch', { name: 'Hidden lines' }))
    expect(projected.execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v2', field: 'hidden_lines', value: true,
    })
    projected.unmount()

    const base = renderPanel(BASE_VIEW, [], [], undefined, lines)
    expect(within(base.panel).getByRole('switch', { name: 'Hidden lines' })).not.toBeChecked()
    expect(within(base.panel).getByRole('button', { name: 'Hidden' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('labels a diagonal projected side readably', () => {
    const diagonal: DrawingFeature = {
      kind: 'projected_view',
      id: 'v2',
      projected_view: { parent: '@v1', from: 'above_left', shift: [-60, 45] },
    }
    const { panel } = renderPanel(diagonal)
    expect(panel.querySelector('.feature-field-value')).toHaveTextContent('Above left')
  })

  it('draws the section and detail cards as shared rows', () => {
    const section = renderPanel(SECTION_VIEW)
    expectSharedRows(section.panel)
    expect(within(section.panel).queryByText('Parent')).toBeNull()
    expect(within(section.panel).queryByText('Line')).toBeNull()
    fireEvent.change(within(section.panel).getByLabelText('Label'), { target: { value: 'C' } })
    expect(section.execute).toHaveBeenLastCalledWith({
      type: 'set_section_field', target: '@v3', field: 'letter', value: { letter: 'C' },
    })
    section.unmount()

    const detail = renderPanel(DETAIL_VIEW)
    expectSharedRows(detail.panel)
    // The tool starts a detail of a 10:1 view at 20:1, a standard scale too.
    fireEvent.click(within(detail.panel).getByRole('combobox', { name: 'Scale' }))
    fireEvent.click(screen.getByRole('option', { name: '20:1' }))
    expect(detail.execute).toHaveBeenLastCalledWith({
      type: 'set_detail_field', target: '@v4', field: 'scale', value: { scale: [20, 1] },
    })
    // The picture and its circle are dragged on the sheet, so the card holds
    // neither the position nor the parent, and starts with what is set most.
    expect([...detail.panel.querySelectorAll('.feature-field-label')].map(label => label.textContent))
      .toEqual(['Scale', 'Label', 'Radius'])
    fireEvent.change(within(detail.panel).getByLabelText('Label'), { target: { value: 'D' } })
    expect(detail.execute).toHaveBeenLastCalledWith({
      type: 'set_detail_field', target: '@v4', field: 'letter', value: { letter: 'D' },
    })
    fireEvent.change(within(detail.panel).getByLabelText('Radius'), { target: { value: '4' } })
    expect(detail.execute).toHaveBeenLastCalledWith({
      type: 'set_detail_field', target: '@v4', field: 'radius', value: { radius: 4 },
    })
    detail.unmount()
  })

  it.each([
    // The label is the way the arrows point; the stored side is the viewer's.
    ['vertical', 'left', ['Left', 'Right'], 'Left', 'right'],
    ['horizontal', 'below', ['Above', 'Below'], 'Below', 'above'],
  ] as const)('offers a %s cut its two directions only', (orientation, from, names, other, stored) => {
    const { panel, execute } = renderPanel({
      ...SECTION_VIEW,
      section_view: { ...SECTION_VIEW.section_view, line: { type: 'at', orientation, position: 0 }, from },
    })
    const row = within(panel).getByText('Direction').closest<HTMLElement>('.feature-field-row')!
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(names)
    fireEvent.click(within(row).getByRole('button', { name: other }))
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_section_field', target: '@v3', field: 'from', value: { from: stored },
    })
  })

  it('lists the parts that are not cut, and removes one', () => {
    const names: Record<string, string> = { a: 'Housing', b: 'Bolt' }
    const mount = (uncut: string[], paths: string[] | null) => {
      const execute = vi.fn(() => ({ ok: true }))
      const onTogglePick = vi.fn()
      const feature = { ...SECTION_VIEW, section_view: { ...SECTION_VIEW.section_view, uncut } }
      const utils = render(
        <DrawingEditPanel
          doc={docWith(feature)}
          editingId="v3"
          session={{
            execute,
            handle: { dimensions: () => [], viewLineOptions: () => [], sectionParts: () => paths },
          } as unknown as DrawingSession}
          statuses={[]}
          parts={[]}
          nameOf={() => undefined}
          onPickPart={vi.fn()}
          onRename={vi.fn()}
          onCommit={vi.fn()}
          onCancel={vi.fn()}
          reject={vi.fn()}
          uncutParts={{ picking: false, onTogglePick, nameOf: (_section, path) => names[path] }}
        />,
      )
      return { ...utils, execute, onTogglePick }
    }

    // One part has nothing to choose from.
    const single = mount([], ['a'])
    expect(screen.queryByText('Not cut')).toBeNull()
    single.unmount()

    const empty = mount([], ['a', 'b'])
    fireEvent.click(screen.getByText('None'))
    expect(empty.onTogglePick).toHaveBeenCalledOnce()
    empty.unmount()

    const listed = mount(['b', 'gone'], ['a', 'b'])
    expectSharedRows(listed.container.querySelector<HTMLElement>('.drawing-edit-panel')!)
    expect(screen.getByText('Bolt')).toBeInTheDocument()
    // A part the source lost is named as such, never by its id.
    expect(screen.getByText('Missing part')).toBeInTheDocument()
    expect(listed.container.textContent).not.toContain('gone')
    expect(screen.getByText('A listed part is no longer in the source.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Bolt' }))
    expect(listed.execute).toHaveBeenLastCalledWith({
      type: 'set_section_field', target: '@v3', field: 'uncut', value: { uncut: ['gone'] },
    })
    listed.unmount()

    // While the parent is not drawn, no part can be called missing.
    mount(['b'], null)
    expect(screen.queryByText(/no longer in the source/)).toBeNull()
  })

  it('draws the note textarea as a multiline well and commits note fields', () => {
    const { panel, execute } = renderPanel(NOTE)
    expectSharedRows(panel)
    const textarea = within(panel).getByLabelText('Text') as HTMLTextAreaElement
    expect(textarea.tagName).toBe('TEXTAREA')
    expect(textarea).toHaveClass('feature-field-input', 'feature-field-textarea')
    fireEvent.change(textarea, { target: { value: 'NEW' } })
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_note_field', target: '@n1', field: 'text', value: 'NEW',
    })
  })

  it('shows a note its text and the style its leader draws with', () => {
    const { panel } = renderPanel(NOTE, [], undefined, undefined, undefined, [noteRow('arrow', 'dot')])
    expectSharedRows(panel)
    const labels = [...panel.querySelectorAll('.feature-field-label')].map(node => node.textContent)
    expect(labels).toEqual(['Text', 'Leader'])
    expect(leaderButtons(panel).map(button => [button.textContent, button.classList.contains('active')]))
      .toEqual([['None', false], ['Arrow', true], ['Dot', false]])
    for (const gone of ['Height', 'Attached to', 'Re-pick', 'Remove']) {
      expect(within(panel).queryByText(gone)).toBeNull()
    }
  })

  it('writes a leader style and clears it back to the default of the tip', () => {
    const style = (value: string | null) => ({
      type: 'set_note_field', target: '@n1', field: 'leader_style', value,
    })
    const { panel, execute } = renderPanel(NOTE, [], undefined, undefined, undefined, [noteRow('none', 'arrow')])
    const [, arrow, dot] = leaderButtons(panel)
    fireEvent.click(dot)
    expect(execute).toHaveBeenLastCalledWith(style('dot'))
    fireEvent.click(arrow)
    expect(execute).toHaveBeenLastCalledWith(style(null))
  })

  it('gives a text no leader row', () => {
    const { panel } = renderPanel({
      kind: 'text', id: 't1', text: { attach: { sheet: '@s1' }, at: [20, 20], text: 'PLAIN' },
    })
    const labels = [...panel.querySelectorAll('.feature-field-label')].map(node => node.textContent)
    expect(labels).toEqual(['Text'])
  })

  it('draws the dimension fields and what its text evaluates to', () => {
    const row: DrawingDimensionRow = {
      id: 'd1', view: 'v1', kind: 'linear', space: '2d', space_default: '2d',
      status: 'ok', value: 31, text: '31 ±0.10', main_text: '31',
    }
    const { panel, execute } = renderPanel(DIMENSION, [row])
    expectSharedRows(panel)
    // A dimension keeps its Rename mutation for MCP but has no rename button.
    expect(within(panel).queryByRole('button', { name: 'Rename' })).toBeNull()
    expect([...panel.querySelectorAll('.feature-field-label')].map(label => label.textContent))
      .toEqual(['Source space', 'Text', 'Decimals'])
    // The tolerance is not part of what the Text field says.
    const text = within(panel).getByRole('textbox', { name: 'Text' })
    expect(text).toHaveAttribute('placeholder', '<>')
    expect(text.closest('.feature-field-row')?.querySelector('.feature-field-eval')?.textContent).toBe('= 31')

    fireEvent.change(within(panel).getByLabelText('Text'), { target: { value: '40' } })
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_dimension_field', target: '@d1', field: 'text', value: '40',
    })
    fireEvent.change(within(panel).getByLabelText('Decimals'), { target: { value: '3' } })
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_dimension_field', target: '@d1', field: 'precision', value: 3,
    })
  })

  // DIMENSION with its decimals set by the user.
  const withPrecision = (precision: number): DrawingFeature => {
    if (DIMENSION.kind !== 'dimension') throw new Error('the fixture is not a dimension')
    return { ...DIMENSION, dimension: { ...DIMENSION.dimension, precision } }
  }
  const setDecimals = (value: number | null) => ({
    type: 'set_dimension_field', target: '@d1', field: 'precision', value,
  })

  it('shows unset decimals as an empty box reading auto', () => {
    const { panel, execute } = renderPanel(DIMENSION)
    const box = within(panel).getByLabelText('Decimals')
    expect(box).toHaveDisplayValue('')
    expect(box).toHaveAttribute('placeholder', 'auto')
    fireEvent.input(box, { target: { value: '2' } })
    expect(execute.mock.calls).toEqual([[setDecimals(2)]])
  })

  it('shows stored decimals as a value, 0 included', () => {
    const { panel } = renderPanel(withPrecision(0))
    expect(within(panel).getByLabelText('Decimals')).toHaveDisplayValue('0')
  })

  it('clears stored decimals when the box is emptied', () => {
    const { panel, execute } = renderPanel(withPrecision(3))
    const box = within(panel).getByLabelText('Decimals')
    fireEvent.input(box, { target: { value: '' } })
    expect(execute.mock.calls).toEqual([[setDecimals(null)]])
    expect(box).toHaveDisplayValue('')
  })

  it('keeps stored decimals while the text is half typed and clears them once it is deleted', () => {
    const { panel, execute } = renderPanel(withPrecision(3))
    const box = within(panel).getByLabelText('Decimals')
    // A browser reports a lone "-" as an empty value with badInput set; jsdom
    // never does, so the flag is set by hand.
    const validity = vi.spyOn(box as HTMLInputElement, 'validity', 'get')
    validity.mockReturnValue({ badInput: true } as ValidityState)
    fireEvent.input(box, { target: { value: '' } })
    expect(execute).not.toHaveBeenCalled()
    // Deleting the "-" leaves the reported value at '', so only the flag moves.
    validity.mockReturnValue({ badInput: false } as ValidityState)
    fireEvent.input(box)
    expect(execute.mock.calls).toEqual([[setDecimals(null)]])
  })

  it('sends nothing for an emptied field that has no unset state', () => {
    const { panel, execute } = renderPanel(DETAIL_VIEW)
    fireEvent.input(within(panel).getByLabelText('Radius'), { target: { value: '' } })
    expect(execute).not.toHaveBeenCalled()
  })

  it.each([
    [DIMENSION, 'Dimension 1 in Base view 1 lost its reference. Drag its lost side to a new place, or delete it.'],
    [CENTRE_MARK, 'Centre mark 1 in Base view 1 lost its reference. Delete it and insert a new one.'],
  ])('says once that a $kind lost its reference and offers no re-pick', (feature, message) => {
    const rows: DrawingDimensionRow[] = feature.kind === 'dimension'
      ? [{ id: 'd1', view: 'v1', kind: 'linear', space: '2d', space_default: '2d', status: 'error', lost: true, message }]
      : []
    const { container, panel } = renderPanel(feature, rows, [
      { view: feature.id, level: 'error', message },
    ])
    expect(container.textContent?.split(message)).toHaveLength(2)
    expect(container.querySelector('.feature-status-panel--error')).toHaveTextContent(message)
    expect(panel.querySelector('.feature-pick-chip')).toBeNull()
    expect(container.textContent).not.toMatch(/re-?pick/i)
    // Nothing can be measured again, in either space.
    expect(within(panel).queryByText('Source space')).toBeNull()
    expect(panel.querySelector('.feature-field-eval')).toBeNull()
  })

  it('shows no evaluated text while a dimension is pending', () => {
    const { panel } = renderPanel(DIMENSION, [{
      id: 'd1', view: 'v1', kind: 'linear', space: '2d', space_default: '2d', status: 'pending',
    }])
    expect(within(panel).getByLabelText('Text')).toBeInTheDocument()
    expect(panel.querySelector('.feature-field-eval')).toBeNull()
  })

  it('keeps Source space on a refused value, which another space may mend', () => {
    const { panel, execute } = renderPanel(DIMENSION, [{
      id: 'd1', view: 'v1', kind: 'radius', space: '2d', space_default: '3d',
      status: 'error', message: 'Radius needs the circle seen face on in this view',
    }])
    const row = within(panel).getByText('Source space').closest('.feature-field-row') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: /3D/ }))
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_dimension_field', target: '@d1', field: 'space', value: null,
    })
  })

  it('writes a source space override and clears it back to the view default', () => {
    const principal: DrawingDimensionRow = {
      id: 'd1', view: 'v1', kind: 'linear', space: '2d', space_default: '2d',
      status: 'ok', value: 30, text: '30',
    }
    const first = renderPanel(DIMENSION, [principal])
    fireEvent.click(within(first.panel).getByRole('button', { name: '3D' }))
    expect(first.execute).toHaveBeenLastCalledWith({
      type: 'set_dimension_field', target: '@d1', field: 'space', value: '3d',
    })
    first.unmount()

    // Overridden to 2D in an axonometric view: choosing 3D is the default, so
    // it stores no override.
    const overridden: DrawingDimensionRow = { ...principal, space: '2d', space_default: '3d' }
    const second = renderPanel(DIMENSION, [overridden])
    fireEvent.click(within(second.panel).getByRole('button', { name: '3D' }))
    expect(second.execute).toHaveBeenLastCalledWith({
      type: 'set_dimension_field', target: '@d1', field: 'space', value: null,
    })
  })

  it('offers no kind swap on a radius and evaluates its text with the prefix', () => {
    const radius: DrawingFeature = {
      kind: 'dimension',
      id: 'd1',
      dimension: {
        view: '@v1',
        kind: 'radius',
        a: { ref: 'e:1', role: 'whole' },
        text_at: [20, -20],
      },
    }
    const row: DrawingDimensionRow = {
      id: 'd1', view: 'v1', kind: 'radius', space: '2d', space_default: '2d',
      status: 'ok', value: 3.6, text: 'R3.60', main_text: 'R3.60',
    }
    const { panel } = renderPanel(radius, [row])
    expectSharedRows(panel)
    expect(within(panel).queryByText('Kind')).toBeNull()
    expect(within(panel).queryByRole('combobox')).toBeNull()
    expect(panel.querySelector('.feature-field-eval')?.textContent).toBe('= R3.60')
  })

  it('shows a selected centre mark card with its kind, view and target', () => {
    const { panel } = renderPanel(CENTRE_MARK)
    expectSharedRows(panel)
    expect(within(panel).getByText('Kind').closest('.feature-field-row')?.querySelector('.feature-field-value'))
      .toHaveTextContent('Centre mark')
    expect(within(panel).getByText('View').closest('.feature-field-row')?.querySelector('.feature-field-value'))
      .toHaveTextContent('Base view 1')
    expect(within(panel).queryByLabelText('Text')).toBeNull()
    expect(within(panel).getByText('Target')).toBeInTheDocument()
  })

  it('keeps every drawing card label within the label-column budget', () => {
    const dimensionRow: DrawingDimensionRow = {
      id: 'd1', view: 'v1', kind: 'linear', space: '2d', space_default: '2d',
      status: 'error', message: 'lost its reference',
    }
    const cases: Array<[DrawingFeature, DrawingDimensionRow[]]> = [
      [SHEET, []],
      [BASE_VIEW, []],
      [CUSTOM_BASE_VIEW, []],
      [PROJECTED_VIEW, []],
      [SECTION_VIEW, []],
      [DETAIL_VIEW, []],
      [NOTE, []],
      [DIMENSION, [dimensionRow]],
      [CENTRE_MARK, []],
    ]
    for (const [feature, rows] of cases) {
      const { panel, unmount } = renderPanel(feature, rows)
      expect(fieldLabelOffenders(panel), feature.kind).toEqual([])
      unmount()
    }
  })

  it('renders the no-part workspace notice as an input-column inline hint', () => {
    const { panel } = renderPanel(BASE_VIEW, [], [], [])
    const hint = panel.querySelector('.feature-field-hint--input') as HTMLElement
    expect(hint).not.toBeNull()
    expect(hint.textContent).toBe('No part or assembly is available in this workspace.')
    expect(hint.getAttribute('title')).toBe('No part or assembly is available in this workspace.')
    expect(hint.parentElement?.classList.contains('feature-field-row--stacked')).toBe(true)
    expect(panel.querySelector('.feature-field-hint:not(.feature-field-hint--input)')).toBeNull()
  })

  it('explains the drawing feature from the header icon', () => {
    vi.useFakeTimers()
    const { panel } = renderPanel(NOTE)
    expect(within(panel).queryByRole('button', { name: 'Quick doc' })).toBeNull()
    // The tab stop has a name of its own; the row title sits beside it.
    const icon = within(panel).getByRole('img', { name: 'Note' })
    fireEvent.pointerEnter(icon.parentElement as HTMLElement)
    act(() => { vi.advanceTimersByTime(500) })
    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toContain('About Note')
    expect(tip.textContent).toContain(QUICK_DOCS.note.summary)
    expect(tip.textContent).toContain(QUICK_DOCS.note.steps[0])
    expect(panel.nextElementSibling).toBeNull()
  })

  it('snaps the reused segmented thumb without a transition when the edited feature changes', async () => {
    const sheet2: DrawingFeature = { ...SHEET, id: 's2' }
    const session = {
      execute: vi.fn(() => ({ ok: true })),
      handle: { dimensions: () => [], notes: () => [] },
    } as unknown as DrawingSession
    const props = (feature: DrawingFeature) => ({
      doc: docWith(feature),
      editingId: feature.id,
      session,
      statuses: [],
      parts: [{ id: 'part-1', name: 'Bracket' }],
      nameOf: () => 'Bracket',
      onPickPart: vi.fn(),
      onRename: vi.fn(),
      onCommit: vi.fn(),
      onCancel: vi.fn(),
      reject: vi.fn(),
    })
    const { container, rerender } = render(<DrawingEditPanel {...props(SHEET)} />)
    const track = container.querySelector('.segment-track')!
    expect(track.firstElementChild).toHaveClass('segment-thumb')
    await waitFor(() => expect(track).toHaveAttribute('data-thumb-ready', 'true'))

    rerender(<DrawingEditPanel {...props(sheet2)} />)
    expect(container.querySelector('.segment-track')).toBe(track)
    expect(track).not.toHaveAttribute('data-thumb-ready')
    await waitFor(() => expect(track).toHaveAttribute('data-thumb-ready', 'true'))
  })
})

describe('DrawingEditPanel focus on open', () => {
  function panelFor(feature: DrawingFeature, focus: { field: string; seq: number } | null) {
    const session = {
      execute: vi.fn(() => ({ ok: true })),
      handle: { dimensions: () => [], notes: () => [] },
    } as unknown as DrawingSession
    return (
      <DrawingEditPanel
        doc={docWith(feature)}
        editingId={feature.id}
        session={session}
        statuses={[]}
        parts={[]}
        nameOf={() => undefined}
        onPickPart={vi.fn()}
        onRename={vi.fn()}
        onCommit={vi.fn()}
        onCancel={vi.fn()}
        reject={vi.fn()}
        focus={focus}
      />
    )
  }

  it('focuses the title-block field a double-clicked cell names', () => {
    render(panelFor(SHEET, { field: 'drawn_by', seq: 1 }))
    expect(document.activeElement).toBe(screen.getByLabelText('Drawn'))
  })

  it('focuses no field for a cell without a text field', () => {
    render(panelFor(SHEET, { field: 'sheet', seq: 1 }))
    expect(document.activeElement).toBe(document.body)
  })

  it('selects a note text for typing on text focus', () => {
    render(panelFor(NOTE, { field: 'text', seq: 1 }))
    expect(document.activeElement?.tagName).toBe('TEXTAREA')
  })

  it('refocuses the same field on a repeated request only', () => {
    const { rerender } = render(panelFor(SHEET, { field: 'drawn_by', seq: 1 }))
    const drawnBy = screen.getByLabelText('Drawn')
    const title = screen.getByLabelText('Title') as HTMLInputElement
    title.focus()
    rerender(panelFor(SHEET, { field: 'drawn_by', seq: 1 }))
    expect(document.activeElement).toBe(title)
    rerender(panelFor(SHEET, { field: 'drawn_by', seq: 2 }))
    expect(document.activeElement).toBe(drawnBy)
  })
})
