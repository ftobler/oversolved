// The hand-off for a pick on a cap, or on a cap's rim, whose construction name
// died while its feature still caps that side. A sketch edit that turns one area
// into several (or back) has to rename the caps, because each needs a name of its
// own; the lineage still says which feature and which side the pick was on.
//
// Lineage only: the candidates are the live elements with the query's own side,
// copy and creator, and the profile entities they share decide between them.
// Position never does. The one geometric read, whether the caps lie in one plane,
// picks nothing: it only proves that the answer is the same whichever is taken.
//
// A look-alike must never answer for a face that is gone. What the pick's tags
// say about it (`capSideTags`) sets how much proof a match needs.
//
// The resolver calls this for a dead uuid, so every consumer of a query recovers
// alike.

import { capRegionDigest, readCapSide, type CapArea } from './capSideTags'
import { digestName } from './constructionName'
import { AmbiguousQueryError, isDict, isSubtype, objType } from './queryCoerce'
import { isCapSideToken, partitionAncestryIds } from './queryWire'

/** What the consumer does with the pick. A sketch plane, a datum or an up-to
 *  target reads only the plane a face lies in; everything else works on the
 *  element itself, and the wrong one of two caps would be the wrong part. */
export type PickNeed = 'element' | 'plane'

/** One registered element with a construction name. */
export interface NamedElement {
  eid: string
  element: unknown
  // The ancestor set the element is registered under.
  tokens: ReadonlySet<string>
}

/** The lineage of an element's cap sides, tags read. */
interface Sides {
  // Every feature, side and copy scope: another value is another face.
  face: string
  moved: string
  split: boolean
  // One per side in `face`, null where the cap was the side's only one.
  areas: (CapArea | null)[]
}

/** A dead pick on a cap or a cap's rim, as its query tells it. */
export interface CapPick {
  uuid: string
  sides: Sides
  // The feature it names as creator. It keeps the edge a chamfer left behind
  // from answering for the rim that was chamfered.
  refs: string[]
  entities: ReadonlySet<string>
}

/** A profile entity token, `@<sketch>/<entity>`; not a cap side, and not a
 *  body's index tag (`@body_x/face3`), which is a position. */
function isEntityToken(id: string): boolean {
  return id.startsWith('@') && id.includes('/') && !id.startsWith('@body_') && !isCapSideToken(id)
}

function sidesOf(tokens: Iterable<string>): Sides | null {
  const reads = [...tokens].filter(isCapSideToken).sort().map(readCapSide)
    // By face, so that two elements with the same sides list their areas alike.
    .sort((a, b) => (a.face < b.face ? -1 : a.face > b.face ? 1 : 0))
  if (reads.length === 0) return null
  return {
    face: reads.map((r) => r.face).join(' '),
    moved: reads.map((r) => r.moved).join(' '),
    split: reads.some((r) => r.split),
    areas: reads.map((r) => r.area),
  }
}

/**
 * The pick a query names, or null when it is not on a cap or a cap's rim. The
 * body is not read: areas that split up or join move between bodies.
 */
export function readCapPick(ids: readonly string[]): CapPick | null {
  const { uuids, lineage } = partitionAncestryIds(ids)
  if (uuids.length !== 1) return null
  const sides = sidesOf(lineage)
  if (sides === null) return null
  return {
    uuid: uuids[0],
    sides,
    refs: lineage.filter((id) => id.startsWith('@') && !id.includes('/') && !id.startsWith('@body_')),
    entities: new Set(lineage.filter(isEntityToken)),
  }
}

const PLANE_TOLERANCE = 1e-6

/** Whether every candidate is a flat face lying in the plane of the first. */
function onePlane(candidates: readonly Candidate[]): boolean {
  const planes = candidates.map(({ element }) => {
    if (!isDict(element) || !Array.isArray(element.origin) || !Array.isArray(element.normal)) return null
    return { origin: element.origin as number[], normal: element.normal as number[] }
  })
  const first = planes[0]
  if (first === undefined || first === null) return false
  return planes.every((p) => {
    if (p === null) return false
    const along = p.normal.reduce((sum, c, i) => sum + c * first.normal[i], 0)
    const apart = p.origin.reduce((sum, c, i) => sum + (c - first.origin[i]) * first.normal[i], 0)
    const size = Math.max(1, ...p.origin.map(Math.abs), ...first.origin.map(Math.abs))
    return along > 1 - PLANE_TOLERANCE && Math.abs(apart) <= PLANE_TOLERANCE * size
  })
}

interface Candidate extends NamedElement {
  sides: Sides
  entities: string[]
}

/**
 * The one element the pick means now, or null when it is gone. Throws
 * AmbiguousQueryError when several are equally meant.
 */
export function chooseCapCandidate(
  pick: CapPick,
  typeRestriction: string | null,
  named: Iterable<NamedElement>,
  need: PickNeed,
): NamedElement | null {
  if (typeRestriction === null) return null
  const alike: Candidate[] = []
  for (const el of named) {
    if (!pick.refs.every((r) => el.tokens.has(r))) continue
    const sides = sidesOf(el.tokens)
    if (sides === null || sides.face !== pick.sides.face) continue
    alike.push({ ...el, sides, entities: [...el.tokens].filter(isEntityToken) })
  }
  const isA = (c: Candidate, type: string): boolean => {
    const t = objType(c.element)
    return t === type || isSubtype(t, type)
  }
  const typed = alike.filter((c) => isA(c, typeRestriction))
  if (typeRestriction === 'edge' || isSubtype(typeRestriction, 'edge')) {
    return chooseRim(pick, typed, alike.filter((c) => isA(c, 'face')))
  }

  let tie: unknown = null
  try {
    const face = chooseFace(pick, typed)
    if (face !== null) return face
  } catch (e) {
    if (need === 'element' || !(e instanceof AmbiguousQueryError)) throw e
    tie = e
  }
  // The plane is the answer only while every cap of this side lies in it, a moved
  // one included: one that lies elsewhere may be the cap the pick was on.
  const inPlace = typed.filter((c) => c.sides.moved === pick.sides.moved)
  if (need === 'plane' && inPlace.length > 0 && onePlane(typed)) {
    // Any of them is the answer; ordering by profile entities first keeps the
    // rebuild repeatable whatever order the bodies come in.
    const orderKey = (c: Candidate): string => [...[...c.entities].sort(), ...[...c.tokens].sort()].join('+')
    return inPlace.reduce((a, b) => (orderKey(b) < orderKey(a) ? b : a))
  }
  if (tie !== null) throw tie
  return null
}

/**
 * The cap that is still the picked one. It shares the most profile entities with
 * the pick; sharing none, it is another area's cap.
 *
 * A pick on one of several areas needs more, because its neighbours were there
 * all along and may share a line with it: more than half of its entities, and
 * more than half of those that bounded no other area. One piece of a cap that
 * was cut apart is never the whole, nor the whole one of its pieces, nor one
 * piece another. The same goes for a cap that was moved since, or moved back.
 */
function chooseFace(pick: CapPick, candidates: readonly Candidate[]): Candidate | null {
  if (pick.sides.split || candidates.length === 0) return null
  const sharedWith = (c: Candidate): string[] => c.entities.filter((e) => pick.entities.has(e))
  const most = Math.max(...candidates.map((c) => sharedWith(c).length))
  if (most === 0) return null
  const best = candidates.filter((c) => sharedWith(c).length === most)
  if (best.length > 1) {
    throw new AmbiguousQueryError('The picked face became several faces that match it equally well; pick it again')
  }
  const [face] = best
  if (face.sides.split || face.sides.moved !== pick.sides.moved) return null
  const area = pick.sides.areas.find((a) => a !== null)
  if (area === undefined) return face
  const own = (entities: Iterable<string>): number =>
    [...entities].filter((e) => !area.shared.has(digestName(e))).length
  const sameRegion = most === pick.entities.size && face.entities.length === most
  const mostOfIt = most * 2 > pick.entities.size && own(sharedWith(face)) * 2 > own(pick.entities)
  return sameRegion || mostOfIt ? face : null
}

/**
 * Whether a rim still lies on the areas the picked one lay on. The outer boundary
 * decides, so a hole drawn into the area or taken out of it changes nothing. The
 * side's only cap carries no area tag; its own entities say which area it is.
 * A pick that was on the only cap has no area to compare.
 */
function onPickedAreas(pick: CapPick, rim: Candidate, caps: readonly Candidate[]): boolean {
  return pick.sides.areas.every((area, i) => {
    if (area === null) return true
    const now = rim.sides.areas[i]
    if (now !== null) return now.outer === area.outer
    return caps.length > 0 && caps.every((cap) => [area.outer, area.region].includes(capRegionDigest(cap.entities)))
  })
}

/**
 * The rim edge that is still the picked one: it lies on exactly the entities the
 * query names, and it is the only one. A line says nothing about which area it
 * bounds, because another one can be drawn on it later, so a rim of one of
 * several areas also needs its own area back (`onPickedAreas`). One piece of a rim
 * that a notch cut apart is never the whole, nor another piece.
 */
function chooseRim(pick: CapPick, edges: readonly Candidate[], caps: readonly Candidate[]): Candidate | null {
  if (pick.sides.split || pick.entities.size === 0) return null
  const same = edges.filter((c) =>
    c.entities.length === pick.entities.size && c.entities.every((e) => pick.entities.has(e))
    && onPickedAreas(pick, c, caps))
  if (same.length > 1) {
    throw new AmbiguousQueryError('The picked edge became several edges of the same sketch line; pick it again')
  }
  const [rim] = same
  return rim !== undefined && !rim.sides.split && rim.sides.moved === pick.sides.moved ? rim : null
}
