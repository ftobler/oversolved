import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import type { Feature, PartResult } from '@/types/cad'
import Viewport from '@/components/Viewport'
import { useEditorState } from '@/hooks/useEditorState'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, gl }: { children: React.ReactNode; gl?: { stencil?: boolean } }) => (
    <div data-testid="canvas" data-stencil={String(gl?.stencil)}>{children}</div>
  ),
  useFrame: () => {},
  // Selector-aware with a callable invalidate, like the real hook:
  // RenderOnChange reads the Canvas's invalidate through a selector.
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = { camera: {}, gl: { domElement: document.createElement('canvas') }, scene: {}, invalidate: () => {}, size: { width: 0, height: 0 } }
    return selector ? selector(state) : state
  },
}))

vi.mock('@react-three/drei', () => ({
  OrthographicCamera: () => <div data-testid="ortho-camera" />,
  Line: () => <div data-testid="line" />,
  Text: () => <div data-testid="text" />,
  Environment: () => null,
}))

vi.mock('../../Geometry3D', () => ({
  default: () => <div data-testid="geometry-3d" />,
  __esModule: true,
}))

vi.mock('../../Geometry3D/Part3D', () => ({
  default: ({ interactive, partId, visible, doomed, color, transparency }: {
    interactive?: boolean; partId?: string; visible?: boolean
    doomed?: boolean; color?: string; transparency?: number
  }) => (
    <div
      data-testid="body-3d"
      data-interactive={interactive}
      data-body-id={partId}
      data-visible={String(visible)}
      data-doomed={String(!!doomed)}
      data-color={String(color)}
      data-transparency={String(transparency)}
    />
  ),
  __esModule: true,
}))

type PreviewEdgeOverlayProps = {
  items?: unknown[]
  pickItems?: unknown[]
}
const previewEdgeOverlayProps = vi.fn<(p: PreviewEdgeOverlayProps) => void>()
vi.mock('../../Geometry3D/PreviewEdgeOverlay', () => ({
  default: (props: PreviewEdgeOverlayProps) => {
    previewEdgeOverlayProps(props)
    return <div
      data-testid="preview-edge-overlay"
      data-has-pick-items={props.pickItems != null ? 'true' : 'false'}
      data-pick-item-count={String(props.pickItems?.length ?? 0)}
    />
  },
  __esModule: true,
}))

vi.mock('../../Geometry3D/SectionOverlapCap', () => ({
  default: () => <div data-testid="section-overlap-cap" />,
}))

vi.mock('../../misc/CubeGizmo', () => ({
  CubeGizmoCanvas: () => <div data-testid="cube-gizmo" />,
}))

vi.mock('../../dialogs/ContextMenuDialog', () => ({
  default: () => <div data-testid="context-menu" />,
  __esModule: true,
}))

vi.mock('../OriginMarker', () => ({
  default: () => <div data-testid="origin-marker" />,
  __esModule: true,
}))

vi.mock('../ReferencePlane', () => ({
  default: ({ label }: { label?: string }) => <div data-testid="reference-plane" data-label={label} />,
  __esModule: true,
}))

vi.mock('../SceneController', () => ({
  default: () => <div data-testid="scene-controller" />,
  __esModule: true,
}))

vi.mock('../EnvLight', () => ({
  default: () => null,
  ENV_INTENSITY: 1.0,
  ENV_MAP_INTENSITY: 1.0,
  __esModule: true,
}))

vi.mock('../UserDefinedPlane', () => ({
  default: () => <div data-testid="user-defined-plane" />,
  __esModule: true,
}))

vi.mock('../IdDebugOverlay', () => ({
  default: () => <div data-testid="id-debug-overlay" />,
  __esModule: true,
}))

vi.mock('../IdPickReadout', () => ({
  default: () => <div data-testid="id-pick-readout" />,
  __esModule: true,
}))

function makeFeature(id: string, kind: string, overrides?: Partial<Feature>): Feature {
  return { id, kind, ...overrides } as Feature
}

function makeNamedPart(id: string, createdBy: string): PartResult {
  return {
    id,
    created_by: createdBy,
    modified_by: [],
    mesh: { vertices: [], faces: [], face_data: [], face_queries: [] },
  } as unknown as PartResult
}

function makePart(): Record<string, PartResult> {
  return {
    body_ex1: {
      id: 'body_ex1',
      created_by: 'ex1',
      modified_by: [],
      mesh: { vertices: [], faces: [], face_data: [], face_queries: [] },
    } as unknown as PartResult,
  }
}

beforeEach(() => {
  useEditorState.setState({
    clearNormalSelection: () => {},
    setHover: () => {},
  })
  usePartEditorStore.setState({
    features: [],
    parts: {},
    pickParts: {},
    worldStatus: 'full',
    visibleFeatures: new Set(),
    visibleParts: new Set(),
    solveResults: {},
    otherSketches: {},
    doc: null,
  })
  useEditorState.setState({
    ghostMode: false,
    rollbackPosition: null,
    partColors: {},
    partStyle: {},
    activeSketchFeatureId: null,
  })
})

const sketch: Feature = makeFeature('sk1', 'sketch')
const extrude: Feature = makeFeature('ex1', 'extrude')

describe('Viewport section overlap mark', () => {
  it('asks for a stencil, so a glass body does not refract the cap quads unmasked', () => {
    const { getByTestId } = render(<Viewport />)
    expect(getByTestId('canvas').dataset.stencil).toBe('true')
  })

  it('is mounted once and follows Shading, like the caps it paints over', () => {
    const shading = useViewOptionsStore.getState().shading
    act(() => useViewOptionsStore.setState({ shading: true }))
    const { queryAllByTestId } = render(<Viewport />)
    expect(queryAllByTestId('section-overlap-cap')).toHaveLength(1)
    act(() => useViewOptionsStore.setState({ shading: false }))
    expect(queryAllByTestId('section-overlap-cap')).toHaveLength(0)
    act(() => useViewOptionsStore.setState({ shading }))
  })
})

describe('Viewport body interactivity', () => {
  it('does not force bodies inert when no feature is active', () => {
    usePartEditorStore.setState({ features: [sketch, extrude], parts: makePart() })
    const { container } = render(<Viewport />)
    container.querySelectorAll('[data-testid="body-3d"]').forEach(el => {
      // Viewport leaves Part3D's `interactive` default (true) in place.
      expect(el.getAttribute('data-interactive')).not.toBe('false')
    })
  })

  it('keeps bodies interactive while a sketch is being edited so the pick (collision) pass stays live', () => {
    // User invariant: during sketch editing the collision renderpass works
    // normally so the Project tool can pick 3D body geometry. Sketch geometry
    // takes precedence over bodies via ID-buffer layer priority (z-index), not
    // by making bodies inert -- so Part3D must NOT be forced interactive=false.
    usePartEditorStore.setState({
    features: [sketch, extrude],
    parts: makePart(),
  })
  useEditorState.setState({
    activeSketchFeatureId: 'sk1',
  })
    const { container } = render(<Viewport />)
    const items = container.querySelectorAll('[data-testid="body-3d"]')
    expect(items.length).toBeGreaterThan(0)
    items.forEach(el => {
      expect(el.getAttribute('data-interactive')).not.toBe('false')
    })
  })

  it('publishes the curvature auto range from the visible bodies', async () => {
    const { icosphere } = await import('@/testing/curvatureFixtures')
    const surface = icosphere(2, 2)
    const mesh = { vertices: surface.positions, faces: surface.indices, face_data: [], face_queries: [] }
    usePartEditorStore.setState({
      features: [sketch, extrude],
      visibleFeatures: new Set(['sk1', 'ex1']),
      parts: {
        body_ex1: {
          id: 'body_ex1',
          created_by: 'ex1',
          modified_by: [],
          mesh,
        } as unknown as PartResult,
      },
      visibleParts: undefined,
    })
    useViewOptionsStore.setState({ curvature: true, curvature_kind: 'mean', curvatureAutoRange: null })

    const { unmount } = render(<Viewport />)

    const range = useViewOptionsStore.getState().curvatureAutoRange
    expect(range).not.toBeNull()
    expect(range![1]).toBeGreaterThan(0.4)
    expect(range![1]).toBeLessThan(0.6)
    unmount()
    useViewOptionsStore.setState({ curvature: false, curvatureAutoRange: null })
  })

  it('ghostMode renders pickBodies and shows a preview edge overlay', () => {
    usePartEditorStore.setState({
    features: [sketch, extrude],
    parts: makePart(),
    pickParts: makePart(),
  })
  useEditorState.setState({
    ghostMode: true,
    rollbackPosition: 1,
  })
    const { getAllByTestId, getByTestId } = render(<Viewport />)
    // Only pickBodyItems rendered as Part3D, no duplicate for preview
    const items = getAllByTestId('body-3d')
    expect(items.length).toBe(1)
    // Parts are not forced inert.
    items.forEach(el => expect(el.getAttribute('data-interactive')).not.toBe('false'))
    // Preview edge overlay is present
    expect(getByTestId('preview-edge-overlay')).toBeTruthy()
  })

  it('ghostMode passes pickBodyItems to PreviewEdgeOverlay so inherited edges are filtered out', () => {
    // Regression test: without pickItems, the pink edge overlay renders every
    // edge of every body, including those that already existed before the edit
    // (per user invariant: pink shows only the new geometry contributed by
    // the edited feature).
    previewEdgeOverlayProps.mockClear()
    usePartEditorStore.setState({
    features: [sketch, extrude],
    parts: makePart(),
    pickParts: makePart(),
  })
  useEditorState.setState({
    ghostMode: true,
    rollbackPosition: 1,
  })
    const { getByTestId } = render(<Viewport />)
    const overlay = getByTestId('preview-edge-overlay')
    expect(overlay.getAttribute('data-has-pick-items')).toBe('true')
    expect(Number(overlay.getAttribute('data-pick-item-count'))).toBeGreaterThan(0)
    const lastCall = previewEdgeOverlayProps.mock.calls.at(-1)?.[0]
    expect(lastCall?.pickItems).toBeDefined()
    expect(Array.isArray(lastCall?.pickItems)).toBe(true)
  })

  it('keeps the ghost layer while the world settles after an edit exits', () => {
    // The editor panel is already closed (ghostMode false, no editing feature):
    // only the solver's settling status says the frame is still the preview.
    usePartEditorStore.setState({
      features: [sketch, extrude],
      parts: { body_preview: makeNamedPart('body_preview', 'ex1') },
      pickParts: { body_pick: makeNamedPart('body_pick', 'ex1') },
      worldStatus: 'settling',
    })
    useEditorState.setState({ ghostMode: false, rollbackPosition: null })

    const { getAllByTestId, getByTestId } = render(<Viewport />)
    // The held pick layer is drawn, not the truncated preview as a solid.
    const items = getAllByTestId('body-3d')
    expect(items.map(el => el.getAttribute('data-body-id'))).toEqual(['body_pick'])
    expect(getByTestId('preview-edge-overlay')).toBeTruthy()
  })
})

describe('Viewport delete_body ghost preview', () => {
  const ex2: Feature = makeFeature('ex2', 'extrude')
  const del: Feature = makeFeature('db1', 'delete_body')
  const twoParts = () => ({
    body_ex1: makeNamedPart('body_ex1', 'ex1'),
    body_ex2: makeNamedPart('body_ex2', 'ex2'),
  })
  const visibleOf = (parts: Record<string, PartResult>) => new Set(Object.keys(parts))

  const ghostAttr = (container: HTMLElement, attr: string) =>
    Object.fromEntries(
      [...container.querySelectorAll('[data-testid="body-3d"]')]
        .map(el => [el.getAttribute('data-body-id'), el.getAttribute(attr)])
    )

  const renderDeleteOfEx2 = () => {
    const preview = { body_ex1: makeNamedPart('body_ex1', 'ex1') }
    usePartEditorStore.setState({
    features: [sketch, extrude, ex2, del],
    visibleFeatures: new Set(['sk1', 'ex1', 'ex2', 'db1']),
    parts: preview,
    pickParts: twoParts(),
    visibleParts: visibleOf(preview),
  })
  useEditorState.setState({
    ghostMode: true,
    rollbackPosition: 4,
  })
    return render(<Viewport />).container
  }

  it('marks the ghost of the body being deleted instead of hiding it', () => {
    const container = renderDeleteOfEx2()
    expect(ghostAttr(container, 'data-doomed')).toEqual({ body_ex1: 'false', body_ex2: 'true' })
    expect(ghostAttr(container, 'data-visible')).toEqual({ body_ex1: 'true', body_ex2: 'true' })
  })

  it('leaves the survivor its own partColors and partStyle', () => {
    // The removal look must override exactly one body, never the whole layer.
    const preview = { body_ex1: makeNamedPart('body_ex1', 'ex1') }
    usePartEditorStore.setState({
    features: [sketch, extrude, ex2, del],
    visibleFeatures: new Set(['sk1', 'ex1', 'ex2', 'db1']),
    parts: preview,
    pickParts: twoParts(),
    visibleParts: visibleOf(preview),
  })
  useEditorState.setState({
    ghostMode: true,
    rollbackPosition: 4,
    partColors: { body_ex1: '#123456', body_ex2: '#654321' },
    partStyle: { body_ex1: { transparency: 0.25 } },
  })
    const { container } = render(<Viewport />)
    expect(ghostAttr(container, 'data-color')).toEqual({ body_ex1: '#123456', body_ex2: '#654321' })
    expect(ghostAttr(container, 'data-transparency')).toEqual({ body_ex1: '0.25', body_ex2: '0' })
    // Part3D itself, not the Viewport, turns the mark into the doomed look.
    expect(ghostAttr(container, 'data-doomed')).toEqual({ body_ex1: 'false', body_ex2: 'true' })
  })

  it('does not resurrect a doomed body the user hid', () => {
    const preview = { body_ex1: makeNamedPart('body_ex1', 'ex1') }
    usePartEditorStore.setState({
    features: [sketch, extrude, ex2, del],
    visibleFeatures: new Set(['sk1', 'ex1', 'ex2', 'db1']),
    parts: preview,
    pickParts: twoParts(),
    visibleParts: visibleOf(preview),
  })
  useEditorState.setState({
    ghostMode: true,
    rollbackPosition: 4,
    partStyle: { body_ex2: { visible: false } },
  })
    const { container } = render(<Viewport />)
    expect(ghostAttr(container, 'data-visible')).toEqual({ body_ex1: 'true', body_ex2: 'false' })
    expect(ghostAttr(container, 'data-doomed')).toEqual({ body_ex1: 'false', body_ex2: 'true' })
  })

  it('marks both ghosts when the delete empties the body store', () => {
    // Regression: the ghost layer falls back to "show everything" once the
    // preview holds no body at all, so the removal cannot ride on visibleBodies
    // and the mark has to carry it.
    usePartEditorStore.setState({
    features: [sketch, extrude, ex2, del],
    parts: {},
    pickParts: twoParts(),
    visibleParts: undefined,
  })
  useEditorState.setState({
    ghostMode: true,
    rollbackPosition: 4,
  })
    const { container } = render(<Viewport />)
    expect(ghostAttr(container, 'data-doomed')).toEqual({ body_ex1: 'true', body_ex2: 'true' })
  })
})

describe('Viewport part colour', () => {
  it('repaints a part from part_style without a solve', () => {
    // The colour is document state read at paint time, not a render input: the
    // viewport must show a part_style change on the mesh it already holds. A
    // pin here keeps a stale-mesh report (bugreports/
    // 20261213_1722_revolve_fails_while_succeeding.md) pointing at the mesh
    // instead of the colour path.
    const parts = makePart()
    usePartEditorStore.setState({ features: [sketch, extrude], parts })
    useEditorState.setState({
      partColors: { body_ex1: '#6AB59B' },
      partStyle: { body_ex1: { color: '#6AB59B' } },
    })
    const { container } = render(<Viewport />)
    const painted = () => container.querySelector('[data-testid="body-3d"]')?.getAttribute('data-color')
    expect(painted()).toBe('#6AB59B')

    act(() => {
      useEditorState.setState({
        partColors: { body_ex1: '#FF0000' },
        partStyle: { body_ex1: { color: '#FF0000' } },
      })
    })
    // Same body set, same mesh object, no solve in between.
    expect(usePartEditorStore.getState().parts).toBe(parts)
    expect(painted()).toBe('#FF0000')
  })
})

describe('Viewport hidden selected planes', () => {
  const hiddenBuiltins: Feature[] = [
    makeFeature('Origin', 'origin', { visible: false }),
    makeFeature('Top', 'plane', { visible: false }),
    makeFeature('Front', 'plane', { visible: false }),
    makeFeature('Right', 'plane', { visible: false }),
  ]
  const drawnPlanes = (container: HTMLElement) =>
    [...container.querySelectorAll('[data-testid="reference-plane"]')]
      .map(el => el.getAttribute('data-label'))

  beforeEach(() => {
    usePartEditorStore.setState({
      features: hiddenBuiltins,
      visibleFeatures: new Set(),
      parts: {},
    })
    useEditorState.setState({
      normalSelection: new Set(),
      hoveredSelectionId: null,
      editingFeatureId: null,
    })
  })

  it('draws only a hidden Front while selected, and removes it when cleared', () => {
    const { container } = render(<Viewport />)
    expect(drawnPlanes(container)).toEqual([])

    act(() => { useEditorState.setState({ normalSelection: new Set(['@builtin_plane_front']) }) })
    expect(drawnPlanes(container)).toEqual(['Front'])

    act(() => { useEditorState.setState({ normalSelection: new Set() }) })
    expect(drawnPlanes(container)).toEqual([])
  })

  it('does not draw a hidden plane for hover alone', () => {
    const { container } = render(<Viewport />)
    act(() => { useEditorState.setState({ hoveredSelectionId: '@builtin_plane_front' }) })
    expect(drawnPlanes(container)).toEqual([])
  })

  it('draws a hidden plane an open feature references, without its field armed', () => {
    const mirror = makeFeature('m1', 'mirror', {
      mirror: { plane: '@builtin_plane_front' },
    } as Partial<Feature>)
    usePartEditorStore.setState({ features: [...hiddenBuiltins, mirror] })
    const { container } = render(<Viewport />)
    expect(drawnPlanes(container)).toEqual([])

    act(() => { useEditorState.setState({ editingFeatureId: 'm1' }) })
    expect(drawnPlanes(container)).toEqual(['Front'])

    act(() => { useEditorState.setState({ editingFeatureId: null }) })
    expect(drawnPlanes(container)).toEqual([])
  })
})

describe('Viewport overlay stacking pen', () => {
  it('isolates the viewport root so drei Html overlays cannot outrank dialogs', () => {
    // Regression: every `<Html>` drei portals beside the canvas (constraint
    // tiles, dimension labels) carries a z-index drei interpolates over its
    // default range, up to ~16.8 million. With no stacking context around them
    // they outrank the app's dialog overlays (9999) and paint over an open
    // dialog.
    const { container } = render(<Viewport />)
    const root = container.firstElementChild as HTMLElement
    expect(root.style.isolation).toBe('isolate')
  })
})

describe('Viewport collision debug gate', () => {
  it('mounts IdDebugOverlay only while the collision debug option is on', () => {
    usePartEditorStore.setState({ features: [sketch], parts: makePart() })

    useViewOptionsStore.setState({ collisionDebug: false })
    const off = render(<Viewport />)
    expect(off.queryByTestId('id-debug-overlay')).toBeNull()
    off.unmount()

    useViewOptionsStore.setState({ collisionDebug: true })
    const on = render(<Viewport />)
    expect(on.getByTestId('id-debug-overlay')).not.toBeNull()
    on.unmount()
    useViewOptionsStore.setState({ collisionDebug: false })
  })
})
