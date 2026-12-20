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
import { editReferencesFor } from '@/components/editors/editReferences'
import type { PartFeature } from '@/types/cad'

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

function renderStartDot() {
  return render(
    <VertexDot x={0} y={0} px={4} baseColor="#aaaaaa" featureId="sk1" entityId="l1" vertexKey="start" />,
  )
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
    useEditorState.setState({ hoveredConstraintEntityIds: new Set(['l1:start']) })
    const { container } = renderStartDot()
    expect(materialColor(container).equals(markColor(COLOR_CONSTRAINT_HOVER))).toBe(true)
    // A mark, drawn past the output transform: a plain hex would tone-map to
    // another hue and stop matching the tile fill.
    expect(materialColor(container).equals(new THREE.Color(COLOR_CONSTRAINT_HOVER))).toBe(false)
  })

  it('lights the drawn leader when the hover names a hidden coincident partner', () => {
    useEditorState.setState({ hoveredConstraintEntityIds: new Set(['l2:end']) })
    const standIns = new Map([['vertex:sk1:l1:start', ['l2:end']]])
    const { container } = render(
      <VertexDot x={0} y={0} px={4} baseColor="#aaaaaa" featureId="sk1" entityId="l1" vertexKey="start" vertexStandIns={standIns} />,
    )
    expect(materialColor(container).equals(markColor(COLOR_CONSTRAINT_HOVER))).toBe(true)
  })

  it('a line endpoint ignores its bare line id; a sketch point answers to its own id', () => {
    useEditorState.setState({ hoveredConstraintEntityIds: new Set(['l1', 'p1']) })
    const line = renderStartDot()
    // The idle dot passes its base colour through as the plain hex string.
    expect(rawColor(line.container)).toBe('#aaaaaa')
    cleanup()
    const { container } = render(
      <VertexDot x={0} y={0} px={4} baseColor="#aaaaaa" featureId="sk1" entityId="p1" vertexKey="xy" />,
    )
    expect(materialColor(container).equals(markColor(COLOR_CONSTRAINT_HOVER))).toBe(true)
  })

  it('keeps the selection violet when the vertex is selected under a hovered tile', () => {
    useEditorState.setState({
      normalSelection: new Set(['vertex:sk1:l1:start']),
      hoveredConstraintEntityIds: new Set(['l1:start']),
      editingFeatureId: 'sk1',
      activeSketchFeatureId: 'sk1',
    })
    const { container } = renderStartDot()
    expect(materialColor(container).equals(markColor(COLOR_SELECTED_SKETCH))).toBe(true)
    expect(materialColor(container).equals(markColor(COLOR_CONSTRAINT_HOVER))).toBe(false)
  })

  it('paints an open feature\'s stored absolute vertex ref with no chip armed', () => {
    const sk1: PartFeature = { id: 'sk1', kind: 'sketch' }
    const hole: PartFeature = {
      id: 'h1', kind: 'hole',
      hole: { sketch: ['@sk1/l1/start'], diameter: 10, depth_mode: 'blind', depth: 20, direction: 'reverse', style: 'simple' },
    }
    const features = [sk1, hole]
    usePartEditorStore.setState({ features, parts: {} })
    useEditorState.setState({
      normalSelection: new Set(),
      activePickField: null,
      editingFeatureId: 'h1',
      activeSketchFeatureId: null,
    })
    const editReferences = editReferencesFor('h1', features)
    const { container } = render(
      <VertexDot
        x={0} y={0} px={4} baseColor="#aaaaaa"
        featureId="sk1" entityId="l1" vertexKey="start"
        editReferences={editReferences}
      />,
    )
    expect(materialColor(container).equals(markColor(COLOR_SELECTED_EDITING))).toBe(true)
    expect(materialColor(container).equals(markColor(COLOR_CONSTRAINT_HOVER))).toBe(false)
  })
})
