// The edge flange's start markers: one preview-coloured S per picked edge
// start point, drawn only while that flange's editor is open.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { FlangeStartMarkers } from '@/components/Viewport/FlangeStartMarkers'
import { COLOR_PREVIEW_EDGE } from '@/components/Geometry3D/constants'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'

vi.mock('@/components/Geometry3D/OverlayHtml', () => ({
  OverlayHtml: ({ position, children }: { position: [number, number, number]; children: React.ReactNode }) => (
    <div data-testid="flange-marker" data-position={position.join(',')}>{children}</div>
  ),
}))

const FLANGE = {
  id: 'fl1', kind: 'sheet_edge_flange', label: 'Edge flange',
  sheet_edge_flange: { edges: ['?e1'], length: 10, length_ref: 'outer', angle: 90, direction: 'up' },
}

beforeEach(() => {
  usePartEditorStore.setState({
    features: [FLANGE] as never,
    solveResults: { fl1: { solved: {}, edge_starts: [[1, 2, 3], [4, 5, 6]] } } as never,
  })
  useEditorState.setState({ editingFeatureId: null })
})

describe('FlangeStartMarkers', () => {
  it('draws an S at every picked edge start while the flange editor is open', () => {
    useEditorState.setState({ editingFeatureId: 'fl1' })
    render(<FlangeStartMarkers />)
    const markers = screen.getAllByTestId('flange-marker')
    expect(markers.map(marker => marker.getAttribute('data-position'))).toEqual(['1,2,3', '4,5,6'])
    for (const marker of markers) {
      const label = marker.querySelector('.flange-start-marker')
      expect(label?.textContent).toBe('S')
      expect(label).toHaveStyle({ color: 'rgb(168, 120, 255)' })
    }
    expect(COLOR_PREVIEW_EDGE).toBe('#a878ff')
  })

  it('draws nothing when no editor is open', () => {
    useEditorState.setState({ editingFeatureId: null })
    render(<FlangeStartMarkers />)
    expect(screen.queryByTestId('flange-marker')).toBeNull()
  })

  it('draws nothing for another open feature', () => {
    usePartEditorStore.setState({
      features: [{ id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 } }, FLANGE] as never,
    })
    useEditorState.setState({ editingFeatureId: 'ex1' })
    render(<FlangeStartMarkers />)
    expect(screen.queryByTestId('flange-marker')).toBeNull()
  })

  it('draws nothing when the solve result carries no markers', () => {
    useEditorState.setState({ editingFeatureId: 'fl1' })
    usePartEditorStore.setState({ solveResults: { fl1: { solved: {} } } as never })
    render(<FlangeStartMarkers />)
    expect(screen.queryByTestId('flange-marker')).toBeNull()
  })
})
