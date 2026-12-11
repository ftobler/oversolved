import { useEffect, useId, useRef, useState } from 'react'
import * as THREE from 'three'
import {
  GIZMO_PAD, GIZMO_STYLE, HOME_CENTER, type GizmoRequest, type Pv, type Hit, computeGizmoHit, gizmoRequestFor,
} from '@/components/misc/CubeGizmo.utils'
import { TIP_SHOW_DELAY_MS } from '@/components/shared/tooltipText'

// ─── Canvas overlay component ───

interface CubeGizmoCanvasProps {
  canvasRef: React.RefObject<HTMLCanvasElement | null>
  pvRef: React.MutableRefObject<Pv[]>
  hoverRef: React.MutableRefObject<Hit | null>
  snapRef: React.MutableRefObject<GizmoRequest | null>
  cameraRef: React.MutableRefObject<THREE.Camera | null>
  // The viewport draws on demand, and this HUD canvas is painted from the
  // render loop (SceneController's useFrame). Hover and snap both change what
  // that frame would draw while touching nothing React can see, so each asks
  // for a frame through here.
  onRequestRender?: () => void
  // The Home region, called straight from the click. It is deliberately not a
  // GizmoRequest: the camera controller knows the camera, not the parts a fit
  // has to measure, so the owning viewport supplies the action.
  onHome?: () => void
}

export function CubeGizmoCanvas({ canvasRef, pvRef, hoverRef, snapRef, cameraRef, onRequestRender, onHome }: CubeGizmoCanvasProps) {
  // The tip's anchor in client px, or null. Hover otherwise lives in a ref
  // because the draw loop reads it; the tip is the one hover fact React has to
  // render, so it is set once the hover has lasted and never per pointermove.
  const [homeTip, setHomeTip] = useState<{ x: number; y: number } | null>(null)
  const tipTimer = useRef<number | undefined>(undefined)
  // Names the tip so the canvas can describe itself with it while it is open.
  const tipId = useId()

  // A pointer that sweeps across the corner, or a canvas unmounted mid-wait,
  // must not leave a timer that opens a tip over nothing.
  useEffect(() => () => window.clearTimeout(tipTimer.current), [])

  function coords(e: React.MouseEvent<HTMLCanvasElement>) {
    const el = canvasRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    // Canvas px to cube-square coordinates, the space every hit-test uses.
    return { x: e.clientX - rect.left - GIZMO_PAD, y: e.clientY - rect.top - GIZMO_PAD }
  }

  // The drawn hover state is exactly the hit's type and index (drawCubeGizmo's
  // own comparison), so a move that stays on the same face is not a reason to
  // draw a frame: without this, grazing the cube would redraw the whole scene
  // and the pick buffer per pointermove.
  function hoverIdentity(hit: Hit | null): string | null {
    return hit ? `${hit.type}:${hit.index}` : null
  }

  function syncHomeTip(prev: Hit | null, next: Hit | null) {
    if (next?.type === 'home') {
      const el = canvasRef.current
      if (prev?.type === 'home' || !el) return
      // Anchored to the glyph, not the pointer: the tip must not chase the
      // cursor across the region.
      const rect = el.getBoundingClientRect()
      const anchor = {
        x: rect.left + GIZMO_PAD + HOME_CENTER.x,
        y: rect.top + GIZMO_PAD + HOME_CENTER.y,
      }
      // The same wait the app's other tips use: a pointer crossing the corner
      // on its way to the cube must not flash the label.
      window.clearTimeout(tipTimer.current)
      tipTimer.current = window.setTimeout(() => setHomeTip(anchor), TIP_SHOW_DELAY_MS)
    } else if (prev?.type === 'home') {
      window.clearTimeout(tipTimer.current)
      setHomeTip(null)
    }
  }

  function onMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    const pos = coords(e)
    if (!pos || !cameraRef.current || pvRef.current.length === 0) return
    const prev = hoverRef.current
    const next = computeGizmoHit(pos.x, pos.y, pvRef.current, cameraRef.current)
    const changed = hoverIdentity(next) !== hoverIdentity(prev)
    hoverRef.current = next
    if (canvasRef.current)
      canvasRef.current.style.cursor = next ? 'pointer' : 'default'
    syncHomeTip(prev, next)
    if (changed) onRequestRender?.()
  }

  function onMouseLeave() {
    const hadHover = hoverRef.current !== null
    hoverRef.current = null
    if (canvasRef.current) canvasRef.current.style.cursor = 'default'
    window.clearTimeout(tipTimer.current)
    setHomeTip(null)
    if (hadHover) onRequestRender?.()
  }

  function onClick(e: React.MouseEvent<HTMLCanvasElement>) {
    const pos = coords(e)
    if (!pos || !cameraRef.current || pvRef.current.length === 0) return
    const hit = computeGizmoHit(pos.x, pos.y, pvRef.current, cameraRef.current)
    if (!hit) return
    if (hit.type === 'home') {
      // No snap request: the viewport frames the content itself.
      onHome?.()
      return
    }
    snapRef.current = gizmoRequestFor(hit)
    onRequestRender?.()
  }

  return (
    <>
      <canvas
        ref={canvasRef}
        style={GIZMO_STYLE}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
        // The Home control has no DOM element of its own to name; while its tip
        // is open the canvas it lives on is described by it.
        aria-label="Orientation cube"
        aria-describedby={homeTip ? tipId : undefined}
        // This canvas is stacked inside the viewport pane, whose container-level
        // handlers open a rubber band and a click gesture on any left press. A press
        // aimed at the cube belongs to the cube: letting it bubble opens a box drag
        // from under the widget, and (before the capture was deferred) swallowed this
        // canvas's own click outright. Same guard ContextMenuDialog applies.
        onPointerDown={e => e.stopPropagation()}
        onPointerUp={e => e.stopPropagation()}
        onClick={e => { e.stopPropagation(); onClick(e) }}
      />
      {homeTip && (
        // The shared tooltip chip, placed by the hover rather than by a DOM
        // anchor: a canvas has no per-region element for TooltipLayer to hang a
        // tip on. The offset hangs it to the left of the glyph, since the view
        // options button sits directly above the cube.
        <div
          id={tipId}
          className="tooltip-tip gizmo-home-tip"
          role="tooltip"
          style={{ left: homeTip.x, top: homeTip.y }}
        >
          <span>Home</span>
        </div>
      )}
    </>
  )
}
