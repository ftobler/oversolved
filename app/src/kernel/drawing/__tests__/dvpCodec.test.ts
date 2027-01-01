// The DVP1 codec's version rule: version 2 writes and reads the section region
// table, version 3 the cosmetic thread table, and an older buffer (no regions,
// no threads) still decodes.

import { describe, expect, it } from 'vitest'
import { decodeDvp, encodeDvp, type DvpProjection, type DvpThread } from '../dvpCodec'
import { DVP_VERSION } from '../types'

function projection(): DvpProjection {
  return {
    unitToMm: 1,
    frame: { origin: [0, 0, 0], dir: [0, 0, -1], x_dir: [1, 0, 0] },
    bodies: [{ id: 'body', instancePath: null }],
    edges: [],
    vertices: [],
    faces: [{
      body: 0,
      query: 'face',
      surface: 'flatface',
      centroid: [0, 0, 0],
      normal: [0, 0, 1],
      frame: null,
    }],
    segments: [],
    regions: [{
      body: 0,
      loops: [{
        outer: true,
        curves: [
          { curve: 0, params: [0, 0, 10, 0], face: 0 },
          { curve: 0, params: [10, 0, 10, 20], face: 0 },
        ],
      }],
    }],
    depthNear: 0,
    depthFar: 0,
    hlrMs: 0,
  }
}

describe('DVP1 section regions', () => {
  it('round-trips a version 2 region table', () => {
    const bytes = encodeDvp(projection())
    expect(bytes[4]).toBe(DVP_VERSION)
    const decoded = decodeDvp(bytes)
    expect(decoded.regions).toHaveLength(1)
    expect(decoded.regions?.[0].loops[0].curves[0]).toEqual({
      curve: 0, params: [0, 0, 10, 0], face: 0,
    })
  })

  it('still decodes a version 1 buffer with no region table', () => {
    const bytes = encodeDvp({ ...projection(), regions: [] })
    // The current version ends with region_count, thread_count, depth_near,
    // depth_far and hlr_ms. Version 1 kept only hlr_ms.
    const v1 = new Uint8Array(bytes.length - 24)
    v1.set(bytes.subarray(0, bytes.length - 32))
    v1[4] = 1
    v1.set(bytes.subarray(bytes.length - 8), bytes.length - 32)
    const decoded = decodeDvp(v1)
    expect(decoded.regions).toBeUndefined()
    expect(decoded.threads).toBeUndefined()
  })
})

describe('DVP1 depth extent', () => {
  it('round-trips the nearest and farthest depth', () => {
    const decoded = decodeDvp(encodeDvp({ ...projection(), depthNear: 12.5, depthFar: -3.25 }))
    expect(decoded.depthNear).toBe(12.5)
    expect(decoded.depthFar).toBe(-3.25)
  })
})

describe('DVP1 cosmetic threads', () => {
  const threads: DvpThread[] = [
    { face: 0, center: [1, 2, 3], axis: [0, 0, 1], length: 8, wall: 2.5, minor: 2.5, major: 3, external: false, mark: { type: 'thread', nominal: 6, pitch: 1 } },
    { face: 0, center: [10, 2, 3], axis: [1, 0, 0], length: 4.5, wall: 1.5, minor: 1.25, major: 1.5, external: true, mark: { type: 'thread', nominal: 3, pitch: 0.5, name: 'G 1/8' } },
  ]

  it('round-trips a thread table with two rows', () => {
    const decoded = decodeDvp(encodeDvp({ ...projection(), threads }))
    expect(decoded.threads).toEqual(threads)
    expect(decoded.regions).toHaveLength(1)
  })

  it('round-trips a knurl mark with its pattern, pitch and optional name', () => {
    const rows: DvpThread[] = [
      {
        face: 0, center: [1, 2, 3], axis: [0, 0, 1], length: 8, wall: 2.5, minor: 2.5, major: 2.5,
        external: true, mark: { type: 'knurl', pattern: 'diamond', pitch: 0.8 },
      },
      {
        face: 0, center: [4, 2, 3], axis: [1, 0, 0], length: 6, wall: 1.5, minor: 1.5, major: 1.5,
        external: false, mark: { type: 'knurl', pattern: 'diagonal_left', pitch: 1.2, name: 'Rolled' },
      },
    ]
    const decoded = decodeDvp(encodeDvp({ ...projection(), threads: rows }))
    expect(decoded.threads).toEqual(rows)
  })

  it('decodes a version 4 thread row, which has no designation', () => {
    const thread = { face: 0, center: [1, 2, 3] as [number, number, number], axis: [0, 0, 1] as [number, number, number], length: 8, minor: 2.5, major: 3 }
    const strings = ['body', 'face']
    const text = new TextEncoder()
    const parts: number[] = []
    const u32 = (v: number): void => { parts.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff) }
    const f64 = (v: number): void => {
      const b = new Uint8Array(8)
      new DataView(b.buffer).setFloat64(0, v, true)
      parts.push(...b)
    }
    parts.push(...new TextEncoder().encode('DVP1'), 4, 0, 0, 0)
    f64(1)
    for (const v of [0, 0, 0, 0, 0, -1, 1, 0, 0]) f64(v)
    u32(strings.length)
    for (const s of strings) { const b = text.encode(s); u32(b.length); parts.push(...b) }
    u32(1); u32(0); u32(0xffffffff)  // body
    u32(0) // edges
    u32(0) // vertices
    u32(1); u32(0); u32(1); parts.push(1); f64(0); f64(0); f64(0); f64(0); f64(0); f64(1); f64(1.5)  // one cylinder face
    u32(0) // segments
    u32(0) // regions
    u32(1) // threads
    u32(thread.face); for (const v of [...thread.center, ...thread.axis, thread.length, thread.minor, thread.major]) f64(v)
    f64(0)  // hlr_ms
    expect(decodeDvp(new Uint8Array(parts)).threads).toEqual([{
      ...thread, wall: thread.minor, external: false,
      mark: { type: 'thread', nominal: 0, pitch: 0 },
    }])
  })

  it('decodes a version 7 buffer: legacy thread row, then the depth extent', () => {
    const thread = { face: 0, center: [1, 2, 3] as [number, number, number], axis: [0, 0, 1] as [number, number, number], length: 8, minor: 2.5, major: 3 }
    const strings = ['body', 'face', 'M4x0.7']
    const text = new TextEncoder()
    const parts: number[] = []
    const u32 = (v: number): void => { parts.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff) }
    const f64 = (v: number): void => {
      const b = new Uint8Array(8)
      new DataView(b.buffer).setFloat64(0, v, true)
      parts.push(...b)
    }
    parts.push(...new TextEncoder().encode('DVP1'), 7, 0, 0, 0)
    f64(1)
    for (const v of [0, 0, 0, 0, 0, -1, 1, 0, 0]) f64(v)
    u32(strings.length)
    for (const s of strings) { const b = text.encode(s); u32(b.length); parts.push(...b) }
    u32(1); u32(0); u32(0xffffffff)  // body
    u32(0) // edges
    u32(0) // vertices
    u32(1); u32(0); u32(1); parts.push(1); f64(0); f64(0); f64(0); f64(0); f64(0); f64(1); f64(1.5)  // one cylinder face
    u32(0) // segments
    u32(0) // regions
    u32(1) // threads
    u32(thread.face); for (const v of [...thread.center, ...thread.axis, thread.length, thread.minor, thread.major]) f64(v)
    u32(2)  // designation index
    f64(12.5)  // depth_near
    f64(-3.25) // depth_far
    f64(0)  // hlr_ms
    const decoded = decodeDvp(new Uint8Array(parts))
    expect(decoded.threads).toEqual([{
      ...thread, wall: thread.minor, external: false,
      mark: { type: 'thread', nominal: 0, pitch: 0, name: 'M4x0.7' },
    }])
    expect(decoded.depthNear).toBe(12.5)
    expect(decoded.depthFar).toBe(-3.25)
  })

  it('decodes a version 2 buffer with an empty thread table', () => {
    const bytes = encodeDvp(projection())
    // Remove the thread count and depth extent, keeping the region table and
    // the trailing hlr_ms.
    const v2 = new Uint8Array(bytes.length - 20)
    v2.set(bytes.subarray(0, bytes.length - 28))
    v2[4] = 2
    v2.set(bytes.subarray(bytes.length - 8), bytes.length - 28)
    const decoded = decodeDvp(v2)
    expect(decoded.regions).toHaveLength(1)
    expect(decoded.threads).toBeUndefined()
  })

  it('refuses a version this decoder does not know', () => {
    const bytes = encodeDvp(projection())
    bytes[4] = DVP_VERSION + 1
    expect(() => decodeDvp(bytes)).toThrow(/unknown version/)
  })

  it('refuses an unknown segment source kind instead of coercing it to edge', () => {
    const bytes = encodeDvp({
      ...projection(),
      segments: [{ cls: 1, sourceKind: 2, source: 0x12345678, curve: 0, params: [0, 0, 1, 0] }],
    })
    const needle = [0x78, 0x56, 0x34, 0x12]
    let at = -1
    for (let i = 0; i <= bytes.length - needle.length; i++) {
      if (needle.every((value, k) => bytes[i + k] === value)) { at = i; break }
    }
    expect(at).toBeGreaterThan(0)
    expect(bytes[at - 1]).toBe(2)
    bytes[at - 1] = 3
    expect(() => decodeDvp(bytes)).toThrow(/unknown segment source kind 3/)
  })
})
