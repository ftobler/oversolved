// The Sheet tab's flat view goes through the command registry like every other
// part action. A no-sheet refusal is a command Result, which no button reads on
// its own, so the page surfaces it in the toolbar's error banner: this pins that
// the refusal is visible instead of a click that does nothing.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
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

  it('shows the no-sheet flat-view refusal in the toolbar error banner', async () => {
    renderPart()
    fireEvent.click(screen.getByTitle('Sheet metal mode'))
    fireEvent.click(screen.getByTitle('Toggle flat view'))

    expect(await screen.findByText('Error: no sheet to toggle; convert a body first')).toBeInTheDocument()
  })
})
