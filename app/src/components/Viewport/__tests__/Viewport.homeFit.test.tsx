// The Home control in the part viewport: a press on the view cube's Home corner
// runs the view_home command (the `f` key's command too), which frames the
// content in the current view direction through the forced autoZoomToFit path.
// The camera is the only thing it may touch: no document change, no undo entry.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { createRef, useEffect } from 'react'
import * as THREE from 'three'
import Viewport, { type ViewportHandle } from '@/components/Viewport'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { dispatchKey } from '@/hooks/commandRegistry'
import type { Feature, PartResult } from '@/types/cad'
import { installHomeCommand } from './homeCommand'

const h = vi.hoisted(() => ({
  invalidate: vi.fn(),
}))

// One camera for the module's life, exposed to the Viewport exactly as the
// Canvas-owned camera is: through SceneController's cameraRef.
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
      invalidate: h.invalidate,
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

vi.mock('@/components/Geometry3D', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Geometry3D/Part3D', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Geometry3D/PreviewEdgeOverlay', () => ({ default: () => null, __esModule: true }))
// The action, not the canvas, is under test here: the real CubeGizmoCanvas gets
// its own click and hover tests in misc/__tests__/CubeGizmo.test.tsx, and Home
// is now the corner row's DOM button (GizmoCorner.test.tsx pins its style).
vi.mock('@/components/misc/CubeGizmo', () => ({
  CubeGizmoCanvas: () => null,
}))
vi.mock('@/components/Viewport/SceneController', () => ({
  default: (props: { cameraRef: { current: THREE.Camera | null } }) => {
    props.cameraRef.current = testCamera
    return null
  },
  __esModule: true,
}))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1, ENV_MAP_INTENSITY: 0, __esModule: true }))
vi.mock('@/components/Viewport/OriginMarker', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/ReferencePlane', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/UserDefinedPlane', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Viewport/IdPickReadout', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/dialogs/ContextMenuDialog', () => ({ default: () => null, __esModule: true }))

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

// The only fixed-world-size geometry an empty document frames: the reference
// planes carry userData.fitBounds (cameraController's fallback).
function addPlaneToScene() {
  if (testScene.children.length > 0) return
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(80, 80))
  plane.userData.fitBounds = true
  testScene.add(plane)
  testScene.updateMatrixWorld(true)
}

function moveCameraAway() {
  testCamera.position.set(500, -300, 900)
  testCamera.quaternion.setFromEuler(new THREE.Euler(0.3, 0.4, 0.2))
  testCamera.zoom = 1
  testCamera.updateProjectionMatrix()
  testCamera.updateMatrixWorld()
}

// The one handle every test mounts with, so the installed command reaches the
// mounted viewport the way Part.tsx's context does.
const viewportRef = createRef<ViewportHandle>()
let uninstallHome: () => void = () => {}

function mount() {
  render(<Viewport ref={viewportRef} />)
  return viewportRef
}

afterEach(() => {
  uninstallHome()
  useSketchEditorStore.getState().setActiveFeatureId(null)
})

beforeEach(() => {
  uninstallHome = installHomeCommand('part', () => viewportRef.current?.autoZoomToFit(true))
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
})

describe('Viewport Home control', () => {
  it('frames a panned and zoomed camera on a press, keeping the view direction', () => {
    usePartEditorStore.setState({ parts: partWithVertices() })
    mount()
    moveCameraAway()
    const direction = testCamera.quaternion.clone()

    fireEvent.click(screen.getByRole('button', { name: 'Home' }))

    // Both directions: this press zooms IN from a far, zoomed-out camera.
    expect(testCamera.zoom).toBeGreaterThan(1)
    // Recentred: the content's bounding-box centre (5,5,5) projects to the
    // middle of the view, which on an oblique direction is what "centred"
    // means (the camera never sits at the content itself, only on its line of
    // sight).
    const offset = new THREE.Vector3(5, 5, 5).sub(testCamera.position)
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(testCamera.quaternion)
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(testCamera.quaternion)
    expect(right.dot(offset)).toBeCloseTo(0)
    expect(up.dot(offset)).toBeCloseTo(0)
    // Home keeps the direction; only the framing moves.
    expect(testCamera.quaternion.equals(direction)).toBe(true)
  })

  it('zooms out to fit a camera that was zoomed in too far', () => {
    usePartEditorStore.setState({ parts: partWithVertices() })
    mount()
    testCamera.position.set(5, 5, 1000)
    testCamera.quaternion.identity()
    testCamera.zoom = 500
    testCamera.updateProjectionMatrix()
    testCamera.updateMatrixWorld()

    fireEvent.click(screen.getByRole('button', { name: 'Home' }))

    // The other direction: a press always fits, whether the model overflows the
    // view or swims in empty space around it.
    expect(testCamera.zoom).toBeLessThan(500)
  })

  it('frames mid sketch edit, where the automatic fit is held off', () => {
    usePartEditorStore.setState({ parts: partWithVertices() })
    useEditorState.setState({ activeSketchFeatureId: 'sk1' })
    mount()
    moveCameraAway()

    fireEvent.click(screen.getByRole('button', { name: 'Home' }))

    expect(testCamera.zoom).toBeGreaterThan(1)
  })

  it('frames the reference planes when the document has no parts yet', () => {
    addPlaneToScene()
    mount()
    moveCameraAway()

    fireEvent.click(screen.getByRole('button', { name: 'Home' }))

    // A plane quad is the only content: the fit falls back to it rather than
    // doing nothing, so an empty document still has a Home to go to.
    expect(testCamera.zoom).toBeGreaterThan(1)
  })

  it('changes only the camera: no part store change and no undo entry', () => {
    usePartEditorStore.setState({ parts: partWithVertices() })
    mount()
    moveCameraAway()
    const before = usePartEditorStore.getState()
    const undoDepth = before.undoStack.length

    fireEvent.click(screen.getByRole('button', { name: 'Home' }))

    expect(usePartEditorStore.getState().parts).toBe(before.parts)
    expect(usePartEditorStore.getState().undoStack.length).toBe(undoDepth)
  })

  it('frames on the f key exactly as a Home press does, outside and inside a sketch edit', () => {
    usePartEditorStore.setState({ parts: partWithVertices() })
    mount()

    moveCameraAway()
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    const pressed = { zoom: testCamera.zoom, position: testCamera.position.clone() }

    moveCameraAway()
    expect(dispatchKey(new KeyboardEvent('keydown', { key: 'f' }))).toBe(true)
    expect(testCamera.zoom).toBeCloseTo(pressed.zoom)
    expect(testCamera.position.distanceTo(pressed.position)).toBeCloseTo(0)

    // A sketch edit no longer gives f to the Fixed constraint.
    useSketchEditorStore.getState().setActiveFeatureId('sk1')
    useEditorState.setState({ activeSketchFeatureId: 'sk1' })
    moveCameraAway()
    expect(dispatchKey(new KeyboardEvent('keydown', { key: 'f' }))).toBe(true)
    expect(testCamera.zoom).toBeCloseTo(pressed.zoom)
  })

  it('does not frame when f is typed into an input', () => {
    usePartEditorStore.setState({ parts: partWithVertices() })
    mount()
    moveCameraAway()

    const input = document.createElement('input')
    document.body.appendChild(input)
    const typed = new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true })
    Object.defineProperty(typed, 'target', { value: input })
    expect(dispatchKey(typed)).toBe(false)
    input.remove()

    expect(testCamera.zoom).toBe(1)
  })
})
