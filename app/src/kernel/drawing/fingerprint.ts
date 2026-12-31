/**
 * The projection build fingerprint for the drawing host to fold into every
 * projection generation (architecture R10, "Generations: never mix builds").
 * The fingerprint itself is defined and tested here; the host wires it into the
 * generation and cache key when that lands (step 6).
 *
 * The host keys a projection by the source's content-hash closure and this
 * fingerprint. The fingerprint changes whenever naming, minting, the source
 * mapping or the DVP encoder changes MEANING, so a cached projection built by
 * older code never serves minted strings to a newer kernel. It follows the
 * `BUNDLE_BUILD_FINGERPRINT` precedent in `kernel/partBundle.ts`: derived from
 * the wire schema and a hand-bumped build id, so it cannot drift from the DVP
 * version it wraps.
 */

import { DVP_VERSION } from './types'

/**
 * Bump when the projection's meaning changes without the DVP layout moving:
 * the source-table mapping, the R7 hidden-edge rule, the HLR flags, or which
 * segments a view emits. A change to the byte layout itself moves
 * `DVP_VERSION` and therefore this hash too.
 *
 * 1: the first projection wire and mapping.
 * 2: thread rows for copied, moved and split bores.
 * 3: a cone's tip is published as a vertex row.
 * 4: a cap and its rim edges carry the cap's side, and a lone cap has no region
 *    in its name.
 * 5: a torus seam that is the outline is drawn in its seen and hidden pieces.
 * 6: a bore that runs on through a curved wall is one face, with no edge across.
 * 7: a profile keeps every area that different fit splines bound over the same
 *    end points, and a disc tangent to the areas around it is cut as the hole it
 *    is even when an arc's middle lies on a sketch axis. A part can gain or lose
 *    material at an unchanged document.
 * 8: a thread row carries the wall radius, the external flag and its mark.
 * 9: a knurl mark rides the same row with its pattern and pitch.
 */
export const PROJECTION_BUILD_ID = 9

/** Deterministic short hash of the wire version and build id (djb2, base36). */
export function projectionBuildFingerprint(dvpVersion: number, buildId: number): string {
  let hash = 5381
  for (const n of [dvpVersion, buildId]) hash = ((hash << 5) + hash + n) | 0
  return `projection-${(hash >>> 0).toString(36)}`
}

export const PROJECTION_BUILD_FINGERPRINT = projectionBuildFingerprint(DVP_VERSION, PROJECTION_BUILD_ID)
