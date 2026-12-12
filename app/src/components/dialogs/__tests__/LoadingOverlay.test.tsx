import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act } from '@testing-library/react'
import LoadingOverlay from '@/components/dialogs/LoadingOverlay'
import { useSolverStore } from '@/stores/solverStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import {
  beginOccLoad,
  reportOccCompiling,
  reportOccDownload,
  resetOccLoadProgress,
} from '@/kernel/occ/loadProgress'
import {
  clearRunningFeature, markRunningFeature, resetSolveProgressForTest, setSolveQueued,
} from '@/kernel/worker/solveProgress'
import { leakedIds } from '@/testing/warningText'

const DELETE_FACE_ID = 'Bm4XmqaEPHSzmTrTvlaLNxXB'

function resetStore() {
  useSolverStore.setState({ isSolving: false, onCancelSolve: null })
  resetOccLoadProgress()
  resetSolveProgressForTest()
  usePartEditorStore.setState({ features: [] })
}

describe('LoadingOverlay', () => {
  beforeEach(resetStore)

  it('is hidden when isSolving is false', () => {
    const { container } = render(<LoadingOverlay />)
    const overlay = container.querySelector('.loading-overlay')
    expect(overlay).toBeTruthy()
    expect(overlay!.classList.contains('visible')).toBe(false)
  })

  it('is visible when isSolving is true', () => {
    useSolverStore.getState().setIsSolving(true)
    const { container } = render(<LoadingOverlay />)
    const overlay = container.querySelector('.loading-overlay')
    expect(overlay!.classList.contains('visible')).toBe(true)
  })

  it('renders an SVG spinner', () => {
    const { container } = render(<LoadingOverlay />)
    const svg = container.querySelector('svg')
    expect(svg).toBeTruthy()
    const circle = svg?.querySelector('circle')
    expect(circle).toBeTruthy()
    expect(circle!.getAttribute('r')).toBe('18')
  })

  it('toggles visibility class when isSolving changes', () => {
    const { container } = render(<LoadingOverlay />)
    const overlay = container.querySelector('.loading-overlay')!
    expect(overlay.classList.contains('visible')).toBe(false)

    act(() => { useSolverStore.getState().setIsSolving(true) })
    expect(overlay.classList.contains('visible')).toBe(true)

    act(() => { useSolverStore.getState().setIsSolving(false) })
    expect(overlay.classList.contains('visible')).toBe(false)
  })

  it('spinner is a child of the overlay container', () => {
    const { container } = render(<LoadingOverlay />)
    const spinner = container.querySelector('.md3-spinner-container')!
    const content = container.querySelector('.loading-overlay-content')!
    expect(spinner.parentElement).toBe(content)
  })

  describe('kernel load progress', () => {
    it('shows a percentage while the wasm downloads', () => {
      useSolverStore.getState().setIsSolving(true)
      beginOccLoad()
      reportOccDownload(30, 120)
      const { container } = render(<LoadingOverlay />)
      expect(container.querySelector('.loading-message')!.textContent)
        .toBe('Loading geometry kernel 25%')
    })

    it('shows an indeterminate message when the server sent no Content-Length', () => {
      useSolverStore.getState().setIsSolving(true)
      beginOccLoad()
      reportOccDownload(1024, 0)
      const { container } = render(<LoadingOverlay />)
      expect(container.querySelector('.loading-message')!.textContent)
        .toBe('Loading geometry kernel')
    })

    it('switches to the compiling message once the bytes are in', () => {
      useSolverStore.getState().setIsSolving(true)
      beginOccLoad()
      reportOccDownload(120, 120)
      reportOccCompiling()
      const { container } = render(<LoadingOverlay />)
      expect(container.querySelector('.loading-message')!.textContent)
        .toBe('Compiling geometry kernel')
    })

    it('follows the store live', () => {
      useSolverStore.getState().setIsSolving(true)
      beginOccLoad()
      reportOccDownload(10, 100)
      const { container } = render(<LoadingOverlay />)
      expect(container.querySelector('.loading-message')!.textContent)
        .toBe('Loading geometry kernel 10%')

      act(() => { reportOccDownload(50, 100) })
      expect(container.querySelector('.loading-message')!.textContent)
        .toBe('Loading geometry kernel 50%')
    })

    it('hides the message while idle and when not visible', () => {
      const idle = render(<LoadingOverlay isDocumentLoading />)
      expect(idle.container.querySelector('.loading-message')).toBeNull()
      idle.unmount()

      // Progress arriving outside a solve must not paint anything.
      useSolverStore.getState().setIsSolving(false)
      beginOccLoad()
      reportOccDownload(1, 2)
      const hidden = render(<LoadingOverlay />)
      expect(hidden.container.querySelector('.loading-message')).toBeNull()
      expect(hidden.container.querySelector('.loading-overlay')!.classList.contains('visible')).toBe(false)
    })
  })

  describe('running feature', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      usePartEditorStore.setState({
        features: [
          { id: 'earlier_delete', kind: 'delete_face', label: '', delete_face: { faces: [] } },
          { id: DELETE_FACE_ID, kind: 'delete_face', label: 'delete_face 2', delete_face: { faces: [] } },
        ],
      })
    })

    afterEach(() => {
      act(() => { clearRunningFeature() })
      vi.useRealTimers()
    })

    it('says nothing during the first second of a feature', () => {
      useSolverStore.getState().setIsSolving(true)
      const { container } = render(<LoadingOverlay />)
      act(() => { markRunningFeature(DELETE_FACE_ID, Date.now()) })
      act(() => { vi.advanceTimersByTime(999) })
      expect(container.querySelector('.loading-message')).toBeNull()
    })

    it('names the feature by display name after a second, never by id', () => {
      useSolverStore.getState().setIsSolving(true)
      const { container } = render(<LoadingOverlay />)
      act(() => { markRunningFeature(DELETE_FACE_ID, Date.now()) })
      act(() => { vi.advanceTimersByTime(1000) })
      const text = container.querySelector('.loading-message')!.textContent ?? ''
      expect(text).toBe('Rebuilding delete face 2…')
      expect(leakedIds(text, ['delete_face 2'])).toEqual([])
    })

    it('adds the queue clause while a newer solve waits behind it', () => {
      useSolverStore.getState().setIsSolving(true)
      const { container } = render(<LoadingOverlay />)
      act(() => { markRunningFeature(DELETE_FACE_ID, Date.now()) })
      act(() => { vi.advanceTimersByTime(1000) })
      act(() => { setSolveQueued(true) })
      expect(container.querySelector('.loading-message')!.textContent)
        .toBe('Rebuilding delete face 2… your edit runs next')
      act(() => { setSolveQueued(false) })
      expect(container.querySelector('.loading-message')!.textContent).toBe('Rebuilding delete face 2…')
    })

    it('clears the name on any reply and restarts the wait on the next mark', () => {
      useSolverStore.getState().setIsSolving(true)
      const { container } = render(<LoadingOverlay />)
      act(() => { markRunningFeature(DELETE_FACE_ID, Date.now()) })
      act(() => { vi.advanceTimersByTime(1000) })
      expect(container.querySelector('.loading-message')).toBeTruthy()

      act(() => { clearRunningFeature() })
      expect(container.querySelector('.loading-message')).toBeNull()

      // A second mark starts its own second: the earlier elapsed time does not
      // carry over into the next feature.
      act(() => { markRunningFeature(DELETE_FACE_ID, Date.now()) })
      act(() => { vi.advanceTimersByTime(999) })
      expect(container.querySelector('.loading-message')).toBeNull()
      act(() => { vi.advanceTimersByTime(1) })
      expect(container.querySelector('.loading-message')).toBeTruthy()
    })

    it('never names a feature while the kernel is still loading', () => {
      useSolverStore.getState().setIsSolving(true)
      beginOccLoad()
      reportOccDownload(30, 120)
      const { container } = render(<LoadingOverlay />)
      act(() => { markRunningFeature(DELETE_FACE_ID, Date.now()) })
      act(() => { vi.advanceTimersByTime(1000) })
      expect(container.querySelector('.loading-message')!.textContent).toBe('Loading geometry kernel 25%')
    })
  })

  describe('cancel button', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('does not show cancel button immediately when solving starts', () => {
      useSolverStore.getState().setIsSolving(true)
      useSolverStore.getState().setOnCancelSolve(() => {})
      const { container } = render(<LoadingOverlay />)
      expect(container.querySelector('.loading-cancel-btn')).toBeNull()
    })

    it('shows cancel button after 5 seconds of solving', () => {
      useSolverStore.getState().setIsSolving(true)
      useSolverStore.getState().setOnCancelSolve(() => {})
      const { container } = render(<LoadingOverlay />)

      act(() => { vi.advanceTimersByTime(5000) })

      const btn = container.querySelector('.loading-cancel-btn')
      expect(btn).toBeTruthy()
      expect(btn!.textContent).toBe('Cancel')
    })

    it('hides cancel button when solving ends', () => {
      useSolverStore.getState().setIsSolving(true)
      useSolverStore.getState().setOnCancelSolve(() => {})
      const { container } = render(<LoadingOverlay />)

      act(() => { vi.advanceTimersByTime(5000) })
      expect(container.querySelector('.loading-cancel-btn')).toBeTruthy()

      act(() => { useSolverStore.getState().setIsSolving(false) })
      expect(container.querySelector('.loading-cancel-btn')).toBeNull()
    })

    it('calls onCancelSolve when cancel button is clicked', () => {
      const cancelFn = vi.fn()
      useSolverStore.getState().setIsSolving(true)
      useSolverStore.getState().setOnCancelSolve(cancelFn)
      const { container } = render(<LoadingOverlay />)

      act(() => { vi.advanceTimersByTime(5000) })

      const btn = container.querySelector('.loading-cancel-btn') as HTMLButtonElement
      expect(btn).toBeTruthy()
      btn.click()

      expect(cancelFn).toHaveBeenCalledOnce()
    })

    it('does not show cancel button when onCancelSolve is null', () => {
      useSolverStore.getState().setIsSolving(true)
      // onCancelSolve remains null
      const { container } = render(<LoadingOverlay />)

      act(() => { vi.advanceTimersByTime(5000) })

      expect(container.querySelector('.loading-cancel-btn')).toBeNull()
    })

    it('does not show cancel button for document loading (only for solving)', () => {
      useSolverStore.getState().setOnCancelSolve(() => {})
      const { container } = render(<LoadingOverlay isDocumentLoading={true} />)

      act(() => { vi.advanceTimersByTime(5000) })

      // isDocumentLoading makes it visible, but cancel only appears for isSolving
      expect(container.querySelector('.loading-cancel-btn')).toBeNull()
    })

    it('resets cancel visibility when solving is toggled off then on again', () => {
      useSolverStore.getState().setIsSolving(true)
      useSolverStore.getState().setOnCancelSolve(() => {})
      const { container } = render(<LoadingOverlay />)

      act(() => { vi.advanceTimersByTime(3000) })
      expect(container.querySelector('.loading-cancel-btn')).toBeNull()

      // Toggle solving off resets the timer
      act(() => { useSolverStore.getState().setIsSolving(false) })
      act(() => { useSolverStore.getState().setIsSolving(true) })

      act(() => { vi.advanceTimersByTime(3000) })
      expect(container.querySelector('.loading-cancel-btn')).toBeNull()

      act(() => { vi.advanceTimersByTime(2000) })
      expect(container.querySelector('.loading-cancel-btn')).toBeTruthy()
    })
  })
})
