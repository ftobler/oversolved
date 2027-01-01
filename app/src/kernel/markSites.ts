// Cosmetic surface marks (threads and knurls) as the display layers read them,
// shared by the part viewport's shading and the drawing projection's mark table.
//
// A mark changes no geometry. A feature that declares one (the hole's thread,
// or a surface mark) reports each picked wall (where the run starts, its axis,
// its wall radius, how far it goes, whether it is a shaft) together with the
// UUIDs it minted for that wall face, and every feature that copies, moves or
// splits a wall reports it again (`features/markCarry.ts`). A consumer matches
// a body face by that UUID in its query: identity only, never a comparison of
// radii or axes, so a cylinder that merely looks like the wall is not marked.
//
// Pure and worker-safe: no three.js, no React.

import type { LengthUnit, MarkSpec, Mesh3D, SketchData, ThreadDisplayData, MarkSiteData } from '../types/cad'
import { MM_PER_LENGTH_UNIT } from '../utils/lengthUnit'
import { tapDrill } from './threadTable'
import { markText } from './markTable'
import { parseAncestry, partitionAncestryIds } from './queryWire'

type Vec3 = [number, number, number]

/** One surface mark as the display layers read it, in document length units. */
export interface ThreadSite {
  center: Vec3
  axis: Vec3
  length: number
  // The mark's pitch in document units: the millimetres divided by the unit,
  // so an inch document's ridges are not 25.4x too coarse.
  pitch: number
  // The wall radius: the bore wall or the shaft's outside, the face the shading
  // and the drawing's wall match ride on.
  wall: number
  // The thread's minor radius: the tap drill's radius for either a bore or a
  // shaft, in document units. A knurl has no second diameter; both radii are the
  // wall.
  minor: number
  // The thread's nominal radius (the major diameter), in document units.
  major: number
  // The mark as the document names it: a thread's own name or
  // `M<nominal>x<pitch>`, or a knurl's own name or `DIN 82 RGE 0.8`.
  name: string
  // The tagged mark as the document carries it, for the projection wire.
  mark: MarkSpec
  // True on a shaft (material inside the cylinder), false in a bore.
  external: boolean
}

/** Surface marks keyed by the wall face's UUID. */
export type ThreadSiteIndex = ReadonlyMap<string, ThreadSite>

/**
 * The marks after one more feature: its sites replace what earlier features
 * said about the same wall faces, and its dropped faces lose theirs. A part
 * moved in place keeps its face UUIDs, so without the replacement the old
 * place would survive beside the new one. A new list; the input is untouched.
 */
export function foldMarkSites(
  current: readonly MarkSiteData[],
  block: ThreadDisplayData,
): MarkSiteData[] {
  const restated = new Set([...block.sites.flatMap(site => site.wall_uuids), ...(block.dropped ?? [])])
  const out: MarkSiteData[] = []
  for (const site of current) {
    const kept = site.wall_uuids.filter(uuid => !restated.has(uuid))
    if (kept.length === site.wall_uuids.length) out.push(site)
    else if (kept.length > 0) out.push({ ...site, wall_uuids: kept })
  }
  out.push(...block.sites)
  return out
}

/** The marked walls as they stand after the given features, in feature order. */
export function markSitesAfter(
  features: readonly { id: string }[],
  solveResults: Readonly<Record<string, SketchData>>,
): MarkSiteData[] {
  let sites: MarkSiteData[] = []
  for (const feature of features) {
    // Any result with a thread block counts, not just a hole's.
    const thread = solveResults[feature.id]?.thread
    // A result cached before the sites existed has no array: report nothing for
    // it rather than throw over a display-only payload.
    if (thread && Array.isArray(thread.sites)) sites = foldMarkSites(sites, thread)
  }
  return sites
}

/**
 * The thread marks of the given (already visibility-filtered) features, or null
 * when none carries one. Null rather than an empty map so a part with no
 * threads hands every body the same value and no geometry memo re-runs.
 */
export function collectMarkSites(
  features: readonly { id: string; kind?: string }[],
  solveResults: Readonly<Record<string, SketchData>> | undefined,
  lengthUnit: LengthUnit,
): ThreadSiteIndex | null {
  if (!solveResults) return null
  const out = new Map<string, ThreadSite>()
  const perUnit = MM_PER_LENGTH_UNIT[lengthUnit]
  for (const site of markSitesAfter(features, solveResults)) {
    const mark = site.mark
    if (mark.type !== 'thread' && mark.type !== 'knurl') continue
    const pitch = mark.pitch / perUnit
    if (!(pitch > 0) || !(site.length > 0)) continue
    // A knurl is the finished wall itself: no second diameter to draw.
    const thread = mark.type === 'thread' ? mark : null
    // One shared record per site: the pieces of a split wall are one mark.
    const record: ThreadSite = {
      center: site.center,
      axis: site.axis,
      length: site.length,
      pitch,
      wall: site.radius,
      minor: thread === null ? site.radius : tapDrill(thread) / perUnit / 2,
      major: thread === null ? site.radius : thread.nominal / perUnit / 2,
      name: markText(mark),
      mark,
      external: site.external,
    }
    for (const uuid of site.wall_uuids) out.set(uuid, record)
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
 * Per B-rep face index, the thread mark it shows, or null when no face of the
 * mesh is a marked cylinder. Only cylinder faces are considered, which is both
 * the cheap filter (no query parsing for planes) and the right one: a wall that
 * a later feature turned into something else is no longer a marked cylinder.
 */
export function markedFaces(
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
