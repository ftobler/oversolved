// The part toolbar's tab follows the open edit and the document's Convert: a
// sketch edit shows the sketch tools, leaving it returns to the tab the part
// lives on, and a manual tab is only a peek for the edit session it was chosen
// in. The page owns the inputs (editingFeatureId and the feature list), so this
// walks the page the way a user does.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, act, cleanup } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import type { PartToolbarMode } from '@/pages/partToolbarMode'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())
vi.mock('../../components/Toolbar/SketchToolbar', () => ({
  default: () => <div data-testid="sketch-toolbar" />,
}))

const SKETCH_DOC = `version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
`

const TWO_SKETCH_DOC = `version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
  - id: sk2
    kind: sketch
    label: Sketch 2
`

const SHEET_DOC = `version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
  - id: sm1
    kind: sheet_metal_start
    label: Convert
    sheet_metal_start:
      fixed_face: '?01;deadbeef:face'
`

function renderPart() {
  return render(
    <MemoryRouter initialEntries={['/documents/doc-1']}>
      <Routes>
        <Route path="/documents/:uuid" element={<Part />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper }
  )
}

function selector() {
  return document.querySelector('.mode-selector')!
}

function expectTab(mode: PartToolbarMode, automatic: boolean) {
  const title = { sketch: 'Sketch mode', feature: 'Feature mode', sheet: 'Sheet metal mode' }[mode]
  expect(selector().getAttribute('data-mode')).toBe(mode)
  expect(selector().getAttribute('data-auto')).toBe(String(automatic))
  expect(screen.getByTitle(title)).toHaveAttribute('aria-pressed', 'true')
}

/** The row's pencil, scoped to the named sketch so two-sketch docs are exact. */
function editSketch(label: string) {
  const row = screen.getAllByText(label)
    .map(node => node.closest('.feature-item'))
    .find((node): node is HTMLElement => node !== null)!
  fireEvent.click(within(row).getByTitle('Edit sketch'))
}

/** A tree row by the kind icon it draws, for rows whose label is generated. */
function featureRow(kind: string): HTMLElement {
  const icon = document.querySelector(`.feature-item .icon[aria-label="${kind.replace(/_/g, ' ')}"]`)
  expect(icon).not.toBeNull()
  return icon!.closest('.feature-item') as HTMLElement
}

/** Open the tree row's board and run one of its items. */
async function contextMenuOn(row: HTMLElement, item: string) {
  fireEvent.contextMenu(row)
  const menu = await screen.findByRole('menu')
  fireEvent.click(within(menu).getByRole('menuitem', { name: item }))
}

async function closeEditingRow() {
  await act(async () => {
    fireEvent.click(document.querySelector('.feature-item.editing .feature-ok-btn')!)
  })
}

// The page's pending edit effects settle after the click; waiting on the store
// is the same signal the suites use for the open editor.
async function waitForEdit(featureId: string | null) {
  await waitFor(() => expect(useEditorState.getState().editingFeatureId).toBe(featureId))
}

describe('Part toolbar mode', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useEditorState.setState({
      editingFeatureId: null,
      normalSelection: new Set(),
      activePickField: null,
      modeStack: [],
    })
    usePartEditorStore.setState({ sheets: {} })
  })

  it('boots an empty part in Feature with the feature tools and a pink automatic thumb', async () => {
    partDocStoreMock()
    renderPart()
    await screen.findByTitle('Feature mode')

    expectTab('feature', true)
    expect(screen.getByTitle('Add Extrude (E)')).toBeInTheDocument()
    expect(screen.queryByTestId('sketch-toolbar')).toBeNull()
  })

  it('boots a sketch document in Feature until the sketch is opened', async () => {
    partDocStoreMock({ content: SKETCH_DOC })
    renderPart()
    await waitFor(() => expect(screen.getByText("sketch 'Sketch 1'")).toBeInTheDocument())

    expectTab('feature', true)
    expect(screen.queryByTestId('sketch-toolbar')).toBeNull()

    editSketch("sketch 'Sketch 1'")
    await waitForEdit('sk1')
    expectTab('sketch', true)
    expect(screen.getByTestId('sketch-toolbar')).toBeInTheDocument()

    await closeEditingRow()
    await waitForEdit(null)
    expectTab('feature', true)
    expect(screen.queryByTestId('sketch-toolbar')).toBeNull()
  })

  it('keeps the sketch edit open while a manual Feature peek shows the feature tools', async () => {
    partDocStoreMock({ content: SKETCH_DOC })
    renderPart()
    await waitFor(() => expect(screen.getByText("sketch 'Sketch 1'")).toBeInTheDocument())
    editSketch("sketch 'Sketch 1'")
    await waitForEdit('sk1')

    fireEvent.click(screen.getByTitle('Feature mode'))
    expectTab('feature', false)
    expect(screen.getByTitle('Add Extrude (E)')).toBeInTheDocument()
    expect(screen.queryByTestId('sketch-toolbar')).toBeNull()
    expect(useEditorState.getState().editingFeatureId).toBe('sk1')

    fireEvent.click(screen.getByTitle('Sketch mode'))
    expectTab('sketch', true)
    expect(screen.getByTestId('sketch-toolbar')).toBeInTheDocument()
  })

  it('returns to Sketch when the edit moves to another sketch', async () => {
    partDocStoreMock({ content: TWO_SKETCH_DOC })
    renderPart()
    await waitFor(() => expect(screen.getByText("sketch 'Sketch 1'")).toBeInTheDocument())

    editSketch("sketch 'Sketch 1'")
    await waitForEdit('sk1')
    fireEvent.click(screen.getByTitle('Feature mode'))
    expectTab('feature', false)

    editSketch("sketch 'Sketch 2'")
    await waitForEdit('sk2')
    expectTab('sketch', true)
  })

  it('lands on Feature after a sketch on a part with no Convert, despite a manual Sheet', async () => {
    partDocStoreMock({ content: SKETCH_DOC })
    renderPart()
    await waitFor(() => expect(screen.getByText("sketch 'Sketch 1'")).toBeInTheDocument())

    fireEvent.click(screen.getByTitle('Sheet metal mode'))
    expectTab('sheet', false)

    editSketch("sketch 'Sketch 1'")
    await waitForEdit('sk1')
    expectTab('sketch', true)

    await closeEditingRow()
    await waitForEdit(null)
    expectTab('feature', true)
  })

  it('boots a sheet part on Sheet and returns to Sheet after a sketch edit', async () => {
    partDocStoreMock({ content: SHEET_DOC })
    renderPart()
    await waitFor(() => expect(screen.getByText("sketch 'Sketch 1'")).toBeInTheDocument())

    expectTab('sheet', true)
    expect(screen.getByTitle('Convert to sheet metal')).toBeInTheDocument()
    expect(screen.queryByTitle('Add Extrude (E)')).toBeNull()

    fireEvent.click(screen.getByTitle('Feature mode'))
    expectTab('feature', false)
    expect(screen.getByTitle('Add Extrude (E)')).toBeInTheDocument()
    expect(screen.queryByTitle('Convert to sheet metal')).toBeNull()

    editSketch("sketch 'Sketch 1'")
    await waitForEdit('sk1')
    expectTab('sketch', true)

    await closeEditingRow()
    await waitForEdit(null)
    expectTab('sheet', true)
  })

  it('turns the thumb neutral only while a manual tab is peeked at', async () => {
    partDocStoreMock({ content: SKETCH_DOC })
    renderPart()
    await waitFor(() => expect(screen.getByText("sketch 'Sketch 1'")).toBeInTheDocument())

    // At rest the app picks Feature, so the thumb is pink.
    expectTab('feature', true)

    fireEvent.click(screen.getByTitle('Sheet metal mode'))
    expectTab('sheet', false)

    fireEvent.click(screen.getByTitle('Feature mode'))
    expectTab('feature', true)
  })

  it('locks Edge flange and Toggle flat view on a plain part and enables them once a tracked sheet exists', async () => {
    partDocStoreMock({ content: SKETCH_DOC })
    renderPart()
    await waitFor(() => expect(screen.getByText("sketch 'Sketch 1'")).toBeInTheDocument())
    fireEvent.click(screen.getByTitle('Sheet metal mode'))
    expectTab('sheet', false)
    expect(screen.getByTitle('Edge flange')).toBeDisabled()
    expect(screen.getByTitle('Toggle flat view')).toBeDisabled()
    // Convert is the entry point, so it stays available to make this a sheet part.
    expect(screen.getByTitle('Convert to sheet metal')).toBeEnabled()
    cleanup()

    partDocStoreMock({ content: SHEET_DOC })
    renderPart()
    await waitFor(() => expect(screen.getByText("sketch 'Sketch 1'")).toBeInTheDocument())
    expectTab('sheet', true)
    expect(screen.getByTitle('Edge flange')).toBeEnabled()
    expect(screen.getByTitle('Toggle flat view')).toBeDisabled()
    act(() => {
      usePartEditorStore.setState({
        sheets: { body_ex1: { start: 'sm1', status: 'tracked' } as never },
      })
    })
    expect(screen.getByTitle('Toggle flat view')).toBeEnabled()
  })

  it('closes an open sheet tool when the part stops being sheet metal', async () => {
    partDocStoreMock({ content: SHEET_DOC })
    renderPart()
    await waitFor(() => expect(screen.getByText("sketch 'Sketch 1'")).toBeInTheDocument())

    // The sheet part boots on Sheet, so the flange tool is one click away.
    fireEvent.click(screen.getByTitle('Edge flange'))
    await waitFor(() => expect(useEditorState.getState().editingFeatureId).not.toBeNull())
    const flangeId = useEditorState.getState().editingFeatureId
    expect(flangeId).not.toBe('sm1')

    // Suppressing the Convert takes the part's sheet identity away while the
    // flange tool is still open. The tool cannot outlive it.
    await contextMenuOn(featureRow('sheet_metal_start'), 'Suppress')
    await waitFor(() => expect(useEditorState.getState().editingFeatureId).toBeNull())
  })
})
