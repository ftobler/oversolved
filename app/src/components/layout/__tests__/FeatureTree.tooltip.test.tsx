// The feature tree's row actions used to fall back to the browser's native
// title box (the reported screenshot: "Edit extrude" in the white system tip).
// Every titled element is the styled layer's now, and the eye's live word rides
// on data-tip so a toggle under the pointer never re-opens the native tip.
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { render, fireEvent, act, screen } from '@testing-library/react'
import { TooltipLayer } from '@/components/shared/TooltipLayer'
import { PartDocumentPanel } from '@/components/layout/PartDocumentPanel'
import { PartEditorProvider } from '@/contexts/PartEditorContext'
import { usePartEditorStore } from '@/stores/partEditorStore'
import {
  builtInFeatures, extrudeFeature, featureRow, makeCallbacks, resetStores, setupEditingStore, sketchFeature,
} from './sidebarTestHarness'

beforeEach(() => {
  resetStores()
})

afterEach(() => {
  vi.useRealTimers()
})

function renderWithLayer(callbacks = makeCallbacks()) {
  return render(
    <PartEditorProvider value={callbacks}>
      <TooltipLayer />
      <PartDocumentPanel />
    </PartEditorProvider>,
  )
}

describe('FeatureTree row action hints', () => {
  it('draws the row edit button in the styled tip, not the native one', () => {
    vi.useFakeTimers()
    setupEditingStore([...builtInFeatures, extrudeFeature])
    renderWithLayer()

    const edit = featureRow('ex1').querySelector('.feature-edit-btn') as HTMLButtonElement
    expect(edit).not.toBeNull()
    expect(edit.getAttribute('title')).toBe('Edit extrude')

    fireEvent.pointerOver(edit)
    // The layer owns the label while it is shown, so the native tip cannot draw.
    expect(edit.hasAttribute('title')).toBe(false)
    act(() => { vi.advanceTimersByTime(300) })

    expect(screen.getByRole('tooltip').textContent).toBe('Edit extrude')
    fireEvent.pointerOut(edit)
    expect(edit.getAttribute('title')).toBe('Edit extrude')
  })

  it('switches the eye hint from Hide to Show while the pointer rests on it', async () => {
    vi.useFakeTimers()
    setupEditingStore([...builtInFeatures, sketchFeature])
    // The page's toggle hides the sketch in the store; the harness callback does
    // the same so the row re-renders under the pointer, as it does in the app.
    const callbacks = makeCallbacks({
      onToggleVisibility: (id: string) => {
        usePartEditorStore.setState(state => ({
          visibleFeatures: new Set([...state.visibleFeatures].filter(feature => feature !== id)),
        }))
      },
    })
    renderWithLayer(callbacks)

    const eye = featureRow('sk1').querySelector('.feature-visibility-btn') as HTMLButtonElement
    expect(eye).not.toBeNull()
    expect(eye.getAttribute('data-tip')).toBe('Hide')
    expect(eye.hasAttribute('title')).toBe(false)

    fireEvent.pointerOver(eye)
    act(() => { vi.advanceTimersByTime(300) })
    expect(screen.getByRole('tooltip').textContent).toBe('Hide')

    // A real click presses first, then fires: the press must not drop the tip
    // before the new word lands.
    await act(async () => {
      fireEvent.pointerDown(eye)
      fireEvent.click(eye)
    })

    expect(eye.getAttribute('data-tip')).toBe('Show')
    expect(screen.getByRole('tooltip').textContent).toBe('Show')
    expect(eye.hasAttribute('title')).toBe(false)
  })
})
