import { useEffect, useRef, useState, type RefObject } from 'react'
import type * as THREE from 'three'
import { getLivePipeline, type ResolvedHit } from '@/picking'
import { effectiveAllowedLayers } from '@/registry/toolPickConfig'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { CONSTRAINT_TILE_ATTRIBUTE, tileHandedOn } from '@/components/Viewport/idDispatch/tilePointRoute'
import { PART_EDITOR_CONSUMED_LAYERS } from '@/components/Viewport/idDispatch/useIdBufferPointerDispatch'

/** The constraint tile under the pointer, and whether it takes the click. */
interface TileOnTop {
  name: string
  takesClick: boolean
}

interface PointerSpot {
  x: number
  y: number
  tile: TileOnTop | null
}

function tileOnTop(tile: Element | null, takesClick: boolean): TileOnTop | null {
  return tile ? { name: tile.getAttribute('aria-label') ?? '', takesClick } : null
}

interface PipelineStatus {
  dirty: boolean
  reason: string | null
  renders: number
  latched: readonly string[]
}

/**
 * What the pick pass would answer under the cursor, in words.
 *
 * The ID overlay shows that a mark EXISTS; it cannot say which entity a pixel
 * belongs to, whether the buffer was readable at that instant, or which of
 * several candidates the click would take. Those are the three things every
 * "this cannot be selected" report actually turns on, and without them the only
 * way to find out has been to screenshot the buffer and count pixels by hand.
 *
 * So this runs the SAME resolve the click runs -- same pipeline, same window,
 * same allowed-layer filter for the active tool -- and prints the whole
 * candidate list. A missing entity, an entity that resolves but ranks below
 * something unexpected, and a buffer that was mid-rebuild all look different
 * here, where in the viewport they all look like nothing happening.
 *
 * One deliberate difference: a dimension label's text hits through its rendered
 * DOM box before the ID buffer is read (picking/dimensionLabelDom), so the
 * readout is silent over a label even though a click there would reach it. It
 * is a debug view of the buffer, not of the dispatch's full decision.
 *
 * A constraint tile is such a DOM box too, but it can hide a point the user is
 * aiming at, so the readout follows the pointer over it and says who takes the
 * click there. It reads that from the event's own path: an event the tile kept
 * bubbles from the tile, one it handed on arrives at the canvas.
 *
 * Mounted beside the Canvas (not inside it) while the collision debug view is
 * on. Dev affordance only: it neither reads nor writes any interaction state.
 */
export default function IdPickReadout({ glRef }: { glRef: RefObject<THREE.WebGLRenderer | null> }) {
  const [hits, setHits] = useState<ResolvedHit[]>([])
  const [tile, setTile] = useState<TileOnTop | null>(null)
  const [note, setNote] = useState('move the cursor over the viewport')
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  // The pipeline state that explains a missing highlight: a dirty buffer nulls
  // every resolve, a latched layer is skipped, and the render count says whether
  // frames are arriving at all. Captured per move, beside the resolve it explains.
  const [status, setStatus] = useState<PipelineStatus | null>(null)
  // rAF-coalesced like the hover dispatcher's: a resolve is a blocking
  // readback, and a high-rate pointer would otherwise stall the frame on every
  // move just to keep a debug panel current.
  const frame = useRef(0)
  const queued = useRef<PointerSpot | null>(null)

  useEffect(() => {
    let canvas: HTMLCanvasElement | null = null
    let attachFrame = 0

    const run = ({ x: clientX, y: clientY, tile: onTop }: PointerSpot) => {
      setTile(onTop)
      const gl = glRef.current
      const pipeline = getLivePipeline()
      if (!gl || !pipeline || !canvas) { setNote('no live pipeline'); setHits([]); setStatus(null); return }
      setStatus({
        dirty: pipeline.isDirty(),
        reason: pipeline.getLastDirtyReason(),
        renders: pipeline.getRenderCount(),
        latched: pipeline.getLatchedLayers(),
      })
      const rect = canvas.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return
      const px = {
        x: (clientX - rect.left) * (canvas.width / rect.width),
        y: (clientY - rect.top) * (canvas.height / rect.height),
      }
      setCursor(px)
      // Reported rather than hidden: a dirty buffer makes every resolve answer
      // null, which is indistinguishable from empty space at the call site and
      // is exactly the state a mid-rebuild click lands in.
      if (pipeline.isDirty()) { setNote('id buffer DIRTY -- every resolve returns null'); setHits([]); return }
      const tool = useSketchEditorStore.getState().activeTool
      const layers = effectiveAllowedLayers(PART_EDITOR_CONSUMED_LAYERS, tool)
      const all = pipeline.resolveAllSync(gl, px, { allowedLayers: layers })
      setHits(all)
      setNote(all.length === 0 ? 'nothing in the pick disc' : `tool=${tool ?? 'idle'}`)
    }

    const follow = (spot: PointerSpot) => {
      if (frame.current !== 0) { queued.current = spot; return }
      run(spot)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0
        const q = queued.current
        queued.current = null
        if (q) run(q)
      })
    }
    const onMove = (e: PointerEvent) => {
      follow({ x: e.clientX, y: e.clientY, tile: tileOnTop(tileHandedOn(e), false) })
    }
    const onTileMove = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target.closest(`[${CONSTRAINT_TILE_ATTRIBUTE}]`) : null
      if (target) follow({ x: e.clientX, y: e.clientY, tile: tileOnTop(target, true) })
    }

    // The overlay can be switched on before the renderer and its ID pipeline
    // are attached. Poll for the canvas rather than silently attaching to
    // nothing, the same way the pointer dispatcher does.
    const tryAttach = () => {
      const el = glRef.current?.domElement ?? null
      if (!el) { attachFrame = requestAnimationFrame(tryAttach); return }
      canvas = el
      canvas.addEventListener('pointermove', onMove)
    }
    tryAttach()
    window.addEventListener('pointermove', onTileMove)

    return () => {
      if (attachFrame) cancelAnimationFrame(attachFrame)
      canvas?.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointermove', onTileMove)
      if (frame.current) cancelAnimationFrame(frame.current)
      frame.current = 0
      queued.current = null
    }
  }, [glRef])

  return (
    <div style={PANEL}>
      <div style={HEAD}>
        pick readout
        {cursor && <span style={DIM}> @ {cursor.x.toFixed(1)}, {cursor.y.toFixed(1)} device px</span>}
      </div>
      <div style={DIM}>{note}</div>
      {tile && (
        <div style={tile.takesClick ? WINNER : ROW}>
          {tile.takesClick ? `tile on top: ${tile.name}` : `sketch point wins over tile: ${tile.name}`}
        </div>
      )}
      {status && (
        <div style={DIM}>
          {`dirty: ${status.dirty} | last: ${status.reason ?? 'none'} `
            + `| renders: ${status.renders} `
            + `| latched: ${status.latched.length > 0 ? status.latched.join(', ') : 'none'}`}
        </div>
      )}
      {hits.map((h, i) => (
        <div key={`${h.id}:${h.entityKey}`} style={i === 0 && !tile?.takesClick ? WINNER : ROW}>
          {i === 0 && !tile?.takesClick ? '> ' : '  '}#{h.id} {h.layer} d={h.distancePx.toFixed(2)}
          <div style={KEY}>{h.entityKey}</div>
        </div>
      ))}
    </div>
  )
}

const PANEL: React.CSSProperties = {
  // Centred: the navigator covers the left edge and the open feature's panel the
  // right one. The fixed width keeps it from jumping with its content.
  position: 'absolute', top: 8, left: '50%', transform: 'translateX(-50%)', zIndex: 20,
  width: 420, maxWidth: '100%', boxSizing: 'border-box', maxHeight: '60%', overflowY: 'auto',
  padding: '6px 8px', borderRadius: 4, pointerEvents: 'none',
  background: 'rgba(0,0,0,0.72)', color: '#e0e0e0',
  font: '12px/1.45 ui-monospace, monospace', whiteSpace: 'pre-wrap',
}
const HEAD: React.CSSProperties = { fontWeight: 700, marginBottom: 2 }
const DIM: React.CSSProperties = { color: '#9e9e9e' }
const ROW: React.CSSProperties = { marginTop: 3 }
const WINNER: React.CSSProperties = { marginTop: 3, color: '#81c784' }
const KEY: React.CSSProperties = { color: '#90caf9', paddingLeft: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }
