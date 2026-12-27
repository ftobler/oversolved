// A sketch line whose projection lost its source, through the real Geometry3D
// and the real line painter: red while its sketch is open, and still the hover
// and selection colours when the pointer or a click says so.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import * as THREE from 'three'
import type { PlaneTransform, Sketch, SketchFeature } from '@/types/cad'
import {
  COLOR_ERROR, COLOR_FULLY_CONSTRAINED, COLOR_HOVER, COLOR_INACTIVE, COLOR_SELECTED_SKETCH,
} from '@/utils/core/partColors'
import { markColor } from '@/components/Viewport/markColor'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'

const MockLine = vi.fn((_props: Record<string, unknown>) => null)

vi.mock('@react-three/drei', () => ({
  Html: () => null,
  Line: (props: Record<string, unknown>) => { MockLine(props); return null },
}))
vi.mock('@react-three/fiber', () => ({ useThree: () => ({ camera: {} }), useFrame: () => {} }))
vi.mock('@/components/Geometry3D/VertexDots', () => ({
  VertexDot: () => null, VertexHighlight: () => null, ProjectedOriginPoint: () => null,
}))
vi.mock('@/components/Geometry3D/Surfaces', () => ({ TopologySurfaces: () => null }))
vi.mock('@/components/Geometry3D/Dragging', () => ({ DragPlane: () => null, DragSnapIndicator: () => null }))
vi.mock('@/components/Geometry3D/InferredContactMarkers', () => ({ InferredContactMarkers: () => null }))
vi.mock('@/components/Geometry3D/Drawing', () => ({ DrawPreview: () => null, DrawPlane: () => null }))
vi.mock('@/components/Geometry3D/dimensions/Preview', () => ({ DimensionPreview: () => null }))
vi.mock('@/hooks/useWasmDragSolve', () => ({ useWasmDragSolve: () => ({ sketch: null, engaged: false }) }))
vi.mock('@/kernel/features/sketch', () => ({ resolvedKindsOfSketch: () => ({}), setSketchTopology: () => {} }))
vi.mock('@/picking', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/picking')>()),
  useSketchIdRegistration: () => {},
  useSketchSurfaceIdRegistration: () => {},
  publishProbeSketchPlane: () => {},
}))

import Geometry3D from '@/components/Geometry3D'
import { useEditorState } from '@/hooks/useEditorState'

const solved: Sketch = {
  held: { start: [0, 0], end: [10, 0] } as Sketch[string],
  free: { start: [0, 5], end: [10, 5] } as Sketch[string],
}
const feature = {
  id: 'S1', kind: 'sketch',
  entities: [{ id: 'held', kind: 'line' }, { id: 'free', kind: 'line' }],
  constraints: [{ id: 'p1', kind: 'projection', target: '$held', source: '?gone' }],
} as unknown as SketchFeature
const result = {
  plane_transform: { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [0, 0, 0] } as PlaneTransform,
}

function paint(options: { editing?: boolean; dormant?: string[] }): (y: number) => string {
  MockLine.mockClear()
  render(
    <Geometry3D
      featureId="S1" solved={solved} featureDef={feature}
      activeFeatureId={options.editing === false ? 'other' : 'S1'}
      plane="@builtin_plane_front" visible suppressed={false} solveStatus="fully_constrained"
      entityStatus={{ held: 'fully_constrained', free: 'fully_constrained' }}
      result={{ ...result, projection_dormant: options.dormant ?? ['p1'] }}
    />,
  )
  return y => {
    const call = MockLine.mock.calls.findLast(([props]) => {
      const first = (props.points as ArrayLike<number>[] | undefined)?.[0]
      return first !== undefined && first[1] === y
    })
    expect(call).toBeDefined()
    return new THREE.Color(call![0].color as THREE.ColorRepresentation).getHexString()
  }
}
const hex = (color: string) => new THREE.Color(color).getHexString()

describe('a projection whose source is gone in the viewport', () => {
  beforeEach(() => {
    useEditorState.setState({
      drag: null, normalSelection: new Set(), hoveredSelectionId: null, hoveredVertexId: null,
      editingFeatureId: null, activeSketchFeatureId: null,
    })
  })
  afterEach(cleanup)

  it('is red in its open sketch and leaves the other lines their status colour', () => {
    const color = paint({})
    expect(color(0)).toBe(hex(COLOR_ERROR))
    expect(color(5)).toBe(hex(COLOR_FULLY_CONSTRAINED))
  })

  it('is grey in a closed sketch, and its status colour once the source is back', () => {
    expect(paint({ editing: false })(0)).toBe(hex(COLOR_INACTIVE))
    cleanup()
    expect(paint({ dormant: [] })(0)).toBe(hex(COLOR_FULLY_CONSTRAINED))
  })

  it('still shows hover and selection in their own colours', () => {
    useEditorState.setState({ hoveredSelectionId: 'entity:S1:held' })
    expect(paint({})(0)).toBe(hex(COLOR_HOVER))
    cleanup()
    // An open sketch edit, so the selection is the sketch's violet.
    useEditorState.setState({
      hoveredSelectionId: null, normalSelection: new Set(['entity:S1:held']),
      editingFeatureId: 'S1', activeSketchFeatureId: 'S1',
    })
    const violet = markColor(COLOR_SELECTED_SKETCH, useViewOptionsStore.getState().brightness)
    expect(paint({})(0)).toBe(violet.getHexString())
  })
})
