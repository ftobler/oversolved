import { useEffect, useState } from 'react'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { Dot } from '@/components/Geometry3D/VertexDots'
import { OverlayHtml } from '@/components/Geometry3D/OverlayHtml'
import { DashedLine } from '@/components/Geometry3D/dimensions/primitives'
import { COLOR_ERROR, COLOR_HOVER, RENDER_ORDER_EDITING } from '@/components/Geometry3D/constants'
import type { Sketch, SketchFeature } from '@/types/cad'
import { initSketchSolver } from '@/kernel/features/sketch'
import { extensionHit, sketchCutsAvailable, type CurveEnd, type ExtensionHit } from '@/wasm-kernel/sketchCuts'
import { resolveExtendPreview, type ExtendPreview as ExtendPreviewState } from '@/tools/ExtendTool'

// The hits per entity end of one solved sketch. A solve produces a new object,
// so the cache follows it out without an explicit invalidation, and the hover
// moving along one curve never re-runs the query.
const HITS_CACHE = new WeakMap<Sketch, Map<string, ExtensionHit | null>>()

function cachedHit(solved: Sketch, entityId: string, end: CurveEnd): ExtensionHit | null {
  let perSketch = HITS_CACHE.get(solved)
  if (perSketch === undefined) {
    perSketch = new Map()
    HITS_CACHE.set(solved, perSketch)
  }
  const key = `${entityId}:${end}`
  if (!perSketch.has(key)) perSketch.set(key, extensionHit(solved, entityId, end))
  return perSketch.get(key) ?? null
}

function samePreview(a: ExtendPreviewState | null, b: ExtendPreviewState | null): boolean {
  if (a === null || b === null) return a === b
  const samePoint = (x: [number, number] | null, y: [number, number] | null) =>
    x === null || y === null ? x === y : x[0] === y[0] && x[1] === y[1]
  const sameEnd: (x: CurveEnd, y: CurveEnd) => boolean = (x, y) => x === y
  return a.featureId === b.featureId && a.entityId === b.entityId && sameEnd(a.end, b.end)
    && a.refusal === b.refusal && a.by === b.by && samePoint(a.to, b.to)
}

/** The extension for the hover, or the query's own error as a refusal: a
 *  refused query (a stale package, a trap) must not take the canvas down. */
function hitOrReason(solved: Sketch, entityId: string, end: CurveEnd) {
  try {
    return cachedHit(solved, entityId, end)
  } catch (e) {
    return { reason: `the extension query failed: ${e instanceof Error ? e.message : String(e)}` }
  }
}

/**
 * The extend tool's aim: resolves the preview from the hover (tools/ExtendTool
 * owns the rule) and publishes it for the click, then draws the continuation
 * it would add dashed in the hover colour, with a marker at the boundary and
 * the refusal sentence (including "no boundary along the extension") when the
 * click would do nothing.
 */
export function ExtendPreview({ featureId, activeFeatureId, feature, solved }: {
  featureId: string
  activeFeatureId?: string | null
  feature?: SketchFeature
  solved: Sketch
}) {
  const activeTool = useSketchEditorStore(s => s.activeTool)
  const hoveredSelectionId = useSketchEditorStore(s => s.hoveredSelectionId)
  const cursor = useSketchEditorStore(s => s.drawHover)
  const preview = useSketchEditorStore(s => s.extendPreview)
  const active = activeTool === 'extend' && featureId === activeFeatureId && feature !== undefined

  // The extension query rides the sketch WASM package; the main thread loads
  // it with the drag solver, so arming the tool before any drag starts the
  // load here.
  const [ready, setReady] = useState(sketchCutsAvailable)
  useEffect(() => {
    if (!active || ready) return
    let live = true
    void initSketchSolver().then(() => { if (live) setReady(sketchCutsAvailable()) })
    return () => { live = false }
  }, [active, ready])

  useEffect(() => {
    if (!active) return
    const state = useSketchEditorStore.getState()
    const next = resolveExtendPreview({
      activeFeatureId: activeFeatureId ?? null,
      feature: feature ?? null,
      solved,
      hoveredSelectionId,
      cursor,
      available: ready,
      hitOf: (entityId, end) => ready ? hitOrReason(solved, entityId, end) : null,
    })
    if (!samePreview(next, state.extendPreview)) state.setExtendPreview(next)
  }, [active, activeFeatureId, feature, solved, hoveredSelectionId, cursor, ready])

  if (!active || preview === null) return null
  const label = preview.refusal
  const anchor = preview.to ?? preview.ghost[0] ?? cursor
  return (
    <>
      {preview.ghost.length > 1 && (
        <DashedLine
          points={preview.ghost.map(p => [p[0], p[1], 0] as [number, number, number])}
          color={preview.refusal === null ? COLOR_HOVER : COLOR_ERROR}
          lineWidth={2}
          depthTest={false}
          renderOrder={RENDER_ORDER_EDITING}
        />
      )}
      {preview.to !== null && <Dot x={preview.to[0]} y={preview.to[1]} px={4} color={COLOR_HOVER} billboard transparent />}
      {label !== null && anchor !== null && anchor !== undefined && (
        <OverlayHtml position={[anchor[0], anchor[1], 0]} style={{ pointerEvents: 'none' }}>
          <div style={{ transform: 'translate(12px, 12px)', whiteSpace: 'nowrap', fontSize: 12, color: COLOR_ERROR }}>
            {label}
          </div>
        </OverlayHtml>
      )}
    </>
  )
}
