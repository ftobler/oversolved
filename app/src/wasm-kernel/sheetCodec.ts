/**
 * The SHT1 wire: `SheetFacts` plus `SheetSeed` in, one outcome or refusal out.
 *
 * The byte order is `sheet-core/src/codec.rs`, little endian, and the golden
 * `sheet-core/tests/fixtures/codec_golden.bin` is the same file the Rust codec
 * test reads. The magic and the version are checked before any body field, so
 * a stale pairing fails loudly.
 */

import type {
  Bend,
  BendDirection,
  BendKind,
  BendLineKind,
  EdgeFacts,
  EdgeRole,
  FaceFacts,
  FaceRole,
  WireFlatCurve,
  WireFlatLoop,
  WireFlatPattern,
  WireModel,
  FormKind,
  LoopEdge,
  Node,
  NoteCode,
  RefusalCode,
  Relief,
  Rigid3,
  RoleTables,
  SheetFacts,
  SheetNote,
  SheetRefusal,
  SheetSeed,
  SheetWireReply,
  Surface,
  Vec2,
  Vec3,
  WireCurve,
} from '@/kernel/sheet/sheetTypes'
import {
  NOTE_CODES,
  REFUSAL_CODES,
} from '@/kernel/sheet/sheetTypes'

export const SHEET_MAGIC = 'SHT1'
export const SHEET_VERSION = 1

class Writer {
  private buf: number[] = []

  u8(v: number): void {
    this.buf.push(v & 0xff)
  }

  u32(v: number): void {
    const b = new Uint8Array(4)
    new DataView(b.buffer).setUint32(0, v >>> 0, true)
    this.buf.push(...b)
  }

  f64(v: number): void {
    const b = new Uint8Array(8)
    new DataView(b.buffer).setFloat64(0, v, true)
    this.buf.push(...b)
  }

  vec2(v: Vec2): void {
    this.f64(v[0])
    this.f64(v[1])
  }

  vec3(v: Vec3): void {
    this.f64(v[0])
    this.f64(v[1])
    this.f64(v[2])
  }

  str(s: string): void {
    const bytes = new TextEncoder().encode(s)
    this.u32(bytes.length)
    this.buf.push(...bytes)
  }

  optStr(s: string | null): void {
    if (s === null) {
      this.u8(0)
      return
    }
    this.u8(1)
    this.str(s)
  }

  optF64(v: number | null): void {
    if (v === null) {
      this.u8(0)
      return
    }
    this.u8(1)
    this.f64(v)
  }

  optU32(v: number | null): void {
    if (v === null) {
      this.u8(0)
      return
    }
    this.u8(1)
    this.u32(v)
  }

  u32List(list: readonly number[]): void {
    this.u32(list.length)
    for (const v of list) this.u32(v)
  }

  strList(list: readonly string[]): void {
    this.u32(list.length)
    for (const v of list) this.str(v)
  }

  bytes(): Uint8Array {
    return Uint8Array.from(this.buf)
  }
}

class Reader {
  private view: DataView
  private pos = 0
  private readonly bytes: Uint8Array

  constructor(bytes: Uint8Array) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  u8(): number {
    this.need(1)
    return this.view.getUint8(this.pos++)
  }

  u32(): number {
    this.need(4)
    const v = this.view.getUint32(this.pos, true)
    this.pos += 4
    return v
  }

  f64(): number {
    this.need(8)
    const v = this.view.getFloat64(this.pos, true)
    this.pos += 8
    return v
  }

  vec2(): Vec2 {
    return [this.f64(), this.f64()]
  }

  vec3(): Vec3 {
    return [this.f64(), this.f64(), this.f64()]
  }

  str(): string {
    const n = this.u32()
    this.need(n)
    const s = new TextDecoder().decode(this.bytes.subarray(this.pos, this.pos + n))
    this.pos += n
    return s
  }

  optStr(): string | null {
    const tag = this.u8()
    if (tag === 0) return null
    if (tag !== 1) throw new Error(`sheet codec: bad option tag ${tag}`)
    return this.str()
  }

  optF64(): number | null {
    const tag = this.u8()
    if (tag === 0) return null
    if (tag !== 1) throw new Error(`sheet codec: bad option tag ${tag}`)
    return this.f64()
  }

  optU32(): number | null {
    const tag = this.u8()
    if (tag === 0) return null
    if (tag !== 1) throw new Error(`sheet codec: bad option tag ${tag}`)
    return this.u32()
  }

  u32List(): number[] {
    const n = this.u32()
    const out: number[] = []
    for (let i = 0; i < n; i++) out.push(this.u32())
    return out
  }

  strList(): string[] {
    const n = this.u32()
    const out: string[] = []
    for (let i = 0; i < n; i++) out.push(this.str())
    return out
  }

  private need(n: number): void {
    if (this.pos + n > this.bytes.length) throw new Error('sheet codec: buffer ended early')
  }
}

function wSurface(w: Writer, s: Surface): void {
  switch (s.kind) {
    case 'plane':
      w.u8(0)
      w.vec3(s.origin)
      w.vec3(s.normal)
      w.vec3(s.xdir)
      break
    case 'cylinder':
      w.u8(1)
      w.vec3(s.origin)
      w.vec3(s.axis)
      w.f64(s.radius)
      w.u8(s.fitted ? 1 : 0)
      break
    case 'cone':
      w.u8(2)
      w.vec3(s.origin)
      w.vec3(s.axis)
      w.f64(s.radius)
      w.f64(s.semi_angle)
      break
    case 'sphere':
      w.u8(3)
      w.vec3(s.origin)
      w.f64(s.radius)
      break
    case 'torus':
      w.u8(4)
      w.vec3(s.origin)
      w.vec3(s.axis)
      w.f64(s.radius)
      w.f64(s.minor_radius)
      break
    case 'other':
      w.u8(5)
      w.u32(s.geom_type)
      break
  }
}

export function rSurface(r: Reader): Surface {
  switch (r.u8()) {
    case 0: return { kind: 'plane', origin: r.vec3(), normal: r.vec3(), xdir: r.vec3() }
    case 1: return { kind: 'cylinder', origin: r.vec3(), axis: r.vec3(), radius: r.f64(), fitted: r.u8() !== 0 }
    case 2: return { kind: 'cone', origin: r.vec3(), axis: r.vec3(), radius: r.f64(), semi_angle: r.f64() }
    case 3: return { kind: 'sphere', origin: r.vec3(), radius: r.f64() }
    case 4: return { kind: 'torus', origin: r.vec3(), axis: r.vec3(), radius: r.f64(), minor_radius: r.f64() }
    case 5: return { kind: 'other', geom_type: r.u32() }
    default: throw new Error('sheet codec: unknown surface tag')
  }
}

function wCurve(w: Writer, c: WireCurve): void {
  switch (c.kind) {
    case 'line':
      w.u8(0)
      w.vec3(c.p0)
      w.vec3(c.p1)
      break
    case 'circle':
      w.u8(1)
      w.vec3(c.centre)
      w.vec3(c.axis)
      w.f64(c.radius)
      w.vec3(c.p0)
      w.vec3(c.p1)
      w.f64(c.sweep)
      break
    case 'sampled':
      w.u8(2)
      w.u32(c.points.length)
      for (const p of c.points) w.vec3(p)
      w.u8(c.closed ? 1 : 0)
      break
  }
}

export function rCurve(r: Reader): WireCurve {
  switch (r.u8()) {
    case 0: return { kind: 'line', p0: r.vec3(), p1: r.vec3() }
    case 1: return { kind: 'circle', centre: r.vec3(), axis: r.vec3(), radius: r.f64(), p0: r.vec3(), p1: r.vec3(), sweep: r.f64() }
    case 2: {
      const n = r.u32()
      const points: Vec3[] = []
      for (let i = 0; i < n; i++) points.push(r.vec3())
      return { kind: 'sampled', points, closed: r.u8() !== 0 }
    }
    default: throw new Error('sheet codec: unknown curve tag')
  }
}

function wFlatCurve(w: Writer, c: WireFlatCurve): void {
  switch (c.kind) {
    case 'line':
      w.u8(0)
      w.optU32(c.source_edge)
      w.vec2(c.a)
      w.vec2(c.b)
      break
    case 'arc':
      w.u8(1)
      w.optU32(c.source_edge)
      w.vec2(c.centre)
      w.f64(c.radius)
      w.f64(c.start_angle)
      w.f64(c.end_angle)
      w.u8(c.ccw ? 1 : 0)
      break
    case 'spline':
      w.u8(2)
      w.optU32(c.source_edge)
      w.u32(c.poles.length)
      for (const p of c.poles) w.vec2(p)
      w.u32(c.knots.length)
      for (const k of c.knots) w.f64(k)
      break
  }
}

function rFlatCurve(r: Reader): WireFlatCurve {
  switch (r.u8()) {
    case 0: {
      const source = sourceEdge(r)
      return { kind: 'line', source_edge: source, a: r.vec2(), b: r.vec2() }
    }
    case 1: {
      const source = sourceEdge(r)
      return {
        kind: 'arc',
        source_edge: source,
        centre: r.vec2(),
        radius: r.f64(),
        start_angle: r.f64(),
        end_angle: r.f64(),
        ccw: r.u8() !== 0,
      }
    }
    case 2: {
      const source = sourceEdge(r)
      const np = r.u32()
      const poles: Vec2[] = []
      for (let i = 0; i < np; i++) poles.push(r.vec2())
      const nk = r.u32()
      const knots: number[] = []
      for (let i = 0; i < nk; i++) knots.push(r.f64())
      return { kind: 'spline', source_edge: source, poles, knots }
    }
    default: throw new Error('sheet codec: unknown flat curve tag')
  }
}

function sourceEdge(r: Reader): number | null {
  const v = r.optU32()
  return v === null ? null : v
}

export function wLoop(w: Writer, lp: WireFlatLoop): void {
  w.u32(lp.length)
  for (const c of lp) wFlatCurve(w, c)
}

function rLoop(r: Reader): WireFlatLoop {
  const n = r.u32()
  const out: WireFlatLoop = []
  for (let i = 0; i < n; i++) out.push(rFlatCurve(r))
  return out
}

export function wRigid(w: Writer, m: Rigid3): void {
  for (const v of m.rot) w.f64(v)
  w.vec3(m.trans)
}

function rRigid(r: Reader): Rigid3 {
  const rot: number[] = []
  for (let i = 0; i < 9; i++) rot.push(r.f64())
  return { rot, trans: r.vec3() }
}

export function wNode(w: Writer, n: Node): void {
  if (n.kind === 'panel') {
    w.u8(0)
    w.u32(n.index)
  } else {
    w.u8(1)
    w.u32(n.index)
  }
}

function rNode(r: Reader): Node {
  const tag = r.u8()
  if (tag === 0) return { kind: 'panel', index: r.u32() }
  if (tag === 1) return { kind: 'bend', index: r.u32() }
  throw new Error('sheet codec: unknown node tag')
}

function wRelief(w: Writer, relief: Relief): void {
  switch (relief.kind) {
    case 'none':
      w.u8(0)
      break
    case 'round':
      w.u8(1)
      w.f64(relief.d)
      break
    case 'square':
      w.u8(2)
      w.f64(relief.w)
      break
  }
}

function rRelief(r: Reader): Relief {
  switch (r.u8()) {
    case 0: return { kind: 'none' }
    case 1: return { kind: 'round', d: r.f64() }
    case 2: return { kind: 'square', w: r.f64() }
    default: throw new Error('sheet codec: unknown relief tag')
  }
}

export function wDir(w: Writer, d: BendDirection): void {
  w.u8(d === 'up' ? 0 : 1)
}

function rDir(r: Reader): BendDirection {
  const tag = r.u8()
  if (tag === 0) return 'up'
  if (tag === 1) return 'down'
  throw new Error('sheet codec: unknown direction tag')
}

function wSeed(w: Writer, seed: SheetSeed): void {
  w.optStr(seed.fixed_face)
  w.f64(seed.k)
  w.optF64(seed.thickness)
  w.optF64(seed.default_radius)
  w.u32(seed.rips.length)
  for (const rip of seed.rips) {
    w.strList(rip.wall_faces)
    w.f64(rip.gap)
    wRelief(w, rip.relief)
  }
  for (const list of [seed.previous.panels, seed.previous.bends]) {
    w.u32(list.length)
    for (const e of list) {
      w.str(e.id)
      w.strList(e.faces)
    }
  }
}

/** Encode one recognition request. */
export function encodeSheetInput(facts: SheetFacts): Uint8Array {
  const w = new Writer()
  for (const ch of SHEET_MAGIC) w.u8(ch.charCodeAt(0))
  w.u8(SHEET_VERSION)
  w.u32(facts.faces.length)
  for (const face of facts.faces) {
    wSurface(w, face.surface)
    w.f64(face.outward_sign)
    w.f64(face.area)
    w.u32(face.loops.length)
    for (const lp of face.loops) {
      w.u32(lp.length)
      for (const e of lp) {
        w.u32(e.edge)
        w.u8(e.reversed ? 1 : 0)
      }
    }
  }
  w.u32(facts.edges.length)
  for (const edge of facts.edges) {
    wCurve(w, edge.curve)
    w.u32List(edge.faces)
  }
  w.u32(facts.uuids.length)
  for (const u of facts.uuids) w.optStr(u)
  w.u32(facts.edge_uuids.length)
  for (const u of facts.edge_uuids) w.optStr(u)
  w.u32(facts.parent_uuid.length)
  for (const u of facts.parent_uuid) w.optStr(u)
  w.f64(facts.shape_tol)
  w.u8(facts.imported ? 1 : 0)
  wSeed(w, facts.seed)
  return w.bytes()
}

/** Decode one reply: an Ok outcome with roles, or a refusal. */
export function decodeSheetReply(input: Uint8Array): SheetWireReply {
  const r = new Reader(input)
  let magic = ''
  for (let i = 0; i < 4; i++) magic += String.fromCharCode(r.u8())
  if (magic !== SHEET_MAGIC) throw new Error('sheet codec: not an SHT1 buffer')
  const version = r.u8()
  if (version !== SHEET_VERSION) throw new Error(`sheet codec: unsupported version ${version}`)
  if (r.u8() === 0) {
    const code = REFUSAL_CODES[r.u32() - 1]
    if (code === undefined) throw new Error('sheet codec: unknown refusal code')
    const refusal: SheetRefusal = {
      code,
      faces: r.u32List(),
      edges: r.u32List(),
      measured: r.optF64(),
      expected: r.optF64(),
      hints: [],
    }
    const nh = r.u32()
    for (let i = 0; i < nh; i++) refusal.hints.push(r.vec3())
    return { ok: false, refusal }
  }
  const model = rModel(r)
  const flat = rFlat(r)
  const nn = r.u32()
  const notes: SheetNote[] = []
  for (let i = 0; i < nn; i++) {
    const code = NOTE_CODES[r.u32() - 1]
    if (code === undefined) throw new Error('sheet codec: unknown note code')
    notes.push({ code: code as NoteCode, faces: r.u32List(), edges: r.u32List() })
  }
  const roles = rRoles(r)
  return { ok: true, model, flat, notes, roles }
}

function rModel(r: Reader): WireModel {
  const thickness = r.f64()
  const k_factor = r.f64()
  const default_radius = r.f64()
  const fixed_panel = r.u32()
  const np = r.u32()
  const panels = []
  for (let i = 0; i < np; i++) {
    const id = r.optStr()
    const a_faces = r.u32List()
    const b_faces = r.u32List()
    const origin = r.vec3()
    const normal = r.vec3()
    const nl = r.u32()
    const loops: WireFlatLoop[] = []
    for (let j = 0; j < nl; j++) loops.push(rLoop(r))
    panels.push({ id, a_faces, b_faces, origin, normal, loops, to_flat: rRigid(r) })
  }
  const nb = r.u32()
  const bends: Bend[] = []
  for (let i = 0; i < nb; i++) {
    const id = r.optStr()
    const kind = (['cylindrical', 'conical', 'sharp'] as BendKind[])[r.u8()]
    const from = rNode(r)
    const to = rNode(r)
    const axis = { origin: r.vec3(), dir: r.vec3() }
    const inner_radius = r.f64()
    const bend_angle = r.f64()
    const direction = rDir(r)
    const k = r.f64()
    const allowance = r.f64()
    const inner_faces = r.u32List()
    const outer_faces = r.u32List()
    const zone: [{ a: Vec2; b: Vec2 }, { a: Vec2; b: Vec2 }] = [
      { a: r.vec2(), b: r.vec2() },
      { a: r.vec2(), b: r.vec2() },
    ]
    const centre = { a: r.vec2(), b: r.vec2() }
    const reliefs: [Relief, Relief] = [rRelief(r), rRelief(r)]
    bends.push({ id, kind, from, to, axis, inner_radius, bend_angle, direction, k, allowance, inner_faces, outer_faces, zone, centre, reliefs })
  }
  const nr = r.u32()
  const rips = []
  for (let i = 0; i < nr; i++) {
    rips.push({
      id: r.str(), wall_faces: r.u32List(), edges: r.u32List(),
      gap: r.f64(), owner: rNode(r), corner: rRelief(r),
    })
  }
  const nf = r.u32()
  const forms = []
  for (let i = 0; i < nf; i++) {
    const id = r.optStr()
    const kind = (['closed', 'lanced'] as FormKind[])[r.u8()]
    const panel = r.u32()
    const faces = r.u32List()
    const footprint = rLoop(r)
    const centre = r.vec2()
    forms.push({ id, kind, panel, faces, footprint, centre })
  }
  const tolerance = r.f64()
  return { thickness, k_factor, default_radius, fixed_panel, panels, bends, rips, forms, tolerance }
}

function rFlat(r: Reader): WireFlatPattern {
  const outer = rLoop(r)
  const nh = r.u32()
  const holes: WireFlatLoop[] = []
  for (let i = 0; i < nh; i++) holes.push(rLoop(r))
  const nl = r.u32()
  const bend_lines = []
  for (let i = 0; i < nl; i++) {
    const bend = r.u32()
    const kind = (['zone_start', 'zone_end', 'centre'] as BendLineKind[])[r.u8()]
    bend_lines.push({ bend, kind, a: r.vec2(), b: r.vec2() })
  }
  const nf = r.u32()
  const forms = []
  for (let i = 0; i < nf; i++) {
    forms.push({ form: r.u32(), footprint: rLoop(r), centre: r.vec2() })
  }
  const nt = r.u32()
  const bend_table = []
  for (let i = 0; i < nt; i++) {
    bend_table.push({
      bend: r.u32(),
      angle_deg: r.f64(),
      inner_radius: r.f64(),
      direction: rDir(r),
      k: r.f64(),
      ba: r.f64(),
      bend_deduction: r.optF64(),
      outer_setback: r.optF64(),
    })
  }
  const fixed_frame = rRigid(r)
  const area = r.f64()
  const bbox: [Vec2, Vec2] = [r.vec2(), r.vec2()]
  const min_web = r.f64()
  return { outer, holes, bend_lines, forms, bend_table, fixed_frame, area, bbox, min_web }
}

function rRoles(r: Reader): RoleTables {
  const n = r.u32()
  const face_roles = []
  for (let i = 0; i < n; i++) {
    const face = r.u32()
    const role = (['a_skin', 'b_skin', 'side', 'hole_wall', 'form'] as FaceRole[])[r.u8()]
    face_roles.push({ face, role, panel: r.optU32(), bend: r.optU32() })
  }
  const m = r.u32()
  const edge_roles = []
  for (let i = 0; i < m; i++) {
    const edge = r.u32()
    const role = (['outline_a', 'outline_b', 'tangent', 'thickness', 'hole_a', 'hole_b'] as EdgeRole[])[r.u8()]
    edge_roles.push({ edge, role, panel: r.optU32(), bend: r.optU32() })
  }
  return { face_roles, edge_roles }
}

/** The code lists the Rust codec exports, for the exhaustive message test,
 *  plus the default K-factor the Rust model owns. */
export function decodeSheetCodes(input: Uint8Array): {
  refusals: RefusalCode[]
  notes: NoteCode[]
  default_k: number
} {
  const r = new Reader(input)
  const nr = r.u32()
  const refusals: RefusalCode[] = []
  for (let i = 0; i < nr; i++) {
    const code = REFUSAL_CODES[r.u32() - 1]
    if (code === undefined) throw new Error('sheet codec: unknown refusal code')
    refusals.push(code)
  }
  const nn = r.u32()
  const notes: NoteCode[] = []
  for (let i = 0; i < nn; i++) {
    const code = NOTE_CODES[r.u32() - 1]
    if (code === undefined) throw new Error('sheet codec: unknown note code')
    notes.push(code)
  }
  const default_k = r.f64()
  return { refusals, notes, default_k }
}

export type { FaceFacts, EdgeFacts, LoopEdge }

// ─── SHD1: the flat DXF input ───

export const FLAT_DXF_MAGIC = 'SHD1'
export const FLAT_DXF_VERSION = 1

/** One flat export request, in canonical index space. The UUID-keyed state is
 *  converted by `flatDxf.ts`; this module only writes the bytes, in the same
 *  field order as `sheet-core/src/codec/flat.rs`. */
export interface FlatDxfInput {
  unit: number
  part_name: string
  body_name: string
  include_bend_table: boolean
  model: WireModel
  flat: WireFlatPattern
  face_uuids: (string | null)[]
  edge_uuids: (string | null)[]
}

function wModel(w: Writer, m: WireModel): void {
  w.f64(m.thickness)
  w.f64(m.k_factor)
  w.f64(m.default_radius)
  w.u32(m.fixed_panel)
  w.u32(m.panels.length)
  for (const p of m.panels) {
    w.optStr(p.id)
    w.u32List(p.a_faces)
    w.u32List(p.b_faces)
    w.vec3(p.origin)
    w.vec3(p.normal)
    w.u32(p.loops.length)
    for (const lp of p.loops) wLoop(w, lp)
    wRigid(w, p.to_flat)
  }
  w.u32(m.bends.length)
  for (const b of m.bends) {
    w.optStr(b.id)
    w.u8(b.kind === 'cylindrical' ? 0 : b.kind === 'conical' ? 1 : 2)
    wNode(w, b.from)
    wNode(w, b.to)
    w.vec3(b.axis.origin)
    w.vec3(b.axis.dir)
    w.f64(b.inner_radius)
    w.f64(b.bend_angle)
    wDir(w, b.direction)
    w.f64(b.k)
    w.f64(b.allowance)
    w.u32List(b.inner_faces)
    w.u32List(b.outer_faces)
    for (const line of b.zone) {
      w.vec2(line.a)
      w.vec2(line.b)
    }
    w.vec2(b.centre.a)
    w.vec2(b.centre.b)
    wRelief(w, b.reliefs[0])
    wRelief(w, b.reliefs[1])
  }
  w.u32(m.rips.length)
  for (const rip of m.rips) {
    w.str(rip.id)
    w.u32List(rip.wall_faces)
    w.u32List(rip.edges)
    w.f64(rip.gap)
    wNode(w, rip.owner)
    wRelief(w, rip.corner)
  }
  w.u32(m.forms.length)
  for (const form of m.forms) {
    w.optStr(form.id)
    w.u8(form.kind === 'closed' ? 0 : 1)
    w.u32(form.panel)
    w.u32List(form.faces)
    wLoop(w, form.footprint)
    w.vec2(form.centre)
  }
  w.f64(m.tolerance)
}

function wFlat(w: Writer, f: WireFlatPattern): void {
  wLoop(w, f.outer)
  w.u32(f.holes.length)
  for (const hole of f.holes) wLoop(w, hole)
  w.u32(f.bend_lines.length)
  for (const line of f.bend_lines) {
    w.u32(line.bend)
    w.u8(line.kind === 'zone_start' ? 0 : line.kind === 'zone_end' ? 1 : 2)
    w.vec2(line.a)
    w.vec2(line.b)
  }
  w.u32(f.forms.length)
  for (const form of f.forms) {
    w.u32(form.form)
    wLoop(w, form.footprint)
    w.vec2(form.centre)
  }
  w.u32(f.bend_table.length)
  for (const row of f.bend_table) {
    w.u32(row.bend)
    w.f64(row.angle_deg)
    w.f64(row.inner_radius)
    wDir(w, row.direction)
    w.f64(row.k)
    w.f64(row.ba)
    w.optF64(row.bend_deduction)
    w.optF64(row.outer_setback)
  }
  wRigid(w, f.fixed_frame)
  w.f64(f.area)
  w.vec2(f.bbox[0])
  w.vec2(f.bbox[1])
  w.f64(f.min_web)
}

/** Encode one flat export request (SHD1). The reply is the DXF file itself, so
 *  there is no decoder here: the Rust test is the golden side. */
export function encodeFlatDxfInput(input: FlatDxfInput): Uint8Array {
  const w = new Writer()
  for (const ch of FLAT_DXF_MAGIC) w.u8(ch.charCodeAt(0))
  w.u8(FLAT_DXF_VERSION)
  w.u8(input.unit)
  w.str(input.part_name)
  w.str(input.body_name)
  w.u8(input.include_bend_table ? 1 : 0)
  wModel(w, input.model)
  wFlat(w, input.flat)
  w.u32(input.face_uuids.length)
  for (const uuid of input.face_uuids) w.optStr(uuid)
  w.u32(input.edge_uuids.length)
  for (const uuid of input.edge_uuids) w.optStr(uuid)
  return w.bytes()
}
