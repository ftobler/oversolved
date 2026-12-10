import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, fireEvent, act } from '@testing-library/react'
import * as THREE from 'three'
import { createRef } from 'react'
import { CubeGizmoCanvas } from '@/components/misc/CubeGizmo'
import { GIZMO_INSET, GIZMO_PAD, GIZMO_SIZE, HOME_CENTER, ROLL_CENTER, ROLL_STEP } from '@/components/misc/CubeGizmo.utils'
import { TIP_SHOW_DELAY_MS } from '@/components/shared/tooltipText'
import type { GizmoRequest, Pv, Hit } from '@/components/misc/CubeGizmo.utils'

// Pointer events are canvas px; the canvas overhangs the cube square by
// GIZMO_PAD, so the cube centre sits that far in from the canvas corner.
const CENTER_PX = GIZMO_SIZE / 2 + GIZMO_PAD

// The gizmo overlay is a plain <canvas> with DOM handlers; it owns no R3F scene,
// so it is unit testable in isolation (the "delete the Viewport, logic still
// passes" rule). computeGizmoHit ignores its pv argument, so a single dummy
// entry satisfies the not-yet-drawn-frame guard while still passing the length
// check.

const identityCamera = () => {
  const cam = new THREE.Camera()
  cam.quaternion.identity()
  return cam
}

function mount(onRequestRender?: () => void, onHome?: () => void) {
  const canvasRef = createRef<HTMLCanvasElement>()
  const pvRef = { current: [{ sx: 1, sy: 1, z: 0 }] as Pv[] }  // non-empty passes the guard
  const hoverRef = { current: null as Hit | null }
  const snapRef = { current: null as GizmoRequest | null }
  const cameraRef = { current: identityCamera() as THREE.Camera | null }

  // A React ancestor stands in for the viewport pane, whose container-level
  // handlers would otherwise open a band and a click gesture from a press that
  // bubbles up out of the gizmo canvas. stopPropagation only halts React's
  // synthetic bubbling, so the ancestor uses React handlers too.
  const onAncestorDown = vi.fn()
  const onAncestorUp = vi.fn()
  const onAncestorClick = vi.fn()

  const { container } = render(
    <div data-testid="ancestor" onPointerDown={onAncestorDown} onPointerUp={onAncestorUp} onClick={onAncestorClick}>
      <CubeGizmoCanvas
        canvasRef={canvasRef}
        pvRef={pvRef}
        hoverRef={hoverRef}
        snapRef={snapRef}
        cameraRef={cameraRef}
        onRequestRender={onRequestRender}
        onHome={onHome}
      />
    </div>,
  )
  canvasRef.current = container.querySelector('canvas') as HTMLCanvasElement
  return {
    container,
    canvas: canvasRef.current,
    canvasRef,
    pvRef,
    hoverRef,
    snapRef,
    cameraRef,
    ancestor: container.querySelector('[data-testid="ancestor"]') as HTMLElement,
    onAncestorDown,
    onAncestorUp,
    onAncestorClick,
  }
}

describe('CubeGizmo click writes the camera snap direction', () => {
  let m: ReturnType<typeof mount>
  beforeEach(() => { m = mount() })

  it('a click on the cube centre writes the faced direction into snapRef', () => {
    const C = CENTER_PX
    fireEvent.click(m.canvas, { clientX: C, clientY: C })
    const dir = m.snapRef.current
    expect(dir).toBeInstanceOf(THREE.Vector3)
    expect((dir as THREE.Vector3).x).toBeCloseTo(0)
    expect((dir as THREE.Vector3).y).toBeCloseTo(0)
    expect((dir as THREE.Vector3).z).toBeCloseTo(1)
  })

  it('a click on the 8 o\'clock arrow asks for a clockwise 15 degree roll', () => {
    // 7 o'clock on the arrow radius: the middle of the clockwise arrow.
    fireEvent.click(m.canvas, {
      clientX: GIZMO_PAD + ROLL_CENTER.x - 76 * Math.sin(Math.PI / 6),
      clientY: GIZMO_PAD + ROLL_CENTER.y + 76 * Math.cos(Math.PI / 6),
    })
    expect(m.snapRef.current).toEqual({ roll: ROLL_STEP })
  })

  it('a click outside the cube leaves snapRef untouched', () => {
    fireEvent.click(m.canvas, { clientX: 2, clientY: 2 })
    expect(m.snapRef.current).toBeNull()
  })

  it('a click with an empty pv buffer leaves snapRef untouched', () => {
    m.pvRef.current = []
    const C = CENTER_PX
    fireEvent.click(m.canvas, { clientX: C, clientY: C })
    expect(m.snapRef.current).toBeNull()
  })
})

describe('CubeGizmo owns its own gesture', () => {
  let m: ReturnType<typeof mount>

  beforeEach(() => {
    m = mount()
  })

  it('a pointerdown on the gizmo does not propagate to an ancestor listener', () => {
    fireEvent.pointerDown(m.canvas, { button: 0, pointerId: 1, isPrimary: true })
    expect(m.onAncestorDown).not.toHaveBeenCalled()
  })

  it('a pointerup on the gizmo does not propagate to an ancestor listener', () => {
    fireEvent.pointerUp(m.canvas, { button: 0, pointerId: 1, isPrimary: true })
    expect(m.onAncestorUp).not.toHaveBeenCalled()
  })

  it('a click on the gizmo does not propagate to an ancestor while still running its own handler', () => {
    const C = CENTER_PX
    fireEvent.click(m.canvas, { clientX: C, clientY: C })
    // Its own handler ran (snapRef set) yet the ancestor never saw the click.
    expect(m.snapRef.current).not.toBeNull()
    expect(m.onAncestorClick).not.toHaveBeenCalled()
  })
})

describe('CubeGizmo hover cursor', () => {
  let m: ReturnType<typeof mount>
  beforeEach(() => { m = mount() })

  it('mouse-move sets the pointer cursor on a hit and clears it on leave', () => {
    const C = CENTER_PX
    fireEvent.mouseMove(m.canvas, { clientX: C, clientY: C })
    expect(m.canvas.style.cursor).toBe('pointer')
    fireEvent.mouseLeave(m.canvas)
    expect(m.canvas.style.cursor).toBe('default')
  })
})

describe('CubeGizmo asks for its frame', () => {
  // The gizmo is painted from the render loop's useFrame (SceneController), and
  // the part viewport draws on demand: hover and snap change what that frame
  // would draw while touching nothing React can see, so each has to request a
  // frame itself.
  it('hover, leave and a snapping click each request a frame', () => {
    const onRequestRender = vi.fn()
    const m = mount(onRequestRender)
    const C = CENTER_PX

    fireEvent.mouseMove(m.canvas, { clientX: C, clientY: C })
    expect(onRequestRender).toHaveBeenCalledTimes(1)

    fireEvent.mouseLeave(m.canvas)
    expect(onRequestRender).toHaveBeenCalledTimes(2)

    fireEvent.click(m.canvas, { clientX: C, clientY: C })
    expect(onRequestRender).toHaveBeenCalledTimes(3)
  })

  it('a move that stays on the same face requests no second frame', () => {
    const onRequestRender = vi.fn()
    const m = mount(onRequestRender)
    const C = CENTER_PX

    fireEvent.mouseMove(m.canvas, { clientX: C, clientY: C })
    fireEvent.mouseMove(m.canvas, { clientX: C + 3, clientY: C + 3 })

    // Same face: the highlight did not change, so grazing the cube must not
    // redraw the scene and the pick buffer per pointermove.
    expect(onRequestRender).toHaveBeenCalledTimes(1)
  })

  it('a move off the cube requests the clear, but leaving an unhovered cube requests nothing', () => {
    const onRequestRender = vi.fn()
    const m = mount(onRequestRender)
    const C = CENTER_PX

    fireEvent.mouseMove(m.canvas, { clientX: C, clientY: C })
    fireEvent.mouseMove(m.canvas, { clientX: 3, clientY: 3 })
    expect(onRequestRender).toHaveBeenCalledTimes(2)

    onRequestRender.mockClear()
    fireEvent.mouseLeave(m.canvas)
    expect(onRequestRender).not.toHaveBeenCalled()
  })

  it('a click that hits nothing requests no frame', () => {
    const onRequestRender = vi.fn()
    const m = mount(onRequestRender)

    fireEvent.click(m.canvas, { clientX: 2, clientY: 2 })

    expect(onRequestRender).not.toHaveBeenCalled()
  })
})

describe('CubeGizmo home control', () => {
  const HOME_PX = { x: GIZMO_PAD + HOME_CENTER.x, y: GIZMO_PAD + HOME_CENTER.y }

  it('a click on the home region calls onHome once and writes no snap request', () => {
    const onHome = vi.fn()
    const m = mount(undefined, onHome)

    fireEvent.click(m.canvas, { clientX: HOME_PX.x, clientY: HOME_PX.y })

    expect(onHome).toHaveBeenCalledTimes(1)
    // A home press is not a camera snap: SceneController must not also turn.
    expect(m.snapRef.current).toBeNull()
  })

  it('a click on the home region starts no band or click gesture on the pane', () => {
    const onHome = vi.fn()
    const m = mount(undefined, onHome)

    fireEvent.pointerDown(m.canvas, { button: 0, pointerId: 1, isPrimary: true, clientX: HOME_PX.x, clientY: HOME_PX.y })
    fireEvent.pointerUp(m.canvas, { button: 0, pointerId: 1, isPrimary: true, clientX: HOME_PX.x, clientY: HOME_PX.y })
    fireEvent.click(m.canvas, { clientX: HOME_PX.x, clientY: HOME_PX.y })

    expect(onHome).toHaveBeenCalledTimes(1)
    expect(m.onAncestorDown).not.toHaveBeenCalled()
    expect(m.onAncestorUp).not.toHaveBeenCalled()
    expect(m.onAncestorClick).not.toHaveBeenCalled()
  })

  it('a click on home with no handler is inert', () => {
    const m = mount()
    fireEvent.click(m.canvas, { clientX: HOME_PX.x, clientY: HOME_PX.y })
    expect(m.snapRef.current).toBeNull()
  })

  it('shows the Home tip only after the shared hover delay, and drops it on leave', () => {
    vi.useFakeTimers()
    try {
      const m = mount()
      // Nonzero rect so the assertion below proves the anchor is placed in
      // client px, not in cube-square px.
      vi.spyOn(m.canvas, 'getBoundingClientRect').mockReturnValue({
        left: 100, top: 50, right: 0, bottom: 0, width: 0, height: 0, x: 100, y: 50, toJSON: () => ({}),
      } as DOMRect)
      const atHome = { clientX: 100 + HOME_PX.x, clientY: 50 + HOME_PX.y }

      fireEvent.mouseMove(m.canvas, atHome)
      // Same wait as every other tip in the app: sweeping across the corner
      // must not flash it.
      expect(m.container.querySelector('[role="tooltip"]')).toBeNull()
      act(() => { vi.advanceTimersByTime(TIP_SHOW_DELAY_MS) })

      const tip = m.container.querySelector('[role="tooltip"]')
      expect(tip?.textContent).toBe('Home')
      // Anchored to the glyph in client px, which is where the mocked canvas
      // rect plus the cube square's pad puts it.
      expect((tip as HTMLElement).style.left).toBe(`${100 + GIZMO_PAD + HOME_CENTER.x}px`)
      expect((tip as HTMLElement).style.top).toBe(`${50 + GIZMO_PAD + HOME_CENTER.y}px`)
      // The canvas names the tip while it is open.
      expect(m.canvas.getAttribute('aria-describedby')).toBe(tip?.id)
      expect(tip?.id).toBeTruthy()

      // Moving out of the region, still inside the canvas, drops it.
      fireEvent.mouseMove(m.canvas, { clientX: 100 + GIZMO_PAD + GIZMO_SIZE / 2, clientY: 50 + GIZMO_PAD + GIZMO_SIZE / 2 })
      expect(m.container.querySelector('[role="tooltip"]')).toBeNull()
      expect(m.canvas.hasAttribute('aria-describedby')).toBe(false)

      // And leaving the canvas after re-entering drops it as well.
      fireEvent.mouseMove(m.canvas, atHome)
      act(() => { vi.advanceTimersByTime(TIP_SHOW_DELAY_MS) })
      expect(m.container.querySelector('[role="tooltip"]')).not.toBeNull()
      fireEvent.mouseLeave(m.canvas)
      expect(m.container.querySelector('[role="tooltip"]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops a pending tip when the pointer leaves before the delay has passed', () => {
    vi.useFakeTimers()
    try {
      const m = mount()

      fireEvent.mouseMove(m.canvas, { clientX: HOME_PX.x, clientY: HOME_PX.y })
      fireEvent.mouseMove(m.canvas, { clientX: 3, clientY: 3 })
      act(() => { vi.advanceTimersByTime(TIP_SHOW_DELAY_MS * 2) })

      expect(m.container.querySelector('[role="tooltip"]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not re-request a frame for moves that stay within the home region', () => {
    const onRequestRender = vi.fn()
    const m = mount(onRequestRender)

    fireEvent.mouseMove(m.canvas, { clientX: HOME_PX.x, clientY: HOME_PX.y })
    fireEvent.mouseMove(m.canvas, { clientX: HOME_PX.x + 2, clientY: HOME_PX.y + 1 })

    expect(onRequestRender).toHaveBeenCalledTimes(1)
  })
})

describe('CubeGizmo sits in from the readout edge', () => {
  let m: ReturnType<typeof mount>
  beforeEach(() => { m = mount() })

  it('cancels the canvas overhang only down to GIZMO_INSET', () => {
    // The column right-aligns its children, so the margin is what places the
    // cube: -GIZMO_PAD alone put the cube square flush with the readout's edge.
    expect(m.canvas.style.marginRight).toBe(`${GIZMO_INSET - GIZMO_PAD}px`)
  })

  it('still hits the cube centre, since hit-tests measure from the canvas rect', () => {
    const C = CENTER_PX
    fireEvent.click(m.canvas, { clientX: C, clientY: C })
    const dir = m.snapRef.current
    expect(dir).toBeInstanceOf(THREE.Vector3)
    expect((dir as THREE.Vector3).z).toBeCloseTo(1)
  })
})

describe('CubeGizmo null guards', () => {
  let m: ReturnType<typeof mount>
  beforeEach(() => { m = mount() })

  it('a click with no camera leaves snapRef untouched', () => {
    m.cameraRef.current = null
    const C = CENTER_PX
    fireEvent.click(m.canvas, { clientX: C, clientY: C })
    expect(m.snapRef.current).toBeNull()
  })

  it('a mouse-move with no canvas leaves hoverRef null and the cursor default', () => {
    m.canvasRef.current = null
    const C = CENTER_PX
    fireEvent.mouseMove(m.canvas, { clientX: C, clientY: C })
    expect(m.hoverRef.current).toBeNull()
    expect(m.canvas.style.cursor).toBe('default')
  })
})
