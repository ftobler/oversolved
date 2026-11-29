import { useEffect, useRef, useState } from 'react'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { Dot } from '@/components/Geometry3D/VertexDots'
import { OverlayHtml } from '@/components/Geometry3D/OverlayHtml'
import { DashedLine } from '@/components/Geometry3D/dimensions/primitives'
import { COLOR_ERROR, RENDER_ORDER_EDITING } from '@/components/Geometry3D/constants'
import type { Sketch, SketchFeature } from '@/types/cad'
import { initSketchSolver } from '@/kernel/features/sketch'
import { entityCuts, sketchCutsAvailable } from '@/wasm-kernel/sketchCuts'
import type { QueriedCut } from '@/utils/yamlMutations/sketchTrim'
import { resolveTrimPreview, trimAimLatch, type TrimAimLatch, type TrimPreview as TrimPreviewState } from '@/tools/TrimTool'

// The cuts per entity of one solved sketch object. A solve produces a new
// object, so the cache follows it out without an explicit invalidation, and
// the hover moving along one curve never re-runs the query.
const CUTS_CACHE = new WeakMap<Sketch, Map<string, QueriedCut[]>>()

function cachedCuts(solved: Sketch, entityId: string): QueriedCut[] | null {
  if (!(entityId in solved)) return null
  let perSketch = CUTS_CACHE.get(solved)
  if (perSketch === undefined) {
    perSketch = new Map()
    CUTS_CACHE.set(solved, perSketch)
  }
  let cuts = perSketch.get(entityId)
  if (cuts === undefined) {
    cuts = entityCuts(solved, entityId)
    perSketch.set(entityId, cuts)
  }
  return cuts
}

/** The cuts for the hover, or the query's own error as a refusal: a refused
 *  query (a stale package, a trap) must not take the canvas down with it. */
function cutsOrReason(solved: Sketch, entityId: string): QueriedCut[] | null | { reason: string } {
  try {
    return cachedCuts(solved, entityId)
  } catch (e) {
    return { reason: `the cut query failed: ${e instanceof Error ? e.message : String(e)}` }
  }
}

function samePreview(a: TrimPreviewState | null, b: TrimPreviewState | null): boolean {
  if (a === null || b === null) return a === b
  const sameCut = (x: TrimPreviewState['from'], y: TrimPreviewState['from']) =>
    x === null || y === null ? x === y : x.by === y.by && x.at[0] === y.at[0] && x.at[1] === y.at[1]
  return a.featureId === b.featureId && a.entityId === b.entityId && a.refusal === b.refusal
    && sameCut(a.from, b.from) && sameCut(a.to, b.to)
}

/**
 * The trim tool's aim: resolves the preview from the hover (tools/TrimTool.ts
 * owns the rule) and publishes it for the click, then draws the piece that
 * would go, dashed in the error red over the curve, with a marker at each
 * bounding cut and the refusal sentence when the trim would be refused.
 *
 * The cuts are cached per entity and solved sketch (`cachedCuts`): the solved
 * geometry only changes on a solve, and the hover moves along one curve far
 * more often.
 */
export function TrimPreview({ featureId, activeFeatureId, feature, solved }: {
  featureId: string
  activeFeatureId?: string | null
  feature?: SketchFeature
  solved: Sketch
}) {
  const activeTool = useSketchEditorStore(s => s.activeTool)
  const hoveredSelectionId = useSketchEditorStore(s => s.hoveredSelectionId)
  const cursor = useSketchEditorStore(s => s.drawHover)
  const preview = useSketchEditorStore(s => s.trimPreview)
  const active = activeTool === 'trim' && featureId === activeFeatureId && feature !== undefined

  // The cut query rides the sketch WASM package; the main thread loads it with
  // the drag solver, so arming the tool before any drag starts the load here.
  const [ready, setReady] = useState(sketchCutsAvailable)
  useEffect(() => {
    if (!active || ready) return
    let live = true
    void initSketchSolver().then(() => { if (live) setReady(sketchCutsAvailable()) })
    return () => { live = false }
  }, [active, ready])

  // A document change under a still cursor is the trim just committed; the aim
  // stays latched off until the cursor moves (`trimAimLatch`), through the
  // re-solve that lands later with the same cursor.
  const latch = useRef<TrimAimLatch>({ feature, cursor, awaitingMove: false })

  useEffect(() => {
    if (!active) return
    const state = useSketchEditorStore.getState()
    latch.current = trimAimLatch(latch.current, feature, cursor)
    if (latch.current.awaitingMove) {
      if (state.trimPreview !== null) state.setTrimPreview(null)
      return
    }
    const next = resolveTrimPreview({
      activeFeatureId: activeFeatureId ?? null,
      feature: feature ?? null,
      solved,
      hoveredSelectionId,
      cursor,
      cutsOf: entityId => ready ? cutsOrReason(solved, entityId) : null,
    })
    if (!samePreview(next, state.trimPreview)) state.setTrimPreview(next)
  }, [active, activeFeatureId, feature, solved, hoveredSelectionId, cursor, ready])

  if (!active || preview === null) return null
  const label = preview.refusal ?? null
  const anchor = preview.from?.at ?? preview.to?.at ?? preview.piece[0] ?? cursor
  return (
    <>
      {preview.refusal === null && preview.piece.length > 1 && (
        <DashedLine
          points={preview.piece.map(p => [p[0], p[1], 0] as [number, number, number])}
          color={COLOR_ERROR}
          lineWidth={3}
          depthTest={false}
          renderOrder={RENDER_ORDER_EDITING}
        />
      )}
      {[preview.from, preview.to].map((cut, i) => cut === null ? null : (
        <Dot key={i} x={cut.at[0]} y={cut.at[1]} px={4} color={COLOR_ERROR} billboard transparent />
      ))}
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
