// The DVP1 codec's version rule: version 2 writes and reads the section region
// table, and a version 1 buffer (the older layout, no regions) still decodes.

import { describe, expect, it } from 'vitest'
import { decodeDvp, encodeDvp, type DvpProjection } from '../dvpCodec'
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
    // The tail is `u32 region_count` (four zero bytes) then `f64 hlr_ms`.
    const tail = bytes.subarray(bytes.length - 12)
    expect(Array.from(tail.subarray(0, 4))).toEqual([0, 0, 0, 0])
    const v1 = new Uint8Array(bytes.length - 4)
    v1.set(bytes.subarray(0, bytes.length - 12))
    v1[4] = 1
    v1.set(tail.subarray(4), bytes.length - 12)
    const decoded = decodeDvp(v1)
    expect(decoded.regions).toBeUndefined()
  })
})
