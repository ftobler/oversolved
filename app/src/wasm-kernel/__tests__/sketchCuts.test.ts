// @vitest-environment node
//
// The trim cut query through the real node WASM build: the facade builds the
// curve list from a solved sketch map, and the Rust query answers. Skips only
// on a fresh checkout with no package at all; a package without the export
// is a misbuild and fails.

import { afterEach, describe, expect, it } from 'vitest'
import type { Sketch } from '@/types/cad'
import { loadSketchCuts } from '../loadSketchCuts'
import { missingExportIsAnError, pkgNodeExists } from '../loadPkgNode'
import { entityCuts, extensionHit, setSketchCutsBytes, sketchCutsAvailable, SKETCH_CUTS_VERSION } from '../sketchCuts'

const bytes = loadSketchCuts()

// A 10 x 5 rectangle whose bottom edge is crossed by a construction line at
// (2, 0); the corners are the bottom edge's own ends.
const rectangle: Sketch = {
  bottom: { start: [0, 0], end: [10, 0] },
  right: { start: [10, 0], end: [10, 5] },
  top: { start: [10, 5], end: [0, 5] },
  left: { start: [0, 5], end: [0, 0] },
  diag: { start: [0, -4], end: [6, 8], construction: true },
}

describe('the sketch cuts export', () => {
  it('is present whenever the sketch package is built', () => {
    expect(missingExportIsAnError(pkgNodeExists(), bytes)).toBe(false)
  })
})

describe.skipIf(!bytes)('entityCuts over the real query', () => {
  afterEach(() => setSketchCutsBytes(null))

  it('a construction line cuts the bottom edge, and the corners do not', () => {
    setSketchCutsBytes(bytes)
    const cuts = entityCuts(rectangle, 'bottom')
    expect(cuts).toHaveLength(1)
    expect(cuts[0].by).toBe('diag')
    expect(cuts[0].at[0]).toBeCloseTo(2, 12)
    expect(cuts[0].at[1]).toBeCloseTo(0, 12)
    expect(cuts[0].param).toBeCloseTo(0.2, 12)
  })

  it('a projected point and a projected edge count as cutters', () => {
    // Projection members reach the solved map as ordinary entities (a point
    // carries `projected`); the facade must not filter them out.
    setSketchCutsBytes(bytes)
    const sketch: Sketch = {
      ...rectangle,
      proj_edge: { start: [7, -3], end: [7, 3] },
      proj_point: { x: 9, y: 0, projected: true },
    }
    const cuts = entityCuts(sketch, 'bottom')
    expect(cuts.map(c => c.by)).toEqual(['diag', 'proj_edge', 'proj_point'])
    expect(cuts.map(c => c.param)).toEqual([...cuts.map(c => c.param)].sort((a, b) => a - b))
  })

  it('the origin is not a cutter', () => {
    setSketchCutsBytes(bytes)
    const sketch: Sketch = { line: { start: [-5, 0], end: [5, 0] }, _origin: { x: 0, y: 0 } }
    expect(entityCuts(sketch, 'line')).toEqual([])
  })

  it('every kind crosses the wire: arc, circle, ellipse, spline, fit spline', () => {
    setSketchCutsBytes(bytes)
    const sketch: Sketch = {
      line: { start: [-20, 0], end: [40, 0] },
      arc: { center: [-10, 0], radius: 2, angle_start: 90, angle_end: 270, start: [-10, 2], end: [-10, -2] },
      circle: { center: [0, 0], radius: 1 },
      ellipse: { center: [10, 0], a: 2, b: 1, theta: 0 },
      spline: { p1: [20, -1], p2: [20, 1], p3: [21, 1], p4: [21, -1] },
      fit: { points: [[30, -1], [31, 1], [32, -1]] },
    }
    const by = entityCuts(sketch, 'line').map(c => c.by)
    expect(by).toEqual(['arc', 'circle', 'circle', 'ellipse', 'ellipse', 'spline', 'spline', 'fit', 'fit'])
  })

  it('a figure-eight spline reports its own crossing with a null cutter', () => {
    setSketchCutsBytes(bytes)
    const sketch: Sketch = { s: { p1: [0, 0], p2: [4, 4], p3: [-2, 4], p4: [2, 0] } }
    const cuts = entityCuts(sketch, 's')
    expect(cuts).toHaveLength(2)
    expect(cuts.every(c => c.by === null)).toBe(true)
  })
})

describe.skipIf(!bytes)('extensionHit over the real query', () => {
  afterEach(() => setSketchCutsBytes(null))

  it('a line inside a rectangle extends to the far wall', () => {
    setSketchCutsBytes(bytes)
    const sketch: Sketch = {
      ...rectangle,
      inner: { start: [2, 2], end: [5, 2] },
    }
    const hit = extensionHit(sketch, 'inner', 'end')
    expect(hit).not.toBeNull()
    expect(hit!.by).toBe('right')
    expect(hit!.at[0]).toBeCloseTo(10, 9)
    expect(hit!.at[1]).toBeCloseTo(2, 9)
    // Back the other way there is the left wall at x = 0.
    const back = extensionHit(sketch, 'inner', 'start')
    expect(back!.by).toBe('left')
    expect(back!.at[0]).toBeCloseTo(0, 9)
  })

  it('a construction wall counts', () => {
    setSketchCutsBytes(bytes)
    const sketch: Sketch = {
      ...rectangle,
      right: { start: [10, 0], end: [10, 5], construction: true },
      inner: { start: [2, 2], end: [5, 2] },
    }
    expect(extensionHit(sketch, 'inner', 'end')!.by).toBe('right')
  })

  it('no boundary ahead is null, and a circle has no end', () => {
    setSketchCutsBytes(bytes)
    const sketch: Sketch = { line: { start: [2, 2], end: [5, 2] } }
    expect(extensionHit(sketch, 'line', 'end')).toBeNull()
    expect(extensionHit({ ...sketch, c: { center: [0, 0], radius: 4 } }, 'c', 'end')).toBeNull()
  })
})

describe('extensionHit without the kernel', () => {
  it('throws rather than approximating', () => {
    setSketchCutsBytes(null)
    expect(() => extensionHit(rectangle, 'bottom', 'end')).toThrow(/not initialised/)
  })
})

describe('entityCuts without the kernel', () => {
  it('reports unavailable and throws rather than approximating', () => {
    setSketchCutsBytes(null)
    expect(sketchCutsAvailable()).toBe(false)
    expect(() => entityCuts(rectangle, 'bottom')).toThrow(/not initialised/)
  })

  it('refuses a stale reply version', () => {
    const stale = (): Uint8Array => new TextEncoder().encode(JSON.stringify({ version: SKETCH_CUTS_VERSION + 1, cuts: [] }))
    setSketchCutsBytes(stale)
    expect(() => entityCuts(rectangle, 'bottom')).toThrow(/reply version/)
    setSketchCutsBytes(null)
  })

  it('refuses an id the sketch does not hold', () => {
    setSketchCutsBytes(() => new Uint8Array())
    expect(() => entityCuts(rectangle, 'nope')).toThrow(/no entity/)
    setSketchCutsBytes(null)
  })
})
