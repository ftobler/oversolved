// @vitest-environment jsdom
// Hiding the section's controls in the part viewport: the gizmo leaves the
// scene and the pick buffer, the cut stays where it was, and a press where the
// arrow stood reaches the body behind it.
import React, { useEffect } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, act, cleanup, screen, waitFor } from '@testing-library/react'
import * as THREE from 'three'
import { FACE_LAYER_NAME, FEATURE_HANDLE_LAYER_NAME, IdPipeline, type ResolvedHit } from '@/picking'
import { setLivePipeline } from '@/picking/IdPipelineContext'
import { usePartEditorStore, DEFAULT_PART_EDITOR_DATA } from '@/stores/partEditorStore'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'
import { installPointerEventStub } from '@/testing/pointerEventStub'
import { getSectionClipPlane, isSectionClippingActive } from '@/viewport/sectionClipping'
import { SECTION_HANDLE_KEY, SECTION_PITCH_RING_KEY, SECTION_YAW_RING_KEY } from '@/viewport/sectionHandle'
import Viewport from '@/components/Viewport'

const h = vi.hoisted(() => {
  const domElement = document.createElement('canvas')
  domElement.width = 800
  domElement.height = 600
  Object.defineProperty(domElement, 'clientWidth', { value: 800 })
  Object.defineProperty(domElement, 'clientHeight', { value: 600 })
  Object.defineProperty(domElement, 'getBoundingClientRect', {
    value: () => ({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON() { return {} } }),
  })
  return {
    camera: null as unknown as THREE.OrthographicCamera,
    gl: { domElement, localClippingEnabled: false, toneMappingExposure: 1 },
    // No frame is ever drawn here: the pick answers from what is registered.
    scene: {} as unknown as THREE.Scene,
    invalidate: vi.fn(),
  }
})

installPointerEventStub('mouse')

vi.mock('@react-three/fiber', () => {
  const state = () => ({
    camera: h.camera,
    gl: h.gl,
    scene: h.scene,
    invalidate: h.invalidate,
    size: { width: 800, height: 600 },
  })
  return {
    Canvas: ({ children, onCreated }: { children: React.ReactNode; onCreated?: (s: unknown) => void }) => {
      useEffect(() => { onCreated?.({ gl: h.gl, scene: h.scene }) }, [onCreated])
      return <div>{children}</div>
    },
    useFrame: () => {},
    useThree: (selector?: (s: Record<string, unknown>) => unknown) => {
      const current = state()
      return selector ? selector(current) : current
    },
  }
})

vi.mock('@react-three/drei', () => ({
  Environment: () => null,
  Html: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Line: () => null,
  Text: () => null,
  OrthographicCamera: () => null,
}))
vi.mock('@/picking/IdPickingDriver', () => ({ default: () => null }))
vi.mock('@/components/Viewport/FeatureHandles', () => ({ default: () => null }))
vi.mock('@/components/Viewport/ScreenArrow', () => ({ default: () => null, TIP: 40 }))
vi.mock('@/components/Viewport/GizmoRing', () => ({ default: () => null }))
vi.mock('@/components/Viewport/SectionOutline', () => ({ default: () => <i data-testid="section-outline" /> }))
vi.mock('@/components/Geometry3D/SectionOverlapCap', () => ({ default: () => null }))
vi.mock('@/components/Viewport/SceneProbeDriver', () => ({ default: () => null }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1, __esModule: true }))
vi.mock('@/components/Viewport/OriginMarker', () => ({ default: () => null }))
vi.mock('@/components/Viewport/ReferencePlane', () => ({ default: () => null }))
vi.mock('@/components/Viewport/UserDefinedPlane', () => ({ default: () => null }))
vi.mock('@/components/Viewport/PlaneVisual', () => ({ PlaneSurface: () => null, PlaneLabel: () => null }))
vi.mock('@/components/Viewport/HelixCurve', () => ({ default: () => null }))
vi.mock('@/components/Geometry3D', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Geometry3D/Part3D', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/Geometry3D/PreviewEdgeOverlay', () => ({ default: () => null, __esModule: true }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/components/dialogs/ContextMenuDialog', () => ({ default: () => null, __esModule: true }))

const HANDLE_KEYS = [SECTION_HANDLE_KEY, SECTION_PITCH_RING_KEY, SECTION_YAW_RING_KEY]
const FACE_KEY = '?04;face'
const arrowHit: ResolvedHit = { id: 1, layer: FEATURE_HANDLE_LAYER_NAME, entityKey: SECTION_HANDLE_KEY, distancePx: 0 }
const faceHit: ResolvedHit = { id: 2, layer: FACE_LAYER_NAME, entityKey: FACE_KEY, distancePx: 0 }

describe('hiding the section controls in the part viewport', () => {
  let pipeline: IdPipeline

  const registered = () => HANDLE_KEYS.filter(key => (
    pipeline.registry.lookupKey(FEATURE_HANDLE_LAYER_NAME, key) !== undefined
  ))
  const press = () => act(() => {
    h.gl.domElement.dispatchEvent(new PointerEvent('pointerdown', {
      pointerId: 1, isPrimary: true, button: 0, clientX: 400, clientY: 300, bubbles: true, cancelable: true,
    }))
  })
  const release = () => act(() => {
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, button: 0, clientX: 400, clientY: 300 }))
    h.gl.domElement.dispatchEvent(new MouseEvent('click', { button: 0, clientX: 400, clientY: 300, bubbles: true }))
  })

  beforeEach(() => {
    h.camera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
    h.camera.position.set(20, 20, 100)
    h.camera.updateProjectionMatrix()
    pipeline = new IdPipeline({ width: 800, height: 600 })
    // The arrow lies over the face for as long as it is registered.
    pipeline.resolveSync = vi.fn(() => (registered().includes(SECTION_HANDLE_KEY) ? arrowHit : faceHit))
    setLivePipeline(pipeline)
    usePartEditorStore.setState({ ...DEFAULT_PART_EDITOR_DATA })
    useSketchEditorStore.setState({
      activeTool: null, drag: null, dragPending: null, isPointerDown: false,
      hoveredSelectionId: null, normalSelection: new Set(),
    })
    useEditorState.setState({ activeSketchFeatureId: null, editingFeatureId: null })
    useSectionStore.setState({ ...DEFAULT_SECTION_STATE, enabled: true, offset: 6, flipped: true })
  })

  afterEach(() => {
    cleanup()
    setLivePipeline(null)
    pipeline.dispose()
  })

  it('takes the gizmo out of the scene and the pick buffer and keeps the cut', async () => {
    render(<Viewport />)
    expect(registered()).toEqual(HANDLE_KEYS)
    expect(screen.queryByTestId('section-outline')).not.toBeNull()
    const plane = getSectionClipPlane().clone()
    pipeline.target.markClean()
    pipeline.resolveAsync = vi.fn().mockResolvedValue(arrowHit)
    await act(async () => {
      h.gl.domElement.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 400, clientY: 300, bubbles: true }))
      await Promise.resolve()
    })
    await waitFor(() => expect(useSketchEditorStore.getState().hoveredSelectionId).toBe(SECTION_HANDLE_KEY))

    act(() => useSectionStore.getState().closeControls())
    expect(registered()).toEqual([])
    expect(screen.queryByTestId('section-outline')).toBeNull()
    expect(isSectionClippingActive()).toBe(true)
    expect(getSectionClipPlane().equals(plane)).toBe(true)
    // The old pixels and the hover they lit are gone without a camera move.
    expect(pipeline.target.isDirty()).toBe(true)
    expect(useSketchEditorStore.getState().hoveredSelectionId).toBeNull()

    act(() => useSectionStore.getState().openControls())
    expect(registered()).toEqual(HANDLE_KEYS)
    expect(getSectionClipPlane().equals(plane)).toBe(true)
  })

  it('a press where the arrow stood reaches the face behind it', () => {
    render(<Viewport />)
    press()
    expect(useSketchEditorStore.getState().isPointerDown).toBe(true)
    release()
    expect([...useSketchEditorStore.getState().normalSelection]).toEqual([])

    act(() => useSectionStore.getState().closeControls())
    press()
    expect(useSketchEditorStore.getState().isPointerDown).toBe(false)
    release()
    expect([...useSketchEditorStore.getState().normalSelection]).toEqual([FACE_KEY])
    expect(useSectionStore.getState().offset).toBe(6)
  })
})
