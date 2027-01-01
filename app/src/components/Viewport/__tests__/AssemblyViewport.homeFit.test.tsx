// The Home control in the assembly viewport: a press on the view cube's Home
// corner re-frames the parts in the current view direction, through the
// view_home command the `f` key also runs. Camera-only: no document change, no
// undo entry. The load fit itself runs in a frame before the presenter draws
// (AssemblyViewport.fitHold.test.tsx pins that ordering); these cases drive
// that frame where a test starts from an already-solved assembly.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRef, useEffect } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import * as THREE from 'three'
import AssemblyViewport, { type AssemblyViewportHandle } from '../AssemblyViewport'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { dispatchKey } from '@/hooks/commandRegistry'
import { useEditorModeStore } from '@/stores/editorModeStore'
import { installHomeCommand } from './homeCommand'
import { seedSolvedAssemblyParts } from '@/testing/assemblySolve'
import type { PartResult } from '@/types/cad'

// One camera and one scene for the module's life, published the way the Canvas
// and SceneController publish them.
const testCamera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
const testScene = new THREE.Scene()
const domElement = document.createElement('canvas')

const h = vi.hoisted(() => ({
  frameCallbacks: [] as Array<{ callback: (state?: unknown) => void; priority: number; seq: number }>,
  frameSeq: 0,
}))
const frameState = {
  camera: testCamera,
  gl: { domElement, localClippingEnabled: false },
  scene: testScene,
  invalidate: () => {},
  size: { width: 800, height: 600 },
}

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children, onCreated }: { children: React.ReactNode; onCreated?: (s: unknown) => void }) => {
    useEffect(() => {
      onCreated?.({ gl: frameState.gl, scene: testScene })
    }, [onCreated])
    return <div data-testid="canvas">{children}</div>
  },
  useFrame: (callback: (state?: unknown) => void, priority = 0) => {
    useEffect(() => {
      const entry = { callback, priority, seq: h.frameSeq++ }
      h.frameCallbacks.push(entry)
      return () => {
        const index = h.frameCallbacks.indexOf(entry)
        if (index >= 0) h.frameCallbacks.splice(index, 1)
      }
    }, [callback, priority])
  },
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    return selector ? selector(frameState) : frameState
  },
}))

vi.mock('@react-three/drei', () => ({
  OrthographicCamera: () => null,
  Line: () => null,
  Text: () => null,
  Environment: () => null,
}))
vi.mock('@/components/Viewport/MsaaRender', () => ({ MsaaRender: () => null }))
vi.mock('@/components/Viewport/ShaderWarmup', () => ({ default: () => null }))

vi.mock('@/components/Viewport/SceneController', () => ({
  default: function SceneControllerProbe(props: { cameraRef: { current: THREE.Camera | null } }) {
    props.cameraRef.current = testCamera
    return null
  },
}))
vi.mock('@/components/misc/CubeGizmo', () => ({
  CubeGizmoCanvas: () => null,
}))
vi.mock('@/picking/IdPickingDriver', () => ({ default: () => null }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({ default: () => null }))

// A cube of vertices around `centre`, so a fit has real bounds to measure.
function partsAround(centre: [number, number, number], size: number): Record<string, PartResult> {
  const [x, y, z] = centre
  const s = size
  return {
    body1: {
      id: 'body1',
      created_by: 'p1',
      modified_by: [],
      mesh: {
        vertices: new Float32Array([
          x, y, z, x + s, y, z, x + s, y + s, z, x, y + s, z,
          x, y, z + s, x + s, y, z + s, x + s, y + s, z + s, x, y + s, z + s,
        ]),
        faces: new Uint32Array([0, 1, 2]),
      },
    } as unknown as PartResult,
  }
}

function drawFrame(): void {
  const ordered = [...h.frameCallbacks].sort((a, b) => a.priority - b.priority || a.seq - b.seq)
  act(() => {
    for (const { callback } of ordered) callback(frameState)
  })
}

// The only fixed-world-size geometry an empty assembly frames: the built-in
// reference planes carry userData.fitBounds (cameraController's fallback).
function addPlaneToScene() {
  if (testScene.children.length > 0) return
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(80, 80))
  plane.userData.fitBounds = true
  testScene.add(plane)
  testScene.updateMatrixWorld(true)
}

function moveCameraAway() {
  testCamera.position.set(2000, -1500, 900)
  testCamera.quaternion.setFromEuler(new THREE.Euler(0.3, 0.4, 0.2))
  testCamera.zoom = 1
  testCamera.updateProjectionMatrix()
  testCamera.updateMatrixWorld()
}

// The one handle every test mounts with, so the installed command reaches the
// mounted viewport the way AssemblyEditor's context does.
const viewportRef = createRef<AssemblyViewportHandle>()
let uninstallHome: () => void = () => {}

afterEach(() => {
  uninstallHome()
  useEditorModeStore.getState().setActiveEditor(null)
})

beforeEach(() => {
  uninstallHome = installHomeCommand('assembly', () => viewportRef.current?.homeView())
  testScene.clear()
  testCamera.position.set(0, 0, 1000)
  testCamera.quaternion.identity()
  testCamera.zoom = 1
  testCamera.updateProjectionMatrix()
  testCamera.updateMatrixWorld()
  h.frameCallbacks.length = 0
  h.frameSeq = 0
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.getState().resetTransientAssemblyState()
  useAssemblyStore.setState({ pickGeometryPose: {}, entitySelection: new Set() } as never)
})

describe('AssemblyViewport Home control', () => {
  it('re-frames the parts after the load fit and the user has moved the camera', () => {
    seedSolvedAssemblyParts(partsAround([0, 0, 0], 10))
    const ref = viewportRef
    render(<AssemblyViewport ref={ref} />)
    drawFrame()
    // The load fit landed, so anything Home changes from here is the press.
    const fittedZoom = testCamera.zoom
    expect(fittedZoom).not.toBe(1)

    moveCameraAway()
    const direction = testCamera.quaternion.clone()
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))

    expect(testCamera.zoom).toBeGreaterThan(1)
    expect(testCamera.zoom).not.toBe(fittedZoom)
    // Centred on the content, and the direction is exactly what it was.
    const offset = new THREE.Vector3(5, 5, 5).sub(testCamera.position)
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(testCamera.quaternion)
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(testCamera.quaternion)
    expect(right.dot(offset)).toBeCloseTo(0)
    expect(up.dot(offset)).toBeCloseTo(0)
    expect(testCamera.quaternion.equals(direction)).toBe(true)
  })

  it('zooms out to fit a camera that was zoomed in too far', () => {
    seedSolvedAssemblyParts(partsAround([0, 0, 0], 10))
    const ref = viewportRef
    render(<AssemblyViewport ref={ref} />)
    drawFrame()
    expect(testCamera.zoom).not.toBe(1)

    testCamera.position.set(5, 5, 1000)
    testCamera.quaternion.identity()
    testCamera.zoom = 500
    testCamera.updateProjectionMatrix()
    testCamera.updateMatrixWorld()
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))

    // The other direction: a press always fits, whether the parts overflow the
    // view or swim in empty space around them.
    expect(testCamera.zoom).toBeLessThan(500)
  })

  it('frames the reference planes when the assembly has no parts yet, and keeps the load fit armed', () => {
    addPlaneToScene()
    const ref = viewportRef
    render(<AssemblyViewport ref={ref} />)
    drawFrame()
    moveCameraAway()

    fireEvent.click(screen.getByRole('button', { name: 'Home' }))

    // A plane quad is the only content: the fit falls back to it, so an empty
    // assembly still has a Home to go to.
    const homeZoom = testCamera.zoom
    expect(homeZoom).toBeGreaterThan(1)

    act(() => { seedSolvedAssemblyParts(partsAround([0, 0, 0], 10)) })
    drawFrame()

    // The press framed planes, not parts, so the first-geometry fit must still
    // be waiting: the arriving part has to be framed, not left where Home put
    // the camera.
    expect(testCamera.zoom).not.toBeCloseTo(homeZoom)
    expect(testCamera.zoom).toBeGreaterThan(homeZoom)
  })

  it('retires the load fit once it has framed the parts itself', () => {
    const ref = viewportRef
    seedSolvedAssemblyParts(partsAround([0, 0, 0], 10))
    render(<AssemblyViewport ref={ref} />)
    drawFrame()
    expect(testCamera.zoom).not.toBe(1)

    moveCameraAway()
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    const homeZoom = testCamera.zoom
    expect(homeZoom).toBeGreaterThan(1)

    act(() => {
      // A later solve replaces the body map with different bounds; the latch a
      // part framing press set must keep that from re-framing the camera.
      useAssemblyStore.setState({ parts: partsAround([200, 0, 0], 40) })
    })
    drawFrame()

    expect(testCamera.zoom).toBeCloseTo(homeZoom)
  })

  it('frames on the f key exactly as a Home press does, and not while typing in an input', () => {
    seedSolvedAssemblyParts(partsAround([0, 0, 0], 10))
    useEditorModeStore.getState().setActiveEditor('assembly')
    render(<AssemblyViewport ref={viewportRef} />)
    drawFrame()

    moveCameraAway()
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    const pressed = { zoom: testCamera.zoom, position: testCamera.position.clone() }

    // Typing f into a field is text, never a camera move.
    moveCameraAway()
    const input = document.createElement('input')
    document.body.appendChild(input)
    const typed = new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true })
    Object.defineProperty(typed, 'target', { value: input })
    expect(dispatchKey(typed)).toBe(false)
    expect(testCamera.zoom).toBe(1)
    input.remove()

    expect(dispatchKey(new KeyboardEvent('keydown', { key: 'f' }))).toBe(true)
    expect(testCamera.zoom).toBeCloseTo(pressed.zoom)
    expect(testCamera.position.distanceTo(pressed.position)).toBeCloseTo(0)
  })
})
