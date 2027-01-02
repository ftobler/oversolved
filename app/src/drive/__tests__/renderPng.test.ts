// @vitest-environment node
//
// The headless rasterizer and PNG encoder: pure geometry and pixels, no
// kernel. Also pins the shared flattenMesh validation against the component
// fast path's unvalidated semantics.

import { describe, it, expect } from 'vitest'
import { deflateSync, inflateSync } from 'node:zlib'
import type { EdgeCurve } from '@/kernel/partBundle'
import { encodePng, rasterizeMeshes, type RenderMesh, type RenderView } from '@/drive/renderPng'
import { flattenMesh } from '@/utils/partGeometry'
import { buildPartGeometry } from '@/components/Geometry3D/partGeometry'

const AMBIENT = 0.35
const DIFFUSE = 0.65
const LIT = AMBIENT + DIFFUSE / Math.sqrt(3)
const BASE = [106, 181, 155] as const
const BACKGROUND = [22, 23, 29] as const
const EDGE = [238, 238, 238] as const

function boxGeometry(
  min: [number, number, number],
  max: [number, number, number],
): { vertices: Float32Array; indices: Uint32Array } {
  const [x0, y0, z0] = min
  const [x1, y1, z1] = max
  const vertices = new Float32Array([
    x0, y0, z0,
    x1, y0, z0,
    x1, y1, z0,
    x0, y1, z0,
    x0, y0, z1,
    x1, y0, z1,
    x1, y1, z1,
    x0, y1, z1,
  ])
  // Outward-wound triangles for every face.
  const indices = new Uint32Array([
    0, 3, 2, 0, 2, 1,  // -Z
    4, 5, 6, 4, 6, 7,  // +Z
    0, 1, 5, 0, 5, 4,  // -Y
    3, 7, 6, 3, 6, 2,  // +Y
    0, 4, 7, 0, 7, 3,  // -X
    1, 2, 6, 1, 6, 5,  // +X
  ])
  return { vertices, indices }
}

function boxMesh(min: [number, number, number], max: [number, number, number]): RenderMesh {
  const { vertices, indices } = boxGeometry(min, max)
  return { vertices, indices, edges: [] }
}

function triangle(vertices: number[], indices: number[], edges: EdgeCurve[] = []): RenderMesh {
  return {
    vertices: new Float32Array(vertices),
    indices: new Uint32Array(indices),
    edges,
  }
}

function pixel(rgba: Uint8ClampedArray, width: number, x: number, y: number): [number, number, number, number] {
  const o = (y * width + x) * 4
  return [rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]]
}

function shaded(factor: number): [number, number, number] {
  return [
    Math.round(BASE[0] * factor),
    Math.round(BASE[1] * factor),
    Math.round(BASE[2] * factor),
  ]
}

function isBackground(rgba: Uint8ClampedArray, width: number, x: number, y: number): boolean {
  return pixel(rgba, width, x, y).slice(0, 3).every((v, i) => v === BACKGROUND[i])
}

function silhouette(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (isBackground(rgba, width, x, y)) continue
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  return { minX, maxX, minY, maxY }
}

const rgbaAt = (meshes: RenderMesh[], view: RenderView, width = 800, height = 600): Uint8ClampedArray => {
  const rgba = rasterizeMeshes(meshes, { width, height, view })
  expect(rgba).not.toBeNull()
  return rgba!
}

describe('rasterizeMeshes framing and shading', () => {
  const cube = [boxMesh([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5])]

  it('shades the centre pixel from home, front and top, with a background corner', () => {
    for (const view of ['home', 'front', 'top'] as const) {
      const rgba = rgbaAt(cube, view)
      const center = pixel(rgba, 800, 400, 300)
      expect(center.slice(0, 3)).toEqual(shaded(LIT))
      expect(center[3]).toBe(255)
      expect(isBackground(rgba, 800, 0, 0)).toBe(true)
    }
  })

  it('draws the back view silhouette with the visible faces lit by ambient only', () => {
    const front = rgbaAt(cube, 'front')
    const back = rgbaAt(cube, 'back')
    expect(silhouette(back, 800, 600)).toEqual(silhouette(front, 800, 600))
    expect(pixel(back, 800, 400, 300).slice(0, 3)).toEqual(shaded(AMBIENT))
  })

  it('fills 85% of the limiting dimension and centres a far body', () => {
    const flat = [boxMesh([-2, -1, -0.5], [2, 1, 0.5])]
    const rgba = rgbaAt(flat, 'front')
    const box = silhouette(rgba, 800, 600)
    // width 4, height 2: width binds at 0.85 * 800 = 680 px, height = 340 px.
    expect(box.maxX - box.minX).toBe(680)
    expect(box.maxY - box.minY).toBe(340)
    expect(pixel(rgba, 800, 400, 300).slice(0, 3)).toEqual(shaded(LIT))

    const far = [boxMesh([1000, -500, 200], [1002, -498, 201])]
    const farRgba = rgbaAt(far, 'front')
    const farBox = silhouette(farRgba, 800, 600)
    expect((farBox.minX + farBox.maxX) / 2).toBeCloseTo(400, 0)
    expect((farBox.minY + farBox.maxY) / 2).toBeCloseTo(300, 0)
  })

  it('returns null only for an empty list and tolerates a degenerate triangle', () => {
    expect(rasterizeMeshes([], { width: 10, height: 10, view: 'front' })).toBeNull()
    const degenerate = [triangle(
      [0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 1, 2],
    )]
    const rgba = rgbaAt(degenerate, 'front', 10, 10)
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 10; x++) expect(isBackground(rgba, 10, x, y)).toBe(true)
    }
  })

  it('pins the top, bottom, right and left camera frames', () => {
    // A +Y face spanning x 0..10, z 0..10 at 200x200. Top (up -Z) sees the
    // triangle in the top-left half; bottom (up +Z) sees its -Y twin in the
    // bottom-left half, on the same world points.
    const top = rgbaAt([triangle(
      [0, 0, 0, 10, 0, 0, 0, 0, 10],
      [0, 2, 1],  // +Y winding
    )], 'top', 200, 200)
    expect(pixel(top, 200, 40, 40).slice(0, 3)).toEqual(shaded(LIT))
    expect(isBackground(top, 200, 170, 170)).toBe(true)

    const bottom = rgbaAt([triangle(
      [0, 0, 0, 10, 0, 0, 0, 0, 10],
      [0, 1, 2],  // -Y winding
    )], 'bottom', 200, 200)
    expect(pixel(bottom, 200, 60, 170).slice(0, 3)).toEqual(shaded(AMBIENT))
    expect(isBackground(bottom, 200, 170, 40)).toBe(true)

    // A +X face spanning y 0..10, z 0..10. Right keeps world +Y up and reads
    // +Z as screen left; left keeps +Y up with +X as screen right.
    const right = rgbaAt([triangle(
      [5, 0, 0, 5, 10, 0, 5, 0, 10],
      [0, 1, 2],  // +X winding
    )], 'right', 200, 200)
    expect(pixel(right, 200, 170, 170).slice(0, 3)).toEqual(shaded(LIT))
    expect(isBackground(right, 200, 40, 80)).toBe(true)

    const left = rgbaAt([triangle(
      [5, 0, 0, 5, 10, 0, 5, 0, 10],
      [0, 2, 1],  // -X winding
    )], 'left', 200, 200)
    expect(pixel(left, 200, 40, 80).slice(0, 3)).toEqual(shaded(AMBIENT))
    expect(isBackground(left, 200, 170, 40)).toBe(true)
  })
})

describe('rasterizeMeshes edges', () => {
  const face = triangle(
    [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
    [0, 1, 2, 0, 2, 3],
  )
  const line = (z: number): EdgeCurve => ({
    id: 'e_line',
    kind: 'line',
    point: [0, 0, z],
    axis: [1, 0, 0],
    endpoints: [[-0.5, 0, z], [0.5, 0, z]],
  })

  it('draws edge-coloured pixels on a line over face-coloured pixels off it', () => {
    const rgba = rgbaAt([{ ...face, edges: [line(0)] }], 'front')
    expect(pixel(rgba, 800, 400, 300).slice(0, 3)).toEqual(EDGE)
    expect(pixel(rgba, 800, 400, 350).slice(0, 3)).toEqual(shaded(LIT))
  })

  it('suppresses a hidden edge index entirely', () => {
    const rgba = rgbaAt([{ ...face, edges: [line(0)], hiddenEdges: [0] }], 'front')
    expect(pixel(rgba, 800, 400, 300).slice(0, 3)).toEqual(shaded(LIT))
  })

  it('paints a segment on a face (depth tie) and culls one behind it', () => {
    const tie = rgbaAt([{ ...face, edges: [line(0)] }], 'front')
    expect(pixel(tie, 800, 400, 300).slice(0, 3)).toEqual(EDGE)
    const behind = rgbaAt([{ ...face, edges: [line(-1)] }], 'front')
    expect(pixel(behind, 800, 400, 300).slice(0, 3)).toEqual(shaded(LIT))
  })
})

describe('shared flattenMesh', () => {
  it('copies typed arrays and flattens tuple arrays', () => {
    const typed = {
      vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      faces: new Uint32Array([0, 1, 2]),
    }
    const flat = flattenMesh(typed)
    expect(flat.vertices).not.toBe(typed.vertices)
    expect(flat.indices).not.toBe(typed.faces)
    expect(Array.from(flat.vertices)).toEqual(Array.from(typed.vertices))
    expect(Array.from(flat.indices)).toEqual([0, 1, 2])

    const tuples = flattenMesh({
      vertices: [[0, 0, 0], [2, 0, 0], [0, 3, 0]],
      faces: [[0, 1, 2]],
    })
    expect(Array.from(tuples.vertices)).toEqual([0, 0, 0, 2, 0, 0, 0, 3, 0])
    expect(Array.from(tuples.indices)).toEqual([0, 1, 2])
  })

  it('refuses a non-finite coordinate or an out-of-range index', () => {
    expect(() => flattenMesh({
      vertices: [[0, 0, 0], [Number.NaN, 0, 0], [0, 0, 1]],
      faces: [[0, 1, 2]],
    })).toThrow(/invalid coordinate/)
    expect(() => flattenMesh({
      vertices: new Float32Array([0, 0, 0, Number.POSITIVE_INFINITY, 0, 0, 0, 0, 1]),
      faces: new Uint32Array([0, 1, 2]),
    })).toThrow(/invalid coordinate/)
    expect(() => flattenMesh({
      vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
      faces: [[0, 1, 3]],
    })).toThrow(/invalid index/)
    expect(() => flattenMesh({
      vertices: new Float32Array([0, 0, 0]),
      faces: new Uint32Array([0, 0, 1]),
    })).toThrow(/invalid index/)
  })

  it('keeps the component fast path unvalidated and by reference', () => {
    const bad = {
      vertices: new Float32Array([Number.NaN, 0, 0, 1, 0, 0, 0, 1, 0]),
      faces: new Uint32Array([0, 1, 9]),
    }
    const out = buildPartGeometry(bad)
    expect(out.positions).toBe(bad.vertices)
    expect(out.indices).toBe(bad.faces)
    // The same mesh through the validated render helper throws.
    expect(() => flattenMesh(bad)).toThrow(/invalid coordinate/)
    // Tuple input through the component path flattens to the same values.
    const tuple = buildPartGeometry({
      vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
      faces: [[0, 1, 2]],
    })
    expect(Array.from(tuple.positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0])
    expect(Array.from(tuple.indices)).toEqual([0, 1, 2])
  })
})

// Minimal PNG chunk walker for the encoder assertions.
function pngChunks(bytes: Uint8Array): { type: string; data: Uint8Array }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks: { type: string; data: Uint8Array }[] = []
  let offset = 8
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false)
    const type = String.fromCharCode(...bytes.slice(offset + 4, offset + 8))
    const data = bytes.slice(offset + 8, offset + 8 + length)
    chunks.push({ type, data })
    offset += 12 + length
  }
  return chunks
}

function decodePng(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array; idat: Uint8Array } {
  expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  const chunks = pngChunks(bytes)
  expect(chunks.map(chunk => chunk.type)).toEqual(['IHDR', 'IDAT', 'IEND'])
  const ihdr = new DataView(chunks[0].data.buffer, chunks[0].data.byteOffset, chunks[0].data.byteLength)
  const width = ihdr.getUint32(0, false)
  const height = ihdr.getUint32(4, false)
  expect(Array.from(chunks[0].data.slice(8))).toEqual([8, 6, 0, 0, 0])
  const raw = new Uint8Array(inflateSync(chunks[1].data))
  const rgba = new Uint8Array(width * height * 4)
  const stride = width * 4 + 1
  for (let y = 0; y < height; y++) {
    expect(raw[y * stride]).toBe(0)
    rgba.set(raw.subarray(y * stride + 1, (y + 1) * stride), y * width * 4)
  }
  return { width, height, rgba, idat: chunks[1].data }
}

describe('encodePng', () => {
  const rgba = new Uint8ClampedArray(2 * 2 * 4)
  for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 17) & 255

  it('writes signature, IHDR and a stored-DEFLATE IDAT that reproduces RGBA', () => {
    const png = encodePng(2, 2, rgba)
    const decoded = decodePng(png)
    expect(decoded.width).toBe(2)
    expect(decoded.height).toBe(2)
    expect(Array.from(decoded.rgba)).toEqual(Array.from(rgba))
    expect(Array.from(decoded.idat.slice(0, 2))).toEqual([0x78, 0x01])
  })

  it('accepts a node:zlib deflateSync compressor for the IDAT', () => {
    const png = encodePng(2, 2, rgba, raw => new Uint8Array(deflateSync(raw)))
    const decoded = decodePng(png)
    expect(decoded.width).toBe(2)
    expect(decoded.height).toBe(2)
    expect(Array.from(decoded.rgba)).toEqual(Array.from(rgba))
  })

  it('splits a large stored stream into multiple blocks and still round-trips', () => {
    const width = 200
    const height = 100
    const big = new Uint8ClampedArray(width * height * 4)
    for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 255
    const decoded = decodePng(encodePng(width, height, big))
    expect(decoded.width).toBe(width)
    expect(decoded.height).toBe(height)
    expect(Array.from(decoded.rgba)).toEqual(Array.from(big))
  })
})
