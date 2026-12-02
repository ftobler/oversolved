// The assembly flat display mesh: the carried 2D pattern becomes a thin blank
// at the instance pose. Presentation only, so the test pins the geometry it
// draws and leaves the exact solid to the DXF and the worker.

import { describe, it, expect } from 'vitest'
import { flatDisplayMesh } from '../flatDisplayMesh'
import type { BundleSheet } from '@/kernel/partBundle'

function rectangle(): BundleSheet {
  return {
    thickness: 2,
    k: 0.44,
    bend_table: [],
    flat: {
      outer: [
        { kind: 'line', a: [0, 0], b: [10, 0], source_edge: 'e1' },
        { kind: 'line', a: [10, 0], b: [10, 20], source_edge: 'e2' },
        { kind: 'line', a: [10, 20], b: [0, 20], source_edge: 'e3' },
        { kind: 'line', a: [0, 20], b: [0, 0], source_edge: 'e4' },
      ],
      holes: [],
      bend_lines: [],
      forms: [],
      bend_table: [],
      fixed_frame: { rot: [1, 0, 0, 0, 1, 0, 0, 0, 1], trans: [0, 0, 0] },
      area: 200,
      bbox: [[0, 0], [10, 20]],
      min_web: 0,
    },
  }
}

describe('flatDisplayMesh', () => {
  it('extrudes a flat rectangle by the thickness, with top, bottom and sides', () => {
    const display = flatDisplayMesh(rectangle())
    const vertices = display.mesh.vertices as [number, number, number][]
    const faces = display.mesh.faces as [number, number, number][]
    expect(vertices).toHaveLength(8)
    // Two top triangles, two bottom, and four side quads.
    expect(faces).toHaveLength(2 + 2 + 8)
    expect(display.edges).toHaveLength(4)
    // The flat lies at z = 0 and the blank extends along -z.
    const zs = vertices.map(v => v[2])
    expect(Math.max(...zs)).toBeCloseTo(0, 9)
    expect(Math.min(...zs)).toBeCloseTo(-2, 9)
  })

  it('maps a fixed frame that is not the world XY plane', () => {
    const sheet = rectangle()
    // The flat's own x axis is world +Z: its blank must extrude along world -X.
    sheet.flat.fixed_frame = {
      rot: [0, 0, 1, 1, 0, 0, 0, 1, 0],
      trans: [0, 0, 0],
    }
    const display = flatDisplayMesh(sheet)
    const vertices = display.mesh.vertices as [number, number, number][]
    // The frame's normal is row 3: world +Y, so the bottom is at y = -2.
    expect(Math.min(...vertices.map(v => v[1]))).toBeCloseTo(-2, 9)
    expect(Math.max(...vertices.map(v => v[1]))).toBeCloseTo(0, 9)
  })
})
