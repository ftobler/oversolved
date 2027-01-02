// The headless render path's pure half: a software z-buffer rasterizer over
// tessellated meshes plus a dependency-free PNG encoder. No DOM, no WebGL and
// no three import, so the kernel worker can run it beside the solve and tests
// can drive it without a kernel.
//
// The framing and shading are fixed on purpose: an orthographic, content-fit
// camera on the drawn bounding-box centre, flat per-triangle shading from one
// light, one base colour for every mesh, analytic edges over the faces, and no
// antialiasing. A still image for a vision model does not need the viewport's
// per-part looks, finishes, AO or section clipping.

import type { EdgeCurve } from '@/kernel/partBundle'
import { sketchFrameAxes } from '@/kernel/types3d'
import { HOME_CAMERA_DIRECTION } from '@/utils/cameraConstants'
import { buildCurveSegments } from '@/utils/edgeSampling'
import { COLOR_PART_DEFAULT, COLOR_PART_EDGE } from '@/utils/core/partColors'

export interface RenderMesh {
  vertices: Float32Array  // flat x,y,z triples
  indices: Uint32Array  // triangle indices
  edges: EdgeCurve[]  // analytic edges, already in world pose
  hiddenEdges?: number[]  // indices into edges the viewport hides
}

export const RENDER_VIEWS = [
  'home', 'front', 'back', 'top', 'bottom', 'right', 'left', 'iso',
] as const

export type RenderView = typeof RENDER_VIEWS[number]

type Vec3 = [number, number, number]

// The background is the app's --paper token, opaque so the PNG is
// self-contained in any viewer.
const BACKGROUND = '#16171d'
const AMBIENT = 0.35
const DIFFUSE = 0.65

/**
 * Camera forward for a named view: the direction from the target toward the
 * camera. The principal names use the drawing orientations' `n` axes (Front
 * +Z, Tops +Y, Right +X and their opposites) and the same world-up basis rule
 * `sketchFrameAxes` gives the sketch frames.
 */
function viewForward(view: RenderView): Vec3 {
  switch (view) {
    case 'home': return HOME_CAMERA_DIRECTION
    case 'front': return [0, 0, 1]
    case 'back': return [0, 0, -1]
    case 'top': return [0, 1, 0]
    case 'bottom': return [0, -1, 0]
    case 'right': return [1, 0, 0]
    case 'left': return [-1, 0, 0]
    case 'iso': {
      const s = 1 / Math.sqrt(3)
      return [s, s, s]
    }
  }
}

function hexChannels(color: string): [number, number, number] {
  const n = parseInt(color.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2])
  return len > 1e-12 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 0]
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)))
}

/**
 * Rasterize the meshes into an RGBA buffer, row-major with alpha 255. Returns
 * null only when the input list is empty; a mesh with no triangles still yields
 * the opaque background.
 */
export function rasterizeMeshes(
  meshes: RenderMesh[],
  options: { width: number; height: number; view: RenderView },
): Uint8ClampedArray | null {
  if (meshes.length === 0) return null
  const { width, height, view } = options

  // World bounding-box centre of every input vertex. A mesh with no vertices
  // contributes nothing; an entirely vertex-less input falls back to the origin.
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  let anyVertex = false
  for (const mesh of meshes) {
    for (let i = 0; i + 2 < mesh.vertices.length; i += 3) {
      const x = mesh.vertices[i]
      const y = mesh.vertices[i + 1]
      const z = mesh.vertices[i + 2]
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
      anyVertex = true
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (z < minZ) minZ = z
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (z > maxZ) maxZ = z
    }
  }
  const centre: Vec3 = anyVertex
    ? [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2]
    : [0, 0, 0]

  const forward = normalize(viewForward(view))
  const axes = sketchFrameAxes(forward)
  const right = axes.x_axis
  const up = axes.y_axis

  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity
  for (const mesh of meshes) {
    for (let i = 0; i + 2 < mesh.vertices.length; i += 3) {
      const d: Vec3 = [
        mesh.vertices[i] - centre[0],
        mesh.vertices[i + 1] - centre[1],
        mesh.vertices[i + 2] - centre[2],
      ]
      if (!Number.isFinite(d[0]) || !Number.isFinite(d[1]) || !Number.isFinite(d[2])) continue
      const u = dot(d, right)
      const v = dot(d, up)
      if (u < minU) minU = u
      if (u > maxU) maxU = u
      if (v < minV) minV = v
      if (v > maxV) maxV = v
    }
  }
  const projectedWidth = Number.isFinite(minU) ? maxU - minU : 0
  const projectedHeight = Number.isFinite(minV) ? maxV - minV : 0
  const scaleTerms: number[] = []
  if (projectedWidth > 0) scaleTerms.push(width / projectedWidth)
  if (projectedHeight > 0) scaleTerms.push(height / projectedHeight)
  const scale = scaleTerms.length === 0 ? 1 : 0.85 * Math.min(...scaleTerms)

  const project = (p: Vec3): [number, number, number] => {
    const d: Vec3 = [p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]]
    return [
      Math.round(width / 2 + dot(d, right) * scale),
      Math.round(height / 2 - dot(d, up) * scale),
      dot(d, forward),
    ]
  }

  const background = hexChannels(BACKGROUND)
  const base = hexChannels(COLOR_PART_DEFAULT)
  const edgeColor = hexChannels(COLOR_PART_EDGE)
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = background[0]
    rgba[i * 4 + 1] = background[1]
    rgba[i * 4 + 2] = background[2]
    rgba[i * 4 + 3] = 255
  }
  // Larger depth is nearer: the camera sits on the +forward side, so the
  // z-buffer starts at negative infinity and keeps the maximum depth.
  const zbuffer = new Float64Array(width * height).fill(-Infinity)
  const light = normalize([1, 1, 1])

  for (const mesh of meshes) {
    const { vertices, indices } = mesh
    const vertexCount = Math.floor(vertices.length / 3)
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const i0 = indices[t]
      const i1 = indices[t + 1]
      const i2 = indices[t + 2]
      if (i0 >= vertexCount || i1 >= vertexCount || i2 >= vertexCount) continue
      const p0: Vec3 = [vertices[i0 * 3], vertices[i0 * 3 + 1], vertices[i0 * 3 + 2]]
      const p1: Vec3 = [vertices[i1 * 3], vertices[i1 * 3 + 1], vertices[i1 * 3 + 2]]
      const p2: Vec3 = [vertices[i2 * 3], vertices[i2 * 3 + 1], vertices[i2 * 3 + 2]]
      if (
        !Number.isFinite(p0[0]) || !Number.isFinite(p1[0]) || !Number.isFinite(p2[0])
        || !Number.isFinite(p0[1]) || !Number.isFinite(p1[1]) || !Number.isFinite(p2[1])
        || !Number.isFinite(p0[2]) || !Number.isFinite(p1[2]) || !Number.isFinite(p2[2])
      ) continue
      const e1: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]
      const e2: Vec3 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]]
      const normal = normalize([
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
      ])
      if (normal[0] === 0 && normal[1] === 0 && normal[2] === 0) continue
      if (dot(normal, forward) <= 0) continue
      const shade = AMBIENT + DIFFUSE * Math.max(0, dot(normal, light))
      const cr = clampByte(base[0] * shade)
      const cg = clampByte(base[1] * shade)
      const cb = clampByte(base[2] * shade)

      const [x0, y0, z0] = project(p0)
      const [x1, y1, z1] = project(p1)
      const [x2, y2, z2] = project(p2)
      const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
      if (denom === 0) continue
      const minXp = Math.max(0, Math.floor(Math.min(x0, x1, x2)))
      const maxXp = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)))
      const minYp = Math.max(0, Math.floor(Math.min(y0, y1, y2)))
      const maxYp = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)))
      for (let py = minYp; py <= maxYp; py++) {
        for (let px = minXp; px <= maxXp; px++) {
          const w0 = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / denom
          const w1 = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / denom
          const w2 = 1 - w0 - w1
          if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) continue
          const depth = w0 * z0 + w1 * z1 + w2 * z2
          const at = py * width + px
          if (depth <= zbuffer[at]) continue
          zbuffer[at] = depth
          const o = at * 4
          rgba[o] = cr
          rgba[o + 1] = cg
          rgba[o + 2] = cb
          rgba[o + 3] = 255
        }
      }
    }
  }

  // Analytic edges draw over the faces after the z-buffered triangles. The
  // hidden list is filtered before sampling; curve indices need no ownership
  // join here.
  for (const mesh of meshes) {
    if (mesh.edges.length === 0) continue
    const hidden = mesh.hiddenEdges !== undefined && mesh.hiddenEdges.length > 0
      ? new Set(mesh.hiddenEdges)
      : null
    const edges = hidden === null ? mesh.edges : mesh.edges.filter((_, index) => !hidden.has(index))
    if (edges.length === 0) continue
    const segments = buildCurveSegments(edges)
    for (let s = 0; s + 5 < segments.length; s += 6) {
      const a: Vec3 = [segments[s], segments[s + 1], segments[s + 2]]
      const b: Vec3 = [segments[s + 3], segments[s + 4], segments[s + 5]]
      // A degenerate segment (for example an empty-point spline placeholder
      // occupying its edge slot for hiddenEdges alignment) has no line to
      // paint; skip it instead of drawing a stray pixel at its endpoint.
      if (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]) continue
      const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
      const [mx, my, midDepth] = project(mid)
      let stored = -Infinity
      if (mx >= 0 && mx < width && my >= 0 && my < height) stored = zbuffer[my * width + mx]
      if (midDepth < stored - 1e-6) continue
      const [ax, ay] = project(a)
      const [bx, by] = project(b)
      drawClippedLine(rgba, width, height, ax, ay, bx, by, edgeColor)
    }
  }

  return rgba
}

/** Liang-Barsky clip to the pixel rectangle, then a one-pixel Bresenham line. */
function drawClippedLine(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: [number, number, number],
): void {
  const xmin = 0
  const xmax = width - 1
  const ymin = 0
  const ymax = height - 1
  let t0 = 0
  let t1 = 1
  const dx = x1 - x0
  const dy = y1 - y0
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0
    const r = q / p
    if (p < 0) {
      if (r > t1) return false
      if (r > t0) t0 = r
    } else {
      if (r < t0) return false
      if (r < t1) t1 = r
    }
    return true
  }
  if (
    !clip(-dx, x0 - xmin)
    || !clip(dx, xmax - x0)
    || !clip(-dy, y0 - ymin)
    || !clip(dy, ymax - y0)
  ) return
  let ax = Math.round(x0 + t0 * dx)
  let ay = Math.round(y0 + t0 * dy)
  const bx = Math.round(x0 + t1 * dx)
  const by = Math.round(y0 + t1 * dy)
  const sx = ax < bx ? 1 : -1
  const sy = ay < by ? 1 : -1
  const adx = Math.abs(bx - ax)
  const ady = -Math.abs(by - ay)
  let err = adx + ady
  const plot = (x: number, y: number): void => {
    if (x < 0 || x >= width || y < 0 || y >= height) return
    const o = (y * width + x) * 4
    rgba[o] = color[0]
    rgba[o + 1] = color[1]
    rgba[o + 2] = color[2]
    rgba[o + 3] = 255
  }
  for (;;) {
    plot(ax, ay)
    if (ax === bx && ay === by) break
    const e2 = 2 * err
    if (e2 >= ady) {
      err += ady
      ax += sx
    }
    if (e2 <= adx) {
      err += adx
      ay += sy
    }
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function adler32(bytes: Uint8Array): number {
  let a = 1
  let b = 0
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

/**
 * A zlib stream using only stored DEFLATE blocks, so the pure module stays
 * dependency-free and browser-safe. Production renders inject Node's deflateSync
 * through encodePng's compressor argument instead.
 */
function storedZlib(raw: Uint8Array): Uint8Array {
  const blocks = raw.length === 0 ? 1 : Math.ceil(raw.length / 65535)
  const out = new Uint8Array(2 + blocks * 5 + raw.length + 4)
  let o = 0
  out[o++] = 0x78
  out[o++] = 0x01
  if (raw.length === 0) {
    out[o++] = 1  // BFINAL, BTYPE 00
    out[o++] = 0
    out[o++] = 0
    out[o++] = 0xff
    out[o++] = 0xff
  } else {
    let offset = 0
    while (offset < raw.length) {
      const len = Math.min(65535, raw.length - offset)
      const final = offset + len >= raw.length
      out[o++] = final ? 1 : 0
      out[o++] = len & 0xff
      out[o++] = (len >>> 8) & 0xff
      const nlen = (~len) & 0xffff
      out[o++] = nlen & 0xff
      out[o++] = (nlen >>> 8) & 0xff
      out.set(raw.subarray(offset, offset + len), o)
      o += len
      offset += len
    }
  }
  const checksum = adler32(raw)
  out[o++] = (checksum >>> 24) & 0xff
  out[o++] = (checksum >>> 16) & 0xff
  out[o++] = (checksum >>> 8) & 0xff
  out[o++] = checksum & 0xff
  return out
}

function be32(value: number): Uint8Array {
  const v = value >>> 0
  return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff])
}

function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return out
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let length = 0
  for (const part of parts) length += part.length
  const out = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = asciiBytes(type)
  const checked = new Uint8Array(4 + data.length)
  checked.set(typeBytes, 0)
  checked.set(data, 4)
  return concatBytes([be32(data.length), checked, be32(crc32(checked))])
}

/**
 * Encode RGBA pixels (row-major, 4 bytes each) as an 8-bit RGBA PNG with a
 * single IDAT chunk. `compress` replaces the default stored-DEFLATE zlib
 * stream; the kernel worker injects `node:zlib`'s deflateSync here.
 */
export function encodePng(
  width: number,
  height: number,
  rgba: Uint8ClampedArray,
  compress?: (raw: Uint8Array) => Uint8Array,
): Uint8Array {
  const rowBytes = width * 4
  const raw = new Uint8Array(height * (rowBytes + 1))
  for (let y = 0; y < height; y++) {
    const rowStart = y * (rowBytes + 1)
    raw[rowStart] = 0  // filter: none
    raw.set(rgba.subarray(y * rowBytes, (y + 1) * rowBytes), rowStart + 1)
  }
  const idat = compress !== undefined ? compress(raw) : storedZlib(raw)
  const ihdr = concatBytes([
    be32(width),
    be32(height),
    new Uint8Array([8, 6, 0, 0, 0]),
  ])
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  return concatBytes([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', new Uint8Array(0)),
  ])
}
