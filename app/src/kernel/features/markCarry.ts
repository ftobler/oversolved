// Surface marks across features that copy, move or split a marked wall.
//
// A mark is metadata on a wall face, so a leaf that gives the face a new UUID
// or a new place has to say so again: it reports the moved sites as its own
// `thread` block. The sites a leaf starts from come out of the repository, under
// one key that holds every marked wall as it stands after the features so far.
// The feature solver keeps that record (`settleMarkSites`), it rides the
// repository snapshot through every checkpoint, and no boolean, fillet or shell
// has to know about marks for it to stay right: a wall is on a part exactly
// when the part still carries the face UUID.

import type { ThreadDisplayData, MarkSiteData } from '@/types/cad'
import type { DisposeScope } from '../occ/disposeScope'
import type { HandleTable } from '../occ/handleTable'
import type { OccModule, OccPntValue, OccShape, OccTrsf } from '../occ/occTypes'
import type { FaceOrigin } from '../occ/booleans'
import type { SubShapeMap } from '../occ/subshapeIdentity'
import type { PartSolid } from '../types3d'
import type { Repository } from '../query'
import { isPieceOf } from '../constructionName'
import { canonicalFaces } from '../occ/partNames'
import { foldMarkSites } from '../markSites'

const MARK_SITES_KEY = '_mark_sites'

function currentMarkSites(repo: Repository): readonly MarkSiteData[] {
  return (repo.elements.get(MARK_SITES_KEY) as MarkSiteData[] | undefined) ?? []
}

/** The given marked walls that are on one part, each narrowed to the faces the
 *  part carries: a hole that severed its part leaves pieces on both. */
export function sitesOnPart(
  sites: readonly MarkSiteData[],
  part: Pick<PartSolid, 'face_uuids'>,
): MarkSiteData[] {
  if (sites.length === 0) return []
  const present = new Set(part.face_uuids ?? [])
  return sites
    .map(site => ({ ...site, wall_uuids: site.wall_uuids.filter(uuid => present.has(uuid)) }))
    .filter(site => site.wall_uuids.length > 0)
}

/** The marked walls a part of this build carries before the current feature. */
export function markSitesOfPart(repo: Repository, part: Pick<PartSolid, 'face_uuids'>): MarkSiteData[] {
  return sitesOnPart(currentMarkSites(repo), part)
}

/** The face names of every marked wall of the build before the current feature. */
export function markedWalls(repo: Repository): string[] {
  return currentMarkSites(repo).flatMap(site => site.wall_uuids)
}

/**
 * The walls that took in a tool's marked walls during one feature's booleans. A
 * wall merged into an existing wall loses its name to it, so its mark has to
 * go on under that wall's name. A leaf notes each boolean and then carries the
 * sites it reports.
 */
export class FoldedWalls {
  private readonly wallsOf = new Map<string, string[]>()
  private readonly marked: Set<string>

  // `marked` are the walls that already have a mark, which they keep.
  constructor(marked: Iterable<string> = []) {
    this.marked = new Set(marked)
  }

  // `wallUuid` is the name the reported site uses for a tool face.
  note(
    faceOrigin: readonly FaceOrigin[],
    toolFaceNames: SubShapeMap<string> | null,
    faceNames: SubShapeMap<string>,
    wallUuid: (uuid: string) => string = uuid => uuid,
  ): void {
    if (toolFaceNames === null) return
    for (const { output, folded } of faceOrigin) {
      if (folded === undefined) continue
      const wall = faceNames.get(output)
      if (wall === undefined) continue
      for (const face of folded) {
        const uuid = toolFaceNames.get(face)
        if (uuid === undefined) continue
        const markedWall = wallUuid(uuid)
        this.wallsOf.set(markedWall, [...(this.wallsOf.get(markedWall) ?? []), wall])
      }
    }
  }

  // The sites, each also on the plain walls their walls were merged into. A
  // wall keeps its own names beside them: a hole through two walls can join
  // one and cut the other anew, and a name no face carries is dropped when the
  // feature is settled.
  carry(sites: readonly MarkSiteData[]): MarkSiteData[] {
    for (const site of sites) for (const uuid of site.wall_uuids) this.marked.add(uuid)
    return sites.map(site => {
      const plain = site.wall_uuids
        .flatMap(uuid => this.wallsOf.get(uuid) ?? [])
        .filter(wall => !this.isMarked(wall))
      if (plain.length === 0) return site
      const walls = [...new Set(plain)]
      for (const wall of walls) this.marked.add(wall)
      return { ...site, wall_uuids: [...site.wall_uuids, ...walls] }
    })
  }

  private isMarked(wall: string): boolean {
    return this.marked.has(wall) || [...this.marked].some(uuid => isPieceOf(wall, uuid))
  }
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
 * Marked walls carried through a copy's or a move's transform. `wallUuid` is
 * the naming the same operation gave the faces: the copy's path function, or
 * the identity for a part moved in place. A mirror reflects the axis. The
 * radius and the length follow the transform's own factor, which is a unit
 * change (an inch source in a millimetre host), so the mark itself stays what
 * it was; a caller that really resizes the part drops the sites instead.
 */
export function carryMarkSites(
  oc: OccModule,
  scope: DisposeScope,
  sites: readonly MarkSiteData[],
  trsf: OccTrsf,
  wallUuid: (uuid: string) => string,
): MarkSiteData[] {
  const out: MarkSiteData[] = []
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
      wall_uuids: site.wall_uuids.map(wallUuid),
    })
  }
  return out
}

/** The `thread` block a leaf's result reports for the walls it carried, or nothing. */
export function markResult(sites: MarkSiteData[]): { thread?: ThreadDisplayData } {
  return sites.length === 0 ? {} : { thread: { sites } }
}

/** One face's analytic cylinder extent, read from its exact OCC surface. */
function faceExtent(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
  axis: [number, number, number],
): { center: [number, number, number]; length: number; radius: number } | null {
  let adaptor
  try {
    adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
  } catch {
    return null
  }
  if (adaptor.GetType().value !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value) return null
  const cyl = scope.track(adaptor.Cylinder())
  const ax = scope.track(cyl.Axis())
  const dir = scope.track(ax.Direction())
  const surfAxis: [number, number, number] = [dir.X(), dir.Y(), dir.Z()]
  const len = Math.hypot(surfAxis[0], surfAxis[1], surfAxis[2])
  if (!(len > 1e-12)) return null
  const unit = surfAxis.map(n => n / len) as [number, number, number]
  const pos = scope.track(cyl.Position())
  const loc = scope.track(pos.Location())
  const v0 = adaptor.FirstVParameter()
  const v1 = adaptor.LastVParameter()
  const lowV = Math.min(v0, v1)
  const highV = Math.max(v0, v1)
  const base: [number, number, number] = [loc.X(), loc.Y(), loc.Z()]
  const at = (v: number): [number, number, number] => [
    base[0] + unit[0] * v,
    base[1] + unit[1] * v,
    base[2] + unit[2] * v,
  ]
  const a = at(lowV)
  const b = at(highV)
  const proj = (p: [number, number, number]): number =>
    p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2]
  const pa = proj(a)
  const pb = proj(b)
  const minP = Math.min(pa, pb)
  const maxP = Math.max(pa, pb)
  // The centre stays on the face's own axis line: project one axis point onto
  // the low end along the stored direction.
  const baseProj = proj(base)
  const shift = minP - baseProj
  const center: [number, number, number] = [
    base[0] + axis[0] * shift,
    base[1] + axis[1] * shift,
    base[2] + axis[2] * shift,
  ]
  return { center, length: maxP - minP, radius: cyl.Radius() }
}

/** Re-read one full-length site's face extent on the settled parts. */
function extendFullLength(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  site: MarkSiteData,
  presentParts: readonly PartSolid[],
): { site: MarkSiteData; changed: boolean } {
  if (site.full_length !== true) return { site, changed: false }
  for (const part of presentParts) {
    if (part.shape === null) continue
    const uuids = site.wall_uuids.filter(uuid => part.face_uuids?.includes(uuid))
    if (uuids.length === 0) continue
    let shape: OccShape
    try {
      shape = table.get<OccShape>(part.shape)
    } catch {
      continue
    }
    // `face_uuids` is aligned to the canonical face order, not the sorted pick
    // order, so read the face at its own canonical index.
    const faces = canonicalFaces(oc, scope, shape)
    for (const uuid of uuids) {
      const index = part.face_uuids?.indexOf(uuid) ?? -1
      if (index < 0 || index >= faces.length) continue
      const extent = faceExtent(oc, scope, faces[index], site.axis)
      if (extent === null || !(extent.length > 0)) continue
      const changed = Math.abs(extent.length - site.length) > 1e-9
        || Math.abs(extent.radius - site.radius) > 1e-9
        || extent.center.some((c, i) => Math.abs(c - site.center[i]) > 1e-9)
      if (!changed) return { site, changed: false }
      return {
        site: { ...site, center: extent.center, radius: extent.radius, length: extent.length },
        changed: true,
      }
    }
  }
  return { site, changed: false }
}

/**
 * Bring the build's marked walls up to date after one feature, and complete
 * that feature's own report. A cut can split any wall, its own copies included,
 * and the boolean then names the pieces as split children. The pieces are still
 * one mark, so the site is restated with them on the feature that split it. A
 * wall no part carries any more is forgotten, and a full-length mark reads its
 * face's extent again so a later chamfer shortens it.
 */
export function settleMarkSites(
  repo: Repository,
  partStore: Readonly<Record<string, PartSolid>>,
  result: { thread?: unknown },
  oc?: OccModule,
  scope?: DisposeScope,
  table?: HandleTable,
): void {
  const before = currentMarkSites(repo)
  const reported = result.thread as ThreadDisplayData | undefined
  if (before.length === 0 && reported === undefined) return
  const present = new Set<string>()
  for (const part of Object.values(partStore)) {
    for (const uuid of part.face_uuids ?? []) if (uuid !== null) present.add(uuid)
  }
  const own = new Set(reported?.sites ?? [])
  const settled: MarkSiteData[] = []
  const restated: MarkSiteData[] = []
  const parts = Object.values(partStore)
  for (const site of reported === undefined ? before : foldMarkSites(before, reported)) {
    const walls = site.wall_uuids.flatMap(uuid => wallFamily(uuid, present))
    if (walls.length === 0) continue
    const now = { ...site, wall_uuids: walls }
    const extended = oc !== undefined && scope !== undefined && table !== undefined
      ? extendFullLength(oc, scope, table, now, parts)
      : { site: now, changed: false }
    settled.push(extended.site)
    // An older site that only lost pieces needs no word: a missing face shades
    // nothing. A full-length site whose extent moved must be restated so the
    // feature that trimmed it carries the new run length.
    if (own.has(site) || extended.changed || walls.some(uuid => !site.wall_uuids.includes(uuid))) {
      restated.push(extended.site)
    }
  }
  repo.register(MARK_SITES_KEY, settled)
  if (restated.length > 0 || reported?.dropped !== undefined) {
    result.thread = { ...reported, sites: restated } satisfies ThreadDisplayData
  } else {
    delete result.thread
  }
}

/**
 * The uuids the wall named `wall` carries on a shape whose face uuids are
 * `present`: itself if it survived whole, else its pieces, and theirs if a later
 * cut split a piece again. Pure identity (a piece's name ends in its parent's),
 * never a geometry match. A split replaces the parent's name with its pieces', so
 * the common whole wall costs one lookup.
 */
export function wallFamily(wall: string, present: ReadonlySet<string>): string[] {
  return present.has(wall) ? [wall] : [...present].filter((uuid) => isPieceOf(uuid, wall))
}

// Old names the other leaves still read while the rename lands; the mark names
// are canonical.
export const markSitesKey = MARK_SITES_KEY
