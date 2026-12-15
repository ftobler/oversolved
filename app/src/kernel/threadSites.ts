// The cosmetic thread's tapped bores as the display layers read them, shared by
// the part viewport's shading and the drawing projection's thread table.
//
// A cosmetic thread changes no geometry. The hole solve reports each tapped
// bore (where the run starts, its axis, how far it goes) together with the UUID
// it minted for that bore face. A consumer matches a body face by that UUID in
// its query: identity only, never a comparison of radii or axes, so a cylinder
// that merely looks like the bore is not threaded.
//
// Pure and worker-safe: no three.js, no React.

import type { LengthUnit, Mesh3D, SketchData } from '../types/cad'
import { MM_PER_LENGTH_UNIT } from '../utils/lengthUnit'
import { parseAncestry, partitionAncestryIds } from './queryWire'

type Vec3 = [number, number, number]

/** One tapped bore, in document length units. */
export interface ThreadSite {
  center: Vec3
  axis: Vec3
  length: number
  // The thread pitch in document units: the table's millimetres divided by the
  // unit, so an inch document's ridges are not 25.4x too coarse.
  pitch: number
  // The bore's radius (the minor diameter, the drilled wall).
  minor: number
  // The thread's nominal radius (the major diameter), in document units.
  major: number
}

/** Tapped bores keyed by the bore face's UUID. */
export type ThreadSiteIndex = ReadonlyMap<string, ThreadSite>

/**
 * The tapped bores of the given (already visibility-filtered) features, or null
 * when none carries one. Null rather than an empty map so a part with no
 * threads hands every body the same value and no geometry memo re-runs.
 */
export function collectThreadSites(
  features: readonly { id: string; kind?: string }[],
  solveResults: Readonly<Record<string, SketchData>> | undefined,
  lengthUnit: LengthUnit,
): ThreadSiteIndex | null {
  if (!solveResults) return null
  const out = new Map<string, ThreadSite>()
  for (const feature of features) {
    // Any result with a thread block counts, not just a hole's: a pattern that
    // repeated a threaded bore carries its own block for the copies.
    const thread = solveResults[feature.id]?.thread
    // A result cached before the sites existed has no array: report nothing for
    // it rather than throw over a display-only payload.
    if (!thread || !Array.isArray(thread.sites)) continue
    const perUnit = MM_PER_LENGTH_UNIT[lengthUnit]
    const pitch = thread.pitch / perUnit
    if (!(pitch > 0)) continue
    const major = thread.nominal / perUnit / 2
    for (const site of thread.sites) {
      if (!(site.length > 0) || !Array.isArray(site.bore_uuids)) continue
      // One shared record per site: the pieces of a split bore are one thread.
      const record: ThreadSite = {
        center: site.center,
        axis: site.axis,
        length: site.length,
        pitch,
        minor: site.radius,
        major,
      }
      for (const uuid of site.bore_uuids) out.set(uuid, record)
    }
  }
  return out.size > 0 ? out : null
}

/** The construction UUIDs a face query carries, [] for an unnamed face. */
export function queryUuids(query: string | undefined): string[] {
  if (!query?.startsWith('?')) return []
  try {
    return partitionAncestryIds(parseAncestry(query)[0]).uuids
  } catch {
    // A malformed query is an unnamed face for display purposes: a cosmetic
    // thread degrades to plain rather than failing the body.
    return []
  }
}

/**
 * Per B-rep face index, the tapped site it shows, or null when no face of the
 * mesh is a tapped bore. Only cylinder faces are considered, which is both the
 * cheap filter (no query parsing for planes) and the right one: a bore that a
 * later feature turned into something else is no longer a threaded wall.
 */
export function tappedFaces(
  mesh: Pick<Mesh3D, 'face_queries' | 'face_data'>,
  sites: ThreadSiteIndex | null,
): (ThreadSite | null)[] | null {
  if (sites === null) return null
  const queries = mesh.face_queries
  const data = mesh.face_data
  if (!queries || !data) return null
  let any = false
  const out: (ThreadSite | null)[] = new Array(queries.length).fill(null)
  for (let face = 0; face < queries.length; face++) {
    if (data[face]?.surface_type !== 'cylinderface') continue
    for (const uuid of queryUuids(queries[face])) {
      const site = sites.get(uuid)
      if (site !== undefined) {
        out[face] = site
        any = true
        break
      }
    }
  }
  return any ? out : null
}
