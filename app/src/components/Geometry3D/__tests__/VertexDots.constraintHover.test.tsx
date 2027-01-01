// A vertex dot targeted by a hovered constraint paints the mutation pink, at
// the same resolved colour as the tile fill; the selection violet still wins.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import * as THREE from 'three'
import {
  COLOR_CONSTRAINT_HOVER, COLOR_SELECTED_EDITING, COLOR_SELECTED_SKETCH,
} from '@/components/Geometry3D/constants'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { markColor } from '@/components/Viewport/markColor'

vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: {} }),
  useFrame: vi.fn(),
}))

import { VertexDot } from '@/components/Geometry3D/VertexDots'

// jsdom stringifies an unknown element's props; React's own props object is
// what R3F would apply in the real scene.
function rawColor(container: HTMLElement): unknown {
  const element = container.querySelector('meshbasicmaterial')
  if (!element) throw new Error('no material rendered')
  const key = Object.getOwnPropertyNames(element).find(name => name.startsWith('__reactProps'))
  if (!key) throw new Error('material carries no React props')
  return (element as unknown as Record<string, Record<string, unknown>>)[key].color
}

function materialColor(container: HTMLElement): THREE.Color {
  const color = rawColor(container)
  expect(color).toBeInstanceOf(THREE.Color)
  return color as THREE.Color
}

beforeEach(() => {
  useViewOptionsStore.setState({ brightness: 1 })
  usePartEditorStore.setState({ features: [], parts: {} })
  useEditorState.setState({
    normalSelection: new Set(),
    hoveredSelectionId: null,
    hoveredVertexId: null,
    hoveredConstraintEntityIds: new Set(),
    editingFeatureId: null,
    activeSketchFeatureId: null,
  })
})

afterEach(() => {
  cleanup()
})

describe('VertexDot constraint hover', () => {
  it('paints the mutation pink when a hovered constraint targets the vertex', () => {
    const { container } = render(
      <VertexDot x={0} y={0} px={4} baseColor="#aaaaaa" constraintHovered />,
    )
    expect(materialColor(container).equals(markColor(COLOR_CONSTRAINT_HOVER))).toBe(true)
    // A mark, drawn past the output transform: a plain hex would tone-map to
    // another hue and stop matching the tile fill.
    expect(materialColor(container).equals(new THREE.Color(COLOR_CONSTRAINT_HOVER))).toBe(false)
  })

  it('keeps the selection violet when the vertex is selected under a hovered tile', () => {
    useEditorState.setState({
      editingFeatureId: 'sk1',
      activeSketchFeatureId: 'sk1',
    })
    const { container } = render(
      <VertexDot x={0} y={0} px={4} baseColor="#aaaaaa" selected constraintHovered />,
    )
    expect(materialColor(container).equals(markColor(COLOR_SELECTED_SKETCH))).toBe(true)
    expect(materialColor(container).equals(markColor(COLOR_CONSTRAINT_HOVER))).toBe(false)
  })

  it('paints a feature-edit selection with the editing hue when resolved selected', () => {
    useEditorState.setState({
      editingFeatureId: 'h1',
      activeSketchFeatureId: null,
    })
    const { container } = render(
      <VertexDot x={0} y={0} px={4} baseColor="#aaaaaa" selected constraintHovered />,
    )
    expect(materialColor(container).equals(markColor(COLOR_SELECTED_EDITING))).toBe(true)
    expect(materialColor(container).equals(markColor(COLOR_CONSTRAINT_HOVER))).toBe(false)
  })
})
