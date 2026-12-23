// Cosmetic threads across features that copy, move or split a tapped bore.
//
// A thread is metadata on a bore face, so a leaf that gives the face a new UUID
// or a new place has to say so again: it reports the moved sites as its own
// `thread`. The sites a leaf starts from come out of the repository, under one
// key that holds every tapped bore as it stands after the features so far. The
// feature solver keeps that record (`settleThreadSites`), it rides the
// repository snapshot through every checkpoint, and no boolean, fillet or shell
// has to know about threads for it to stay right: a bore is on a part exactly
// when the part still carries the face UUID.

import type { ThreadDisplayData, ThreadSiteData } from '@/types/cad'
import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccPntValue, OccTrsf } from '../occ/occTypes'
import type { PartSolid } from '../types3d'
import type { Repository } from '../query'
import { mintFaceUuid, splitFacePath } from '../constructionName'
import { foldThreadSites } from '../threadSites'

const THREAD_SITES_KEY = '_thread_sites'

function currentThreadSites(repo: Repository): readonly ThreadSiteData[] {
  return (repo.elements.get(THREAD_SITES_KEY) as ThreadSiteData[] | undefined) ?? []
}

/** The given tapped bores that are on one part, each narrowed to the faces the
 *  part carries: a hole that severed its part leaves pieces on both. */
export function sitesOnPart(
  sites: readonly ThreadSiteData[],
  part: Pick<PartSolid, 'face_uuids'>,
): ThreadSiteData[] {
  if (sites.length === 0) return []
  const present = new Set(part.face_uuids ?? [])
  return sites
    .map(site => ({ ...site, bore_uuids: site.bore_uuids.filter(uuid => present.has(uuid)) }))
    .filter(site => site.bore_uuids.length > 0)
}

/** The tapped bores a part of this build carries before the current feature. */
export function threadSitesOfPart(repo: Repository, part: Pick<PartSolid, 'face_uuids'>): ThreadSiteData[] {
  return sitesOnPart(currentThreadSites(repo), part)
}

/** A copy's transform applied to one point. */
export function transformedPoint(
  oc: OccModule, scope: DisposeScope, trsf: OccTrsf, point: readonly number[],
): [number, number, number] {
  const p = scope.track(new oc.gp_Pnt_3(point[0], point[1], point[2])) as OccPntValue
  p.Transform(trsf)
  return [p.X(), p.Y(), p.Z()]
}

/**
 * Tapped bores carried through a copy's or a move's transform. `boreUuid` is the
 * naming the same operation gave the faces: the copy's path function, or the
 * identity for a part moved in place. A mirror reflects the axis. The radius and
 * the length follow the transform's own factor, which is a unit change (an inch
 * source in a millimetre host), so the thread itself stays what it was; a caller
 * that really resizes the part drops the sites instead.
 */
export function carryThreadSites(
  oc: OccModule,
  scope: DisposeScope,
  sites: readonly ThreadSiteData[],
  trsf: OccTrsf,
  boreUuid: (uuid: string) => string,
): ThreadSiteData[] {
  const out: ThreadSiteData[] = []
  for (const site of sites) {
    const center = transformedPoint(oc, scope, trsf, site.center)
    const ahead = transformedPoint(oc, scope, trsf, site.center.map((c, i) => c + site.axis[i]))
    const along = ahead.map((c, i) => c - center[i])
    const factor = Math.hypot(along[0], along[1], along[2])
    if (!(factor > 1e-12)) continue
    out.push({
      ...site,
      center,
      axis: [along[0] / factor, along[1] / factor, along[2] / factor],
      radius: site.radius * factor,
      length: site.length * factor,
      bore_uuids: site.bore_uuids.map(boreUuid),
    })
  }
  return out
}

/** The `thread` a leaf's result reports for the bores it carried, or nothing. */
export function threadResult(sites: ThreadSiteData[]): { thread?: ThreadDisplayData } {
  return sites.length === 0 ? {} : { thread: { sites } }
}

/**
 * Bring the build's tapped bores up to date after one feature, and complete that
 * feature's own report. A cut can split any bore, its own copies included, and
 * the boolean then names the pieces as split children. The pieces are still one
 * thread, so the site is restated with them on the feature that split it. A bore
 * no part carries any more is forgotten.
 */
export function settleThreadSites(
  repo: Repository,
  partStore: Readonly<Record<string, PartSolid>>,
  result: { thread?: unknown },
): void {
  const before = currentThreadSites(repo)
  const reported = result.thread as ThreadDisplayData | undefined
  if (before.length === 0 && reported === undefined) return
  const present = new Set<string>()
  for (const part of Object.values(partStore)) {
    for (const uuid of part.face_uuids ?? []) if (uuid !== null) present.add(uuid)
  }
  const own = new Set(reported?.sites ?? [])
  const settled: ThreadSiteData[] = []
  const restated: ThreadSiteData[] = []
  for (const site of reported === undefined ? before : foldThreadSites(before, reported)) {
    const bores = site.bore_uuids.flatMap(uuid => boreFamily(uuid, present))
    if (bores.length === 0) continue
    const now = { ...site, bore_uuids: bores }
    settled.push(now)
    // An older site that only lost pieces needs no word: a missing face shades
    // nothing.
    if (own.has(site) || bores.some(uuid => !site.bore_uuids.includes(uuid))) restated.push(now)
  }
  repo.register(THREAD_SITES_KEY, settled)
  if (restated.length > 0 || reported?.dropped !== undefined) {
    result.thread = { ...reported, sites: restated } satisfies ThreadDisplayData
  } else {
    delete result.thread
  }
}

/**
 * The uuids the bore named `bore` carries on a shape whose face uuids are
 * `present`: itself if it survived whole, else its split children, and theirs
 * if a later cut split a piece again. Pure identity (the split names are
 * derived from the parent uuid and the child index), never a geometry match.
 *
 * A present uuid is a leaf: a split replaces the parent's name with its
 * children's, so the common whole bore costs one lookup. An absent one was
 * split; its children are numbered from 0, and each is present, split again
 * (absent with children of its own), or consumed outright by a later cut,
 * which leaves a gap in the numbering. So the scan tolerates a few
 * consecutive misses before it concludes the children ended. Both bounds keep
 * a bore that vanished entirely to a few dozen hashes.
 */
const BORE_SPLIT_DEPTH = 3
const BORE_SPLIT_GAP = 3

export function boreFamily(bore: string, present: ReadonlySet<string>): string[] {
  const out: string[] = []
  const visit = (uuid: string, depth: number): boolean => {
    if (present.has(uuid)) {
      out.push(uuid)
      return true
    }
    if (depth >= BORE_SPLIT_DEPTH) return false
    let found = false
    let misses = 0
    for (let i = 0; i < present.size && misses < BORE_SPLIT_GAP; i++) {
      if (visit(mintFaceUuid(splitFacePath(uuid, i)), depth + 1)) {
        found = true
        misses = 0
      } else {
        misses++
      }
    }
    return found
  }
  visit(bore, 0)
  return out
}
