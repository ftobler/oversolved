// The cut that stands in for a fillet/chamfer the rolling-ball builder refused
// because the blend uses up a face it was not asked to touch.
//
// The policy is here, the geometry in occ/cornerBlend.ts. An edge qualifies
// only when the cut is exactly what a rolling-ball blend would produce: a
// constant cross-section (a straight edge between two planes, or a whole circle
// between a plane and a cylinder), no tangent-chain neighbours (so OCC's
// propagation semantics are unchanged), every other face at both ends of a
// straight edge planar and square to it (a blend ends flat on such a cap), and a
// face that is used up. That face is the cause this fallback exists for, not a
// general retry. It is either a small END face the setback runs past, or a face
// BESIDE the edge exactly as wide as the setback.
//
// Naming is the hard part and is what makes the two builders interchangeable: a
// rolling-ball fillet mints one UUID per blend face from the picked edge
// (`filletFacePath`). The cut's blend face carries the same symbolic name, so
// it gets the SAME UUID, and inherited faces come through the boolean's
// Modified history exactly like a hand-authored cut. A fully consumed face has
// no image, which is the honest record: it is gone.
//
// The modifier's `EdgeFallback` contract is what the leaf hands it; the factories
// at the bottom build one per blend spec.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape, OccSubShape } from '../occ/occTypes'
import { canonicalEdges, canonicalVertices } from '../occ/partNames'
import { SubShapeMap } from '../occ/subshapeIdentity'
import { booleanWithDiff, commonVolume, type FaceOrigin } from '../occ/booleans'
import { minDistance } from '../occ/measureExtrema'
import { edgeToGeom, faceArea } from '../occ/primitives'
import { volumeOf } from '../occ/volume'
import {
  consumedEndFace,
  cornerFit,
  facesAtVertex,
  makeCornerTool,
  planarFaceNormal,
  SQUARE_ANGULAR_TOL,
  type CornerBlendSpec,
  type CornerFit,
} from '../occ/cornerBlend'
import {
  chamferReferenceFace,
  exploreFaces,
  type ChamferParams,
  type EdgeFallback,
  type NewNames,
} from '../occ/edgeModifier'
import { filletFacePath, mintFaceUuid } from '../constructionName'
import { withoutCapSides } from '../queryWire'
import { transferBooleanNames } from './booleanLineage'
import { tangentChain } from './tangentChain'
import { swallowUnlessTrap } from '../errors'
import { OCC_CONFUSION } from '../solverConstants'

type Vec3 = [number, number, number]

/** Which adjacent face an asymmetric chamfer measures its distance on. */
type ReferenceFace = (oc: OccModule, scope: DisposeScope, shape: OccShape, edge: OccShape) => OccShape | null

/** How close a setback must be to a face's width to use the face up. The blend
 *  is then built with the exact width, so no sliver of the face is left. */
const USED_UP_TOL = 1e-6

function fallback(blend: CornerBlendSpec, createdBy: string, referenceFace?: ReferenceFace): EdgeFallback {
  const placedCorner = (oc: OccModule, scope: DisposeScope, shape: OccShape, edge: OccShape): PlacedCorner | null => {
    const fit = cornerFit(oc, scope, shape, edge, blend, referenceFace?.(oc, scope, shape, edge) ?? null)
    return fit === null ? null : placeOnFaces(oc, scope, edge, fit, blend.kind)
  }
  return {
    qualifies(oc, scope, shape, edge, picks) {
      try {
        const corner = placedCorner(oc, scope, shape, edge)
        if (corner === null) return false
        const { fit, usedUp } = corner
        // OCC continues a blend across a G1 joint; a cut stops at the edge, so
        // a chain would build something the maker would not have.
        if (tangentChain(oc, shape, [edge]).chain !== 1) return false
        // A whole circle has no ends, so no cap and no end face.
        if (fit.circle === null && !squareCaps(oc, scope, shape, edge, fit)) return false
        if (usedUp.length > 0) return !otherPickTouches(oc, scope, edge, picks, usedUp)
        return fit.circle === null && consumedEndFace(oc, scope, shape, edge, fit) !== null
      } catch (e) {
        swallowUnlessTrap(e)
        return false
      }
    },
    build(oc, scope, shape, edge, names) {
      let cutShape: OccShape | null = null
      try {
        const corner = placedCorner(oc, scope, shape, edge)
        if (corner === null) return null
        // Without a construction UUID for the picked edge the maker would have
        // left the blend unnamed too, so the fallback cannot keep identity. A
        // body that carries no names at all still builds; the cut is just
        // unnamed like any other lineage-free modifier result.
        const edgeUuid = names?.edgeNames.get(edge as OccSubShape)
        if (names !== null && edgeUuid === undefined) return null
        const tool = makeCornerTool(oc, scope, corner.fit, blend.kind)
        if (tool === null) return null
        if (corner.usedUp.length > 0 && !insideBody(oc, scope, shape, tool.shape)) return null
        const blendUuid = edgeUuid === undefined ? null : mintFaceUuid(filletFacePath(createdBy, edgeUuid))
        const cut = booleanWithDiff(oc, scope, shape, tool.shape, 'cut')
        cutShape = cut.shape
        const carried = names === null || blendUuid === null
          ? null
          : carryNames(oc, scope, cut, names, { blendUuid, blendFace: tool.blendFace, createdBy, edgeUuid: edgeUuid as string })
        if (names !== null && carried === null) {
          // A cut that lost the blend's name would leave every pick on it to the
          // ancestral fallback, so it is refused rather than shipped unnamed.
          scope.release(cutShape)
          return null
        }
        // The cut shape is untracked on purpose: the modifier owns the result and
        // hands it out as the new body.
        return { shape: cut.shape, names: carried, diff: cut.diff }
      } catch (e) {
        swallowUnlessTrap(e)
        if (cutShape !== null) scope.release(cutShape)
        return null
      }
    },
  }
}

/** The cut for a fillet of `radius`, minting blend names under `createdBy`. */
export function makeFilletPrismFallback(radius: number, createdBy: string): EdgeFallback {
  return fallback({ kind: 'fillet', radius }, createdBy)
}

/** The cut for a chamfer of any kind. The two asymmetric kinds take their
 *  reference face from the same rule the normal builder uses, so each leg lands
 *  on the same face either way. */
export function makeChamferPrismFallback(params: ChamferParams, createdBy: string): EdgeFallback {
  const { kind, distance } = params
  if (kind === 'distance') return fallback({ kind: 'chamfer', distance }, createdBy)
  const reference: ReferenceFace = (oc, scope, shape, edge) =>
    chamferReferenceFace(oc)(edge, { scope, faces: exploreFaces(oc, scope, shape) }, params.reverse === true)
  const spec: CornerBlendSpec = kind === 'two_distance'
    ? { kind: 'chamfer', distance, distance2: params.distance2 ?? distance }
    : { kind: 'chamfer', distance, angleRad: (params.angleDeg ?? 45) * (Math.PI / 180) }
  return fallback(spec, createdBy, reference)
}

// On in production. The refusal tests turn it off so the refusal path keeps a
// user-visible message: with the fallback available the same pick builds, so the
// plain refusal would never be reached.
let prismEnabled = true

/** Test-only: whether the leaves offer the cut fallback. */
export function setEndFacePrismEnabledForTest(enabled: boolean): void {
  prismEnabled = enabled
}

/** Whether the leaves should offer the cut fallback (production: always). */
export function endFacePrismEnabled(): boolean {
  return prismEnabled
}

/**
 * Both ends of the edge must meet planar caps square to it, with no other face
 * at the vertex leaning off square: the cut ends flush there, while a
 * rolling-ball blend can stop on a slanted or curved face in a way the cut
 * cannot reproduce.
 */
function squareCaps(
  oc: OccModule,
  scope: DisposeScope,
  shape: OccShape,
  edge: OccShape,
  fit: CornerFit,
): boolean {
  for (const vertex of canonicalVertices(oc, scope, edge) as OccShape[]) {
    for (const face of facesAtVertex(oc, scope, shape, vertex)) {
      if (fit.faces.some((adjacent) => (adjacent as OccSubShape).IsSame(face as OccSubShape))) continue
      const n = planarFaceNormal(oc, scope, face)
      if (n === null) return false
      const cos = Math.abs(n[0] * fit.direction[0] + n[1] * fit.direction[1] + n[2] * fit.direction[2])
      if (cos < Math.cos(SQUARE_ANGULAR_TOL)) return false
    }
  }
  return true
}

/** A corner whose setbacks fit the faces, and the faces they use up. */
interface PlacedCorner {
  fit: CornerFit
  usedUp: OccShape[]
}

/**
 * Hold the blend against the two faces it sits on. A setback short of the face's
 * width leaves the face standing; one equal to it uses the face up and is set to
 * exactly that width. Null when it runs past the face: then the maker refused
 * because the value is too big, and a tiny box would otherwise be "rounded" into
 * a sliver. Null too when the width is reached on a face that is not an even
 * strip along the edge, where the blend would run onto the next face in places.
 * Never a claim in a message: this only decides whether the cut is the
 * rolling-ball result.
 */
function placeOnFaces(
  oc: OccModule,
  scope: DisposeScope,
  edge: OccShape,
  fit: CornerFit,
  kind: CornerBlendSpec['kind'],
): PlacedCorner | null {
  const usedUp: OccShape[] = []
  const widths: number[] = []
  const setbacks: [number, number] = [fit.setbacks[0], fit.setbacks[1]]
  for (const i of [0, 1] as const) {
    const face = fit.faces[i]
    const width = fit.circle === null
      ? faceWidthAcrossEdge(oc, scope, edge, face)
      : faceWidthAroundCircle(oc, scope, edge, fit, i)
    if (width === null || setbacks[i] > width + USED_UP_TOL) return null
    if (setbacks[i] < width - USED_UP_TOL) continue
    const evenStrip = Math.abs(faceArea(oc, scope, face) - stripArea(fit, i, width))
      <= 2 * USED_UP_TOL * (fit.length + width)
    if (!evenStrip) return null
    usedUp.push(face)
    widths.push(width)
    setbacks[i] = width
  }
  if (kind === 'fillet' && widths.length > 0) {
    // An arc has one radius, so both legs take the width together.
    if (Math.abs(widths[0] - widths[widths.length - 1]) > OCC_CONFUSION) return null
    setbacks[0] = setbacks[1] = widths[0]
  }
  return { fit: { ...fit, setbacks }, usedUp }
}

/** Which way a circle's face `i` runs from the edge: along the radius (positive
 *  outwards, a flat face) or 0 along the axis (the cylinder). */
function radialSense(fit: CornerFit, i: 0 | 1): number {
  const circle = fit.circle
  if (circle === null) return 0
  const t = fit.inward[i]
  const along = [0, 1, 2].reduce((sum, k) => sum + t[k] * (fit.from[k] - circle.centre[k]), 0) / circle.radius
  return Math.abs(along) > 0.5 ? Math.sign(along) : 0
}

/** The area of an even strip `width` wide along the whole edge on face `i`. */
function stripArea(fit: CornerFit, i: 0 | 1, width: number): number {
  const sense = radialSense(fit, i)
  if (fit.circle === null || sense === 0) return fit.length * width
  const { radius } = fit.circle
  return Math.PI * Math.abs((radius + sense * width) ** 2 - radius ** 2)
}

/**
 * How far face `i` reaches from a circular edge before its nearest other
 * border. The cylinder's seam starts on the edge itself and is no border. A disc
 * has no other border, so it reaches to the axis.
 */
function faceWidthAroundCircle(
  oc: OccModule,
  scope: DisposeScope,
  edge: OccShape,
  fit: CornerFit,
  i: 0 | 1,
): number | null {
  const circle = fit.circle
  if (circle === null) return null
  const own = canonicalVertices(oc, scope, edge)
  let width = Infinity
  for (const border of canonicalEdges(oc, scope, fit.faces[i]) as OccShape[]) {
    if (canonicalVertices(oc, scope, border).some((v) => own.some((o) => o.IsSame(v)))) continue
    const gap = coaxialGap(oc, scope, border, circle) ?? minDistance(oc, edge, border)?.value
    if (gap === undefined) return null
    width = Math.min(width, gap)
  }
  if (width === Infinity) return radialSense(fit, i) < 0 ? circle.radius : null
  return width > 1e-9 ? width : null
}

/** The distance between two circles about one axis, which has infinitely many
 *  nearest pairs and so is no question for an extremum search. Null for any
 *  other border. */
function coaxialGap(
  oc: OccModule,
  scope: DisposeScope,
  border: OccShape,
  circle: NonNullable<CornerFit['circle']>,
): number | null {
  const { ed } = edgeToGeom(oc, scope, border)
  if (ed.kind !== 'circle') return null
  const off = ed.center.map((c, k) => c - circle.centre[k])
  const along = off.reduce((sum, c, k) => sum + c * circle.axis[k], 0)
  const aside = Math.hypot(...off.map((c, k) => c - along * circle.axis[k]))
  const cos = ed.axis.reduce((sum, c, k) => sum + c * circle.axis[k], 0)
  if (aside > OCC_CONFUSION || Math.abs(cos) < 1 - 1e-12) return null
  return Math.hypot(along, ed.radius - circle.radius)
}

/**
 * Whether another pick of the feature meets a face this blend uses up. Two such
 * blends meet in a mitre or share the face, and one cut per edge gives neither:
 * the first would reshape what the second is measured on.
 */
function otherPickTouches(
  oc: OccModule,
  scope: DisposeScope,
  edge: OccShape,
  picks: readonly OccShape[],
  usedUp: readonly OccShape[],
): boolean {
  const corners = usedUp.flatMap((face) => canonicalVertices(oc, scope, face))
  return picks.some((pick) =>
    !(pick as OccSubShape).IsSame(edge as OccSubShape) &&
    canonicalVertices(oc, scope, pick).some((v) => corners.some((c) => c.IsSame(v))))
}

/** Whether the whole tool is material of the body. Once a face is used up the
 *  blend reaches the body's next corner, and past a hole or an undercut there
 *  the cut would no longer be the blend. */
function insideBody(oc: OccModule, scope: DisposeScope, shape: OccShape, tool: OccShape): boolean {
  const whole = Math.abs(volumeOf(oc, scope, tool))
  return Math.abs(commonVolume(oc, scope, shape, tool) - whole) <= 1e-6 * whole
}

/** A straight edge's two end points, or null for a curved edge. */
function lineEnds(oc: OccModule, scope: DisposeScope, edge: OccShape): [Vec3, Vec3] | null {
  const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge))
  if (curve.GetType().value !== oc.GeomAbs_CurveType.GeomAbs_Line.value) return null
  const vertices = canonicalVertices(oc, scope, edge)
  if (vertices.length < 2) return null
  const a = scope.track(oc.BRep_Tool.Pnt(vertices[0]))
  const b = scope.track(oc.BRep_Tool.Pnt(vertices[vertices.length - 1]))
  return [[a.X(), a.Y(), a.Z()], [b.X(), b.Y(), b.Z()]]
}

/** Distance from `p` to the line through `ends`. */
function distanceToLine(p: Vec3, ends: [Vec3, Vec3]): number {
  const [s, e] = ends
  const d = [e[0] - s[0], e[1] - s[1], e[2] - s[2]]
  const len = Math.hypot(d[0], d[1], d[2])
  if (!(len > 1e-12)) return NaN
  const r = [p[0] - s[0], p[1] - s[1], p[2] - s[2]]
  const along = (r[0] * d[0] + r[1] * d[1] + r[2] * d[2]) / len
  return Math.sqrt(Math.max(0, r[0] * r[0] + r[1] * r[1] + r[2] * r[2] - along * along))
}

/**
 * The width of `face` measured ACROSS `edge`: the largest perpendicular
 * distance from the edge's line to a vertex of the face. This is the strip the
 * cut has to fit into. Null for a curved edge or a face with too few
 * vertices; those have no single width.
 */
function faceWidthAcrossEdge(
  oc: OccModule,
  scope: DisposeScope,
  edge: OccShape,
  face: OccShape,
): number | null {
  const ends = lineEnds(oc, scope, edge)
  if (ends === null) return null
  let width = 0
  for (const v of canonicalVertices(oc, scope, face)) {
    const p = scope.track(oc.BRep_Tool.Pnt(v))
    const perp = distanceToLine([p.X(), p.Y(), p.Z()], ends)
    if (Number.isFinite(perp)) width = Math.max(width, perp)
  }
  return width > 1e-9 ? width : null
}

/** Move the pre-cut names onto the cut result, with the blend face named as the
 *  maker would name it. Null when the blend face did not take its name: an
 *  unnamed blend would leave every pick on it to the ancestral fallback. */
function carryNames(
  oc: OccModule,
  scope: DisposeScope,
  cut: { shape: OccShape; faceOrigin: FaceOrigin[] },
  names: NewNames,
  blend: { blendUuid: string; blendFace: OccShape; createdBy: string; edgeUuid: string },
): NewNames | null {
  const toolFaceNames = new SubShapeMap<string>()
  toolFaceNames.set(blend.blendFace as OccSubShape, blend.blendUuid)
  const carried = transferBooleanNames(oc, scope, {
    partShape: cut.shape,
    faceOrigin: cut.faceOrigin,
    targetFaceNames: names.faceNames,
    targetFaceAncestry: names.faceAncestry,
    targetCapAncestry: names.capAncestry,
    targetFaceOwner: names.faceOwner,
    targetEdgeOwner: names.edgeOwner,
    toolFaceNames,
    toolFaceAncestry: { [blend.blendUuid]: withoutCapSides(names.edgeAncestry[blend.edgeUuid] ?? []) },
    toolFaceOwner: { [blend.blendUuid]: blend.createdBy },
    toolCreatedBy: blend.createdBy,
    toolUuidScope: null,
  })
  let named = false
  for (const [, uuid] of carried.faceNames.entries()) {
    if (uuid === blend.blendUuid) {
      named = true
      break
    }
  }
  return named ? carried : null
}
