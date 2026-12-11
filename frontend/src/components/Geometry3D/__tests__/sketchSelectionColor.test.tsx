// A selected sketch line is a mark, so inside an open sketch it must show the
// preview outline's violet on screen, at the very same exposure. The painter
// asks `usePartSelectionColor` and resolves it through `useMarkColor`; this
// file mounts the real painter, so an alias in the colour table alone cannot
// pass it. Mirrors `ScreenArrow.markColor.test.tsx` for the preview side.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import * as THREE from 'three'
import type { Sketch } from '@/types/cad'
import {
  COLOR_HOVER, COLOR_PREVIEW_EDGE, COLOR_SELECTED, COLOR_SELECTED_EDITING,
} from '@/components/Geometry3D/constants'
import { useEditorState } from '@/hooks/useEditorState'
import { markColor } from '@/components/Viewport/markColor'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import PreviewEdgeOverlay from '@/components/Geometry3D/PreviewEdgeOverlay'
import type { PartRenderItem } from '@/components/Viewport/partUtils'

const MockLine = vi.fn((_props: Record<string, unknown>) => null)

vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => { MockLine(props); return null },
}))

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

vi.mock('@/components/Geometry3D/VertexDots', () => ({
  VertexDot: () => null,
  ProjectedOriginPoint: () => null,
}))

const sketch: Sketch = { l1: { start: [0, 0], end: [1, 0] } }
const selection = 'entity:sk1:l1'

const previewItem: PartRenderItem = {
  key: 'b1',
  featureId: 'feat1',
  partId: 'b1',
  mesh: {} as PartRenderItem['mesh'],
  edges: [{ kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }],
  visible: true,
}

function lineProps(): Record<string, unknown> {
  return MockLine.mock.calls[MockLine.mock.calls.length - 1]?.[0] as Record<string, unknown>
}

function lineColor(): THREE.Color {
  const color = lineProps().color
  expect(color).toBeInstanceOf(THREE.Color)
  return color as THREE.Color
}

// An unknown element in jsdom only carries the stringified attribute, so a three
// `Color` reads back as "[object Object]". React keeps the props it handed the
// element, which are exactly what R3F would apply in a real scene.
function materialColor(element: Element | null): THREE.Color {
  if (!element) throw new Error('no material rendered')
  const key = Object.getOwnPropertyNames(element).find(k => k.startsWith('__reactProps'))
  if (!key) throw new Error('material carries no React props')
  const color = (element as unknown as Record<string, Record<string, unknown>>)[key].color
  expect(color).toBeInstanceOf(THREE.Color)
  return color as THREE.Color
}

function previewOutlineColor(): THREE.Color {
  const { container } = render(<PreviewEdgeOverlay items={[previewItem]} />)
  return materialColor(container.querySelector('linebasicmaterial'))
}

async function renderSelectedLine(isEditing = true): Promise<void> {
  const { EntityLines } = await import('@/components/Geometry3D/EntityLines')
  render(<EntityLines sketch={sketch} featureId="sk1" color="#aaaaaa" isEditing={isEditing} />)
}

beforeEach(() => {
  MockLine.mockClear()
  useViewOptionsStore.setState({ brightness: 1 })
  useEditorState.setState({
    normalSelection: new Set([selection]),
    hoveredSelectionId: null,
    editingFeatureId: null,
    activeSketchFeatureId: null,
  })
})

afterEach(() => {
  cleanup()
  useViewOptionsStore.setState({ brightness: 1 })
})

describe('a selected sketch line', () => {
  it('is drawn in the preview violet while a sketch is the open edit', async () => {
    useEditorState.setState({ editingFeatureId: 'sk1', activeSketchFeatureId: 'sk1' })
    await renderSelectedLine()

    expect(lineColor().equals(markColor(COLOR_PREVIEW_EDGE))).toBe(true)
    // The regression this pins: a plain hex would be tone mapped to another
    // hue, so the line would not match the preview outline it now shares a tone
    // with. It is a mark, drawn past the output transform.
    expect(lineColor().equals(new THREE.Color(COLOR_PREVIEW_EDGE))).toBe(false)
  })

  it('matches the preview outline at the same exposure', async () => {
    useEditorState.setState({ editingFeatureId: 'sk1', activeSketchFeatureId: 'sk1' })
    await renderSelectedLine()
    expect(lineColor().equals(previewOutlineColor())).toBe(true)

    act(() => { useViewOptionsStore.setState({ brightness: 1.6 }) })
    cleanup()
    MockLine.mockClear()
    await renderSelectedLine()

    expect(lineColor().equals(markColor(COLOR_PREVIEW_EDGE, 1.6))).toBe(true)
    expect(lineColor().equals(previewOutlineColor())).toBe(true)
  })

  it('is the pick pink in a feature edit, where the pick becomes a chip', async () => {
    useEditorState.setState({ editingFeatureId: 'ex1' })
    await renderSelectedLine(false)
    expect(lineColor().equals(markColor(COLOR_SELECTED_EDITING))).toBe(true)
  })

  it('is the orange pick with no edit open', async () => {
    await renderSelectedLine(false)
    expect(lineColor().equals(markColor(COLOR_SELECTED))).toBe(true)
  })

  it('is violet, not hover white, while it is also hovered', async () => {
    // Selection outranks hover (`highlightState`), so hovering a selected line
    // must not steal the violet; hover white stays the unselected tier.
    useEditorState.setState({
      editingFeatureId: 'sk1', activeSketchFeatureId: 'sk1', hoveredSelectionId: selection,
    })
    await renderSelectedLine()
    expect(lineColor().equals(markColor(COLOR_PREVIEW_EDGE))).toBe(true)
  })

  it('leaves an unselected hovered line on the hover white', async () => {
    useEditorState.setState({
      normalSelection: new Set(), hoveredSelectionId: selection,
      editingFeatureId: 'sk1', activeSketchFeatureId: 'sk1',
    })
    await renderSelectedLine()
    expect(lineProps().color).toBe(COLOR_HOVER)
  })
})
