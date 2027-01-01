import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render } from '@testing-library/react'
import * as THREE from 'three'
import { MsaaRender } from '@/components/Viewport/MsaaRender'
import { MsaaPresenter, presentFrame } from '@/components/Viewport/msaaPresenter'
import { getModelBoundingBoxExtent } from '@/components/Viewport/viewportPlaneSizing'
import { useSectionStore } from '@/stores/sectionStore'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { usePartEditorStore } from '@/stores/partEditorStore'

// MsaaRender's contract with R3F: it claims the frame with a positive useFrame
// priority (which is what stops R3F's own gl.render), draws through a presenter
// it registers for the renderer, and asks for a frame once that presenter
// exists so a demand-mode viewport does not keep a frame drawn without it.

const h = vi.hoisted(() => ({
  frame: null as ((state: { gl: unknown; scene: unknown; camera: unknown }) => void) | null,
  priority: undefined as number | undefined,
  invalidate: vi.fn(),
  gl: null as unknown,
}))

vi.mock('@react-three/fiber', () => ({
  useFrame: (cb: typeof h.frame, priority?: number) => { h.frame = cb; h.priority = priority },
  useThree: (selector: (s: Record<string, unknown>) => unknown) => selector({ gl: h.gl, invalidate: h.invalidate }),
}))
vi.mock('@/components/Viewport/viewportPlaneSizing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/Viewport/viewportPlaneSizing')>()
  return { ...actual, getModelBoundingBoxExtent: vi.fn(actual.getModelBoundingBoxExtent) }
})
const extentSpy = vi.mocked(getModelBoundingBoxExtent)

const scene = new THREE.Scene()
const camera = new THREE.OrthographicCamera()

beforeEach(() => {
  h.frame = null
  h.priority = undefined
  h.invalidate.mockClear()
  h.gl = { render: vi.fn() }
  extentSpy.mockClear()
  // The gates read shared stores; a test that flips one must not leak it.
  useViewOptionsStore.setState({ ambient_occlusion: false, shading: true, zebra: false, curvature: false })
  useSectionStore.setState({ enabled: false, resolved: false, capturing: false })
  usePartEditorStore.setState({ parts: {} })
})

describe('MsaaRender', () => {
  it('takes over the render with a positive frame priority', () => {
    render(<MsaaRender />)
    expect(h.priority).toBeGreaterThan(0)
  })

  it('draws each frame through its presenter and asks for one once that presenter exists', () => {
    const spy = vi.spyOn(MsaaPresenter.prototype, 'render').mockImplementation(() => {})
    render(<MsaaRender />)

    expect(h.invalidate).toHaveBeenCalledOnce()
    h.frame!({ gl: h.gl, scene, camera })
    expect(spy).toHaveBeenCalledWith(h.gl, scene, camera)
    expect((h.gl as { render: ReturnType<typeof vi.fn> }).render).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it('registers the presenter for one-off frames and unhooks and disposes it on unmount', () => {
    const renderSpy = vi.spyOn(MsaaPresenter.prototype, 'render').mockImplementation(() => {})
    const disposeSpy = vi.spyOn(MsaaPresenter.prototype, 'dispose')
    const gl = h.gl as THREE.WebGLRenderer
    const view = render(<MsaaRender />)

    presentFrame(gl, scene, camera)
    expect(renderSpy).toHaveBeenCalledOnce()

    view.unmount()
    expect(disposeSpy).toHaveBeenCalledOnce()
    presentFrame(gl, scene, camera)
    expect(gl.render).toHaveBeenCalledWith(scene, camera)
    renderSpy.mockRestore()
    disposeSpy.mockRestore()
  })

  it('registers the assembly presenter for one-off presentFrame draws too', () => {
    const renderSpy = vi.spyOn(MsaaPresenter.prototype, 'render').mockImplementation(() => {})
    const gl = h.gl as THREE.WebGLRenderer
    const view = render(<MsaaRender kind="assembly" />)

    presentFrame(gl, scene, camera)
    expect(renderSpy).toHaveBeenCalledOnce()
    view.unmount()
    renderSpy.mockRestore()
  })

  it('gates AO on the resolved section, the same flag the body material reads', () => {
    // The present gate and the Part3D gate must agree: while the section is
    // enabled but its plane has not resolved, the body does not sample AO, so
    // the presenter must not claim AO is active either.
    const spy = vi.spyOn(MsaaPresenter.prototype, 'render').mockImplementation(() => {})
    useViewOptionsStore.setState({ ambient_occlusion: true })
    useSectionStore.setState({ enabled: true, resolved: false })
    const view = render(<MsaaRender />)

    h.frame!({ gl: h.gl, scene, camera })
    const presenter = spy.mock.instances[0] as unknown as MsaaPresenter
    expect(presenter.aoActive).toBe(true)
    expect(presenter.aoEnabled).toBe(true)

    act(() => { useSectionStore.setState({ resolved: true }) })
    h.frame!({ gl: h.gl, scene, camera })
    expect(presenter.aoActive).toBe(false)
    // The option itself is still on, so the pass stays allocated.
    expect(presenter.aoEnabled).toBe(true)

    view.unmount()
    spy.mockRestore()
  })

  it('keeps AO off and reads no part geometry for the extent in assembly mode', () => {
    const spy = vi.spyOn(MsaaPresenter.prototype, 'render').mockImplementation(() => {})
    useViewOptionsStore.setState({ ambient_occlusion: true, shading: true, zebra: true, curvature: true })
    useSectionStore.setState({ enabled: false, resolved: true, capturing: false })
    usePartEditorStore.setState({
      parts: {
        body1: {
          id: 'body1',
          created_by: 'p1',
          modified_by: [],
          mesh: { vertices: new Float32Array([0, 0, 0, 5, 0, 0, 0, 5, 0]), faces: new Uint32Array([0, 1, 2]) },
        } as never,
      },
    })
    extentSpy.mockClear()
    const view = render(<MsaaRender kind="assembly" />)

    expect(extentSpy).not.toHaveBeenCalled()
    h.frame!({ gl: h.gl, scene, camera })
    const presenter = spy.mock.instances[0] as unknown as MsaaPresenter
    expect(presenter.aoEnabled).toBe(false)
    expect(presenter.aoActive).toBe(false)
    // The placeholder extent is not the part editor's measured radius.
    expect(presenter.modelExtent).toBe(0)

    view.unmount()
    spy.mockRestore()
  })

  it('keeps AO resolution and extent measurement in part mode', () => {
    const spy = vi.spyOn(MsaaPresenter.prototype, 'render').mockImplementation(() => {})
    useViewOptionsStore.setState({ ambient_occlusion: true, shading: true, zebra: false, curvature: false })
    useSectionStore.setState({ enabled: true, resolved: false, capturing: false })
    const parts = {
      body1: {
        id: 'body1',
        created_by: 'p1',
        modified_by: [],
        mesh: { vertices: new Float32Array([0, 0, 0, 5, 0, 0, 0, 5, 0]), faces: new Uint32Array([0, 1, 2]) },
      } as never,
    }
    usePartEditorStore.setState({ parts })
    extentSpy.mockClear()
    const view = render(<MsaaRender />)

    expect(extentSpy).toHaveBeenCalledWith(parts)
    h.frame!({ gl: h.gl, scene, camera })
    const presenter = spy.mock.instances[0] as unknown as MsaaPresenter
    expect(presenter.aoEnabled).toBe(true)
    expect(presenter.aoActive).toBe(true)
    expect(presenter.modelExtent).toBeGreaterThan(0)

    view.unmount()
    spy.mockRestore()
  })

  it('applies the presenter stencil on section toggles and after a rebuilt presenter', () => {
    const stencilSpy = vi.spyOn(MsaaPresenter.prototype, 'setStencil')
    const presented: MsaaPresenter[] = []
    const renderSpy = vi.spyOn(MsaaPresenter.prototype, 'render').mockImplementation(function (this: MsaaPresenter) {
      presented.push(this)
    })
    useSectionStore.setState({ enabled: true, resolved: true, capturing: false })
    const view = render(<MsaaRender kind="assembly" />)

    expect(stencilSpy).toHaveBeenLastCalledWith(true)
    act(() => { useSectionStore.setState({ enabled: false }) })
    expect(stencilSpy).toHaveBeenLastCalledWith(false)
    act(() => { useSectionStore.setState({ enabled: true }) })
    expect(stencilSpy).toHaveBeenLastCalledWith(true)

    // A rebuilt presenter (StrictMode, a new renderer) starts without a
    // stencil; the effect must re-apply the boolean to the fresh one.
    h.gl = { render: vi.fn() }
    view.rerender(<MsaaRender kind="assembly" />)
    h.frame!({ gl: h.gl, scene, camera })
    expect(presented).toHaveLength(1)
    expect(presented[0].hasStencil()).toBe(true)

    view.unmount()
    stencilSpy.mockRestore()
    renderSpy.mockRestore()
  })
})
