/**
 * Fit-spline document mutations: thin adapters over the Rust reducers in
 * `part-core/src/mutations/sketch/fit_spline.rs`, which own the positional
 * `fit<k>` ref renumbering. Deleting a fit point goes through `delete`.
 */
import type { PartDoc, Point } from '@/types/cad'
import { MAX_FIT_POINT_KEY } from '@/types/vertexKeys'
import { applyPortedMutation, applyPortedMutationReport } from '@/session/partMutationBridge'

export const MAX_FIT_POINTS = MAX_FIT_POINT_KEY + 2

export interface FitSplineAddOptions {
  // Authored end tangents as D-vectors; the writer converts them to handles.
  tangents?: [Point | null, Point | null]
  // CadQuery's default: rescale the tangent magnitudes.
  tangentScale?: boolean
  // Creation-time construction flag: absent means an ordinary profile entity.
  construction?: boolean
}

/**
 * Author a fit spline into the sketch through the Rust `add_entity` reducer.
 * `params` is the flat fit-point list; the optional tangents become absolute
 * handles there (D2 + OCCT's `ScaleTangents`). Returns the new entity id, or
 * null for a refused input.
 */
export function applyAddFitSpline(
  doc: PartDoc,
  featureId: string,
  params: number[],
  entityId: string | undefined,
  options: FitSplineAddOptions = {},
): string | null {
  const added = applyPortedMutationReport(doc, {
    type: 'add_entity', featureId, kind: 'fit_spline', params,
    ...(entityId !== undefined ? { entityId } : {}),
    ...(options.tangents !== undefined ? { tangents: options.tangents } : {}),
    ...(options.tangentScale !== undefined ? { tangentScale: options.tangentScale } : {}),
    ...(options.construction === true ? { construction: true } : {}),
  })
  return typeof added === 'string' ? added : null
}

/** Insert a fit point at `index` (0..N) and renumber the refs after it. */
export function applyInsertFitPoint(
  doc: PartDoc,
  featureId: string,
  entityId: string,
  index: number,
  point: Point,
): void {
  applyPortedMutation(doc, { type: 'insert_fit_point', featureId, entityId, index, point })
}

/** Set or remove one end handle. `null` removes it and every constraint that
 *  named `c1`/`c2`. */
export function applySetFitSplineHandle(
  doc: PartDoc,
  featureId: string,
  entityId: string,
  end: 'start' | 'end',
  handle: Point | null,
): void {
  applyPortedMutation(doc, { type: 'set_fit_spline_handle', featureId, entityId, end, handle })
}
