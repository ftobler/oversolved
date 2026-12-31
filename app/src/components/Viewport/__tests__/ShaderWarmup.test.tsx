// The component is a thin shell: it warms the open stages once the viewport's
// refs are live, forwards the Phase 2 intent to the runner, and releases every
// handle on unmount.
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render } from '@testing-library/react'
import * as THREE from 'three'
import ShaderWarmup from '@/components/Viewport/ShaderWarmup'

const h = vi.hoisted(() => {
  const handles: { dispose: ReturnType<typeof vi.fn> }[] = []
  const listeners: ((stage: string) => void)[] = []
  const unsubscribed = { count: 0 }
  return {
    handles,
    listeners,
    unsubscribed,
    run: vi.fn((_gl: unknown, _camera: unknown, _scene: unknown, _build: unknown, _opts: { stage: string; target: string }) => {
      const handle = { done: Promise.resolve(), dispose: vi.fn() }
      handles.push(handle)
      return handle
    }),
    subscribe: vi.fn((listener: (stage: string) => void) => {
      listeners.push(listener)
      return () => {
        unsubscribed.count++
        listeners.splice(listeners.indexOf(listener), 1)
      }
    }),
    build: vi.fn((kind: string, stage: string) => ({ kind, stage })),
  }
})

vi.mock('@/components/Viewport/shaderWarmup', () => ({
  buildWarmupSet: h.build,
  runWarmup: h.run,
  subscribeWarmupStages: h.subscribe,
}))

function refs(present: boolean) {
  return {
    glRef: { current: (present ? {} : null) as unknown as THREE.WebGLRenderer | null },
    sceneRef: { current: (present ? {} : null) as unknown as THREE.Scene | null },
    cameraRef: { current: (present ? {} : null) as unknown as THREE.Camera | null },
  }
}

describe('ShaderWarmup', () => {
  beforeEach(() => {
    h.run.mockClear()
    h.subscribe.mockClear()
    h.build.mockClear()
    h.handles.length = 0
    h.listeners.length = 0
    h.unsubscribed.count = 0
  })

  it('warms the open stages for a part once the refs are live', () => {
    const view = render(<ShaderWarmup kind="part" {...refs(true)} ready={1} />)
    expect(h.run).toHaveBeenCalledTimes(3)
    expect(h.run.mock.calls.map(call => call[4].stage)).toEqual(['load', 'hover', 'sketch'])
    for (const call of h.run.mock.calls) {
      expect(call[4].target).toBe('presenter')
      // A builder, not a built set: nothing is allocated at request time.
      expect(typeof call[3]).toBe('function')
    }
    expect(h.build).not.toHaveBeenCalled()
    for (const call of h.run.mock.calls) (call[3] as () => unknown)()
    expect(h.build.mock.calls.map(call => call[1])).toEqual(['load', 'hover', 'sketch'])
    for (const call of h.build.mock.calls) expect(call[0]).toBe('part')
    view.unmount()
  })

  it('warms the assembly against the presenter and never asks for a sketch stage', () => {
    const view = render(<ShaderWarmup kind="assembly" {...refs(true)} ready={1} />)
    expect(h.run).toHaveBeenCalledTimes(2)
    expect(h.run.mock.calls.map(call => call[4].stage)).toEqual(['load', 'hover'])
    for (const call of h.run.mock.calls) expect(call[4].target).toBe('presenter')
    view.unmount()
  })

  it('does nothing while the renderer refs are empty', () => {
    const view = render(<ShaderWarmup kind="part" {...refs(false)} ready={0} />)
    expect(h.run).not.toHaveBeenCalled()
    view.unmount()
  })

  it('warms a requested Phase 2 stage through its builder', () => {
    const view = render(<ShaderWarmup kind="part" {...refs(true)} ready={1} />)
    act(() => {
      for (const listener of [...h.listeners]) listener('section')
    })
    expect(h.run).toHaveBeenCalledTimes(4)
    expect(h.run.mock.calls[3][4].stage).toBe('section')
    // The request itself built nothing; the builder the runner got is what
    // allocates the section manifest.
    expect(h.build).not.toHaveBeenCalled()
    const buildSection = h.run.mock.calls[3][3] as () => unknown
    buildSection()
    expect(h.build).toHaveBeenLastCalledWith('part', 'section')
    view.unmount()
  })

  it('warms once across repeated readiness ticks', () => {
    const stable = refs(true)
    const view = render(<ShaderWarmup kind="part" {...stable} ready={1} />)
    expect(h.run).toHaveBeenCalledTimes(3)
    view.rerender(<ShaderWarmup kind="part" {...stable} ready={7} />)
    expect(h.run).toHaveBeenCalledTimes(3)
    view.unmount()
  })

  it('disposes every handle and unsubscribes on unmount', () => {
    const view = render(<ShaderWarmup kind="part" {...refs(true)} ready={1} />)
    expect(h.handles).toHaveLength(3)
    view.unmount()
    for (const handle of h.handles) expect(handle.dispose).toHaveBeenCalledTimes(1)
    expect(h.unsubscribed.count).toBe(1)
  })
})
