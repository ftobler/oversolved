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
    // Version 7 ends with region_count, thread_count, depth_near, depth_far
    // and hlr_ms. Version 1 kept only hlr_ms.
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
    { face: 0, center: [1, 2, 3], axis: [0, 0, 1], length: 8, minor: 2.5, major: 3, designation: 'M6x1' },
    { face: 0, center: [10, 2, 3], axis: [1, 0, 0], length: 4.5, minor: 1.25, major: 1.5, designation: 'M3x0.5' },
  ]

  it('round-trips a thread table with two rows', () => {
    const decoded = decodeDvp(encodeDvp({ ...projection(), threads }))
    expect(decoded.threads).toEqual(threads)
    expect(decoded.regions).toHaveLength(1)
  })

  it('decodes a version 4 thread row, which has no designation', () => {
    const bytes = encodeDvp({ ...projection(), threads: threads.slice(0, 1) })
    // Strip the designation index, depth extent and hlr tail is kept.
    const v4 = new Uint8Array(bytes.length - 20)
    v4.set(bytes.subarray(0, bytes.length - 28))
    v4[4] = 4
    v4.set(bytes.subarray(bytes.length - 8), bytes.length - 28)
    expect(decodeDvp(v4).threads).toEqual([{ ...threads[0], designation: '' }])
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
})
