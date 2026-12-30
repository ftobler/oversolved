// A hidden built-in plane that is selected is only drawn temporarily in the
// viewport. The tree row and its eye keep reading hidden, and one press on the
// eye makes the plane stay by writing visible: true.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent } from '@testing-library/react'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { hiddenSelectedBuiltinPlanes } from '@/utils/featureVisibility'
import { makeCallbacks, renderSidebar, resetStores, featureRow } from './sidebarTestHarness'

beforeEach(() => {
  resetStores()
  vi.clearAllMocks()
})

describe('FeatureTree hidden selected plane', () => {
  it('keeps the row and eye reading hidden and offers Show', () => {
    usePartEditorStore.setState({
      features: [
        { id: 'Origin', kind: 'origin' },
        { id: 'Top', kind: 'plane' },
        { id: 'Front', kind: 'plane', visible: false },
        { id: 'Right', kind: 'plane' },
      ],
      visibleFeatures: new Set(['Origin', 'Top', 'Right']),
    })
    useEditorState.setState({ normalSelection: new Set(['@builtin_plane_front']) })
    renderSidebar()

    const row = featureRow('Front')
    expect(row.classList.contains('invisible')).toBe(true)
    expect(row.classList.contains('selected')).toBe(true)
    const eye = row.querySelector('.feature-visibility-btn')
    expect(eye?.getAttribute('aria-label')).toBe('Show')
    expect(eye?.getAttribute('data-tip')).toBe('Show')
  })

  it('pressing the eye dispatches the visibility toggle for the plane', () => {
    usePartEditorStore.setState({
      features: [{ id: 'Front', kind: 'plane', visible: false }],
      visibleFeatures: new Set(),
    })
    useEditorState.setState({ normalSelection: new Set(['@builtin_plane_front']) })
    const callbacks = makeCallbacks()
    renderSidebar(callbacks)

    fireEvent.click(featureRow('Front').querySelector('.feature-visibility-btn')!)
    expect(callbacks.onToggleVisibility).toHaveBeenCalledWith('Front')
  })

  it('hovering a hidden plane row does not select or show it', () => {
    usePartEditorStore.setState({
      features: [
        { id: 'Origin', kind: 'origin' },
        { id: 'Top', kind: 'plane' },
        { id: 'Front', kind: 'plane', visible: false },
        { id: 'Right', kind: 'plane' },
      ],
      visibleFeatures: new Set(['Origin', 'Top', 'Right']),
    })
    renderSidebar()

    const row = featureRow('Front')
    fireEvent.pointerEnter(row, { pointerType: 'mouse' })
    fireEvent.mouseEnter(row)

    expect(row.classList.contains('invisible')).toBe(true)
    expect(row.classList.contains('selected')).toBe(false)
    const { features, visibleFeatures } = usePartEditorStore.getState()
    const { normalSelection, hoveredSelectionId } = useEditorState.getState()
    expect(normalSelection.size).toBe(0)
    expect(hoveredSelectionId).toBeNull()
    expect(visibleFeatures.has('Front')).toBe(false)
    expect(hiddenSelectedBuiltinPlanes(features ?? [], normalSelection).size).toBe(0)
  })
})
