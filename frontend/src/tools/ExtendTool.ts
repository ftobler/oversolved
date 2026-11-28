// The extend tool: hover near an open end of a line or an arc, see the curve
// continued along its own carrier to the nearest boundary, click to move that
// end there and tie it. The pure half (which end, which boundary, which
// mutation, why not) lives here so it is testable without the viewport; the
// preview component only feeds it the hover and draws what it answers.
//
// The boundary comes from the WASM extension query over the SOLVED sketch
// (every other curve, construction and projected geometry included). There is
// no TS approximation: while the query is not loaded the tool says so and does
// nothing. The end rule is the drive's bare `{entityId, end}` sugar's, so a
// click and a script step on the same end store the same mutation.

import type { Mutation, Point, Sketch, SketchFeature } from '@/types/cad'
import type { Tool, ToolContext, ToolHandlers } from '@/registry/toolRegistry'
import { toolModeHandlers } from '@/tools/toolMode'
import { entityPointXY } from '@/registry/entityRegistry'
import { arcSweep, entityPointAt, pointOnEntity } from '@/utils/geometry/sketchPieces'
import { extendKindProblem, planExtendEntity } from '@/utils/yamlMutations/sketchExtend'
import type { CurveEnd, ExtensionHit } from '@/wasm-kernel/sketchCuts'

/** The reason the tool gives while the extension query is not installed. */
export const EXTEND_KERNEL_LOADING = 'geometry kernel still loading'

/** The status when nothing stands in the continuation. */
export const EXTEND_NO_BOUNDARY = 'no boundary along the extension'

/** What the extend tool aims at under the cursor: the end, the boundary it
 *  would grow to, the continuation as a polyline for the dashed preview, and
 *  the sentence a click would be refused with (a refused preview emits
 *  nothing). */
export interface ExtendPreview {
  featureId: string
  entityId: string
  end: CurveEnd
  to: Point | null
  by: string | null
  ghost: Point[]
  refusal: string | null
}

type ExtendFeature = Pick<SketchFeature, 'id' | 'entities' | 'initial' | 'constraints'>

export interface ExtendHoverInput {
  activeFeatureId: string | null
  // The document feature being edited; its `initial` is the solved geometry
  // the stored boundary is projected onto.
  feature: ExtendFeature | null
  // The solved render sketch the extension query reads (projection members
  // included).
  solved: Sketch | null
  // `entity:<sketch>:<id>` under the cursor, if any.
  hoveredSelectionId: string | null
  // The cursor on the sketch plane, in sketch-local coordinates.
  cursor: Point | null
  // Whether the query is loaded; the component starts it with the drag solver.
  available: boolean
  // The hit on one end, null when nothing bounds it, or the query's own
  // failure as a reason.
  hitOf: (entityId: string, end: CurveEnd) => ExtensionHit | null | { reason: string }
}

const DEG = Math.PI / 180
const mod360 = (deg: number) => ((deg % 360) + 360) % 360
const SAMPLES = 24

function entityIdOf(selectionId: string | null, featureId: string): string | null {
  const prefix = `entity:${featureId}:`
  return selectionId !== null && selectionId.startsWith(prefix) ? selectionId.slice(prefix.length) : null
}

/** The open end of a line or an arc nearest the cursor: a line takes the half
 *  the cursor's foot is on (past an end still taking that end), an arc the
 *  nearer angular end, inside its sweep or in the gap around it. Null for a
 *  kind with no ends, or a malformed params block. */
export function extendEndAt(kind: string, params: readonly number[], p: Point): CurveEnd | null {
  if (kind === 'line') {
    const foot = pointOnEntity('line', params, p)
    return foot === null ? null : foot.param >= 0.5 ? 'end' : 'start'
  }
  if (kind === 'arc') {
    const foot = pointOnEntity('arc', params, p)
    if (foot === null) return null
    const a0 = params[3]
    const sweep = arcSweep(a0, params[4])
    const rel = mod360(foot.param - a0)
    // Inside the sweep the two ends are the two pieces of the arc; in the gap
    // past an end, the two ways round the carrier are the two pieces of the
    // remainder. Either way the smaller one names the end.
    const toEnd = rel <= sweep ? sweep - rel : rel - sweep
    const toStart = rel <= sweep ? rel : 360 - rel
    return toEnd <= toStart ? 'end' : 'start'
  }
  return null
}

/** The continuation from the chosen end to the boundary, for the dashed
 *  preview only. An arc follows its carrier through the extension, unwrapped
 *  from the stored angles so a sweep across the seam samples the short way. */
function continuation(kind: string, params: readonly number[], end: CurveEnd, to: Point): Point[] {
  if (kind === 'line') {
    const from = entityPointXY('line', params, end)
    return from === undefined ? [] : [from, [to[0], to[1]]]
  }
  if (kind === 'arc') {
    const [, cy, , a0, a1] = params
    const cx = params[0]
    const angle = Math.atan2(to[1] - cy, to[0] - cx) / DEG
    const sweep = arcSweep(a0, a1)
    const from = end === 'end' ? a0 + sweep : a0 - mod360(a0 - angle)
    const finish = end === 'end' ? a0 + mod360(angle - a0) : a0
    return Array.from({ length: SAMPLES + 1 }, (_, k) =>
      entityPointAt('arc', params, from + ((finish - from) * k) / SAMPLES) as Point)
  }
  return []
}

/** Resolve the extend preview for the current hover, or null when the cursor
 *  is over nothing the tool can extend. */
export function resolveExtendPreview(input: ExtendHoverInput): ExtendPreview | null {
  const { activeFeatureId, feature } = input
  if (activeFeatureId === null || feature === null || feature.id !== activeFeatureId) return null
  const entityId = entityIdOf(input.hoveredSelectionId, activeFeatureId)
  if (entityId === null || input.cursor === null || input.solved === null) return null
  const entity = (feature.entities ?? []).find(e => e.id === entityId)
  if (entity === undefined) return null
  const base = { featureId: activeFeatureId, entityId, end: 'start' as CurveEnd, to: null, by: null, ghost: [] as Point[] }
  const params = feature.initial?.[entityId] ?? []
  const kindProblem = extendKindProblem(entity.kind, params)
  if (kindProblem !== null) return { ...base, refusal: kindProblem }
  const end = extendEndAt(entity.kind, params, input.cursor)
  if (end === null) return { ...base, refusal: `"${entityId}" has no usable geometry to extend` }
  if (!input.available) return { ...base, end, refusal: EXTEND_KERNEL_LOADING }
  const hit = input.hitOf(entityId, end)
  if (hit === null) return { ...base, end, refusal: EXTEND_NO_BOUNDARY }
  if ('reason' in hit) return { ...base, end, refusal: hit.reason }
  const plan = planExtendEntity(feature, entityId, end, hit.at, hit.by)
  return {
    ...base,
    end,
    to: hit.at,
    by: hit.by,
    ghost: continuation(entity.kind, params, end, hit.at),
    refusal: 'reason' in plan ? plan.reason : null,
  }
}

/** What a click does with the current preview: the stored mutation, exactly
 *  the preview's boundary, or nothing. */
export function extendClickMutation(preview: ExtendPreview | null): Extract<Mutation, { type: 'extend_entity' }> | null {
  if (preview === null || preview.refusal !== null || preview.to === null || preview.by === null) return null
  return {
    type: 'extend_entity',
    featureId: preview.featureId,
    entityId: preview.entityId,
    end: preview.end,
    to: preview.to,
    by: preview.by,
  }
}

export interface ExtendToolContext extends ToolContext {
  extendPreview: ExtendPreview | null
}

export interface ExtendTool extends Tool {
  readonly category: 'selection'
}

/**
 * Extend tool. A click emits one `extend_entity` for the hovered preview, or
 * does nothing on a refused one (the preview shows the reason). The tool stays
 * armed, so the user extends end after end.
 */
export function createExtendTool(): ExtendTool {
  const handlers: ToolHandlers<ExtendToolContext> = {
    onPointerDown: () => null,
    onPointerMove: () => {},
    onPointerUp: () => {},
    onClick: (_e, _worldPt, context) => {
      const mutation = extendClickMutation(context.extendPreview)
      if (mutation !== null) context.onMutation?.(mutation)
    },
  }

  return {
    id: 'extend',
    label: 'Extend',
    category: 'selection' as const,
    ...toolModeHandlers('extend'),
    handlers,
  }
}
