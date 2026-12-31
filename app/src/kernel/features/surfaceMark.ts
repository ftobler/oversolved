// The surface mark leaf. It declares a cosmetic mark (a thread or a knurl) on
// picked cylinder faces and changes no geometry: the body, its volume and its
// mesh stay exactly what they were. Each picked face reports one site with the
// analytic cylinder's centre, axis, wall radius and extent, whether material is
// inside or outside the cylinder, the face's construction UUIDs, and the mark.
//
// The mark's thread is two millimetre numbers and an optional name. Any
// positive pair with pitch below nominal is accepted; the table is only a list
// of proposals. The diameter warning is a warning, never a refusal, and never
// writes the geometry's diameter. A knurl is a pattern, a positive pitch and an
// optional name; the face is taken as the finished diameter, so it has no
// diameter proposal and no fit warning.

import type { DisposeScope } from '../occ/disposeScope'
import type { OccModule, OccShape } from '../occ/occTypes'
import type { HandleTable } from '../occ/handleTable'
import type { PartSolid } from '../types3d'
import type { Repository } from '../query'
import type { Dict } from './pattern'
import { NeedsPickError } from '../errors'
import { faceNormal } from '../occ/primitives'
import { canonicalFaces, canonicalIndex } from '../occ/partNames'
import { sortedFacesOf } from '../occ/faceLoops'
import { findPartForRef, SLASH_FACE, remapFaceIndex } from './faceProfile'
import { queryUuids } from '../markSites'
import { nearestShaftThread, nearestThread, tapDrill, threadName, threadSpecOf, type ThreadLike } from '../threadTable'
import { KNURL_PATTERNS } from '../markTable'
import { MM_PER_LENGTH_UNIT } from '@/utils/lengthUnit'
import { DOC_GRID, round } from '@/utils/yamlMutations/helpers'
import type {
  KnurlPattern, LengthUnit, MarkSiteData, MarkSpec, SurfaceMarkFaceReport, ThreadDisplayData,
} from '@/types/cad'

type Vec3 = [number, number, number]

function normalize(v: Vec3): Vec3 | null {
  const len = Math.hypot(v[0], v[1], v[2])
  if (!(len > 1e-12)) return null
  return [v[0] / len, v[1] / len, v[2] / len]
}

/** What one picked face resolved to, and the OCC shape needed to read it. */
interface PickedFace {
  face: OccShape
  uuids: string[]
}

function resolveFace(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  refStr: string,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
): PickedFace {
  const slash = SLASH_FACE.exec(refStr)
  if (slash !== null) {
    const part = findPartForRef(partStore, slash[1])
    if (part === null || part.shape === null) {
      throw new Error(`surface mark: reference ${JSON.stringify(refStr)} has no part face`)
    }
    const shape = table.get<OccShape>(part.shape)
    const faces = sortedFacesOf(oc, scope, shape)
    let faceIndex = parseInt(slash[2], 10)
    faceIndex = remapFaceIndex(oc, scope, shape, faceIndex, globalRepo, partStore, part, faces, refStr)
    if (faceIndex < 0 || faceIndex >= faces.length) {
      throw new Error(`surface mark: face index ${faceIndex} is out of range for ${JSON.stringify(refStr)}`)
    }
    const face = faces[faceIndex]
    // The body's stored face identity is in canonical order, so map this face
    // back to its canonical index to name it for shading and drawings.
    const canonAt = canonicalIndex(canonicalFaces(oc, scope, shape)).get(face as never)
    const uuid = canonAt >= 0 ? part.face_uuids?.[canonAt] : null
    return { face, uuids: uuid ? [uuid] : [] }
  }
  const entry = globalRepo.query(refStr, null, partStore) as Dict | null
  if (entry === null) {
    throw new Error(`surface mark: reference ${JSON.stringify(refStr)} does not resolve to a part face`)
  }
  const partId = entry.body_id as string | undefined
  const faceIndex = entry.face_index as number | undefined
  if (partId === undefined || faceIndex === undefined) {
    throw new Error(`surface mark: reference ${JSON.stringify(refStr)} is not a part face; pick a cylinder face`)
  }
  const part = partStore[partId]
  if (part === undefined || part.shape === null) {
    throw new Error(`surface mark: the part of ${JSON.stringify(refStr)} has no shape`)
  }
  const shape = table.get<OccShape>(part.shape)
  const faces = sortedFacesOf(oc, scope, shape)
  if (faceIndex < 0 || faceIndex >= faces.length) {
    throw new Error(`surface mark: face index ${faceIndex} is out of range for ${JSON.stringify(refStr)}`)
  }
  const uuids = queryUuids(refStr)
  return { face: faces[faceIndex], uuids }
}

function faceKindPhrase(oc: OccModule, typeValue: number): string {
  const S = oc.GeomAbs_SurfaceType
  if (typeValue === S.GeomAbs_Plane.value) return 'flat face'
  if (typeValue === S.GeomAbs_Cone.value) return 'cone face'
  if (typeValue === S.GeomAbs_Sphere.value) return 'sphere face'
  if (typeValue === S.GeomAbs_Torus.value) return 'torus face'
  return 'freeform face'
}

interface FaceGeometry {
  center: Vec3
  axis: Vec3
  radius: number
  length: number
  external: boolean
}

function readCylinder(
  oc: OccModule,
  scope: DisposeScope,
  face: OccShape,
  ref: string,
): FaceGeometry {
  const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true))
  const typeValue = adaptor.GetType().value
  if (typeValue !== oc.GeomAbs_SurfaceType.GeomAbs_Cylinder.value) {
    const kind = faceKindPhrase(oc, typeValue)
    throw new Error(`surface mark: a ${kind} cannot carry a mark; pick a cylinder face (${ref})`)
  }
  const cyl = scope.track(adaptor.Cylinder())
  const ax = scope.track(cyl.Axis())
  const dir = scope.track(ax.Direction())
  const axis = normalize([dir.X(), dir.Y(), dir.Z()])
  if (axis === null) throw new Error('surface mark: the picked cylinder has no axis')
  const radius = cyl.Radius()
  const v0 = adaptor.FirstVParameter()
  const v1 = adaptor.LastVParameter()
  const pos = scope.track(cyl.Position())
  const loc = scope.track(pos.Location())
  const base: Vec3 = [loc.X(), loc.Y(), loc.Z()]
  const lowV = Math.min(v0, v1)
  const highV = Math.max(v0, v1)
  const center: Vec3 = [
    base[0] + lowV * axis[0],
    base[1] + lowV * axis[1],
    base[2] + lowV * axis[2],
  ]
  // The outward normal against the radial line at the UV midpoint tells which
  // side material is on: outside is a shaft, inside is a bore.
  const u = (adaptor.FirstUParameter() + adaptor.LastUParameter()) / 2
  const v = (v0 + v1) / 2
  const p = scope.track(new oc.gp_Pnt_1())
  const du = scope.track(new oc.gp_Vec_1())
  const dv = scope.track(new oc.gp_Vec_1())
  adaptor.D1(u, v, p, du, dv)
  const point: Vec3 = [p.X(), p.Y(), p.Z()]
  const offset: Vec3 = [point[0] - base[0], point[1] - base[1], point[2] - base[2]]
  const along = offset[0] * axis[0] + offset[1] * axis[1] + offset[2] * axis[2]
  const radial: Vec3 = [
    offset[0] - axis[0] * along,
    offset[1] - axis[1] * along,
    offset[2] - axis[2] * along,
  ]
  const normal = faceNormal(oc, scope, face)
  const dot = normal[0] * radial[0] + normal[1] * radial[1] + normal[2] * radial[2]
  return {
    center,
    axis,
    radius,
    length: Math.abs(highV - lowV),
    external: dot > 0,
  }
}

function readThread(spec: Dict): MarkSpec {
  if ('designation' in spec) {
    throw new Error('surface mark: a thread is its nominal and pitch, with an optional name; designation is gone')
  }
  const nominal = Number(spec.nominal ?? 0)
  const pitch = Number(spec.pitch ?? 0)
  if (!Number.isFinite(nominal) || nominal <= 0) throw new Error('surface mark: the thread nominal must be positive')
  if (!Number.isFinite(pitch) || pitch <= 0) throw new Error('surface mark: the thread pitch must be positive')
  if (pitch >= nominal) throw new Error('surface mark: the thread pitch must be smaller than its nominal')
  const name = typeof spec.name === 'string' && spec.name !== '' ? spec.name : undefined
  return {
    type: 'thread',
    nominal,
    pitch,
    ...(name !== undefined && { name }),
  }
}

function readKnurl(spec: Dict): MarkSpec {
  if ('nominal' in spec || 'diameter' in spec) {
    throw new Error('surface mark: a knurl has no diameter; it is its pattern and pitch')
  }
  const pattern = spec.pattern as KnurlPattern | undefined
  if (!KNURL_PATTERNS.some(entry => entry.value === pattern)) {
    throw new Error(`surface mark: knurl pattern '${String(spec.pattern ?? '')}' is not straight, diagonal_left, diagonal_right or diamond`)
  }
  const pitch = Number(spec.pitch ?? 0)
  if (!Number.isFinite(pitch) || pitch <= 0) throw new Error('surface mark: the knurl pitch must be positive')
  const name = typeof spec.name === 'string' && spec.name !== '' ? spec.name : undefined
  return {
    type: 'knurl',
    pattern: pattern!,
    pitch,
    ...(name !== undefined && { name }),
  }
}

function readMark(raw: unknown): MarkSpec {
  const spec = (raw ?? {}) as Dict
  if (spec.type === 'thread') return readThread(spec)
  if (spec.type === 'knurl') return readKnurl(spec)
  throw new Error(`surface mark: mark type '${String(spec.type ?? '')}' is not thread or knurl`)
}

/** Why a wall of this diameter does not fit its thread, or null from the tap
 *  drill to the nominal, both included. The diameter is the wall's diameter in
 *  millimetres, which is how the geometry will be judged; the message names the
 *  shaft or the bore and never changes the geometry. */
export function wallRangeNote(
  thread: ThreadLike,
  diameter: number,
  external: boolean,
  unit: LengthUnit,
): string | null {
  const perUnit = MM_PER_LENGTH_UNIT[unit]
  const nominal = thread.nominal / perUnit
  const drill = tapDrill(thread) / perUnit
  const wall = external ? 'shaft' : 'bore'
  const label = threadName(thread)
  if (diameter < drill - DOC_GRID) {
    return `surface mark: the ${wall} is narrower than the tap drill of ${label}, which is ${round(drill)}`
  }
  if (diameter > nominal + DOC_GRID) {
    return `surface mark: the ${wall} is wider than ${label}; its tap drill is ${round(drill)}`
  }
  return null
}

export interface SurfaceMarkResult {
  [key: string]: unknown
  status: string
  surface_mark: { faces: SurfaceMarkFaceReport[] }
  thread?: ThreadDisplayData
}

export function solveSurfaceMark(
  oc: OccModule,
  scope: DisposeScope,
  table: HandleTable,
  feature: Dict,
  globalRepo: Repository,
  partStore: Record<string, PartSolid>,
  solveContext?: { hostLengthUnit?: LengthUnit },
): SurfaceMarkResult {
  const def = (feature.surface_mark as Dict | undefined) ?? {}
  const refs = Array.isArray(def.faces)
    ? def.faces.filter((ref): ref is string => typeof ref === 'string' && ref !== '')
    : []
  if (refs.length === 0) throw new NeedsPickError('surface mark: pick at least one cylinder face')
  const mark = readMark(def.mark)
  const fullLength = def.full_length !== false
  const unit = solveContext?.hostLengthUnit ?? 'mm'
  const perUnit = MM_PER_LENGTH_UNIT[unit]
  let requested: number | null = null
  if (!fullLength) {
    const rawLength = Number(def.length)
    if (!Number.isFinite(rawLength) || rawLength <= 0) {
      throw new Error('surface mark: a length is required and positive when Full length is off')
    }
    requested = rawLength
  }
  const reverse = def.reverse === true
  const sites: MarkSiteData[] = []
  const reports: SurfaceMarkFaceReport[] = []
  const notes: string[] = []
  for (const ref of refs) {
    const picked = resolveFace(oc, scope, table, ref, globalRepo, partStore)
    const geom = readCylinder(oc, scope, picked.face, ref)
    if (!(geom.length > 1e-12)) {
      throw new Error(`surface mark: the picked face ${JSON.stringify(ref)} has no axial extent`)
    }
    let center = geom.center
    let axis = geom.axis
    let length = geom.length
    if (!fullLength && requested !== null) {
      if (requested > geom.length + DOC_GRID) {
        notes.push(
          `surface mark: the mark length ${round(requested)} runs past the face at ${JSON.stringify(ref)}; ` +
          `it stops at the face end (${round(geom.length)})`,
        )
      }
      length = Math.min(requested, geom.length)
      if (reverse) {
        center = [
          geom.center[0] + geom.axis[0] * geom.length,
          geom.center[1] + geom.axis[1] * geom.length,
          geom.center[2] + geom.axis[2] * geom.length,
        ]
        axis = [-geom.axis[0], -geom.axis[1], -geom.axis[2]]
      }
    }
    if (picked.uuids.length === 0) {
      throw new Error(`surface mark: the picked face ${JSON.stringify(ref)} carries no construction name`)
    }
    sites.push({
      center,
      axis,
      radius: geom.radius,
      length,
      external: geom.external,
      wall_uuids: picked.uuids,
      mark,
      ...(fullLength && { full_length: true }),
    })
    const diameterMm = geom.radius * 2 * perUnit
    if (mark.type === 'thread') {
      const rangeNote = wallRangeNote(mark, geom.radius * 2, geom.external, unit)
      if (rangeNote !== null) notes.push(rangeNote)
      const proposal = geom.external ? nearestShaftThread(diameterMm) : nearestThread(diameterMm)
      reports.push({
        external: geom.external,
        diameter: diameterMm,
        proposed: threadSpecOf(proposal),
      })
    } else {
      reports.push({ external: geom.external, diameter: diameterMm })
    }
  }
  const result: SurfaceMarkResult = {
    status: 'ok',
    surface_mark: { faces: reports },
    ...(sites.length > 0 && { thread: { sites } }),
  }
  if (notes.length > 0) result.solver_warning = [...new Set(notes)].join('; ')
  return result
}
