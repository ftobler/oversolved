// The viewport revolve axis guide: held from the open editor's solve result,
// hover-previewed while the Axis field is armed, always non-pickable and never
// drawn without one of those two conditions.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import type { PartFeature, PartResult, SketchData } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useSectionStore } from '@/stores/sectionStore'
import {
  COLOR_HOVER, COLOR_SELECTED_EDITING, RENDER_ORDER_EDITING, RENDER_ORDER_HIGHLIGHT,
} from '@/components/Geometry3D/constants'
import { markColor } from '@/components/Viewport/markColor'
import { REVOLVE_AXIS_GUIDE_MARGIN_PX } from '@/components/Viewport/revolveAxisGuide'

const h = vi.hoisted(() => ({
  lines: [] as Array<Record<string, unknown>>,
  registrations: [] as string[],
}))

vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: { isOrthographicCamera: true, zoom: 80 } }),
  useFrame: () => {},
}))

vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => {
    h.lines.push(props)
    return <div data-testid="revolve-axis-line" />
  },
}))

vi.mock('@/picking', () => {
  const register = (name: string) => (params: Record<string, unknown>) => {
    h.registrations.push(name)
    void params
  }
  return {
    useFaceIdRegistration: register('face'),
    useEdgeIdRegistration: register('edge'),
    useVertexIdRegistration: register('vertex'),
    usePlaneIdRegistration: register('plane'),
    useOriginMarkerIdRegistration: register('origin'),
    useSketchIdRegistration: register('sketch'),
  }
})

const REVOLVE = {
  id: 'rev1', kind: 'revolve', revolve: { sketch: ['$sk'], angle: 360, axis: '@builtin_plane_top' },
} as unknown as PartFeature
const OTHER_REVOLVE = {
  id: 'rev2', kind: 'revolve', revolve: { sketch: ['$sk2'], angle: 360, axis: '@builtin_plane_right' },
} as unknown as PartFeature
const EXTRUDE = {
  id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk', distance: 10 },
} as unknown as PartFeature

const BOX = {
  id: 'body_ex1',
  created_by: 'ex1',
  modified_by: [],
  mesh: {
    vertices: [
      [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
      [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
    ],
    faces: [],
    face_data: [],
    face_queries: [],
  },
} as unknown as PartResult

function resetStores() {
  usePartEditorStore.setState({
    features: [],
    doc: null,
    solveResults: {},
    sketchFrames: {},
    parts: {},
    pickParts: {},
  })
  useEditorState.setState({
    editingFeatureId: null,
    activePickField: null,
    hoveredSelectionId: null,
    normalSelection: new Set(),
  })
  useSectionStore.setState({ capturing: false })
}

function heldResult(origin: number[], direction: number[]): SketchData {
  return {
    solved: {},
    status: 'ok',
    resolved_axis_origin: origin,
    resolved_axis_direction: direction,
  }
}

function lastLine(): Record<string, unknown> {
  return h.lines[h.lines.length - 1]
}

beforeEach(() => {
  h.lines.length = 0
  h.registrations.length = 0
  resetStores()
})

describe('RevolveAxisGuide held pick', () => {
  it('draws a dash-dot line through the resolved axis while its revolve editor is open', async () => {
    usePartEditorStore.setState({
      features: [EXTRUDE, REVOLVE],
      parts: { body_ex1: BOX },
      solveResults: { rev1: heldResult([0, 0, 0], [0, 2, 0]) },
    })
    useEditorState.setState({ editingFeatureId: 'rev1' })
    const { default: RevolveAxisGuide } = await import('@/components/Viewport/RevolveAxisGuide')
    render(<RevolveAxisGuide />)

    expect(screen.getByTestId('revolve-axis-line')).toBeTruthy()
    const props = lastLine()
    expect(props.segments).toBe(true)
    expect(props.lineWidth).toBe(1)
    expect(props.depthTest).toBe(false)
    expect(props.transparent).toBe(true)
    expect(props.renderOrder).toBe(RENDER_ORDER_EDITING)
    expect(props.color).toEqual(markColor(COLOR_SELECTED_EDITING))

    const points = props.points as [number, number, number][]
    expect(points.length).toBeGreaterThan(0)
    expect(points.length % 2).toBe(0)
    let minY = Infinity
    let maxY = -Infinity
    for (const point of points) {
      expect(point[0]).toBeCloseTo(0, 9)
      expect(point[2]).toBeCloseTo(0, 9)
      minY = Math.min(minY, point[1])
      maxY = Math.max(maxY, point[1])
    }
    // The box spans y in [-1, 1]; the guide extends past it by the margin at zoom 80.
    const margin = REVOLVE_AXIS_GUIDE_MARGIN_PX / 80
    expect(minY).toBeCloseTo(-1 - margin, 6)
    expect(maxY).toBeCloseTo(1 + margin, 6)
  })

  it('is hidden without an open revolve editor, without its result fields, or for another kind', async () => {
    const { default: RevolveAxisGuide } = await import('@/components/Viewport/RevolveAxisGuide')
    usePartEditorStore.setState({
      features: [EXTRUDE, REVOLVE],
      solveResults: { rev1: heldResult([0, 0, 0], [0, 1, 0]) },
    })
    const view = render(<RevolveAxisGuide />)
    expect(screen.queryByTestId('revolve-axis-line')).toBeNull()

    act(() => { useEditorState.setState({ editingFeatureId: 'ex1' }) })
    expect(screen.queryByTestId('revolve-axis-line')).toBeNull()

    act(() => { useEditorState.setState({ editingFeatureId: 'rev1' }) })
    expect(screen.getByTestId('revolve-axis-line')).toBeTruthy()

    act(() => {
      usePartEditorStore.setState({ solveResults: { rev1: { solved: {}, status: 'ok' } as SketchData } })
    })
    expect(screen.queryByTestId('revolve-axis-line')).toBeNull()
    view.unmount()
  })

  it('stays keyed on the editing feature and clears when the editor closes (OK/Cancel)', async () => {
    usePartEditorStore.setState({
      features: [REVOLVE, OTHER_REVOLVE],
      solveResults: {
        rev1: heldResult([0, 0, 0], [0, 1, 0]),
        rev2: heldResult([0, 0, 0], [1, 0, 0]),
      },
    })
    useEditorState.setState({ editingFeatureId: 'rev1' })
    const { default: RevolveAxisGuide } = await import('@/components/Viewport/RevolveAxisGuide')
    render(<RevolveAxisGuide />)
    expect((lastLine().points as [number, number, number][])[0][0]).toBeCloseTo(0, 9)

    act(() => { useEditorState.setState({ editingFeatureId: 'rev2' }) })
    expect((lastLine().points as [number, number, number][])[0][1]).toBeCloseTo(0, 9)

    act(() => { useEditorState.setState({ editingFeatureId: null }) })
    expect(screen.queryByTestId('revolve-axis-line')).toBeNull()
  })

  it('never draws into a thumbnail capture', async () => {
    usePartEditorStore.setState({
      features: [REVOLVE],
      solveResults: { rev1: heldResult([0, 0, 0], [0, 1, 0]) },
    })
    useEditorState.setState({ editingFeatureId: 'rev1' })
    const { default: RevolveAxisGuide } = await import('@/components/Viewport/RevolveAxisGuide')
    render(<RevolveAxisGuide />)
    expect(screen.getByTestId('revolve-axis-line')).toBeTruthy()
    act(() => { useSectionStore.setState({ capturing: true }) })
    expect(screen.queryByTestId('revolve-axis-line')).toBeNull()
  })
})

describe('RevolveAxisGuide hover preview', () => {
  const CYLINDER_PART = {
    id: 'body_ex1',
    created_by: 'ex1',
    modified_by: [],
    mesh: {
      vertices: [[-1, -1, -1], [1, 1, 1]],
      faces: [],
      face_data: [{
        centroid: [9, 9, 0],
        normal: [1, 0, 0],
        surface_type: 'cylinderface',
        surface_frame: { origin: [1, 2, 3], axis: [0, 0, 2], radius: 4 },
      }],
      face_queries: ['?1;@ex1:cylinderface'],
    },
  } as unknown as PartResult

  it('shows the hovered candidate in the hover colour and clears on leave', async () => {
    usePartEditorStore.setState({
      features: [EXTRUDE, REVOLVE],
      parts: { body_ex1: CYLINDER_PART },
      solveResults: {},
    })
    useEditorState.setState({
      editingFeatureId: 'rev1',
      activePickField: { featureId: 'rev1', field: 'axis' },
      hoveredSelectionId: '?1;@ex1:cylinderface',
    })
    const { default: RevolveAxisGuide } = await import('@/components/Viewport/RevolveAxisGuide')
    render(<RevolveAxisGuide />)

    expect(screen.getByTestId('revolve-axis-line')).toBeTruthy()
    const props = lastLine()
    expect(props.color).toBe(COLOR_HOVER)
    expect(props.renderOrder).toBe(RENDER_ORDER_HIGHLIGHT)
    const points = props.points as [number, number, number][]
    for (const point of points) {
      expect(point[0]).toBeCloseTo(1, 6)
      expect(point[1]).toBeCloseTo(2, 6)
    }
    const minZ = Math.min(...points.map(point => point[2]))
    const maxZ = Math.max(...points.map(point => point[2]))
    expect(minZ).toBeLessThan(-1)
    expect(maxZ).toBeGreaterThan(1)

    act(() => { useEditorState.setState({ hoveredSelectionId: null }) })
    expect(screen.queryByTestId('revolve-axis-line')).toBeNull()
  })

  it('previews a hovered sketch entity through the last solve plane', async () => {
    usePartEditorStore.setState({
      features: [
        {
          id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [], initial: {},
        } as unknown as PartFeature,
        REVOLVE,
      ],
      solveResults: {
        sk1: {
          solved: { l1: { start: [0, 0], end: [0, 5] } },
          status: 'ok',
          plane_transform: { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [0, 0, 0] },
        } as unknown as SketchData,
      },
    })
    useEditorState.setState({
      activePickField: { featureId: 'rev1', field: 'axis' },
      hoveredSelectionId: 'entity:sk1:l1',
    })
    const { default: RevolveAxisGuide } = await import('@/components/Viewport/RevolveAxisGuide')
    render(<RevolveAxisGuide />)
    expect(screen.getByTestId('revolve-axis-line')).toBeTruthy()
    const points = lastLine().points as [number, number, number][]
    expect(points[0][0]).toBeCloseTo(0, 6)
    expect(points[0][2]).toBeCloseTo(0, 6)
    expect(points[points.length - 1][0]).toBeCloseTo(0, 6)
    expect(points[points.length - 1][2]).toBeCloseTo(0, 6)
  })

  it('does not preview an excluded planar face or cone', async () => {
    const flatPart = {
      ...CYLINDER_PART,
      mesh: {
        ...CYLINDER_PART.mesh,
        face_data: [
          { centroid: [0, 0, 0], normal: [0, 0, 1], surface_type: 'flatface' },
          {
            centroid: [0, 0, 0], normal: [1, 0, 0], surface_type: 'coneface',
            surface_frame: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 2, semi_angle: 0.5 },
          },
        ],
        face_queries: ['?1;@ex1:flatface', '?2;@ex1:coneface'],
      },
    } as unknown as PartResult
    usePartEditorStore.setState({
      features: [EXTRUDE, REVOLVE],
      parts: { body_ex1: flatPart },
    })
    useEditorState.setState({
      activePickField: { featureId: 'rev1', field: 'axis' },
      hoveredSelectionId: '?1;@ex1:flatface',
    })
    const { default: RevolveAxisGuide } = await import('@/components/Viewport/RevolveAxisGuide')
    render(<RevolveAxisGuide />)
    expect(screen.queryByTestId('revolve-axis-line')).toBeNull()
    act(() => { useEditorState.setState({ hoveredSelectionId: '?2;@ex1:coneface' }) })
    expect(screen.queryByTestId('revolve-axis-line')).toBeNull()
  })

  it('does not arm on a non-revolve feature or an unarmed field', async () => {
    usePartEditorStore.setState({
      features: [EXTRUDE, REVOLVE],
      parts: { body_ex1: CYLINDER_PART },
    })
    useEditorState.setState({
      activePickField: { featureId: 'ex1', field: 'axis' },
      hoveredSelectionId: '?1;@ex1:cylinderface',
    })
    const { default: RevolveAxisGuide } = await import('@/components/Viewport/RevolveAxisGuide')
    render(<RevolveAxisGuide />)
    expect(screen.queryByTestId('revolve-axis-line')).toBeNull()
    act(() => {
      useEditorState.setState({
        activePickField: { featureId: 'rev1', field: 'sketch' },
      })
    })
    expect(screen.queryByTestId('revolve-axis-line')).toBeNull()
  })
})

describe('RevolveAxisGuide picking', () => {
  it('registers no pick id or pointer handler', async () => {
    usePartEditorStore.setState({
      features: [REVOLVE],
      solveResults: { rev1: heldResult([0, 0, 0], [0, 1, 0]) },
    })
    useEditorState.setState({ editingFeatureId: 'rev1' })
    const { default: RevolveAxisGuide } = await import('@/components/Viewport/RevolveAxisGuide')
    render(<RevolveAxisGuide />)
    expect(h.registrations).toEqual([])
    const props = lastLine()
    expect(props.onClick).toBeUndefined()
    expect(props.onPointerOver).toBeUndefined()
    expect(props.onPointerOut).toBeUndefined()
    expect(props.pickKey).toBeUndefined()
    expect(props.selectionId).toBeUndefined()
  })
})
