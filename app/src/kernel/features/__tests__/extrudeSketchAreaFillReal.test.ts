// @vitest-environment node
//
// The sketch area fill end to end through the real kernel:
//
// A. Every enclosed region is an area. Four rectangles that share edges enclose
//    a 2 x 2 middle, so a whole-sketch extrude fills it: 36, not 32. The frame
//    drawn as an outer and an inner loop is the way to keep it open. The star
//    of the bug report fills its inner pentagon, and the pentagon is a pick of
//    its own.
//
// B. A circle crossed by a closed slot keeps the circle: the circle's left
//    major arc was sampled at one midpoint, so its complement read as a
//    negative area and the existence gate dropped it. The line-closed control
//    and the offset-circle control pin that the concentric arc was never the
//    trigger.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect } from 'vitest'
import type { BuildResponse } from '../../builder'
import { DisposeScope } from '../../occ/disposeScope'
import { volumeOf } from '../../occ/booleans'
import type { OccShape } from '../../occ/occTypes'
import { oc, solveBytes, extrudeTestHarness } from '../extrudeRealSupport'

type Lines = { entities: { id: string; kind: 'line' }[]; initial: Record<string, number[]> }

/** The four lines of an axis-aligned rectangle, in add_rect order. */
function rectLines(prefix: string, x0: number, y0: number, x1: number, y1: number): Lines {
  const ids = ['b', 'r', 't', 'l']
  const at = [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]]
  return {
    entities: ids.map((s) => ({ id: `${prefix}${s}`, kind: 'line' as const })),
    initial: Object.fromEntries(ids.map((s, i) => [`${prefix}${s}`, at[i]])),
  }
}

function merge(...parts: Lines[]): Lines {
  return {
    entities: parts.flatMap((p) => p.entities),
    initial: Object.assign({}, ...parts.map((p) => p.initial)),
  }
}

function fixed(entities: { id: string }[]) {
  return entities.map((e, i) => ({
    id: `f${i}`, kind: 'fixed' as const, target: { entity: e.id },
  }))
}

function sketchOf(entities: { id: string; kind: string }[], initial: Record<string, number[]>) {
  return {
    id: 'sk1', kind: 'sketch' as const, plane: '@builtin_plane_front',
    entities, initial, constraints: fixed(entities),
  }
}

function specOf(entities: { id: string; kind: string }[], initial: Record<string, number[]>, depth = 1) {
  return {
    features: [
      sketchOf(entities, initial),
      {
        id: 'ex1', kind: 'extrude' as const,
        extrude: { sketch: '@sk1', distance: depth, direction: 'normal', operation: 'new' },
      },
    ],
  }
}

/** The circle plus the slot whose left cap is concentric with it. */
function slotSketch(
  circleCentre: [number, number],
  leftArc: boolean,
): { entities: { id: string; kind: string }[]; initial: Record<string, number[]> } {
  const entities: { id: string; kind: string }[] = [
    { id: 'c', kind: 'circle' },
    { id: 'l1', kind: 'line' },
    { id: 'a1', kind: 'arc' },
    { id: 'l2', kind: 'line' },
    { id: leftArc ? 'a2' : 'line2', kind: leftArc ? 'arc' : 'line' },
  ]
  const initial: Record<string, number[]> = {
    c: [circleCentre[0], circleCentre[1], 5.9],
    l1: [0, -2.5, 6.3, -2.5],
    a1: [6.3, 0, 2.5, -90, 90],
    l2: [6.3, 2.5, 0, 2.5],
  }
  initial[leftArc ? 'a2' : 'line2'] = leftArc ? [0, 0, 2.5, 90, 270] : [0, 2.5, 0, -2.5]
  return { entities, initial }
}

/** The bug report's star: an inner pentagon and ten lines out to five tips. */
function starSketch(): Lines {
  const tips = [[0, 17.5], [-16.643489, 5.407797], [-10.286242, -14.157797], [10.286242, -14.157797], [16.643489, 5.407797]]
  const inner = [[-4.702282, 6.472136], [-7.608452, -2.472136], [0, -8], [7.608452, -2.472136], [4.702282, 6.472136]]
  const initial: Record<string, number[]> = {}
  for (let i = 0; i < 5; i++) {
    const next = (i + 1) % 5
    initial[`pent${i}`] = [...inner[i], ...inner[next]]
    // Inner corner i sits between tip i and tip i + 1.
    initial[`in${i}`] = [...tips[i], ...inner[i]]
    initial[`out${i}`] = [...inner[i], ...tips[next]]
  }
  return { entities: Object.keys(initial).map((id) => ({ id, kind: 'line' as const })), initial }
}

describe.skipIf(!oc || !solveBytes)('sketch area fill (real OCC + Rust solver)', () => {
  const h = extrudeTestHarness()

  function partIds(result: BuildResponse, featureId = 'ex1'): string[] {
    const store = result._build_state!.checkpoints[featureId].body_store_snapshot
    return Object.keys(store).filter((id) => id === `body_${featureId}` || id.startsWith(`body_${featureId}_`))
  }

  // The area picks of a sketch, in published order.
  function areaQueries(sketch: ReturnType<typeof sketchOf>): string[] {
    const result = h.run({ features: [sketch] })
    const state = result._build_state as unknown as {
      checkpoints: Record<string, { repo_snapshot: { elements: Record<string, { surfaces: { query: string }[] }> } }>
    }
    return state.checkpoints['sk1'].repo_snapshot.elements['_topo_sk1'].surfaces.map((s) => s.query)
  }

  function volume(result: BuildResponse, featureId = 'ex1'): number {
    const store = result._build_state!.checkpoints[featureId].body_store_snapshot
    const scope = new DisposeScope()
    try {
      let total = 0
      for (const id of Object.keys(store)) {
        total += volumeOf(oc!, scope, h.table.get<OccShape>(store[id].shape!))
      }
      return total
    } finally {
      scope.dispose()
    }
  }

  it('fills the middle of a frame of four touching rectangles', () => {
    const frame = merge(
      rectLines('A', 0, 0, 6, 2),
      rectLines('B', 0, 4, 6, 6),
      rectLines('C', 0, 2, 2, 4),
      rectLines('D', 4, 2, 6, 4),
    )
    const result = h.run(specOf(frame.entities, frame.initial))
    const ex = h.res(result, 'ex1')
    expect(ex.status).toBe('ok')
    expect(ex.exception).toBeUndefined()
    expect(ex.solver_warning).toBeUndefined()
    expect(volume(result)).toBeCloseTo(36, 3)
    expect(partIds(result)).toHaveLength(1)
  })

  it('keeps a frame drawn as an outer and an inner loop open', () => {
    const frame = merge(
      rectLines('out', 0, 0, 6, 6),
      rectLines('in', 2, 2, 4, 4),
    )
    const result = h.run(specOf(frame.entities, frame.initial))
    expect(h.res(result, 'ex1').status).toBe('ok')
    expect(volume(result)).toBeCloseTo(32, 3)
    expect(partIds(result)).toHaveLength(1)
  })

  it('extrudes the whole star as one body', () => {
    const { entities, initial } = starSketch()
    const result = h.run(specOf(entities, initial, 5))
    const ex = h.res(result, 'ex1')
    expect(ex.status).toBe('ok')
    expect(ex.exception).toBeUndefined()
    expect(ex.solver_warning).toBeUndefined()
    expect(volume(result) / 5).toBeCloseTo(411.45, 2)
    expect(partIds(result)).toHaveLength(1)
  })

  it('extrudes the inner pentagon of the star on its own', () => {
    const { entities, initial } = starSketch()
    const sketch = sketchOf(entities, initial)
    const volumes = areaQueries(sketch).map((query) => {
      const result = h.run({
        features: [
          sketch,
          {
            id: 'ex1', kind: 'extrude' as const,
            extrude: { sketch: [query], distance: 5, direction: 'normal', operation: 'new' },
          },
        ],
      })
      expect(h.res(result, 'ex1').status).toBe('ok')
      return volume(result) / 5
    }).sort((a, b) => a - b)
    expect(volumes).toHaveLength(6)
    for (const spike of volumes.slice(0, 5)) expect(spike).toBeCloseTo(51.86, 2)
    expect(volumes[5]).toBeCloseTo(152.17, 2)
  })

  it('keeps the L of two touching rectangles material', () => {
    const el = merge(
      rectLines('a', 0, 0, 2, 2),
      rectLines('b', 0, 2, 1, 4),
    )
    const result = h.run(specOf(el.entities, el.initial))
    expect(h.res(result, 'ex1').status).toBe('ok')
    expect(volume(result)).toBeCloseTo(6, 3)
  })

  it('keeps the circle crossed by a closed slot', () => {
    const { entities, initial } = slotSketch([0, 0], true)
    const result = h.run(specOf(entities, initial))
    const ex = h.res(result, 'ex1')
    expect(ex.status).toBe('ok')
    expect(ex.exception).toBeUndefined()
    expect(volume(result)).toBeCloseTo(122.0845, 3)
    expect(partIds(result)).toHaveLength(1)
  })

  it('gives the same union when the concentric arc is a line', () => {
    const { entities, initial } = slotSketch([0, 0], false)
    const result = h.run(specOf(entities, initial))
    expect(h.res(result, 'ex1').status).toBe('ok')
    expect(volume(result)).toBeCloseTo(122.0845, 3)
  })

  it('gives the same union when no slot arc is concentric', () => {
    const { entities, initial } = slotSketch([-1, 0], true)
    const result = h.run(specOf(entities, initial))
    expect(h.res(result, 'ex1').status).toBe('ok')
    expect(volume(result)).toBeCloseTo(127.0845, 3)
  })

  it('keeps the nested rectangle at 91 in one body', () => {
    const nested = merge(
      rectLines('out', 0, 0, 10, 10),
      rectLines('in', 3, 3, 6, 6),
    )
    const result = h.run(specOf(nested.entities, nested.initial))
    const ex = h.res(result, 'ex1')
    expect(ex.status).toBe('ok')
    expect(ex.exception).toBeUndefined()
    expect(volume(result)).toBeCloseTo(91, 3)
    expect(partIds(result)).toHaveLength(1)
  })

  it('names same-curve circle areas by membership so each pick resolves', () => {
    const circles = {
      entities: [{ id: 'c1', kind: 'circle' }, { id: 'c2', kind: 'circle' }],
      initial: { c1: [-2, 0, 4], c2: [2, 0, 4] },
    }
    const sketch = sketchOf(circles.entities, circles.initial)
    const same = areaQueries(sketch).filter((q) => q.includes('@sk1/c1') && q.includes('@sk1/c2'))
    expect(same.length).toBeGreaterThan(1)
    expect(new Set(same).size).toBe(same.length)
    for (const q of same) {
      expect(q).toContain('cls_ar_')
      const result = h.run({
        features: [
          sketch,
          { id: 'ex1', kind: 'extrude' as const, extrude: { sketch: [q], distance: 1, operation: 'new' } },
        ],
      })
      expect(h.res(result, 'ex1').status).toBe('ok')
    }
  })

  it('a dead area pick goes red and leaves the existing body unchanged', () => {
    const two = merge(rectLines('a', 0, 0, 2, 2), rectLines('b', 5, 0, 7, 2))
    const sketch = sketchOf(two.entities, two.initial)
    const picked = areaQueries(sketch).find((q) => q.includes('@sk1/ab'))
    expect(picked).toBeDefined()
    const spec = (s: ReturnType<typeof sketchOf>) => ({
      features: [
        s,
        { id: 'ex1', kind: 'extrude' as const, extrude: { sketch: '@sk1', distance: 1, operation: 'new' } },
        { id: 'ex2', kind: 'extrude' as const, extrude: { sketch: [picked!], distance: 1, operation: 'cut' } },
      ],
    })
    // Alive pick: cuts area A (4 mm2 x 1 mm) out of the 8 mm3 plate.
    const alive = h.run(spec(sketch))
    expect(h.res(alive, 'ex2').status).toBe('ok')
    expect(volume(alive, 'ex2')).toBeCloseTo(4, 3)

    // Delete one boundary curve of the picked area: the pick is dead, and the
    // feature must go red without widening to area B or touching the body.
    const surviving = two.entities.filter((e) => !e.id.startsWith('a'))
    const initial = Object.fromEntries(
      Object.entries(two.initial).filter(([id]) => !id.startsWith('a')),
    )
    const dead = h.run(spec(sketchOf(surviving, initial)))
    const row = h.res(dead, 'ex2')
    expect(row.status).toBe('exception')
    expect(String(row.exception)).toContain('the picked area no longer exists; pick the area again')
    // The failed feature built nothing, so the body is the one ex1 left (area B
    // alone) and nothing was cut from it.
    expect(volume(dead, 'ex1')).toBeCloseTo(4, 3)
    expect(volume(dead, 'ex2')).toBeCloseTo(volume(dead, 'ex1'), 6)
  })
})
