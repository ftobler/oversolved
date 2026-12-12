import { describe, it, expect, beforeEach } from 'vitest'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { planeAdapter } from '../planeAdapter'
import { useEditorState } from '@/hooks/useEditorState'

beforeEach(() => {
  useEditorState.setState({
    hoveredSelectionId: null,
    normalSelection: new Set(),
    activePickField: null,
    modeStack: [],
  })
})

describe('planeAdapter', () => {
  it('onHover sets hoveredSelectionId', () => {
    planeAdapter.onHover('@builtin_plane_top')
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBe('@builtin_plane_top')
  })

  it('setHover(null, null) clears hoveredSelectionId', () => {
    planeAdapter.onHover('@builtin_plane_front')
    useSketchEditorStore.getState().setHover(null, null)
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()
  })
})
