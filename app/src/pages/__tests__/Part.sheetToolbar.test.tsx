// The Sheet tab's flat view goes through the command registry like every other
// part action. A refusal is a command Result, which no button reads on its own,
// so the page surfaces it in the self-clearing refusal toast: this pins that
// the several-sheets refusal appears and clears, and that it leaves the general
// error banner alone. The tools that need a sheet-metal body are locked on a
// part that is not sheet metal, so their click never reaches the command.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { type ReactNode } from 'react'
import Part from '@/pages/Part'
import { partDocStoreMock, Wrapper } from '@/__tests__/test-utils'
import { solveViaWorker } from '@/kernel/worker/solverClient'
import { executeCommand } from '@/hooks/commandRegistry'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { SEVERAL_SHEETS_TO_TOGGLE } from '@/utils/sheetView'

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())
vi.mock('../../components/Toolbar/SketchToolbar', () => ({ default: () => null }))
vi.mock('../../components/layout/AppHeader', () => ({
  default: ({ children, rightContent }: { children: ReactNode; rightContent?: ReactNode }) =>
    <div data-testid="header">{children}{rightContent}</div>,
}))
vi.mock('../../components/layout/MeasurementDisplay', () => ({ default: () => null }))
vi.mock('../../components/dialogs/ExportDialog', () => ({ default: () => null }))
vi.mock('../../components/dialogs/LoadingOverlay', () => ({ default: () => null }))
vi.mock('../../components/dialogs/TileMenu', async () =>
  (await import('@/__tests__/test-utils')).tileMenuMockModule())

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn(async () => ({ result: {}, bodies: {}, _build_state: null })),
  cancelSolver: vi.fn(),
}))

const solveMock = vi.mocked(solveViaWorker)

function solveReply(sheets: Record<string, unknown> = {}) {
  return { result: {}, bodies: {}, sheets, _build_state: null } as never
}

// A Convert makes the part sheet metal before any build lands; the solve mock
// decides which tracked sheets the toggle sees.
const SHEET_DOC = `version: 1
kind: part
features:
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
    { wrapper: Wrapper },
  )
}

async function openSheetTab() {
  await act(async () => { fireEvent.click(screen.getByTitle('Sheet metal mode')) })
}

describe('part editor sheet toolbar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    solveMock.mockReset()
    solveMock.mockResolvedValue(solveReply())
    useEditorState.setState({
      activeFeatureId: null,
      editingFeatureId: null,
      normalSelection: new Set(),
      rollbackPosition: null,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('offers End sheet metal and Toggle flat view only once a tracked sheet exists', async () => {
    partDocStoreMock({ content: SHEET_DOC })
    renderPart()
    expect(await screen.findByTitle('End sheet metal')).toBeDisabled()
    expect(screen.getByTitle('Toggle flat view')).toBeDisabled()
  })

  it('locks Edge flange and Toggle flat view on a part that is not sheet metal', async () => {
    partDocStoreMock()
    renderPart()
    await openSheetTab()

    const flange = screen.getByTitle('Edge flange')
    const bend = screen.getByTitle('Bend')
    const flat = screen.getByTitle('Toggle flat view')
    expect(flange).toBeDisabled()
    expect(bend).toBeDisabled()
    expect(flat).toBeDisabled()

    // A click on a disabled button is inert: no tool starts, no toast fires.
    fireEvent.click(flange)
    fireEvent.click(bend)
    fireEvent.click(flat)
    expect(screen.queryByText(/no sheet to toggle/)).toBeNull()
    expect(screen.getByTitle('Convert to sheet metal')).toBeEnabled()
  })

  it('shows the several-sheets refusal as a self-clearing toast, not the top banner', async () => {
    partDocStoreMock({ content: SHEET_DOC })
    solveMock.mockResolvedValue(solveReply({
      body_a: { start: 'sm1', status: 'tracked' },
      body_b: { start: 'sm2', status: 'tracked' },
    }))
    renderPart()
    await openSheetTab()
    const flat = screen.getByTitle('Toggle flat view')
    await waitFor(() => expect(flat).toBeEnabled())
    vi.useFakeTimers()
    await act(async () => { fireEvent.click(flat) })

    expect(screen.getByText(SEVERAL_SHEETS_TO_TOGGLE)).toBeInTheDocument()
    // The page's general error channel (import failures and the like) is not
    // involved in a refused command.
    expect(screen.queryByText(/^Error: /)).toBeNull()

    await act(async () => { await vi.advanceTimersByTimeAsync(7000) })
    expect(screen.queryByText(SEVERAL_SHEETS_TO_TOGGLE)).not.toBeInTheDocument()
  })

  it('toggles the only tracked sheet with an empty selection through the command registry', async () => {
    partDocStoreMock({ content: SHEET_DOC })
    solveMock.mockResolvedValue(solveReply({
      body_ex1: { start: 'sm1', status: 'tracked' },
    }))
    renderPart()
    await openSheetTab()
    await waitFor(() => expect(usePartEditorStore.getState().sheets.body_ex1?.status).toBe('tracked'))
    const flat = screen.getByTitle('Toggle flat view')
    await waitFor(() => expect(flat).toBeEnabled())
    expect(useEditorState.getState().normalSelection.size).toBe(0)
    expect(useEditorState.getState().editingFeatureId).toBeNull()

    let result: ReturnType<typeof executeCommand> | undefined
    await act(async () => { result = executeCommand('toggle_sheet_view') })
    expect(result).toEqual({ ok: true, createdIds: [] })
    await waitFor(() => {
      const start = usePartEditorStore.getState().doc?.features?.find(f => f.id === 'sm1')
      expect(start).toMatchObject({ kind: 'sheet_metal_start', sheet_view: 'flat' })
    })
  })
})
