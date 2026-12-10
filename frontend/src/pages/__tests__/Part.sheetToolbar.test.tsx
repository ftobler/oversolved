// The Sheet tab's flat view goes through the command registry like every other
// part action. A no-sheet refusal is a command Result, which no button reads on
// its own, so the page surfaces it in the self-clearing refusal toast: this pins
// that the refusal appears and clears, and that it leaves the general error
// banner alone.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { type ReactNode } from 'react'
import Part from '@/pages/Part'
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

describe('part editor sheet toolbar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    partDocStoreMock()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('offers End sheet metal only once a tracked sheet exists', () => {
    renderPart()
    fireEvent.click(screen.getByTitle('Sheet metal mode'))
    expect(screen.getByTitle('End sheet metal')).toBeDisabled()
  })

  it('shows the no-sheet refusal as a self-clearing toast, not the error banner', async () => {
    vi.useFakeTimers()
    renderPart()
    await act(async () => { fireEvent.click(screen.getByTitle('Sheet metal mode')) })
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
