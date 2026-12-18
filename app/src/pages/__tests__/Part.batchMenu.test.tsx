/**
 * Page-level proof of the batched row-menu verbs: the menu acts on the resolved
 * selection when the right-clicked row is part of it, every verb lands as ONE
 * undo entry for the whole set, and a clicked row outside the selection still
 * acts alone. The range itself is the tree's own Shift+click; the selection is
 * set directly here so the test names the batch, not the gesture.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { executeCommand } from '@/hooks/commandRegistry'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { useEditorState } from '@/hooks/useEditorState'
import type { PartFeature, PartFinish } from '@/types/cad'

const mockSolveViaWorker = vi.hoisted(() => vi.fn())

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: mockSolveViaWorker,
  cancelSolver: vi.fn(),
}))

// The viewport stand-in carries the bare right-click path (the toolbars and the
// camera handle stay stubbed), so a viewport board can be opened at a known
// point.
vi.mock('../../components/Viewport', async () => {
  const React = await import('react')
  return {
    __esModule: true,
    default: React.forwardRef(function MockViewport(
      props: { onRightClick?: (pos: [number, number]) => void },
      ref: React.Ref<unknown>,
    ) {
      React.useImperativeHandle(ref, () => ({
        autoZoomToFit: (_force?: boolean, onSettled?: () => void) => { onSettled?.() },
        cancelPendingFit: vi.fn(),
        captureScreenshotForSaving: vi.fn(),
        alignCameraToFrame: vi.fn(),
        alignCameraToFace: vi.fn(),
      }))
      return (
        <div data-testid="viewport">
          <button data-testid="viewport-ctx" onClick={() => props.onRightClick?.([0, 0])} />
        </div>
      )
    }),
  }
})

const DOC = `version: 1
kind: part
features:
  - id: Origin
    kind: origin
  - id: Top
    kind: plane
  - id: Front
    kind: plane
  - id: Right
    kind: plane
  - id: sk1
    kind: sketch
    label: Sketch 1
  - id: ex1
    kind: extrude
    label: Extrude 1
    extrude: { sketch: '$sk1', distance: 10, direction: 'normal' }
  - id: ex2
    kind: extrude
    label: Extrude 2
    extrude: { sketch: '$sk1', distance: 20, direction: 'normal' }
  - id: ex3
    kind: extrude
    label: Extrude 3
    extrude: { sketch: '$sk1', distance: 30, direction: 'normal' }
  - id: ex4
    kind: extrude
    label: Extrude 4
    extrude: { sketch: '$sk1', distance: 40, direction: 'normal' }
part_style:
  body_ex2:
    finish: { kind: fdm, up: z }
`

const PARTS = {
  body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [] },
  body_ex2: { id: 'body_ex2', created_by: 'ex2', modified_by: [] },
  body_ex3: { id: 'body_ex3', created_by: 'ex3', modified_by: [] },
  body_ex4: { id: 'body_ex4', created_by: 'ex4', modified_by: [] },
}

function resetSelection() {
  useEditorState.setState({
    normalSelection: new Set(),
    selectedPicks: new Map(),
    chipOwnedSelection: new Set(),
    selectionDomain: 'sketch_2d',
    activeFeatureId: null,
    activeTool: null,
    activePickField: null,
    modeStack: [],
    rollbackPosition: null,
  })
}

function select(...ids: string[]) {
  act(() => {
    useSketchEditorStore.getState().setNormalSelection(new Set(ids))
  })
}

function treeRow(featureId: string): HTMLElement {
  const row = document.querySelector(`[data-oversolved-handle="tree:feature:${featureId}"]`)
  if (row === null) throw new Error(`no tree row for ${featureId}`)
  return row as HTMLElement
}

function rightClickTreeRow(featureId: string) {
  fireEvent.contextMenu(treeRow(featureId), { clientX: 30, clientY: 120 })
}

function openPartMenu(rowIndex: number) {
  const dots = document.querySelectorAll<HTMLElement>('.parts-list .part-context-btn')
  if (!dots[rowIndex]) throw new Error(`no parts row ${rowIndex}`)
  fireEvent.click(dots[rowIndex])
}

function features(): PartFeature[] {
  return usePartEditorStore.getState().doc?.features ?? []
}

function suppressed(featureId: string): boolean {
  return features().find(f => f.id === featureId)?.suppressed === true
}

// The delete-part features the doc gained, typed for their stored part list.
function deletePartFeatures(): Array<{ delete_body: { bodies: string[] } }> {
  return features().filter(f => f.kind === 'delete_body') as unknown as Array<{ delete_body: { bodies: string[] } }>
}

function partStyle(): Record<string, { visible?: boolean; color?: string; transparency?: number; finish?: PartFinish }> {
  return usePartEditorStore.getState().doc?.part_style ?? {}
}

function undoStack(): unknown[] {
  return usePartEditorStore.getState().undoStack
}

async function renderPart() {
  partDocStoreMock({ content: DOC })
  render(
    <MemoryRouter initialEntries={['/documents/doc-1']}>
      <Routes>
        <Route path="/documents/:uuid" element={<Part />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  )
  await waitFor(() => expect(usePartEditorStore.getState().parts?.body_ex3).toBeTruthy())
  fireEvent.click(screen.getByTitle('Feature mode'))
}

beforeEach(() => {
  vi.clearAllMocks()
  resetSelection()
  mockSolveViaWorker.mockResolvedValue({ result: {}, bodies: PARTS, pick_bodies: {}, _build_state: null })
})

describe('batched context-menu verbs', () => {
  it('suppresses every selected feature in one undo step', async () => {
    await renderPart()
    select('@ex1', '@ex2', '@ex3')

    rightClickTreeRow('ex1')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Suppress 3 features' }))

    await waitFor(() => expect(suppressed('ex3')).toBe(true))
    expect(suppressed('ex1')).toBe(true)
    expect(suppressed('ex2')).toBe(true)
    expect(suppressed('ex4')).toBe(false)
    expect(undoStack()).toHaveLength(1)

    await act(async () => { executeCommand('undo') })
    await waitFor(() => expect(suppressed('ex3')).toBe(false))
    expect(suppressed('ex1')).toBe(false)
    expect(suppressed('ex2')).toBe(false)
    expect(undoStack()).toHaveLength(0)
  })

  it('deletes every selected feature in one undo step', async () => {
    await renderPart()
    select('@ex2', '@ex3')

    rightClickTreeRow('ex2')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete 2 features' }))

    await waitFor(() => expect(features().some(f => f.id === 'ex3')).toBe(false))
    expect(features().some(f => f.id === 'ex2')).toBe(false)
    expect(features().some(f => f.id === 'ex1')).toBe(true)
    expect(undoStack()).toHaveLength(1)

    await act(async () => { executeCommand('undo') })
    await waitFor(() => expect(features().some(f => f.id === 'ex3')).toBe(true))
    expect(features().some(f => f.id === 'ex2')).toBe(true)
  })

  it('hides and then shows the same part range, two undo entries in total', async () => {
    await renderPart()
    select('@body_ex1', '@body_ex2')

    openPartMenu(0)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Hide 2 items' }))
    await waitFor(() => expect(partStyle().body_ex2?.visible).toBe(false))
    expect(partStyle().body_ex1?.visible).toBe(false)
    expect(undoStack()).toHaveLength(1)

    select('@body_ex1', '@body_ex2')
    openPartMenu(0)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Show 2 items' }))
    await waitFor(() => expect(partStyle().body_ex2?.visible).toBe(true))
    expect(partStyle().body_ex1?.visible).toBe(true)
    expect(undoStack()).toHaveLength(2)
  })

  it('colors every selected part as one undo entry', async () => {
    await renderPart()
    // The solve seeds each body's default style, so the baseline is whatever
    // the page already shows; the batch must change exactly the two selected.
    const before = {
      ex1: partStyle().body_ex1?.color,
      ex2: partStyle().body_ex2?.color,
      ex3: partStyle().body_ex3?.color,
    }
    select('@body_ex1', '@body_ex2')

    openPartMenu(0)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Color 2 parts' }))

    const input = await screen.findByPlaceholderText('#RRGGBB')
    fireEvent.change(input, { target: { value: '#FF0000' } })
    fireEvent.click(screen.getByText('Apply'))

    await waitFor(() => expect(partStyle().body_ex2?.color).toBe('#FF0000'))
    expect(partStyle().body_ex1?.color).toBe('#FF0000')
    expect(partStyle().body_ex3?.color).toBe(before.ex3)
    expect(undoStack()).toHaveLength(1)

    await act(async () => { executeCommand('undo') })
    await waitFor(() => expect(partStyle().body_ex2?.color).toBe(before.ex2))
    expect(partStyle().body_ex1?.color).toBe(before.ex1)
  })

  it('carries the edited material with the color to every selected part', async () => {
    await renderPart()
    select('@body_ex1', '@body_ex2')

    openPartMenu(0)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Color 2 parts' }))

    // The slider writes into the live preview for the clicked part; the Apply
    // must keep it instead of dropping it with the preview rewind.
    const popover = document.querySelector('.part-color-popover') as HTMLElement
    const opacity = popover.querySelector('input[type="range"]') as HTMLInputElement
    fireEvent.change(opacity, { target: { value: '0.4' } })
    const input = await screen.findByPlaceholderText('#RRGGBB')
    fireEvent.change(input, { target: { value: '#00FF00' } })
    fireEvent.click(screen.getByText('Apply'))

    await waitFor(() => expect(partStyle().body_ex2?.transparency).toBe(0.4))
    expect(partStyle().body_ex2?.color).toBe('#00FF00')
    expect(partStyle().body_ex1?.transparency).toBe(0.4)
    expect(partStyle().body_ex1?.color).toBe('#00FF00')
    expect(undoStack()).toHaveLength(1)

    await act(async () => { executeCommand('undo') })
    await waitFor(() => expect(partStyle().body_ex2?.transparency).not.toBe(0.4))
    expect(partStyle().body_ex1?.transparency).not.toBe(0.4)
  })

  it('carries the clicked part finish to every selected part, including resetting to smooth', async () => {
    await renderPart()
    select('@body_ex1', '@body_ex2')

    openPartMenu(0)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Color 2 parts' }))

    // The clicked body is smooth; start on a different colour so Apply commits
    // the whole style set. Apply must still write finish: null to body_ex2.
    const input = await screen.findByPlaceholderText('#RRGGBB')
    fireEvent.change(input, { target: { value: '#00FF00' } })
    fireEvent.click(screen.getByText('Apply'))

    await waitFor(() => expect(partStyle().body_ex2?.finish).toBeUndefined())
    expect(partStyle().body_ex1?.finish).toBeUndefined()
    expect(partStyle().body_ex2?.color).toBe('#00FF00')
    expect(undoStack()).toHaveLength(1)
  })

  it('applies one chosen finish to every selected part in one undo step', async () => {
    await renderPart()
    select('@body_ex1', '@body_ex2')

    openPartMenu(0)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Color 2 parts' }))

    fireEvent.click(screen.getByRole('button', { name: 'Smooth' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Textured' }))
    fireEvent.click(screen.getByText('Apply'))

    await waitFor(() => expect(partStyle().body_ex2?.finish).toEqual({ kind: 'textured' }))
    expect(partStyle().body_ex1?.finish).toEqual({ kind: 'textured' })
    expect(undoStack()).toHaveLength(1)

    await act(async () => { executeCommand('undo') })
    await waitFor(() => expect(partStyle().body_ex2?.finish).toEqual({ kind: 'fdm', up: 'z' }))
    expect(partStyle().body_ex1?.finish).toBeUndefined()
  })

  it('deletes a part range directly in one undo step', async () => {
    await renderPart()
    select('@body_ex1', '@body_ex2')

    openPartMenu(0)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete 2 parts' }))

    await waitFor(() => expect(deletePartFeatures()).toHaveLength(2))
    expect(deletePartFeatures().map(({ delete_body }) => delete_body.bodies)).toEqual([
      ['@body_ex1'],
      ['@body_ex2'],
    ])
    expect(undoStack()).toHaveLength(1)

    await act(async () => { executeCommand('undo') })
    await waitFor(() => expect(deletePartFeatures()).toHaveLength(0))
  })

  it('deletes a mixed press as the count promises, in one undo step', async () => {
    await renderPart()
    // A feature, the part it made, a face on it, a built-in and a lone part.
    // The label reads the one plan the press is built from: the feature, the
    // lone part and the face group are three writes; the part going with its
    // generator and the built-in contribute nothing.
    const face = 'face:ex1:?9;@ex1face0:face'
    select('@ex1', '@body_ex1', face, '@builtin_origin', '@body_ex2')

    rightClickTreeRow('ex1')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete 3 items' }))

    await waitFor(() => expect(features().some(f => f.id === 'ex1')).toBe(false))
    const after = features()
    expect(deletePartFeatures().map(({ delete_body }) => delete_body.bodies)).toEqual([['@body_ex2']])
    expect(after.filter(f => f.kind === 'delete_face')).toHaveLength(1)
    expect(undoStack()).toHaveLength(1)

    await act(async () => { executeCommand('undo') })
    await waitFor(() => expect(features().some(f => f.id === 'ex1')).toBe(true))
  })

  it('greys Delete and Suppress on a built-in row without dropping them', async () => {
    await renderPart()

    rightClickTreeRow('Origin')

    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeDisabled()
    expect(screen.getByRole('menuitem', { name: 'Suppress' })).toBeDisabled()
  })

  it('greys Color when the selection names no part', async () => {
    await renderPart()
    select('@builtin_plane_top')

    fireEvent.click(screen.getByTestId('viewport-ctx'))

    expect(await screen.findByRole('menuitem', { name: 'Color' })).toBeDisabled()
  })

  it('acts on a clicked row outside the selection, that row alone', async () => {
    await renderPart()
    select('@ex1', '@ex2', '@ex3')

    rightClickTreeRow('ex4')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Suppress' }))

    await waitFor(() => expect(suppressed('ex4')).toBe(true))
    expect(suppressed('ex1')).toBe(false)
    expect(suppressed('ex2')).toBe(false)
    expect(suppressed('ex3')).toBe(false)
    expect(undoStack()).toHaveLength(1)
  })
})

