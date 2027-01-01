// The two corner buttons beside the view cube: Home and the page's View
// options. They are one control (GizmoCornerButton), so the style is pinned
// once, and each viewport's Home press is pinned to exactly one fit.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { createRef, useEffect } from 'react'
import * as THREE from 'three'
import Viewport, { type ViewportHandle } from '@/components/Viewport'
import AssemblyViewport, { type AssemblyViewportHandle } from '@/components/Viewport/AssemblyViewport'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { installHomeCommand } from './homeCommand'
import ViewOptionsButton from '@/components/Viewport/ViewOptionsButton'
import { fitToContent } from '@/components/Viewport/cameraController'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { DEFAULT_ASSEMBLY_EDITOR_DATA, useAssemblyStore } from '@/stores/assemblyStore'
import { seedSolvedAssemblyParts } from '@/testing/assemblySolve'
import type { Feature, PartResult } from '@/types/cad'

// One camera and one scene for the module's life, published the way the Canvas
// and SceneController publish them.
const testCamera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
const testScene = new THREE.Scene()
const domElement = document.createElement('canvas')

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: React.ReactNode; onCreated?: (s: unknown) => void }) => {
    useEffect(() => {
      onCreated?.({ gl: { domElement, localClippingEnabled: false }, scene: testScene })
    }, [onCreated])
    return <div data-testid="canvas">{children}</div>
  },
  useFrame: () => {},
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      camera: testCamera,
      gl: { domElement },
      scene: testScene,
      invalidate: () => {},
      size: { width: 0, height: 0 },
    }
    return selector ? selector(state) : state
  },
}))

vi.mock('@react-three/drei', () => ({
  OrthographicCamera: () => null,
  Line: () => null,
  Text: () => null,
  Environment: () => null,
}))

// The real fit runs, so the press really frames; the wrapper is a spy so the
// count per press is what the test reads.
vi.mock('@/components/Viewport/cameraController', async importOriginal => {
  const actual = await importOriginal<typeof import('@/components/Viewport/cameraController')>()
  return { ...actual, fitToContent: vi.fn(actual.fitToContent) }
})

// The canvas has its own suites; these tests are about the DOM buttons beside
// it, so the cube itself renders nothing.
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))

vi.mock('@/components/Viewport/SceneController', () => ({
  default: (props: { cameraRef: { current: THREE.Camera | null } }) => {
    props.cameraRef.current = testCamera
    return null
  },
  __esModule: true,
}))
vi.mock('@/components/Geometry3D', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Geometry3D/Part3D', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Geometry3D/PreviewEdgeOverlay', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1, ENV_MAP_INTENSITY: 0, __esModule: true }))
vi.mock('@/components/Viewport/OriginMarker', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/ReferencePlane', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/UserDefinedPlane', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/IdPickReadout', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/dialogs/ContextMenuDialog', () => ({ default: () => null, __esModule: true }))
vi.mock('@/picking/IdPickingDriver', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({ default: () => null }))

// A cube of vertices around the origin, so a fit has real bounds to measure.
function partWithVertices(size = 10): Record<string, PartResult> {
  return {
    body1: {
      id: 'body1',
      created_by: 'ex1',
      modified_by: [],
      mesh: {
        vertices: new Float32Array([
          0, 0, 0, size, 0, 0, size, size, 0, 0, size, 0,
          0, 0, size, size, 0, size, size, size, size, 0, size, size,
        ]),
        faces: [],
        face_data: [],
        face_queries: [],
      },
    } as unknown as PartResult,
  }
}

function moveCameraAway(zoom: number, position: [number, number, number]): void {
  testCamera.position.set(...position)
  testCamera.zoom = zoom
  testCamera.updateProjectionMatrix()
  testCamera.updateMatrixWorld()
}

const fitSpy = vi.mocked(fitToContent)

// Home runs the view_home command, so each editor's table is installed with its
// homeView port wired back into the mounted viewport, as the pages wire it.
const partRef = createRef<ViewportHandle>()
const assemblyRef = createRef<AssemblyViewportHandle>()
let uninstall: (() => void)[] = []

afterEach(() => {
  for (const off of uninstall) off()
  uninstall = []
  useEditorModeStore.getState().setActiveEditor(null)
})

beforeEach(() => {
  uninstall = [
    installHomeCommand('part', () => partRef.current?.autoZoomToFit(true)),
    installHomeCommand('assembly', () => assemblyRef.current?.homeView()),
  ]
  vi.clearAllMocks()
  testScene.clear()
  testCamera.position.set(0, 0, 1000)
  testCamera.quaternion.identity()
  testCamera.zoom = 200
  testCamera.updateProjectionMatrix()
  testCamera.updateMatrixWorld()

  usePartEditorStore.setState({
    features: [] as Feature[],
    parts: {},
    pickParts: {},
    visibleFeatures: new Set(),
    visibleParts: new Set(),
    solveResults: {},
    otherSketches: {},
    doc: null,
    isRebuilding: false,
  })
  useEditorState.setState({
    ghostMode: false,
    rollbackPosition: null,
    partColors: {},
    partStyle: {},
    activeSketchFeatureId: null,
    editingFeatureId: null,
  })
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.setState({ pickGeometryPose: {}, entitySelection: new Set() } as never)
})

describe('GizmoCornerButton style', () => {
  it('is one borderless, transparent 24px control with a 16px glyph for both buttons', () => {
    usePartEditorStore.setState({ parts: partWithVertices() })
    render(<Viewport viewOptions={<ViewOptionsButton />} />)
    const home = screen.getByRole('button', { name: 'Home' })
    const eye = screen.getByRole('button', { name: 'View options' })

    for (const button of [home, eye]) {
      expect(button).toHaveClass('gizmo-corner-btn')
      const style = getComputedStyle(button)
      // No border and no fill. jsdom's cssstyle drops an explicit
      // `border-style: none` (it normalizes to the empty declaration), so the
      // zero width and the transparent colour are what "borderless" reads as
      // there; the shared inline style declares all three.
      expect(style.borderWidth).toBe('0px')
      expect(style.borderColor).toBe('transparent')
      expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)')
      expect(style.width).toBe('24px')
      expect(style.height).toBe('24px')
      expect(button.querySelector('.icon')).not.toBeNull()
    }
    // The glyphs are sized by the shared sheet, not per button.
    expect(home.querySelector('.icon')?.className).toBe(eye.querySelector('.icon')?.className)
  })

  it('labels both through data-tip and an accessible name, with no native title', () => {
    render(<Viewport viewOptions={<ViewOptionsButton />} />)
    const home = screen.getByRole('button', { name: 'Home' })
    const eye = screen.getByRole('button', { name: 'View options' })

    // The tip names the bound key, the accessible name stays the plain word.
    expect(home.getAttribute('data-tip')).toBe('Home (F)')
    expect(eye.getAttribute('data-tip')).toBe('View options')
    expect(home.hasAttribute('title')).toBe(false)
    expect(eye.hasAttribute('title')).toBe(false)
  })
})

describe('GizmoCornerButton in the part viewport', () => {
  beforeEach(() => { useEditorModeStore.getState().setActiveEditor('part') })

  it('calls the fit once per Home click', () => {
    usePartEditorStore.setState({ parts: partWithVertices() })
    render(<Viewport ref={partRef} />)
    const home = screen.getByRole('button', { name: 'Home' })
    moveCameraAway(1, [500, -300, 900])
    fitSpy.mockClear()

    fireEvent.click(home)
    expect(fitSpy).toHaveBeenCalledTimes(1)
    expect(testCamera.zoom).toBeGreaterThan(1)

    fireEvent.click(home)
    expect(fitSpy).toHaveBeenCalledTimes(2)
  })

  it('toggles the View options card and its aria-expanded', () => {
    render(<Viewport viewOptions={<ViewOptionsButton />} />)
    const eye = screen.getByRole('button', { name: 'View options' })
    expect(eye).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(eye)
    expect(eye).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menu', { name: 'View options' })).toBeInTheDocument()

    fireEvent.click(eye)
    expect(eye).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('is keyboard operable: both take focus and Enter activates them', () => {
    usePartEditorStore.setState({ parts: partWithVertices() })
    render(<Viewport ref={partRef} viewOptions={<ViewOptionsButton />} />)
    const home = screen.getByRole('button', { name: 'Home' })
    const eye = screen.getByRole('button', { name: 'View options' })
    fitSpy.mockClear()

    home.focus()
    expect(document.activeElement).toBe(home)
    fireEvent.keyDown(home, { key: 'Enter' })
    expect(fitSpy).toHaveBeenCalledTimes(1)

    eye.focus()
    expect(document.activeElement).toBe(eye)
    fireEvent.keyDown(eye, { key: 'Enter' })
    expect(eye).toHaveAttribute('aria-expanded', 'true')
  })

  it('keeps a corner press away from the pane', () => {
    const onPointerDown = vi.fn()
    const onClick = vi.fn()
    render(
      <div onPointerDown={onPointerDown} onClick={onClick}>
        <Viewport viewOptions={<ViewOptionsButton />} />
      </div>,
    )

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Home' }))
    fireEvent.click(screen.getByRole('button', { name: 'View options' }))

    expect(onPointerDown).not.toHaveBeenCalled()
    expect(onClick).not.toHaveBeenCalled()
  })
})

describe('GizmoCornerButton in the assembly viewport', () => {
  beforeEach(() => { useEditorModeStore.getState().setActiveEditor('assembly') })

  it('calls the fit once per Home click', () => {
    seedSolvedAssemblyParts(partWithVertices())
    render(<AssemblyViewport ref={assemblyRef} />)
    const home = screen.getByRole('button', { name: 'Home' })
    moveCameraAway(1, [2000, -1500, 900])
    fitSpy.mockClear()

    fireEvent.click(home)
    expect(fitSpy).toHaveBeenCalledTimes(1)
    expect(testCamera.zoom).toBeGreaterThan(1)

    fireEvent.click(home)
    expect(fitSpy).toHaveBeenCalledTimes(2)
  })

  it('shares the corner style and toggles View options', () => {
    seedSolvedAssemblyParts(partWithVertices())
    render(<AssemblyViewport viewOptions={<ViewOptionsButton allowAmbientOcclusion={false} />} />)
    const home = screen.getByRole('button', { name: 'Home' })
    const eye = screen.getByRole('button', { name: 'View options' })

    expect(home).toHaveClass('gizmo-corner-btn')
    expect(eye).toHaveClass('gizmo-corner-btn')
    expect(getComputedStyle(eye).borderWidth).toBe('0px')
    expect(getComputedStyle(eye).backgroundColor).toBe('rgba(0, 0, 0, 0)')

    fireEvent.click(eye)
    expect(eye).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('menu', { name: 'View options' })).toBeInTheDocument()
  })
})
