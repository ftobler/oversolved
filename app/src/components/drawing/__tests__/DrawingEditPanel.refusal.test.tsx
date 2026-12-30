// @vitest-environment jsdom
// Refused field writes report the engine's message and keep the document value:
// controlled text fields return to it at once, while NumberField and VectorRows
// release their local draft on blur or Escape. Real-session tests pin that
// refused-only edits bank no undo entry and a mixed card banks one.

import { useSyncExternalStore, useState } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { DrawingDoc, DrawingFeature } from '@/types/generated/drawing'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { DrawingEditPanel } from '../DrawingEditPanel'

const EMPTY_TITLE_BLOCK = {
  title: '', subtitle: '', number: '', revision: '', material: '', tolerances: '',
  surface_finish: '', drawn_by: '', checked_by: '', approved_by: '',
}

const SHEET: Extract<DrawingFeature, { kind: 'sheet' }> = {
  kind: 'sheet',
  id: 's1',
  sheet: { size: 'A4', orientation: 'landscape', scale: [1, 1], title_block: EMPTY_TITLE_BLOCK },
}

const BASE_VIEW: Extract<DrawingFeature, { kind: 'base_view' }> = {
  kind: 'base_view',
  id: 'v1',
  base_view: {
    sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { dir: [0, 0, -1], up: [0, 1, 0] },
    scale: [2, 1],
    at: [160, 180],
  },
}

const DETAIL_VIEW: Extract<DrawingFeature, { kind: 'detail_view' }> = {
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

function docWith(...features: DrawingFeature[]): DrawingDoc {
  return { oversolved: 1, kind: 'drawing', features }
}

interface RenderOptions {
  doc?: DrawingDoc
  result?: { ok: true } | { ok: false; message: string }
}

function renderPanel(feature: DrawingFeature, options: RenderOptions = {}) {
  const doc = options.doc ?? docWith(SHEET, feature)
  const result = options.result ?? { ok: true }
  const execute = vi.fn(() => result)
  const reject = vi.fn()
  const onCommit = vi.fn()
  const onCancel = vi.fn()
  function Harness() {
    const [, bump] = useState(0)
    const session = {
      execute,
      handle: {
        dimensions: () => [],
        notes: () => [],
        viewLineOptions: () => [],
        sectionParts: () => [],
      },
    } as unknown as DrawingSession
    return (
      <DrawingEditPanel
        doc={doc}
        editingId={feature.id}
        session={session}
        statuses={[]}
        parts={[]}
        nameOf={() => undefined}
        onPickPart={vi.fn()}
        onRename={vi.fn()}
        onCommit={onCommit}
        onCancel={onCancel}
        reject={(message) => {
          reject(message)
          // Stand in for the editor re-rendering when the toast opens.
          bump(version => version + 1)
        }}
      />
    )
  }
  const utils = render(<Harness />)
  const panel = utils.container.querySelector('.drawing-edit-panel') as HTMLElement
  return { ...utils, panel, execute, reject, onCommit, onCancel }
}

describe('DrawingEditPanel refused field writes', () => {
  it('reports a refused sheet size and keeps the document size', () => {
    const message = 'the paper size must be a positive millimetre pair'
    const { panel, execute, reject, onCommit, onCancel } = renderPanel(SHEET, {
      doc: docWith(SHEET),
      result: { ok: false, message },
    })
    fireEvent.click(within(panel).getByRole('combobox', { name: 'Size' }))
    fireEvent.click(screen.getByRole('option', { name: 'A3' }))
    expect(execute).toHaveBeenCalledWith({
      type: 'set_sheet_field', target: '@s1', field: 'size', value: 'A3',
    })
    expect(reject).toHaveBeenCalledWith(message)
    expect(within(panel).getByRole('combobox', { name: 'Size' })).toHaveTextContent('A4')
    expect(onCommit).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expect(panel).toBeInTheDocument()
  })

  it('reports a refused view scale and reverts a refused custom ratio', () => {
    const message = 'the scale must be a ratio of whole numbers at least one'
    const preset = renderPanel(BASE_VIEW, { result: { ok: false, message } })
    fireEvent.click(within(preset.panel).getByRole('combobox', { name: 'Scale' }))
    fireEvent.click(screen.getByRole('option', { name: '1:5' }))
    expect(preset.execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v1', field: 'scale', value: [1, 5],
    })
    expect(preset.reject).toHaveBeenCalledWith(message)
    expect(within(preset.panel).getByRole('combobox', { name: 'Scale' })).toHaveTextContent('2:1')
    preset.unmount()

    const custom = renderPanel(BASE_VIEW, { result: { ok: false, message } })
    fireEvent.click(within(custom.panel).getByRole('combobox', { name: 'Scale' }))
    fireEvent.click(screen.getByRole('option', { name: 'Custom' }))
    const ratio = within(custom.panel).getByLabelText('Ratio')
    fireEvent.change(ratio, { target: { value: '3:2' } })
    fireEvent.keyDown(ratio, { key: 'Enter' })
    expect(custom.execute).toHaveBeenLastCalledWith({
      type: 'set_view_field', target: '@v1', field: 'scale', value: [3, 2],
    })
    expect(custom.reject).toHaveBeenCalledWith(message)
    expect(within(custom.panel).getByRole('combobox', { name: 'Scale' })).toHaveTextContent('2:1')
    expect(within(custom.panel).queryByLabelText('Ratio')).toBeNull()
  })

  it('keeps a refused vector draft until blur or Escape restores the document value', () => {
    const message = 'the view direction and up vector must not be parallel or zero'
    const { panel, execute, reject } = renderPanel(BASE_VIEW, { result: { ok: false, message } })
    const directionX = within(panel).getByLabelText('Direction X') as HTMLInputElement
    expect(directionX.value).toBe('0')

    fireEvent.change(directionX, { target: { value: '1' } })
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_view_field',
      target: '@v1',
      field: 'orientation',
      value: { dir: [1, 0, -1], up: [0, 1, 0] },
    })
    expect(reject).toHaveBeenCalledWith(message)
    expect(directionX.value).toBe('1')
    fireEvent.blur(directionX)
    expect(directionX.value).toBe('0')

    fireEvent.change(directionX, { target: { value: '2' } })
    expect(directionX.value).toBe('2')
    fireEvent.keyDown(directionX, { key: 'Escape' })
    expect(directionX.value).toBe('0')
  })

  it('keeps a refused number draft until blur or Escape restores the document value', () => {
    const message = 'the detail radius must be greater than zero'
    const { panel, execute, reject } = renderPanel(DETAIL_VIEW, { result: { ok: false, message } })
    const radius = within(panel).getByLabelText('Radius') as HTMLInputElement
    expect(radius.value).toBe('20')

    fireEvent.change(radius, { target: { value: '-1' } })
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_detail_field', target: '@v4', field: 'radius', value: { radius: -1 },
    })
    expect(reject).toHaveBeenCalledWith(message)
    expect(radius.value).toBe('-1')
    fireEvent.blur(radius)
    expect(radius.value).toBe('20')

    fireEvent.change(radius, { target: { value: '5' } })
    expect(radius.value).toBe('5')
    fireEvent.keyDown(radius, { key: 'Escape' })
    expect(radius.value).toBe('20')
  })

  it('reports a refused label and returns the controlled field to the document value', () => {
    const message = 'the letter is already used'
    const { panel, execute, reject } = renderPanel(SECTION_VIEW, { result: { ok: false, message } })
    const label = within(panel).getByLabelText('Label') as HTMLInputElement
    expect(label.value).toBe('A')
    fireEvent.change(label, { target: { value: 'C' } })
    expect(execute).toHaveBeenLastCalledWith({
      type: 'set_section_field', target: '@v3', field: 'letter', value: { letter: 'C' },
    })
    expect(reject).toHaveBeenCalledWith(message)
    expect(within(panel).getByLabelText('Label')).toHaveValue('A')
  })
})

const wasm = loadDocWasmNode()
const describeWasm = wasm ? describe : describe.skip

function sessionWithCustomView(): DrawingSession {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  expect(session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-demo', kind: 'part' },
    orientation: { dir: [0, 0, -1], up: [0, 1, 0] },
    at: [100, 100],
  }).ok).toBe(true)
  return session
}

function openEdit(session: DrawingSession): string {
  const started = session.openEdit()
  if (!started.ok || started.id === undefined) throw new Error('the edit did not open')
  return started.id
}

function Card({ session, editingId, reject, onCommit }: {
  session: DrawingSession
  editingId: string
  reject: (message: string) => void
  onCommit: () => void
}) {
  useSyncExternalStore(session.subscribe, session.version)
  return (
    <DrawingEditPanel
      doc={session.doc()}
      editingId={editingId}
      session={session}
      statuses={[]}
      parts={[]}
      nameOf={() => undefined}
      onPickPart={vi.fn()}
      onRename={vi.fn()}
      onCommit={onCommit}
      onCancel={vi.fn()}
      reject={reject}
    />
  )
}

function orientationOf(session: DrawingSession): unknown {
  const feature = session.doc().features.find(row => row.id === 'v1')
  return feature?.kind === 'base_view' ? feature.base_view.orientation : undefined
}

function scaleOf(session: DrawingSession): unknown {
  const feature = session.doc().features.find(row => row.id === 'v1')
  return feature?.kind === 'base_view' ? feature.base_view.scale : undefined
}

describeWasm('the drawing edit card over the real engine', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it('adds no undo entry when OK follows only refused writes', () => {
    const session = sessionWithCustomView()
    const before = session.history().undo.length
    const editId = openEdit(session)
    const reject = vi.fn()
    const onCommit = vi.fn(() => {
      expect(session.commitEdit(editId).ok).toBe(true)
    })
    const { unmount } = render(
      <Card session={session} editingId="v1" reject={reject} onCommit={onCommit} />,
    )
    const directionZ = screen.getByLabelText('Direction Z')
    fireEvent.change(directionZ, { target: { value: '0' } })
    expect(reject).toHaveBeenCalledWith('the view direction and up vector must not be parallel or zero')
    expect(orientationOf(session)).toEqual({ dir: [0, 0, -1], up: [0, 1, 0] })

    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(onCommit).toHaveBeenCalledOnce()
    expect(session.history().undo.length).toBe(before)
    unmount()
    session.dispose()
  })

  it('banks one entry for a card with one refused and one accepted write', () => {
    const session = sessionWithCustomView()
    const before = session.history().undo.length
    const editId = openEdit(session)
    const reject = vi.fn()
    const onCommit = vi.fn(() => {
      expect(session.commitEdit(editId).ok).toBe(true)
    })
    const { unmount } = render(
      <Card session={session} editingId="v1" reject={reject} onCommit={onCommit} />,
    )
    fireEvent.change(screen.getByLabelText('Direction Z'), { target: { value: '0' } })
    expect(reject).toHaveBeenCalledWith('the view direction and up vector must not be parallel or zero')
    expect(orientationOf(session)).toEqual({ dir: [0, 0, -1], up: [0, 1, 0] })

    fireEvent.click(screen.getByRole('combobox', { name: 'Scale' }))
    fireEvent.click(screen.getByRole('option', { name: '1:5' }))
    expect(scaleOf(session)).toEqual([1, 5])

    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(session.history().undo.length).toBe(before + 1)
    unmount()
    session.dispose()
  })

  it('still issues one mutation and one undo entry for an accepted preset edit', () => {
    const session = sessionWithCustomView()
    const before = session.history().undo.length
    const editId = openEdit(session)
    const execute = vi.spyOn(session, 'execute')
    const onCommit = vi.fn(() => {
      expect(session.commitEdit(editId).ok).toBe(true)
    })
    const { unmount } = render(
      <Card session={session} editingId="v1" reject={vi.fn()} onCommit={onCommit} />,
    )
    fireEvent.click(screen.getByRole('combobox', { name: 'Scale' }))
    fireEvent.click(screen.getByRole('option', { name: '1:5' }))
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledWith({
      type: 'set_view_field', target: '@v1', field: 'scale', value: [1, 5],
    })

    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(session.history().undo.length).toBe(before + 1)
    unmount()
    session.dispose()
  })
})
