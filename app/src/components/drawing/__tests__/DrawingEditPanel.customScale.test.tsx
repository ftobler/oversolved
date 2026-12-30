// @vitest-environment jsdom
// The Scale field's custom mode: choosing Custom is a local draft seeded from
// the effective ratio (the sheet's scale for a view that inherits it), and
// only Enter or blur commits a valid pair.

import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { DrawingDoc, DrawingFeature } from '@/types/generated/drawing'
import type { DrawingSession } from '@/drawing/session'
import { DrawingEditPanel } from '../DrawingEditPanel'

const EMPTY_TITLE_BLOCK = {
  title: '', subtitle: '', number: '', revision: '', material: '', tolerances: '',
  surface_finish: '', drawn_by: '', checked_by: '', approved_by: '',
}

function sheetFeature(scale: [number, number] = [2, 1]): DrawingFeature {
  return {
    kind: 'sheet',
    id: 's1',
    sheet: { size: 'A4', orientation: 'landscape', scale, title_block: EMPTY_TITLE_BLOCK },
  }
}

const BASE_ON_SHEET: Extract<DrawingFeature, { kind: 'base_view' }> = {
  kind: 'base_view',
  id: 'v1',
  base_view: {
    sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' },
    at: [160, 180],
  },
}

const BASE_AT_2_1: Extract<DrawingFeature, { kind: 'base_view' }> = {
  ...BASE_ON_SHEET,
  base_view: { ...BASE_ON_SHEET.base_view, scale: [2, 1] },
}

const DETAIL_AT_2_1: Extract<DrawingFeature, { kind: 'detail_view' }> = {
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

function docWith(sheet: DrawingFeature, feature?: DrawingFeature): DrawingDoc {
  return { oversolved: 1, kind: 'drawing', features: feature ? [sheet, feature] : [sheet] }
}

function renderPanel(doc: DrawingDoc, feature: DrawingFeature) {
  const execute = vi.fn(() => ({ ok: true }))
  const reject = vi.fn()
  const session = {
    execute,
    handle: { dimensions: () => [], notes: () => [], viewLineOptions: () => [] },
  } as unknown as DrawingSession
  const utils = render(
    <DrawingEditPanel
      doc={doc}
      editingId={feature.id}
      session={session}
      statuses={[]}
      parts={[]}
      nameOf={() => undefined}
      onPickPart={vi.fn()}
      onRename={vi.fn()}
      onCommit={vi.fn()}
      onCancel={vi.fn()}
      reject={reject}
    />,
  )
  const panel = utils.container.querySelector('.drawing-edit-panel') as HTMLElement
  return { ...utils, panel, execute, reject }
}

function chooseScale(panel: HTMLElement, label: string) {
  const trigger = within(panel).getByRole('combobox', { name: 'Scale' })
  const focused = document.activeElement
  // A real pointer press focuses the trigger and blurs the Ratio field before
  // the menu choice runs; mirror that ordering.
  fireEvent.pointerDown(trigger)
  if (focused instanceof HTMLElement && focused !== trigger) focused.blur()
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('option', { name: label }))
}

function ratioInput(panel: HTMLElement): HTMLInputElement {
  return within(panel).getByLabelText('Ratio') as HTMLInputElement
}

describe('DrawingEditPanel custom scale', () => {
  it('seeds a sheet-scale view from the sheet 2:1 and commits 3:2 once on Enter', () => {
    const sheet = sheetFeature([2, 1])
    const { panel, execute } = renderPanel(docWith(sheet, BASE_ON_SHEET), BASE_ON_SHEET)

    chooseScale(panel, 'Custom')
    expect(execute).not.toHaveBeenCalled()
    expect(within(panel).getByRole('combobox', { name: 'Scale' })).toHaveTextContent('Custom')
    const ratio = ratioInput(panel)
    expect(ratio.value).toBe('2:1')
    expect(document.activeElement).toBe(ratio)

    fireEvent.change(ratio, { target: { value: '3:2' } })
    expect(execute).not.toHaveBeenCalled()
    fireEvent.keyDown(ratio, { key: 'Enter' })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v1', field: 'scale', value: [3, 2],
    })
    // Enter followed by blur must not commit the same entry twice.
    fireEvent.blur(ratio)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(within(panel).getByRole('combobox', { name: 'Scale' })).toHaveTextContent('Custom')
    expect(ratioInput(panel)).toHaveValue('3:2')
  })

  it('does not write when a 2:1 view chooses Custom, and commits 3:2 once on blur', () => {
    const sheet = sheetFeature([1, 1])
    const { panel, execute } = renderPanel(docWith(sheet, BASE_AT_2_1), BASE_AT_2_1)

    chooseScale(panel, 'Custom')
    expect(execute).not.toHaveBeenCalled()
    const ratio = ratioInput(panel)
    expect(ratio.value).toBe('2:1')

    fireEvent.change(ratio, { target: { value: '3:2' } })
    fireEvent.blur(ratio)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v1', field: 'scale', value: [3, 2],
    })
    fireEvent.blur(ratio)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('discards the draft on Escape and leaves custom mode for a stored preset or sheet scale', () => {
    const sheet = sheetFeature([2, 1])
    const onSheet = renderPanel(docWith(sheet, BASE_ON_SHEET), BASE_ON_SHEET)
    chooseScale(onSheet.panel, 'Custom')
    const sheetRatio = ratioInput(onSheet.panel)
    fireEvent.change(sheetRatio, { target: { value: '3:2' } })
    fireEvent.keyDown(sheetRatio, { key: 'Escape' })
    expect(onSheet.execute).not.toHaveBeenCalled()
    expect(within(onSheet.panel).queryByLabelText('Ratio')).toBeNull()
    expect(within(onSheet.panel).getByRole('combobox', { name: 'Scale' })).toHaveTextContent('Sheet scale')
    onSheet.unmount()

    const preset = renderPanel(docWith(sheet, BASE_AT_2_1), BASE_AT_2_1)
    chooseScale(preset.panel, 'Custom')
    const presetRatio = ratioInput(preset.panel)
    fireEvent.change(presetRatio, { target: { value: '3:2' } })
    fireEvent.keyDown(presetRatio, { key: 'Escape' })
    expect(preset.execute).not.toHaveBeenCalled()
    expect(within(preset.panel).queryByLabelText('Ratio')).toBeNull()
    expect(within(preset.panel).getByRole('combobox', { name: 'Scale' })).toHaveTextContent('2:1')
    preset.unmount()

    // A stored custom ratio keeps its Ratio field and returns to the stored text.
    const customSheet = sheetFeature([3, 2])
    const custom = renderPanel(docWith(customSheet), customSheet)
    const customRatio = ratioInput(custom.panel)
    expect(customRatio.value).toBe('3:2')
    fireEvent.change(customRatio, { target: { value: '5:1' } })
    fireEvent.keyDown(customRatio, { key: 'Escape' })
    expect(custom.execute).not.toHaveBeenCalled()
    expect(ratioInput(custom.panel)).toHaveValue('3:2')
    custom.unmount()
  })

  it('keeps invalid text in the field marked invalid and sends no mutation', () => {
    const sheet = sheetFeature([1, 1])
    const { panel, execute } = renderPanel(docWith(sheet, BASE_AT_2_1), BASE_AT_2_1)
    chooseScale(panel, 'Custom')
    const ratio = ratioInput(panel)

    for (const invalid of ['1:2:3', '0:1', '1.5:2', '1e2:1', 'abc']) {
      fireEvent.change(ratio, { target: { value: invalid } })
      expect(ratio).toHaveAttribute('aria-invalid', 'true')
      expect(ratio.className).toContain('feature-field-input--error')
      fireEvent.keyDown(ratio, { key: 'Enter' })
      fireEvent.blur(ratio)
      expect(execute).not.toHaveBeenCalled()
      expect(ratio).toHaveValue(invalid)
    }
  })

  it('uses the same custom path on the sheet card and the detail card', () => {
    const sheet = sheetFeature([2, 1])
    const sheetCard = renderPanel(docWith(sheet), sheet)
    chooseScale(sheetCard.panel, 'Custom')
    expect(sheetCard.execute).not.toHaveBeenCalled()
    const sheetRatio = ratioInput(sheetCard.panel)
    expect(sheetRatio.value).toBe('2:1')
    expect(document.activeElement).toBe(sheetRatio)
    fireEvent.change(sheetRatio, { target: { value: '3:2' } })
    fireEvent.keyDown(sheetRatio, { key: 'Enter' })
    expect(sheetCard.execute).toHaveBeenCalledTimes(1)
    expect(sheetCard.execute).toHaveBeenLastCalledWith({
      type: 'set_sheet_field', target: '@s1', field: 'scale', value: [3, 2],
    })
    expect(within(sheetCard.panel).getByRole('combobox', { name: 'Scale' })).toHaveTextContent('Custom')
    expect(ratioInput(sheetCard.panel)).toBeInTheDocument()
    sheetCard.unmount()

    const detailCard = renderPanel(docWith(sheet, DETAIL_AT_2_1), DETAIL_AT_2_1)
    chooseScale(detailCard.panel, 'Custom')
    expect(detailCard.execute).not.toHaveBeenCalled()
    const detailRatio = ratioInput(detailCard.panel)
    expect(detailRatio.value).toBe('2:1')
    fireEvent.change(detailRatio, { target: { value: '3:2' } })
    fireEvent.keyDown(detailRatio, { key: 'Enter' })
    expect(detailCard.execute).toHaveBeenCalledTimes(1)
    expect(detailCard.execute).toHaveBeenLastCalledWith({
      type: 'set_detail_field', target: '@v4', field: 'scale', value: { scale: [3, 2] },
    })
    expect(within(detailCard.panel).getByRole('combobox', { name: 'Scale' })).toHaveTextContent('Custom')
    expect(ratioInput(detailCard.panel)).toBeInTheDocument()
  })

  it('keeps an unreduced ratio as stored and commits an unreduced pair as typed', () => {
    const sheet = sheetFeature([1, 1])
    const detail: DrawingFeature = {
      ...DETAIL_AT_2_1,
      detail_view: { ...DETAIL_AT_2_1.detail_view, scale: [3, 2] },
    }
    const { panel, execute } = renderPanel(docWith(sheet, detail), detail)
    const ratio = ratioInput(panel)
    expect(ratio.value).toBe('3:2')
    fireEvent.change(ratio, { target: { value: '6:4' } })
    fireEvent.keyDown(ratio, { key: 'Enter' })
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_detail_field', target: '@v4', field: 'scale', value: { scale: [6, 4] },
    })
  })

  it('leaves custom mode and writes once when a preset or Sheet scale is chosen', () => {
    const sheet = sheetFeature([2, 1])
    const { panel, execute } = renderPanel(docWith(sheet, BASE_ON_SHEET), BASE_ON_SHEET)
    chooseScale(panel, 'Custom')
    const ratio = ratioInput(panel)
    fireEvent.change(ratio, { target: { value: '3:2' } })
    expect(execute).not.toHaveBeenCalled()
    chooseScale(panel, 'Sheet scale')
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v1', field: 'scale', value: null,
    })
    expect(within(panel).queryByLabelText('Ratio')).toBeNull()

    chooseScale(panel, '1:5')
    expect(execute).toHaveBeenCalledTimes(2)
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v1', field: 'scale', value: [1, 5],
    })
    expect(within(panel).queryByLabelText('Ratio')).toBeNull()
  })

  it('does not carry custom mode when switching directly to another feature of the same kind', () => {
    const sheet = sheetFeature([1, 1])
    const first: Extract<DrawingFeature, { kind: 'base_view' }> = { ...BASE_AT_2_1, id: 'v1' }
    const second: Extract<DrawingFeature, { kind: 'base_view' }> = { ...BASE_ON_SHEET, id: 'v2' }
    const third: Extract<DrawingFeature, { kind: 'base_view' }> = {
      ...BASE_AT_2_1,
      id: 'v3',
      base_view: { ...BASE_AT_2_1.base_view, scale: [1, 5] },
    }
    const doc: DrawingDoc = { oversolved: 1, kind: 'drawing', features: [sheet, first, second, third] }
    const execute = vi.fn(() => ({ ok: true }))
    const session = {
      execute,
      handle: { dimensions: () => [], notes: () => [], viewLineOptions: () => [] },
    } as unknown as DrawingSession
    const props = (editingId: string) => ({
      doc,
      editingId,
      session,
      statuses: [],
      parts: [],
      nameOf: () => undefined,
      onPickPart: vi.fn(),
      onRename: vi.fn(),
      onCommit: vi.fn(),
      onCancel: vi.fn(),
      reject: vi.fn(),
    })
    const { container, rerender } = render(<DrawingEditPanel {...props('v1')} />)
    const panel = () => container.querySelector('.drawing-edit-panel') as HTMLElement

    chooseScale(panel(), 'Custom')
    expect(ratioInput(panel())).toBeInTheDocument()
    rerender(<DrawingEditPanel {...props('v2')} />)
    expect(within(panel()).queryByLabelText('Ratio')).toBeNull()
    expect(within(panel()).getByRole('combobox', { name: 'Scale' })).toHaveTextContent('Sheet scale')

    chooseScale(panel(), 'Custom')
    expect(ratioInput(panel())).toBeInTheDocument()
    rerender(<DrawingEditPanel {...props('v3')} />)
    expect(within(panel()).queryByLabelText('Ratio')).toBeNull()
    expect(within(panel()).getByRole('combobox', { name: 'Scale' })).toHaveTextContent('1:5')
    expect(execute).not.toHaveBeenCalled()
  })
})
