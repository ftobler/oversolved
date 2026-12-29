/**
 * The drawing projection's cosmetic thread table.
 *
 * A tapped hole changes no geometry, so hidden-line removal draws only its
 * bore (the minor diameter). The thread's major diameter and its end are
 * derived by the drawing from one row per tapped bore: where the run starts, its
 * axis, how far it goes, both radii and what the thread is called. A bore is
 * found by the same identity the viewport shades by (the UUID in its face
 * query), never by matching a radius.
 *
 * Every value is in the frame the HLR ran in. A placed assembly part's sites are
 * posed with the instance transform and scaled to millimetres first (`poseSites`),
 * the same placement its B-rep took, so a thread sits on the placed bore.
 */

import type { Transform3D } from '../../types/cad'
import { rotateVector, transformQuat, transformTranslation } from '../../utils/transform3d'
import { queryUuids, type ThreadSite, type ThreadSiteIndex } from '../markSites'
import type { DvpThread } from './dvpCodec'
import type { BodySourceTable } from './sourceTables'

/**
 * `index` carried by a rigid instance transform after a uniform scale to the
 * assembly's millimetre frame. The scale acts on the local point first, as the
 * B-rep placement does. Records stay shared: the pieces of one split bore are
 * still one site afterwards.
 */
export function poseSites(index: ThreadSiteIndex | null, transform: Transform3D, scale: number): ThreadSiteIndex | null {
  if (index === null) return null
  const q = transformQuat(transform)
  const t = transformTranslation(transform)
  const posed = new Map<ThreadSite, ThreadSite>()
  const out = new Map<string, ThreadSite>()
  for (const [uuid, site] of index) {
    let moved = posed.get(site)
    if (moved === undefined) {
      const center = rotateVector(q, [site.center[0] * scale, site.center[1] * scale, site.center[2] * scale])
      moved = {
        center: [center[0] + t[0], center[1] + t[1], center[2] + t[2]],
        axis: rotateVector(q, site.axis),
        length: site.length * scale,
        pitch: site.pitch * scale,
        wall: site.wall * scale,
        minor: site.minor * scale,
        major: site.major * scale,
        name: site.name,
        mark: site.mark,
        external: site.external,
      }
      posed.set(site, moved)
    }
    out.set(uuid, moved)
  }
  return out
}

/**
 * One thread row per tapped site of one body. Only cylinder faces count, and a
 * site whose bore a gap split into pieces is emitted once, on its first piece,
 * so the split bore does not draw two overlapping sets of lines.
 *
 * `faceRows` maps the body's render face index to its DVP face row (-1 for a
 * face the table omitted) and `canonOfFace` the render index to the canonical
 * one that `faceFacts` is keyed by.
 */
export function threadRowsForTable(
  table: BodySourceTable,
  faceRows: Int32Array,
  canonOfFace: Int32Array,
  sites: ThreadSiteIndex | null,
): DvpThread[] {
  if (sites === null) return []
  const seen = new Set<ThreadSite>()
  const out: DvpThread[] = []
  table.faceQueries.forEach((query, face) => {
    const row = faceRows[face]
    if (row === undefined || row < 0) return
    const canon = canonOfFace[face]
    if (table.faceFacts[canon]?.surfaceType !== 'cylinderface') return
    for (const uuid of queryUuids(query)) {
      const site = sites.get(uuid)
      if (site === undefined) continue
      if (!seen.has(site)) {
        seen.add(site)
        out.push({
          face: row,
          center: site.center,
          axis: site.axis,
          length: site.length,
          wall: site.wall,
          minor: site.minor,
          major: site.major,
          external: site.external,
          mark: site.mark,
        })
      }
      break
    }
  })
  return out
}
