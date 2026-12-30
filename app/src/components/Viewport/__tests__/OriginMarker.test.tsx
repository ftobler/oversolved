import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act } from '@testing-library/react'

import {
  COLOR_HOVER, COLOR_INACTIVE, COLOR_SELECTED, COLOR_SELECTED_EDITING,
} from '@/components/Geometry3D/constants'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { markColor } from '@/components/Viewport/markColor'

const MockDot = vi.fn((_props: Record<string, unknown>) => null)

vi.mock('@/components/Geometry3D/VertexDots', () => ({
  Dot: (props: Record<string, unknown>) => { MockDot(props); return null },
  VertexHighlight: () => null,
}))

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

vi.mock('@/utils/geometry/sketchHelpers', () => ({
  p2w: () => 1,
}))

const registerOrigin = vi.hoisted(() => vi.fn())
vi.mock('@/picking', () => ({
  useOriginMarkerIdRegistration: (args: unknown) => registerOrigin(args),
}))

beforeEach(() => {
  MockDot.mockClear()
  registerOrigin.mockClear()
  usePartEditorStore.setState({ features: [], parts: {} })
  useEditorState.setState({
    normalSelection: new Set(),
    hoveredSelectionId: null,
    activeFeatureId: null,
    editingFeatureId: null,
    activeTool: null,
    isRotating: false,
    setHover: vi.fn(),
    setHoveredVertex: vi.fn(),
  })
})

describe('OriginMarker render order', () => {
  it('Dot receives renderOrder > 100', async () => {
    const { default: OriginMarker } = await import('@/components/Viewport/OriginMarker')
    render(<OriginMarker />)
    expect(MockDot).toHaveBeenCalled()
    const props = MockDot.mock.calls[0]?.[0] as Record<string, unknown>
    expect(typeof props.renderOrder).toBe('number')
    expect((props.renderOrder as number) > 100).toBe(true)
  })

  it('Dot receives depthTest={false}', async () => {
    const { default: OriginMarker } = await import('@/components/Viewport/OriginMarker')
    render(<OriginMarker />)
    const props = MockDot.mock.calls[0]?.[0] as Record<string, unknown>
    expect(props.depthTest).toBe(false)
  })

  it('uses the hover colour at the resting size while hovered', async () => {
    useEditorState.setState({
    hoveredSelectionId: '@builtin_origin',
  })
    const { default: OriginMarker } = await import('@/components/Viewport/OriginMarker')
    render(<OriginMarker />)
    const props = MockDot.mock.calls[0]?.[0] as Record<string, unknown>
    expect(props.color).toBe(COLOR_HOVER)
    expect(props.px).toBe(4)
  })

  it('uses the selected colour at the resting size when selected and hovered', async () => {
    useEditorState.setState({
    normalSelection: new Set(['@builtin_origin']),
    hoveredSelectionId: '@builtin_origin',
  })
    const { default: OriginMarker } = await import('@/components/Viewport/OriginMarker')
    render(<OriginMarker />)
    const props = MockDot.mock.calls[0]?.[0] as Record<string, unknown>
    expect(props.color).toEqual(markColor(COLOR_SELECTED))
    expect(props.px).toBe(4)
  })

  it('uses the selected colour at the resting size when only selected', async () => {
    useEditorState.setState({
    normalSelection: new Set(['@builtin_origin']),
  })
    const { default: OriginMarker } = await import('@/components/Viewport/OriginMarker')
    render(<OriginMarker />)
    const props = MockDot.mock.calls[0]?.[0] as Record<string, unknown>
    expect(props.color).toEqual(markColor(COLOR_SELECTED))
    expect(props.px).toBe(4)
  })

  it('uses the inactive colour when neither hovered nor selected', async () => {
    const { default: OriginMarker } = await import('@/components/Viewport/OriginMarker')
    render(<OriginMarker />)
    const props = MockDot.mock.calls[0]?.[0] as Record<string, unknown>
    expect(props.color).toBe(COLOR_INACTIVE)
  })

  it('uses the pick colour when an open plane editor holds the origin with no chip armed', async () => {
    usePartEditorStore.setState({
      features: [{
        id: 'pl1', kind: 'plane',
        definition: { mode: 'origin_rotation', origin: '@builtin_origin' },
      } as never],
      parts: {},
    })
    useEditorState.setState({ editingFeatureId: 'pl1', activePickField: null })
    const { default: OriginMarker } = await import('@/components/Viewport/OriginMarker')
    render(<OriginMarker />)
    const props = MockDot.mock.calls[0]?.[0] as Record<string, unknown>
    expect(props.color).toEqual(markColor(COLOR_SELECTED_EDITING))
    expect(props.px).toBe(4)
  })
})

describe('OriginMarker origin pick registration', () => {
  it('enables the id with no tool and under a drawing tool', async () => {
    const { default: OriginMarker } = await import('@/components/Viewport/OriginMarker')
    const { unmount } = render(<OriginMarker />)
    expect(registerOrigin).toHaveBeenLastCalledWith({ selectionId: '@builtin_origin', enabled: true })

    unmount()
    useEditorState.setState({ activeTool: 'line' })
    render(<OriginMarker />)
    expect(registerOrigin).toHaveBeenLastCalledWith({ selectionId: '@builtin_origin', enabled: true })
  })

  it('withholds the id under the project tool', async () => {
    useEditorState.setState({ activeTool: 'project' })
    const { default: OriginMarker } = await import('@/components/Viewport/OriginMarker')
    render(<OriginMarker />)
    expect(registerOrigin).toHaveBeenLastCalledWith({ selectionId: '@builtin_origin', enabled: false })
  })

  it('follows a live tool switch', async () => {
    const { default: OriginMarker } = await import('@/components/Viewport/OriginMarker')
    render(<OriginMarker />)
    expect(registerOrigin).toHaveBeenLastCalledWith({ selectionId: '@builtin_origin', enabled: true })

    act(() => { useEditorState.setState({ activeTool: 'project' }) })
    expect(registerOrigin).toHaveBeenLastCalledWith({ selectionId: '@builtin_origin', enabled: false })

    act(() => { useEditorState.setState({ activeTool: null }) })
    expect(registerOrigin).toHaveBeenLastCalledWith({ selectionId: '@builtin_origin', enabled: true })
  })
})
