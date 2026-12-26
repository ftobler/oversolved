// What a cap side token says beyond the feature and the side.
//
// `@ex1/cap|end` names every face that caps `ex1` at its end, and several faces
// can do that at once: the caps of several areas, the copies a pattern made, the
// pieces a slot left. Each step that makes another face of that kind appends a
// tag, so the token of a dead pick still says which one it was:
//
//   area.<outer>[-<region>][.<shared line>...]
//                                     one of several areas. <outer> digests the
//                                     entities of its outer boundary, <region>
//                                     those of its holes too, where it has any;
//                                     the rest name the entities that bound a
//                                     second area as well.
//   copy.<scope>...                   a copy whose uuids were re-minted, by the
//                                     same scope that went into the uuids.
//   split                             one piece of a face or an edge a step cut
//                                     apart.
//   moved.<feature>                   the face left its feature's own cap plane.
//
// Tags are lineage: symbolic names only, never a position. A copy is another
// face, so its tag must match. The other tags qualify how sure a match can be;
// `queryCapHandoff` weighs them.

import { capRegionKey, digestName, mintCopyUuid, wholeFaceUuid } from './constructionName'
import { isCapSideToken, isInternalToken, parseStandIn, standInToken } from './queryWire'

const AREA = 'area.'
const COPY = 'copy.'
const SPLIT = 'split'
const MOVED = 'moved.'

/** `tokens` with `tag` on each cap side; every other token is kept as it is. */
function tagged(tokens: readonly string[], tag: string): string[] {
  return tokens.map((t) => (isCapSideToken(t) ? `${t}|${tag}` : t))
}

/** The ancestry of a copy of a face, `scope` being what its uuid was re-minted
 *  under. */
export function copiedCapSides(tokens: readonly string[], ...scope: (string | number)[]): string[] {
  return tagged(tokens, COPY + scope.join('.'))
}

// ─── what a face stands for ───

/**
 * The faces `uuid` takes the place of where an edge ends at it, as labels. A blend
 * stands for the two faces it rounds off and a shell's rim for the face it
 * replaced (their stand-in tokens); any other face for itself, a cap by its side
 * so that its areas can come and go, a piece by the face it was cut from.
 */
export function standsFor(uuid: string, tokens: readonly string[] = []): string[] {
  const replaced = tokens.map(parseStandIn).filter((label) => label !== null)
  if (replaced.length > 0) return [...new Set(replaced)]
  const caps = tokens.filter(isCapSideToken).map((t) => readCapSide(t).face)
  return caps.length > 0 ? [...new Set(caps)].sort() : [wholeFaceUuid(uuid)]
}

/** `tokens` with the stand-ins of `labels` in place of the internal ones they had. */
export function withStandIns(tokens: readonly string[], labels: Iterable<string>): string[] {
  return [...tokens.filter((t) => !isInternalToken(t)), ...[...new Set(labels)].map(standInToken)]
}

/** The ancestry of a copied face: `copiedCapSides`, and what a stand-in replaced
 *  is the copy of that face, named by the same `pathOf` as the copy itself. */
export function copiedLineage(
  tokens: readonly string[],
  pathOf: (sourceUuid: string) => string,
  ...scope: (string | number)[]
): string[] {
  return copiedCapSides(tokens, ...scope).map((token) => {
    const label = parseStandIn(token)
    if (label === null) return token
    return standInToken(isCapSideToken(label) ? copiedCapSides([label], ...scope)[0] : mintCopyUuid(label, pathOf))
  })
}

/** The ancestry of one piece of a face or an edge that was cut apart. */
export function splitCapSides(tokens: readonly string[]): string[] {
  return tokens.map((t) => (isCapSideToken(t) && !t.split('|').includes(SPLIT) ? `${t}|${SPLIT}` : t))
}

/** The ancestry of a face `featureId` carried out of its plane. */
export function movedCapSides(tokens: readonly string[], featureId: string): string[] {
  return tagged(tokens, MOVED + featureId)
}

/** The side token of one cap among several: `net` is the area's own profile
 *  entities, `outer` those on its outer boundary, `shared` the entities that
 *  bound more than one area. */
export function areaCapSide(
  side: string,
  net: readonly string[],
  outer: readonly string[],
  shared: ReadonlySet<string>,
): string {
  const [region, boundary] = [capRegionDigest(net), capRegionDigest(outer)]
  const area = region === boundary ? boundary : `${boundary}-${region}`
  const own = [...new Set(net)].filter((t) => shared.has(t)).sort()
  return `${side}|${AREA}${[area, ...own.map(digestName)].join('.')}`
}

/** A cap side token without its area: the token of the side's only cap. */
export function withoutArea(token: string): string {
  return token.split('|').filter((part) => !part.startsWith(AREA)).join('|')
}

/** The digest an area tag names a set of profile entities by. */
export function capRegionDigest(net: readonly string[]): string {
  return digestName(capRegionKey([...net]))
}

/** Which area a cap was, when its feature had several. */
export interface CapArea {
  // Digest of the outer boundary's entities: what makes it the same area,
  // whatever holes are drawn into it.
  outer: string
  // Digest of all its entities, holes included.
  region: string
  // Digests of its entities that bounded a second area too.
  shared: ReadonlySet<string>
}

export interface CapSideRead {
  // The feature, the side and every copy scope: what must match.
  face: string
  // The features that moved the face, in order; '' for none.
  moved: string
  // Whether the element is a piece of a cap or a rim that was cut apart.
  split: boolean
  area: CapArea | null
}

export function readCapSide(token: string): CapSideRead {
  const face: string[] = []
  const moved: string[] = []
  const read: CapSideRead = { face: '', moved: '', split: false, area: null }
  for (const part of token.split('|')) {
    if (part.startsWith(AREA)) {
      const [area, ...shared] = part.slice(AREA.length).split('.')
      const [outer, region = outer] = area.split('-')
      read.area = { outer, region, shared: new Set(shared) }
    } else if (part === SPLIT) read.split = true
    else if (part.startsWith(MOVED)) moved.push(part)
    else face.push(part)
  }
  return { ...read, face: face.join('|'), moved: moved.join('|') }
}
