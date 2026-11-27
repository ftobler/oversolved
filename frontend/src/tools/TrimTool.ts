// The trim tool: hover a sketch curve, see the piece between the two nearest
// cuts around the cursor marked for removal, click to remove it. The pure half
// (which entity, which cuts, which mutation, why not) lives here so it is
// testable without the viewport; the preview component only feeds it the hover
// and draws what it answers.
//
// The cuts come from the WASM cut query over the SOLVED sketch (every other
// curve, construction and projected geometry included). There is no TS
// approximation: while the query is not loaded the tool says so and does
// nothing. The bracket is `bracketTrimCuts`, the drive's `at` sugar's rule, so
// a click and a script step on the same point store the same mutation.

import type { Mutation, Point, Sketch, SketchFeature, TrimCut } from '@/types/cad'
import type { Tool, ToolContext, ToolHandlers } from '@/registry/toolRegistry'
import { toolModeHandlers } from '@/tools/toolMode'
import { arcSweep, entityPointAt, pointOnEntity } from '@/utils/geometry/sketchPieces'
import { fitSplinePolyline } from '@/utils/geometry/fitSpline'
import { bracketTrimCuts, planTrimEntity, type QueriedCut } from '@/utils/yamlMutations/sketchTrim'

/** The reason the tool gives while the cut query is not installed. */
export const TRIM_KERNEL_LOADING = 'geometry kernel still loading'

/** What the trim tool aims at under the cursor: the cuts bounding the piece,
 *  the piece itself as a polyline for the red preview, and the sentence a
 *  click would be refused with (a refused preview emits nothing). */
export interface TrimPreview {
  featureId: string
  entityId: string
  from: TrimCut | null
  to: TrimCut | null
  piece: Point[]
  refusal: string | null
}

type TrimFeature = Pick<SketchFeature, 'id' | 'entities' | 'initial' | 'constraints'>

export interface TrimHoverInput {
  activeFeatureId: string | null
  // The document feature being edited; its `initial` is the solved geometry
  // the stored cuts are projected onto.
  feature: TrimFeature | null
  // The solved render sketch the cut query reads (projection members included).
  solved: Sketch | null
  // `entity:<sketch>:<id>` under the cursor, if any.
  hoveredSelectionId: string | null
  // The cursor on the sketch plane, in sketch-local coordinates.
  cursor: Point | null
  // The cuts on one entity, null while the query is not loaded, or the
  // query's own failure as a reason. The component caches it per entity and
  // solved sketch.
  cutsOf: (entityId: string) => QueriedCut[] | null | { reason: string }
}

/** The aim's still-cursor latch. A document change under a cursor that has
 *  not moved is the trim just committed: the hover may still name the curve
 *  whose piece is gone, and with the cursor now over the gap the bracket would
 *  aim at a neighbouring piece, which a second click would remove. The latch
 *  holds the aim off until the cursor moves, including through the re-solve
 *  that lands later with the same cursor and an unchanged document. */
export interface TrimAimLatch {
  feature: unknown
  cursor: Point | null
  awaitingMove: boolean
}

export function trimAimLatch(prev: TrimAimLatch, feature: unknown, cursor: Point | null): TrimAimLatch {
  if (cursor !== prev.cursor) return { feature, cursor, awaitingMove: false }
  return { feature, cursor, awaitingMove: prev.awaitingMove || feature !== prev.feature }
}

function entityIdOf(selectionId: string | null, featureId: string): string | null {
  const prefix = `entity:${featureId}:`
  return selectionId !== null && selectionId.startsWith(prefix) ? selectionId.slice(prefix.length) : null
}

const SAMPLES = 48

/** The polyline of the piece between two native parameters (null = the
 *  curve's own end), for the preview only. Arc and circle params are degrees,
 *  as `pointOnEntity` reports them. */
function pieceSamples(kind: string, params: readonly number[], from: number | null, to: number | null): Point[] {
  if (kind === 'line' || kind === 'spline') {
    const t0 = from ?? 0
    const t1 = to ?? 1
    const n = kind === 'line' ? 1 : SAMPLES
    return Array.from({ length: n + 1 }, (_, k) => entityPointAt(kind, params, t0 + ((t1 - t0) * k) / n) as Point)
  }
  if (kind === 'arc' || kind === 'circle') {
    const a0 = from ?? (kind === 'arc' ? params[3] : 0)
    const sweep = from !== null && to !== null
      ? arcSweep(from, to)
      : kind === 'arc' ? (to ?? params[3] + arcSweep(params[3], params[4])) - a0 : 360
    return Array.from({ length: SAMPLES + 1 }, (_, k) => entityPointAt(kind, params, a0 + (sweep * k) / SAMPLES) as Point)
  }
  return []
}

/** The whole entity as a polyline, for a whole-entity trim of any kind. A fit
 *  spline's block ends with its optional handles (`handles` says which), which
 *  are not fit points. */
function wholeSamples(kind: string, params: readonly number[], handles?: 'start' | 'end' | 'both'): Point[] {
  if (kind === 'ellipse') {
    const [cx, cy, a, b, theta] = params
    const c = Math.cos((theta * Math.PI) / 180)
    const s = Math.sin((theta * Math.PI) / 180)
    return Array.from({ length: SAMPLES + 1 }, (_, k) => {
      const phi = (2 * Math.PI * k) / SAMPLES
      const x = a * Math.cos(phi)
      const y = b * Math.sin(phi)
      return [cx + x * c - y * s, cy + x * s + y * c] as Point
    })
  }
  if (kind === 'fit_spline') {
    const handleCount = handles === 'both' ? 2 : handles === undefined ? 0 : 1
    const fitEnd = params.length - 2 * handleCount
    const points: Point[] = []
    for (let i = 0; i + 1 < fitEnd; i += 2) points.push([params[i], params[i + 1]])
    const handleStart = handles === 'start' || handles === 'both' ? [params[fitEnd], params[fitEnd + 1]] as Point : null
    const endAt = handles === 'both' ? fitEnd + 2 : fitEnd
    const handleEnd = handles === 'end' || handles === 'both' ? [params[endAt], params[endAt + 1]] as Point : null
    return fitSplinePolyline(points, handleStart, handleEnd)
  }
  return pieceSamples(kind, params, null, null)
}

/** Resolve the trim preview for the current hover, or null when the cursor is
 *  over nothing the tool can trim. */
export function resolveTrimPreview(input: TrimHoverInput): TrimPreview | null {
  const { activeFeatureId, feature } = input
  if (activeFeatureId === null || feature === null || feature.id !== activeFeatureId) return null
  const entityId = entityIdOf(input.hoveredSelectionId, activeFeatureId)
  if (entityId === null || input.cursor === null || input.solved === null) return null
  const entity = (feature.entities ?? []).find(e => e.id === entityId)
  if (entity === undefined) return null
  const params = feature.initial?.[entityId] ?? []
  const base = { featureId: activeFeatureId, entityId, from: null, to: null, piece: [] as Point[] }
  const cuts = input.cutsOf(entityId)
  if (cuts === null) return { ...base, refusal: TRIM_KERNEL_LOADING }
  if ('reason' in cuts) return { ...base, refusal: cuts.reason }
  const bracket = bracketTrimCuts(entity.kind, params, cuts, input.cursor, Infinity)
  if ('reason' in bracket) return { ...base, refusal: bracket.reason }
  const plan = planTrimEntity(feature, entityId, bracket.from, bracket.to)
  const refusal = 'reason' in plan ? plan.reason : null
  const param = (cut: TrimCut | null) => cut === null ? null : pointOnEntity(entity.kind, params, cut.at)?.param ?? null
  const piece = bracket.from === null && bracket.to === null
    ? wholeSamples(entity.kind, params, entity.handles)
    : pieceSamples(entity.kind, params, param(bracket.from), param(bracket.to))
  return { ...base, from: bracket.from, to: bracket.to, piece, refusal }
}

/** What a click does with the current preview: the stored mutation, exactly
 *  the preview's cuts, or nothing. */
export function trimClickMutation(preview: TrimPreview | null): Extract<Mutation, { type: 'trim_entity' }> | null {
  if (preview === null || preview.refusal !== null) return null
  return {
    type: 'trim_entity',
    featureId: preview.featureId,
    entityId: preview.entityId,
    from: preview.from,
    to: preview.to,
  }
}

export interface TrimToolContext extends ToolContext {
  trimPreview: TrimPreview | null
}

export interface TrimTool extends Tool {
  readonly category: 'selection'
}

/**
 * Trim tool. A click emits one `trim_entity` for the hovered preview, or does
 * nothing on a refused one (the preview shows the reason). The tool stays
 * armed, so the user clicks piece after piece.
 */
export function createTrimTool(): TrimTool {
  const handlers: ToolHandlers<TrimToolContext> = {
    onPointerDown: () => null,
    onPointerMove: () => {},
    onPointerUp: () => {},
    onClick: (_e, _worldPt, context) => {
      const mutation = trimClickMutation(context.trimPreview)
      if (mutation !== null) context.onMutation?.(mutation)
    },
  }

  return {
    id: 'trim',
    label: 'Trim',
    category: 'selection' as const,
    ...toolModeHandlers('trim'),
    handlers,
  }
}
