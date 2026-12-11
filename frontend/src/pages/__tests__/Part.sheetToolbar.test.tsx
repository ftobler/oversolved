// The Sheet tab's flat view goes through the command registry like every other
// part action. A no-sheet refusal is a command Result, which no button reads on
// its own, so the page surfaces it in the self-clearing refusal toast: this pins
// that the refusal appears and clears, and that it leaves the general error
// banner alone. The tools that need a sheet-metal body are locked on a part that
// is not sheet metal, so their click never reaches the command.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { type ReactNode } from 'react'
import Part from '@/pages/Part'
import { NEEDS_SHEET_METAL } from '@/utils/sheetMetalPart'
import { partDocStoreMock, Wrapper } from '@/__tests__/test-utils'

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

// A Convert makes the part sheet metal before any build lands; the solve mock
// reports no tracked sheet, which is the state the toggle refuses in.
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
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('offers End sheet metal only once a tracked sheet exists', async () => {
    partDocStoreMock({ content: SHEET_DOC })
    renderPart()
    expect(await screen.findByTitle('End sheet metal')).toBeDisabled()
  })

  it('locks Edge flange and Toggle flat view on a part that is not sheet metal', async () => {
    partDocStoreMock()
    renderPart()
    await openSheetTab()

    const flange = screen.getByTitle(`Edge flange: ${NEEDS_SHEET_METAL}`)
    const flat = screen.getByTitle(`Toggle flat view: ${NEEDS_SHEET_METAL}`)
    expect(flange).toBeDisabled()
    expect(flat).toBeDisabled()

    // A click on a disabled button is inert: no tool starts, no toast fires.
    fireEvent.click(flange)
    fireEvent.click(flat)
    expect(screen.queryByText(/no sheet to toggle/)).toBeNull()
    expect(screen.getByTitle('Convert to sheet metal')).toBeEnabled()
  })

  it('shows the no-sheet refusal as a self-clearing toast, not the error banner', async () => {
    vi.useFakeTimers()
    partDocStoreMock({ content: SHEET_DOC })
    renderPart()
    await openSheetTab()
    await act(async () => { fireEvent.click(screen.getByTitle('Toggle flat view')) })

    expect(screen.getByText('no sheet to toggle; convert a part first')).toBeInTheDocument()
    // The page's general error channel (import failures and the like) is not
    // involved in a refused command.
    expect(screen.queryByText(/^Error: /)).toBeNull()

    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(screen.queryByText('no sheet to toggle; convert a part first')).not.toBeInTheDocument()
  })
})
