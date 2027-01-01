/**
 * The `DVP1` projection codec: one frame's projection as little-endian f64
 * bytes. Written here in the OCC Worker, decoded by
 * `drawing-core::projection` in Rust, and stored in the projection cache as-is.
 *
 * The layout is a versioned wire of its own (architecture R12). Any change to a
 * field's meaning or order bumps `DVP_VERSION`; the Rust decoder refuses an
 * unknown version by name. The test-only decoder below is what the golden
 * fixtures' JSON twins come from, so the checked-in `.dvp` and `.json` files are
 * two readings of the same bytes.
 *
 * No 32-bit float accessor appears here: model coordinates cross at full f64,
 * as every other kernel wire does (`wireCodecF64.test.ts` guards it).
 */

import type { EdgeData, KnurlPattern } from '../../types/cad'
import { FACE_RESTRICTION_TYPES } from '../faceTypes'
import { KNURL_PATTERNS } from '../markTable'
import type { SurfaceFrame, SurfaceType } from '../occ/primitives'
import { DVP_MAGIC, DVP_VERSION, type Vec3 } from './types'

export interface DvpFrame {
  origin: Vec3
  dir: Vec3
  x_dir: Vec3
}

export interface DvpBody {
  // The body's document id, e.g. `body_ex1`.
  id: string
  // Assembly instance path (step 10); null for a part source.
  instancePath: string | null
}

export interface DvpEdge {
  body: number
  query: string
  geom: EdgeData
}

export interface DvpVertex {
  body: number
  query: string
  point: Vec3
}

/** A face's analytic facts, mirroring the subset `readFaceFacts` publishes. */
export interface DvpFace {
  body: number
  query: string
  surface: SurfaceType
  centroid: Vec3
  normal: Vec3 | null
  frame: SurfaceFrame | null
}

export interface DvpSegment {
  // Bits: visible / sharp / smooth / sewn / outline / break (types.ts).
  cls: number
  // 0 = edge row, 1 = face row, 2 = body row (a break line).
  sourceKind: 0 | 1 | 2
  // Index into `edges`, `faces` or `bodies`.
  source: number
  // 0 line, 1 circle arc, 2 ellipse arc, 3 polyline. Circle and ellipse
  // pieces run counter-clockwise from the first angle to the second (a1 >= a0,
  // t1 >= t0); `canonicalArcParams` enforces it at the producer, and every
  // reader (TS and Rust) assumes it.
  curve: number
  params: number[]
}

export interface DvpRegionCurve {
  // 0 line, 1 arc, 2 ellipse, 3 polyline, the segment curve namespace.
  curve: number
  params: number[]
  // The face row whose intersection with the cut plane made this curve, or null
  // where the border of a local cut ends the material.
  face: number | null
}

/**
 * One closed loop. Its curves are in walking order, each starting where the one
 * before it ended. A line or polyline is written in walking direction; an arc or
 * ellipse keeps the counter-clockwise rule of `DvpSegment`, so one walked
 * clockwise is met at its end.
 */
export interface DvpRegionLoop {
  outer: boolean
  curves: DvpRegionCurve[]
}

export interface DvpRegion {
  // Body row index.
  body: number
  loops: DvpRegionLoop[]
}

/** A surface mark as the projection wire carries it: a thread's two millimetre
 *  numbers and optional name, or a knurl's pattern, pitch and optional name. */
export type DvpThreadMark =
  | { type: 'thread'; nominal: number; pitch: number; name?: string }
  | { type: 'knurl'; pattern: KnurlPattern; pitch: number; name?: string }

function knurlPatternIndex(pattern: KnurlPattern): number {
  return KNURL_PATTERNS.findIndex(entry => entry.value === pattern)
}

function knurlPatternAt(code: number): KnurlPattern {
  const pattern = KNURL_PATTERNS[code]?.value
  if (pattern === undefined) throw new Error(`DVP1: unknown knurl pattern ${code}`)
  return pattern
}

/** One marked wall (a cosmetic thread or knurl), in the frame the HLR ran in.
 *  The drawing derives the mark representation from it; no geometry carries it.
 *  `wall` is the real face radius (bore wall or shaft outside), `minor` the
 *  thread's tap-drill radius (the wall for a knurl), `major` the nominal radius
 *  (also the wall for a knurl), `length` the run from `center` along `axis`. */
export interface DvpThread {
  // The face row of the wall (the first piece when a gap split it).
  face: number
  center: Vec3
  axis: Vec3
  length: number
  wall: number
  minor: number
  major: number
  // True on a shaft (material inside the cylinder), false in a bore.
  external: boolean
  // The tagged mark the wall carries.
  mark: DvpThreadMark
}

export interface DvpProjection {
  unitToMm: number
  frame: DvpFrame
  // The decoded string table, in wire order. The encoder rebuilds it from the
  // rows (first-occurrence order) and never reads this field; it exists so the
  // drift fixtures' JSON twin can show the table the bytes carry.
  strings?: string[]
  bodies: DvpBody[]
  edges: DvpEdge[]
  vertices: DvpVertex[]
  faces: DvpFace[]
  segments: DvpSegment[]
  // Section cut regions. Absent on a normal view and on a version 1 buffer.
  regions?: DvpRegion[]
  // Surface mark table (threads and knurls). Absent when empty and on a
  // version 1 or 2 buffer.
  threads?: DvpThread[]
  // The uncut bodies' extent along the view normal, from the model origin.
  // Zero on a buffer older than version 7.
  depthNear: number
  depthFar: number
  hlrMs: number
}

// ─── surface and curve codes ───

// The DVP1 surface codes are the face vocabulary's order, frozen at version 1;
// a reorder is a DVP version bump, not an edit here. Both directions read the
// one order list.
const SURFACE_BY_CODE: readonly SurfaceType[] = FACE_RESTRICTION_TYPES
const SURFACE_CODE = Object.fromEntries(
  FACE_RESTRICTION_TYPES.map((surface, code) => [surface, code]),
) as Record<SurfaceType, number>

// 0 line, 1 circle/arc, 2 ellipse, 3 spline. The segment curve namespace is a
// separate one (0 line, 1 arc, 2 ellipse, 3 polyline).
function edgeKindCode(geom: EdgeData): number {
  switch (geom.kind) {
    case 'line': return 0
    case 'circle':
    case 'arc': return 1
    case 'ellipse': return 2
    case 'spline': return 3
  }
}

/** The 3D parameter block for an edge row, by kind code. */
function edgeParams(geom: EdgeData): number[] {
  switch (geom.kind) {
    case 'line':
      return [...geom.start, ...geom.end]
    case 'circle':
    case 'arc':
      return [...geom.center, geom.radius, ...geom.axis, ...geom.x_axis, geom.angle_start, geom.angle_end]
    case 'ellipse':
      return [...geom.center, geom.a, geom.b, ...geom.axis, ...geom.x_axis, geom.angle_start, geom.angle_end]
    case 'spline':
      // The count is a u32 before the points; `write` handles that prefix.
      return geom.points.flat()
  }
}

/** A growth-only little-endian writer; the buffer is exact at `finish`. */
class ByteWriter {
  private buf = new Uint8Array(1024)
  private view = new DataView(this.buf.buffer)
  private at = 0

  private need(n: number): void {
    if (this.at + n <= this.buf.length) return
    let size = this.buf.length
    while (size < this.at + n) size *= 2
    const next = new Uint8Array(size)
    next.set(this.buf.subarray(0, this.at))
    this.buf = next
    this.view = new DataView(next.buffer)
  }

  u8(v: number): void {
    this.need(1)
    this.view.setUint8(this.at, v & 0xFF)
    this.at += 1
  }

  u32(v: number): void {
    this.need(4)
    this.view.setUint32(this.at, v >>> 0, true)
    this.at += 4
  }

  f64(v: number): void {
    this.need(8)
    this.view.setFloat64(this.at, v, true)
    this.at += 8
  }

  bytes(b: Uint8Array): void {
    this.need(b.length)
    this.buf.set(b, this.at)
    this.at += b.length
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.at)
  }
}

/** One frame's projection as `DVP1` bytes. */
export function encodeDvp(projection: DvpProjection): Uint8Array {
  // The string table is first-occurrence order over every string a row names:
  // bodies, instance paths, edge, vertex and face queries, then thread names.
  const strings: string[] = []
  const stringIndex = new Map<string, number>()
  const intern = (s: string): number => {
    const hit = stringIndex.get(s)
    if (hit !== undefined) return hit
    const index = strings.length
    strings.push(s)
    stringIndex.set(s, index)
    return index
  }
  for (const body of projection.bodies) {
    intern(body.id)
    if (body.instancePath !== null) intern(body.instancePath)
  }
  for (const edge of projection.edges) intern(edge.query)
  for (const vertex of projection.vertices) intern(vertex.query)
  for (const face of projection.faces) intern(face.query)
  const threads = projection.threads ?? []
  for (const thread of threads) {
    if (thread.mark.name !== undefined) intern(thread.mark.name)
  }

  const w = new ByteWriter()
  for (const ch of DVP_MAGIC) w.u8(ch.charCodeAt(0))
  w.u8(DVP_VERSION)
  w.u8(0)
  w.u8(0)
  w.u8(0)
  w.f64(projection.unitToMm)
  for (const v of [...projection.frame.origin, ...projection.frame.dir, ...projection.frame.x_dir]) w.f64(v)

  w.u32(strings.length)
  const encoder = new TextEncoder()
  for (const s of strings) {
    const bytes = encoder.encode(s)
    w.u32(bytes.length)
    w.bytes(bytes)
  }

  w.u32(projection.bodies.length)
  for (const body of projection.bodies) {
    w.u32(intern(body.id))
    w.u32(body.instancePath === null ? 0xFFFFFFFF : intern(body.instancePath))
  }

  w.u32(projection.edges.length)
  for (const edge of projection.edges) {
    w.u32(edge.body)
    w.u32(intern(edge.query))
    w.u8(edgeKindCode(edge.geom))
    if (edge.geom.kind === 'spline') w.u32(edge.geom.points.length)
    for (const v of edgeParams(edge.geom)) w.f64(v)
  }

  w.u32(projection.vertices.length)
  for (const vertex of projection.vertices) {
    w.u32(vertex.body)
    w.u32(intern(vertex.query))
    for (const v of vertex.point) w.f64(v)
  }

  w.u32(projection.faces.length)
  for (const face of projection.faces) {
    w.u32(face.body)
    w.u32(intern(face.query))
    w.u8(SURFACE_CODE[face.surface])
    for (const v of faceParams(face)) w.f64(v)
  }

  w.u32(projection.segments.length)
  for (const segment of projection.segments) {
    w.u8(segment.cls)
    w.u8(segment.sourceKind)
    w.u32(segment.source)
    w.u8(segment.curve)
    w.u32(segment.params.length)
    for (const v of segment.params) w.f64(v)
  }

  const regions = projection.regions ?? []
  w.u32(regions.length)
  for (const region of regions) {
    w.u32(region.body)
    w.u32(region.loops.length)
    for (const loop of region.loops) {
      w.u8(loop.outer ? 1 : 0)
      w.u32(loop.curves.length)
      for (const curve of loop.curves) {
        w.u8(curve.curve)
        w.u32(curve.params.length)
        for (const value of curve.params) w.f64(value)
        w.u32(curve.face ?? 0xFFFFFFFF)
      }
    }
  }

  w.u32(threads.length)
  for (const thread of threads) {
    w.u32(thread.face)
    for (const v of [...thread.center, ...thread.axis, thread.length, thread.wall, thread.minor, thread.major]) w.f64(v)
    w.u8(thread.external ? 1 : 0)
    if (thread.mark.type === 'thread') {
      w.u8(0)  // mark kind: thread
      w.f64(thread.mark.nominal)
      w.f64(thread.mark.pitch)
    } else {
      w.u8(1)  // mark kind: knurl
      w.u8(knurlPatternIndex(thread.mark.pattern))
      w.f64(thread.mark.pitch)
    }
    w.u32(thread.mark.name === undefined ? 0xFFFFFFFF : intern(thread.mark.name))
  }

  w.f64(projection.depthNear)
  w.f64(projection.depthFar)
  w.f64(projection.hlrMs)
  return w.finish()
}

/** The fact block for a face row, by surface. */
function faceParams(face: DvpFace): number[] {
  const normal = face.normal ?? [Number.NaN, Number.NaN, Number.NaN]
  switch (face.surface) {
    case 'flatface':
    case 'face':
      return [...face.centroid, ...normal]
    case 'cylinderface':
      return faceFrame(face, ['origin', 'axis', 'radius'])
    case 'coneface':
      return faceFrame(face, ['origin', 'axis', 'radius', 'semi_angle'])
    case 'sphereface':
      return faceFrame(face, ['origin', 'axis', 'radius'])
    case 'torusface':
      return faceFrame(face, ['origin', 'axis', 'radius', 'minor_radius'])
  }
}

function faceFrame(face: DvpFace, fields: readonly ('origin' | 'axis' | 'radius' | 'semi_angle' | 'minor_radius')[]): number[] {
  const frame = face.frame
  if (frame === null) {
    throw new Error(`projection: ${face.surface} face ${face.query} has no analytic frame`)
  }
  const out: number[] = []
  for (const field of fields) {
    if (field === 'origin' || field === 'axis') out.push(...frame[field])
    else if (field === 'radius') out.push(frame.radius ?? Number.NaN)
    else if (field === 'semi_angle') out.push(frame.semi_angle ?? Number.NaN)
    else out.push(frame.minor_radius ?? Number.NaN)
  }
  return out
}

/** A checked little-endian reader used by the tests and the JSON twin. */
class ByteReader {
  private at = 0
  private readonly view: DataView

  constructor(view: DataView) {
    this.view = view
  }

  get offset(): number { return this.at }

  private take(n: number): void {
    if (this.at + n > this.view.byteLength) {
      throw new Error(`DVP1: truncated at byte ${this.at} (need ${n} more)`)
    }
  }

  u8(): number {
    this.take(1)
    return this.view.getUint8(this.at++)
  }

  u32(): number {
    this.take(4)
    const v = this.view.getUint32(this.at, true)
    this.at += 4
    return v
  }

  f64(): number {
    this.take(8)
    const v = this.view.getFloat64(this.at, true)
    this.at += 8
    return v
  }

  raw(n: number): Uint8Array {
    this.take(n)
    const out = new Uint8Array(this.view.buffer, this.view.byteOffset + this.at, n)
    this.at += n
    return out
  }
}

/** Decode one `DVP1` buffer. Test-only on this side; Rust is the real reader. */
export function decodeDvp(bytes: Uint8Array): DvpProjection {
  const reader = new ByteReader(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  let magic = ''
  for (let i = 0; i < 4; i++) magic += String.fromCharCode(reader.u8())
  if (magic !== DVP_MAGIC) throw new Error(`DVP1: bad magic ${JSON.stringify(magic)}`)
  const version = reader.u8()
  // Version 1 is the section-less layout; version 2 adds the region table and
  // version 3 the thread table. Version 4 has the layout of 3, version 5 names
  // each thread, version 7 adds the depth extent, and version 8 writes the
  // wall radius, external flag and tagged mark on each thread row.
  if (version < 1 || version > DVP_VERSION) throw new Error(`DVP1: unknown version ${version}`)
  for (let i = 0; i < 3; i++) reader.u8()
  const unitToMm = reader.f64()
  const frame: DvpFrame = {
    origin: [reader.f64(), reader.f64(), reader.f64()],
    dir: [reader.f64(), reader.f64(), reader.f64()],
    x_dir: [reader.f64(), reader.f64(), reader.f64()],
  }

  const stringCount = reader.u32()
  const decoder = new TextDecoder()
  const strings: string[] = []
  for (let i = 0; i < stringCount; i++) {
    strings.push(decoder.decode(reader.raw(reader.u32())))
  }
  const str = (index: number): string => {
    const s = strings[index]
    if (s === undefined) throw new Error(`DVP1: string index ${index} is outside ${strings.length}`)
    return s
  }

  const bodies: DvpBody[] = []
  for (let i = 0, n = reader.u32(); i < n; i++) {
    const id = str(reader.u32())
    const path = reader.u32()
    bodies.push({ id, instancePath: path === 0xFFFFFFFF ? null : str(path) })
  }

  const edges: DvpEdge[] = []
  for (let i = 0, n = reader.u32(); i < n; i++) {
    const body = reader.u32()
    const query = str(reader.u32())
    edges.push({ body, query, geom: readEdgeGeom(reader) })
  }

  const vertices: DvpVertex[] = []
  for (let i = 0, n = reader.u32(); i < n; i++) {
    const body = reader.u32()
    const query = str(reader.u32())
    vertices.push({ body, query, point: [reader.f64(), reader.f64(), reader.f64()] })
  }

  const faces: DvpFace[] = []
  for (let i = 0, n = reader.u32(); i < n; i++) {
    faces.push(readFace(reader, str))
  }

  const segments: DvpSegment[] = []
  for (let i = 0, n = reader.u32(); i < n; i++) {
    const cls = reader.u8()
    const sourceKind = reader.u8()
    if (sourceKind > 2) throw new Error(`DVP1: unknown segment source kind ${sourceKind}`)
    const source = reader.u32()
    const curve = reader.u8()
    const count = reader.u32()
    const params: number[] = []
    for (let k = 0; k < count; k++) params.push(reader.f64())
    segments.push({ cls, sourceKind: sourceKind as 0 | 1 | 2, source, curve, params })
  }

  const regions: DvpRegion[] = []
  if (version >= 2) {
    for (let i = 0, n = reader.u32(); i < n; i++) {
      const body = reader.u32()
      const loops: DvpRegionLoop[] = []
      for (let j = 0, m = reader.u32(); j < m; j++) {
        const outer = reader.u8() !== 0
        const curves: DvpRegionCurve[] = []
        for (let k = 0, p = reader.u32(); k < p; k++) {
          const curve = reader.u8()
          const count = reader.u32()
          const params: number[] = []
          for (let at = 0; at < count; at++) params.push(reader.f64())
          const face = reader.u32()
          curves.push({ curve, params, face: face === 0xFFFFFFFF ? null : face })
        }
        loops.push({ outer, curves })
      }
      regions.push({ body, loops })
    }
  }

  const threads: DvpThread[] = []
  if (version >= 3) {
    for (let i = 0, n = reader.u32(); i < n; i++) {
      const face = reader.u32()
      const center = three(reader)
      const axis = three(reader)
      const length = reader.f64()
      if (version >= 8) {
        const wall = reader.f64()
        const minor = reader.f64()
        const major = reader.f64()
        const external = reader.u8() !== 0
        const markKind = reader.u8()
        let mark: DvpThreadMark
        if (markKind === 0) {
          const nominal = reader.f64()
          const pitch = reader.f64()
          const nameIndex = reader.u32()
          const name = nameIndex === 0xFFFFFFFF ? undefined : str(nameIndex)
          mark = { type: 'thread', nominal, pitch, ...(name !== undefined && { name }) }
        } else if (markKind === 1 && version >= 9) {
          const pattern = knurlPatternAt(reader.u8())
          const pitch = reader.f64()
          const nameIndex = reader.u32()
          const name = nameIndex === 0xFFFFFFFF ? undefined : str(nameIndex)
          mark = { type: 'knurl', pattern, pitch, ...(name !== undefined && { name }) }
        } else {
          throw new Error(`DVP1: unknown mark kind ${markKind}`)
        }
        threads.push({ face, center, axis, length, wall, minor, major, external, mark })
      } else {
        const minor = reader.f64()
        const major = reader.f64()
        const designation = version >= 5 ? str(reader.u32()) : ''
        threads.push({
          face, center, axis, length, wall: minor, minor, major, external: false,
          mark: {
            type: 'thread', nominal: 0, pitch: 0,
            ...(designation !== '' && { name: designation }),
          },
        })
      }
    }
  }

  const depthNear = version >= 7 ? reader.f64() : 0
  const depthFar = version >= 7 ? reader.f64() : 0
  const hlrMs = reader.f64()
  return {
    unitToMm,
    frame,
    strings,
    bodies,
    edges,
    vertices,
    faces,
    segments,
    ...(version >= 2 ? { regions } : {}),
    ...(version >= 3 ? { threads } : {}),
    depthNear,
    depthFar,
    hlrMs,
  }
}

function three(reader: ByteReader): Vec3 {
  return [reader.f64(), reader.f64(), reader.f64()]
}

function readEdgeGeom(reader: ByteReader): EdgeData {
  const kind = reader.u8()
  switch (kind) {
    case 0:
      return { kind: 'line', start: three(reader), end: three(reader) }
    case 1: {
      const center = three(reader)
      const radius = reader.f64()
      const axis = three(reader)
      const x_axis = three(reader)
      const angle_start = reader.f64()
      const angle_end = reader.f64()
      return {
        kind: Math.abs(Math.abs(angle_end - angle_start) - Math.PI * 2) < 1e-9 ? 'circle' : 'arc',
        center, radius, axis, x_axis, angle_start, angle_end,
      }
    }
    case 2:
      return {
        kind: 'ellipse',
        center: three(reader),
        a: reader.f64(),
        b: reader.f64(),
        axis: three(reader),
        x_axis: three(reader),
        angle_start: reader.f64(),
        angle_end: reader.f64(),
      }
    case 3: {
      const n = reader.u32()
      const points: Vec3[] = []
      for (let i = 0; i < n; i++) points.push(three(reader))
      return { kind: 'spline', points }
    }
    default:
      throw new Error(`DVP1: unknown edge kind ${kind}`)
  }
}

function readFace(reader: ByteReader, str: (index: number) => string): DvpFace {
  const body = reader.u32()
  const query = str(reader.u32())
  const code = reader.u8()
  const surface = SURFACE_BY_CODE[code]
  if (surface === undefined) throw new Error(`DVP1: unknown surface code ${code}`)
  switch (surface) {
    case 'flatface':
    case 'face':
      return { body, query, surface, centroid: three(reader), normal: three(reader), frame: null }
    case 'cylinderface':
      return { body, query, surface, centroid: [0, 0, 0], normal: null, frame: readFrame(reader, ['origin', 'axis', 'radius']) }
    case 'coneface':
      return { body, query, surface, centroid: [0, 0, 0], normal: null, frame: readFrame(reader, ['origin', 'axis', 'radius', 'semi_angle']) }
    case 'sphereface':
      return { body, query, surface, centroid: [0, 0, 0], normal: null, frame: readFrame(reader, ['origin', 'axis', 'radius']) }
    case 'torusface':
      return { body, query, surface, centroid: [0, 0, 0], normal: null, frame: readFrame(reader, ['origin', 'axis', 'radius', 'minor_radius']) }
  }
}

function readFrame(
  reader: ByteReader,
  fields: readonly ('origin' | 'axis' | 'radius' | 'semi_angle' | 'minor_radius')[],
): SurfaceFrame {
  const out: SurfaceFrame = { axis: [0, 0, 0], origin: [0, 0, 0] }
  for (const field of fields) {
    if (field === 'origin') out.origin = three(reader)
    else if (field === 'axis') out.axis = three(reader)
    else if (field === 'radius') out.radius = reader.f64()
    else if (field === 'semi_angle') out.semi_angle = reader.f64()
    else out.minor_radius = reader.f64()
  }
  return out
}
