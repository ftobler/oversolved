// The direction-step law shared by the linear pattern and the transform: a
// picked direction plus a manual length, a pick whose own length is the step,
// or a manual step vector. Both leaves read the same resolver so the two
// features cannot disagree about which picks carry a direction or a length, or
// about the sentence a refused pick earns.

import type { Repository } from '../../query'
import type { PartSolid } from '../../types3d'
import type { LinearDirectionMode } from '@/types/cad'
import { pickPhrase } from '@/utils/query/pickName'
import type { NamingRow } from '@/utils/core/displayNames'
import { NeedsPickError } from '../../errors'
import { resolveAxisCarrierRef, resolveCircularReference, resolveDirectionQueryStrict } from './directionQuery'
import { isPlaneRecord, lookupPlaneRecord, type PlaneRecord } from './planes'
import { resolveAxisCarrier, type AxisSenseContext } from './axisSense'

/** What resolving one direction step needs from the OCC side, beyond the repo. */
export type DirectionStepOcc = AxisSenseContext

export interface DirectionStepSpec {
  mode: LinearDirectionMode
  query: string
  storedDirection: unknown
  invert: boolean
  pitch: number
}

interface DirectionPickPayload extends PlaneRecord {
  start?: unknown
  end?: unknown
}

export interface DirectionStepContext {
  // The feature's prefix in a refusal sentence: "pattern" or "transform".
  leaf: string
  // The field's noun in a refusal: "direction", "direction 2", or "direction".
  label: string
  globalRepo: Repository
  partStore: Record<string, PartSolid> | null
  occ?: DirectionStepOcc | null
  featuresById?: Readonly<Record<string, NamingRow>>
  // The tail of the missing-pick sentence, after "field is required; ".
  missingHint?: string
  // The tail of the directive_length missing-pick sentence; defaults to the
  // linear pattern's old stored-vector wording.
  directiveLengthHint?: string
}

/** `c === 0 ? 0 : -c` keeps the negated zero components as +0, not -0. */
function flipped(vector: number[], invert: boolean): number[] {
  return invert ? vector.map((c) => (c === 0 ? 0 : -c)) : vector
}

/**
 * Resolve a required linear direction, applying an invert toggle. An explicit
 * pick query wins. Without one, a stored vector is honoured as a unit world
 * vector. With neither, the solve fails rather than falling back to a world
 * axis, so a user cannot accidentally repeat or move geometry along an
 * arbitrary direction.
 *
 * An axis carrier pick (cylindrical or conical face, circular edge, sketch
 * circle) resolves to its own axis, with the free-end sense when an OCC context
 * is supplied. A plane pick resolves to its normal through its origin.
 */
export function resolvePatternDirection(
  query: string,
  stored: unknown,
  invert: boolean,
  field: string,
  globalRepo: Repository,
  partStore: Record<string, PartSolid> | null,
  occ: DirectionStepOcc | null = null,
  featuresById: Readonly<Record<string, NamingRow>> = {},
  leaf = 'pattern',
  missingHint = 'pick an edge, face or plane, or store a direction vector',
): number[] {
  let dir: number[]
  if (query) {
    const resolved = resolveDirectionQueryStrict(query, globalRepo, partStore, occ)
    if (!resolved) {
      throw new Error(
        `${leaf}: ${pickPhrase(field, query, { featuresById })} is not an edge, sketch line, face or plane`,
      )
    }
    dir = resolved
  } else {
    if (stored === undefined || stored === null) {
      throw new NeedsPickError(`${leaf}: ${field} is required; ${missingHint}`)
    }
    if (!Array.isArray(stored) || stored.length !== 3 || !stored.every((c) => typeof c === 'number' && Number.isFinite(c))) {
      throw new Error(`${leaf}: ${field} must be three finite numbers, got ${JSON.stringify(stored)}`)
    }
    const len = Math.hypot(stored[0], stored[1], stored[2])
    if (len < 1e-12) throw new Error(`${leaf}: ${field} must be a non-zero vector`)
    dir = (stored as number[]).map((c) => c / len)
  }
  return flipped(dir, invert)
}

/** Why a directive-length pick cannot give a length, or null when it can. */
export function lengthPickRefusal(query: string, globalRepo: Repository, partStore: Record<string, PartSolid> | null): string | null {
  // One lookup names both the shape and the reason. A plane is asked as a
  // RECORD, not through planeAsAxis: a plane whose normal is zero still has to
  // read as a plane here instead of falling through to the flat-face noun.
  const data = lookupPlaneRecord(globalRepo, query, partStore) as DirectionPickPayload | null
  if (data !== null && isPlaneRecord(data)) return 'a plane has none'
  const start = data?.start
  const end = data?.end
  if (Array.isArray(start) && Array.isArray(end)) {
    return 'a zero-length edge has none'
  }
  if (data !== null && 'normal' in data) return 'a planar face has none'
  return 'a circle has none'
}

/**
 * The step vector for one direction, one branch per mode. `invert` flips the
 * sense in every mode; the magnitude is the spacing and never changes sign.
 */
export function resolveDirectionStep(spec: DirectionStepSpec, ctx: DirectionStepContext): number[] {
  const { mode, query, storedDirection, invert, pitch } = spec
  const { leaf, label, globalRepo, partStore, occ = null, featuresById = {} } = ctx
  const missingHint = ctx.missingHint ?? 'pick an edge, face or plane, or store a direction vector'

  if (mode === 'direction_distance') {
    const dir = resolvePatternDirection(
      query, storedDirection, invert, label, globalRepo, partStore, occ, featuresById, leaf, missingHint,
    )
    return dir.map((c) => c * pitch)
  }

  if (mode === 'manual') {
    if (
      !Array.isArray(storedDirection) || storedDirection.length !== 3
      || !storedDirection.every((c) => typeof c === 'number' && Number.isFinite(c))
    ) {
      throw new Error(
        `${leaf}: ${label} must be three finite numbers as a step vector in manual mode, got ${JSON.stringify(storedDirection)}`,
      )
    }
    const step = storedDirection as number[]
    if (Math.hypot(step[0], step[1], step[2]) < 1e-12) {
      throw new Error(`${leaf}: ${label} must be a non-zero step vector in manual mode`)
    }
    return flipped(step, invert)
  }

  // directive_length: the pick's own direction and length are the step.
  if (!query) {
    const hint = ctx.directiveLengthHint ?? 'a stored vector has none'
    throw new NeedsPickError(
      `${leaf}: ${label} needs a pick with a length in directive_length mode; ${hint}`,
    )
  }
  const carrier = resolveAxisCarrierRef(query, globalRepo, partStore)
  if (carrier !== null) {
    if (carrier.kind === 'circular_edge' || carrier.kind === 'sketch_circle') {
      throw new Error(
        `${leaf}: directive length needs a pick with a length (a straight edge, cylinder or cone); ${lengthPickRefusal(query, globalRepo, partStore)}`,
      )
    }
    const resolved = occ === null
      ? null
      : resolveAxisCarrier(
        carrier.kind, query,
        carrier.axis === null ? null : carrier.axis as [number, number, number],
        occ, globalRepo, partStore ?? {},
      )
    const extent = resolved?.extent ?? null
    if (resolved === null || extent === null) {
      throw new Error(
        `${leaf}: directive length could not read the picked face's length; pick a straight edge, cylinder or cone`,
      )
    }
    return flipped(resolved.direction, invert).map((c) => c * extent)
  }

  const line = resolveCircularReference(query, globalRepo, partStore)
  const extent = line?.extent
  if (line !== null && (line.kind === 'straight_edge' || line.kind === 'sketch_line') && extent !== undefined) {
    return flipped(line.axis, invert).map((c) => c * extent)
  }
  if (line !== null) {
    throw new Error(
      `${leaf}: directive length needs a pick with a length (a straight edge, cylinder or cone); ${lengthPickRefusal(query, globalRepo, partStore)}`,
    )
  }
  // A pick the circular reference skipped may still be a face or an edge too
  // short to carry a direction: say which, instead of "did not resolve". The
  // plane spelling path names a bare plane id here too.
  const data = lookupPlaneRecord(globalRepo, query, partStore) as DirectionPickPayload | null
  if (data !== null && ('normal' in data || Array.isArray(data.start))) {
    throw new Error(
      `${leaf}: directive length needs a pick with a length (a straight edge, cylinder or cone); ${lengthPickRefusal(query, globalRepo, partStore)}`,
    )
  }
  throw new Error(
    `${leaf}: ${pickPhrase(label, query, { featuresById })} is not an edge, sketch line, face or plane`,
  )
}
