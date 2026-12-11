// A failed autosave is not a rejected action and must not vanish after the
// toast life: it is sticky until dismissed, and it names itself so the user
// knows which write failed. The document stays untouched in memory and the
// next debounce retries.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import Part from '@/pages/Part'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { useAutosaveStore } from '@/recovery/autosave'

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())
vi.mock('../../components/Toolbar/SketchToolbar', () => ({ default: () => null }))
vi.mock('../../components/layout/MeasurementDisplay', () => ({ default: () => null }))
vi.mock('../../components/dialogs/LoadingOverlay', () => ({ default: () => null }))
vi.mock('../../components/layout/PartDocumentPanel', () => ({ PartDocumentPanel: () => null }))

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/documents/doc-1']}>
      <Routes>
        <Route path="/documents/:uuid" element={<Part />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  )
}

describe('a failed autosave', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    partDocStoreMock()
    useAutosaveStore.setState({ status: 'idle', error: null })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('stays in a sticky toast past the toast life until dismissed', async () => {
    vi.useFakeTimers()
    renderPage()

    act(() => {
      useAutosaveStore.setState({ status: 'error', error: 'quota exceeded' })
    })

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Autosave failed: quota exceeded')

    await act(async () => { await vi.advanceTimersByTimeAsync(600_000) })
    expect(screen.getByRole('alert')).toHaveTextContent('Autosave failed: quota exceeded')

    fireEvent.click(within(alert).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
