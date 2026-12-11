// A viewport crash is not a fatal editor: the 3D subtree comes down alone. The
// strip replaces the canvas, the tree, save and the document state stay live,
// and the strip's reload remounts that subtree without touching the page.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { stringify as stringifyYaml } from 'yaml'
import Part from '@/pages/Part'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { editorState } from '@/stores/editorState'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'

const viewport = vi.hoisted(() => ({ throws: true }))

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn().mockResolvedValue({ result: {}, bodies: {}, pick_bodies: {}, _build_state: null }),
}))

// The real viewport needs WebGL. The mock throws while the flag says so, then
// mounts the small surface the page drives, so the local reload is observable.
vi.mock('@/components/Viewport', async () => {
  const React = await import('react')
  return {
    default: React.forwardRef(function MockViewport(_props: Record<string, unknown>, ref: React.Ref<unknown>) {
      React.useImperativeHandle(ref, () => ({
        autoZoomToFit: (_force?: boolean, onSettled?: () => void) => { onSettled?.() },
        captureScreenshotForSaving: vi.fn(),
        alignCameraToFrame: vi.fn(),
        alignCameraToFace: vi.fn(),
      }))
      if (viewport.throws) throw new Error('useMarkColor is not defined')
      return <div data-testid="viewport-alive" />
    }),
  }
})

beforeEach(() => {
  viewport.throws = true
  editorState.getState().clearNormalSelection()
})

describe('Part viewport crash', () => {
  it('keeps the tree, save and selection live and reloads only the viewport', async () => {
    const content = stringifyYaml(makeDoc(makeSketch('sk1')))
    partDocStoreMock({ content, name: 'Bracket' })
    render(
      <MemoryRouter initialEntries={['/workspaces/ws/entries/doc-1']}>
        <Routes>
          <Route path="/workspaces/:workspaceId/entries/:entryId" element={<Part />} />
        </Routes>
      </MemoryRouter>,
      { wrapper: Wrapper },
    )

    expect(await screen.findByText('The viewport hit an error')).toBeInTheDocument()
    expect(screen.getByText('useMarkColor is not defined')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload viewport' })).toBeInTheDocument()

    // The rest of the editor did not go down with the renderer.
    const row = await screen.findByRole('option', { name: /sketch/i })
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    fireEvent.click(row)
    expect(editorState.getState().normalSelection.size).toBeGreaterThan(0)

    // The repaired subtree is what the local reload mounts; the page, the
    // document and the selection never left.
    viewport.throws = false
    fireEvent.click(screen.getByRole('button', { name: 'Reload viewport' }))
    expect(await screen.findByTestId('viewport-alive')).toBeInTheDocument()
    expect(screen.queryByText('The viewport hit an error')).toBeNull()
    expect(screen.getByRole('option', { name: /sketch/i })).toBeInTheDocument()
    expect(editorState.getState().normalSelection.size).toBeGreaterThan(0)
  })
})
