// @vitest-environment node
//
// The linear pattern's placement through the real kernel: one direction, the
// second direction's row-major grid, per-direction Centered and Skip Instances.
// The count arithmetic is pinned in array.test.ts; here the instances are built
// and their bounding boxes measured, so a grid that counts right and places
// wrong still fails.
//
// Skips when OCC.js or the sketch solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { shapeBndBox } from '../../occ/primitives'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { BuildResponse } from '../../builder'
import type { PartSolid } from '../../types3d'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

function rectSketch(id: string, w: number, h: number): Dict {
  const points: [number, number][] = [[0, 0], [w, 0], [w, h], [0, h]]
  const entities = points.map((_, i) => ({ id: `l${i}`, kind: 'line' }))
  const initial: Record<string, number[]> = {}
  const constraints: Dict[] = []
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]
    initial[`l${i}`] = [a[0], a[1], b[0], b[1]]
    constraints.push({
      id: `c${i}`, kind: 'coincident',
      a: { entity: `l${i}`, point: 'end' },
      b: { entity: `l${(i + 1) % points.length}`, point: 'start' },
    })
    constraints.push({ id: `h${i}`, kind: a[1] === b[1] ? 'horizontal' : 'vertical', target: { entity: `l${i}` } })
  })
  return { id, kind: 'sketch', plane: '@builtin_plane_front', entities, initial, constraints }
}

function doc(pattern: Dict, width = 4, height = 4, depth = 5): Record<string, unknown> {
  return {
    version: 9,
    kind: 'part',
    features: [
      rectSketch('sk1', width, height),
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: depth, direction: 'normal', operation: 'new' } },
      { id: 'lp1', kind: 'linear_pattern', linear_pattern: { subject: 'body', source_body: '@body_ex1', operation: 'new', ...pattern } },
    ],
  }
}

/** The source body alone, for the first pass that reads a pick off it. */
function partDoc(width: number, height: number, depth: number): Record<string, unknown> {
  return {
    version: 9, kind: 'part',
    features: [
      rectSketch('sk1', width, height),
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: depth, direction: 'normal', operation: 'new' } },
    ],
  }
}

describe.skipIf(!oc || !solveBytes)('linear pattern through the real kernel', () => {
  const h = new SharedHarness(oc!)
  const occ = oc as OccModule

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  function boxes(r: BuildResponse): number[][] {
    const store = r._build_state!.checkpoints.lp1.body_store_snapshot as Record<string, PartSolid>
    const scope = new DisposeScope()
    try {
      return Object.values(store).map((part) => {
        const box = shapeBndBox(occ, scope, h.table.get<OccShape>(part.shape!))
        return [...box.min, ...box.max]
      })
    } finally {
      scope.dispose()
    }
  }

  const round = (b: number[][]): number[][] =>
    b.map((box) => box.map((n) => {
      const rounded = Math.round(n * 1e6) / 1e6
      return rounded === 0 ? 0 : rounded
    })).sort((a, b) => a[0] - b[0] || a[1] - b[1])

  interface HandleView {
    kind: string
    field: string
    anchor: number[]
    direction: number[]
    value: number
    unit_scale: number
    min: number
    max?: number
  }

  function patternHandles(r: BuildResponse, id: string): HandleView[] {
    const raw = h.res(r, id).handles
    return Array.isArray(raw) ? raw as HandleView[] : []
  }

  function closeVec(actual: number[], expected: number[]): void {
    expect(actual).toHaveLength(expected.length)
    expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 6))
  }

  it('emits a pitch handle on the last instance of direction 1', () => {
    // 10 mm cube from (0,0,0) to (10,10,10): bbox centre (5,5,5). Count 4 at
    // pitch 20 puts the last instance at +60 along +X.
    const r = h.run(doc({ count: 4, pitch: 20, direction: [1, 0, 0] }, 10, 10, 10))
    expect(h.res(r, 'lp1').status).toBe('ok')
    const handles = patternHandles(r, 'lp1')
    expect(handles).toHaveLength(1)
    expect(handles[0].field).toBe('pitch')
    expect(handles[0].value).toBe(20)
    expect(handles[0].unit_scale).toBe(3)
    closeVec(handles[0].anchor, [65, 5, 5])
    closeVec(handles[0].direction, [1, 0, 0])
    expect(handles[0].min).toBe(0.01)
  })

  it('flips the pitch handle direction and anchor with invert', () => {
    const r = h.run(doc({ count: 4, pitch: 20, direction: [1, 0, 0], invert: true }, 10, 10, 10))
    expect(h.res(r, 'lp1').status).toBe('ok')
    const handles = patternHandles(r, 'lp1')
    expect(handles).toHaveLength(1)
    closeVec(handles[0].anchor, [-55, 5, 5])
    closeVec(handles[0].direction, [-1, 0, 0])
  })

  it('keeps the centered pitch handle on the positive side at the same anchor', () => {
    const r = h.run(doc({ count: 4, pitch: 20, direction: [1, 0, 0], centered: true }, 10, 10, 10))
    expect(h.res(r, 'lp1').status).toBe('ok')
    const handles = patternHandles(r, 'lp1')
    expect(handles).toHaveLength(1)
    closeVec(handles[0].anchor, [65, 5, 5])
    closeVec(handles[0].direction, [1, 0, 0])
    expect(handles[0].unit_scale).toBe(3)
  })

  it('keeps the arrow on the step position when the last instance is skipped', () => {
    const r = h.run(doc({ count: 4, pitch: 20, direction: [1, 0, 0], skip: [3] }, 10, 10, 10))
    expect(h.res(r, 'lp1').status).toBe('ok')
    const handles = patternHandles(r, 'lp1')
    expect(handles).toHaveLength(1)
    closeVec(handles[0].anchor, [65, 5, 5])
  })

  it('emits no pitch handle in manual mode', () => {
    const r = h.run(doc({ count: 4, direction_mode: 'manual', direction: [20, 0, 0] }, 10, 10, 10))
    expect(h.res(r, 'lp1').status).toBe('ok')
    expect(patternHandles(r, 'lp1')).toHaveLength(0)
    expect(h.res(r, 'lp1').handles).toBeUndefined()
  })

  it('emits no pitch handle for count 1', () => {
    const r = h.run(doc({ count: 1, pitch: 20, direction: [1, 0, 0] }, 10, 10, 10))
    expect(h.res(r, 'lp1').status).toBe('ok')
    expect(patternHandles(r, 'lp1')).toHaveLength(0)
  })

  it('emits no pitch handle in directive_length mode', () => {
    const probe = h.run(partDoc(10, 10, 10))
    const q = edgeQueryOf(probe, 0, 10)
    const r = h.run(doc({ count: 4, direction_mode: 'directive_length', direction_query: q }, 10, 10, 10))
    expect(h.res(r, 'lp1').status).toBe('ok')
    expect(patternHandles(r, 'lp1')).toHaveLength(0)
    expect(h.res(r, 'lp1').handles).toBeUndefined()
  })

  it('keeps the pitch handle direction when pitch is 0', () => {
    const r = h.run(doc({ count: 4, pitch: 0, direction: [1, 0, 0] }, 10, 10, 10))
    expect(h.res(r, 'lp1').status).toBe('ok')
    const handles = patternHandles(r, 'lp1')
    expect(handles).toHaveLength(1)
    expect(handles[0].value).toBe(0)
    closeVec(handles[0].anchor, [5, 5, 5])
    closeVec(handles[0].direction, [1, 0, 0])
    expect(handles[0].unit_scale).toBe(3)
  })

  it('emits both pitch and pitch_2 handles for a grid', () => {
    const r = h.run(doc({
      count: 3, count_2: 3, second_direction: true,
      pitch: 20, pitch_2: 10,
      direction: [1, 0, 0], direction_2: [0, 1, 0],
    }, 10, 10, 10))
    expect(h.res(r, 'lp1').status).toBe('ok')
    const handles = patternHandles(r, 'lp1')
    expect(handles.map(handle => handle.field)).toEqual(['pitch', 'pitch_2'])
    closeVec(handles[0].anchor, [45, 5, 5])
    closeVec(handles[0].direction, [1, 0, 0])
    expect(handles[0].unit_scale).toBe(2)
    closeVec(handles[1].anchor, [5, 25, 5])
    closeVec(handles[1].direction, [0, 1, 0])
    expect(handles[1].value).toBe(10)
    expect(handles[1].unit_scale).toBe(2)
  })

  it('repeats along one direction', () => {
    const r = h.run(doc({ count: 3, pitch: 10, direction: [1, 0, 0] }))
    expect(h.res(r, 'lp1').status).toBe('ok')
    expect(round(boxes(r))).toEqual([
      [0, 0, 0, 4, 4, 5],
      [10, 0, 0, 14, 4, 5],
      [20, 0, 0, 24, 4, 5],
    ])
  })

  it('builds the second direction as a row-major grid', () => {
    const r = h.run(doc({
      count: 2, count_2: 3, pitch: 10, pitch_2: 8, second_direction: true,
      direction: [1, 0, 0], direction_2: [0, 1, 0],
    }))
    expect(h.res(r, 'lp1').status).toBe('ok')
    expect(round(boxes(r))).toEqual([
      [0, 0, 0, 4, 4, 5],
      [0, 8, 0, 4, 12, 5],
      [0, 16, 0, 4, 20, 5],
      [10, 0, 0, 14, 4, 5],
      [10, 8, 0, 14, 12, 5],
      [10, 16, 0, 14, 20, 5],
    ])
  })

  it('centers each direction on its own flag', () => {
    const r = h.run(doc({
      count: 2, count_2: 2, pitch: 10, pitch_2: 8, second_direction: true,
      centered: true, centered_2: true, direction: [1, 0, 0], direction_2: [0, 1, 0],
    }))
    expect(h.res(r, 'lp1').status).toBe('ok')
    // +-1 column and +-1 row around the source, the source included.
    expect(boxes(r)).toHaveLength(9)
  })

  it('skips a 2D cell and keeps its siblings', () => {
    const r = h.run(doc({
      count: 2, count_2: 2, pitch: 10, pitch_2: 8, second_direction: true,
      direction: [1, 0, 0], direction_2: [0, 1, 0], skip: [[1, 1]],
    }))
    expect(h.res(r, 'lp1').status).toBe('ok')
    expect(boxes(r)).toHaveLength(3)
    expect(h.res(r, 'lp1').solver_warning).toBeUndefined()
  })

  it('builds count 1 by count_2 3 as a column', () => {
    const r = h.run(doc({
      count: 1, count_2: 3, pitch: 10, pitch_2: 8, second_direction: true,
      direction: [1, 0, 0], direction_2: [0, 1, 0],
    }))
    expect(h.res(r, 'lp1').status).toBe('ok')
    expect(round(boxes(r))).toEqual([
      [0, 0, 0, 4, 4, 5],
      [0, 8, 0, 4, 12, 5],
      [0, 16, 0, 4, 20, 5],
    ])
  })

  it('makes no copy for 1x1, quietly', () => {
    const r = h.run(doc({
      count: 1, count_2: 1, pitch: 10, pitch_2: 8, second_direction: true,
      operation: 'add', direction: [1, 0, 0], direction_2: [0, 1, 0],
    }))
    const res = h.res(r, 'lp1')
    expect(res.status).toBe('ok')
    expect(res.body_ids).toEqual(['body_ex1'])
    expect(res.solver_warning).toBeUndefined()
  })

  interface EdgeView {
    kind: string
    start?: number[]
    end?: number[]
  }

  /** The query of the source body's straight edge that runs along `axis` for
   *  `length`, so a test can name a real pick instead of a fixture string. */
  function edgeQueryOf(r: BuildResponse, axis: 0 | 1 | 2, length: number): string {
    const view = h.part(r, 'body_ex1') as { edges?: EdgeView[], edge_queries?: string[] }
    const edges = view.edges ?? []
    for (let i = 0; i < edges.length; i++) {
      const { kind, start, end } = edges[i]
      if (kind !== 'line' || start === undefined || end === undefined) continue
      const d = end.map((v, k) => v - start[k])
      if (Math.abs(d[axis] - length) > 1e-6) continue
      if (d.some((v, k) => k !== axis && Math.abs(v) > 1e-6)) continue
      return view.edge_queries?.[i] ?? ''
    }
    throw new Error(`no straight edge along ${axis} of length ${length}`)
  }

  it('directive length spaces by the picked edge, and follows it when it grows', () => {
    const probe = h.run(partDoc(15, 4, 5))
    const q = edgeQueryOf(probe, 0, 15)
    const r = h.run(doc({ count: 3, direction_mode: 'directive_length', direction_query: q }, 15, 4, 5))
    const res = h.res(r, 'lp1')
    expect(res.status, String(res.exception)).toBe('ok')
    expect(res.resolved_pitch).toBeCloseTo(15, 6)
    expect(round(boxes(r))).toEqual([
      [0, 0, 0, 15, 4, 5],
      [15, 0, 0, 30, 4, 5],
      [30, 0, 0, 45, 4, 5],
    ])
    // The sketch dimension grows upstream: the pattern's own spec is unchanged,
    // but the pick it reads is on the rebuilt body, so the spacing is 20 now.
    const longer = h.run(
      doc({ count: 3, direction_mode: 'directive_length', direction_query: q }, 20, 4, 5),
      { prevState: r._build_state },
    )
    expect(h.res(longer, 'lp1').resolved_pitch).toBeCloseTo(20, 6)
    expect(round(boxes(longer))).toEqual([
      [0, 0, 0, 20, 4, 5],
      [20, 0, 0, 40, 4, 5],
      [40, 0, 0, 60, 4, 5],
    ])
  })

  it('manual takes the vector as the whole step, magnitude included', () => {
    const r = h.run(doc({ count: 2, direction_mode: 'manual', direction: [10, 0, 5] }))
    expect(h.res(r, 'lp1').status).toBe('ok')
    expect(h.res(r, 'lp1').resolved_pitch).toBeCloseTo(Math.hypot(10, 5), 6)
    expect(round(boxes(r))).toEqual([
      [0, 0, 0, 4, 4, 5],
      [10, 0, 5, 14, 4, 10],
    ])
  })

  it('manual accepts an expression component through the variable table', () => {
    const r = h.run({
      version: 9,
      kind: 'part',
      features: [
        { id: 'v_w', kind: 'variable', label: 'w', variable: { expression: '20' } },
        rectSketch('sk1', 4, 4),
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 5, direction: 'normal', operation: 'new' } },
        {
          id: 'lp1', kind: 'linear_pattern',
          linear_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'new', count: 2,
            direction_mode: 'manual', direction: ['w/2', 0, 0],
          },
        },
      ],
    })
    const res = h.res(r, 'lp1')
    expect(res.status, String(res.exception)).toBe('ok')
    expect(res.resolved_pitch).toBeCloseTo(10, 6)
    expect(round(boxes(r))).toEqual([
      [0, 0, 0, 4, 4, 5],
      [10, 0, 0, 14, 4, 5],
    ])
  })

  it('lets direction 2 run in a different mode from direction 1', () => {
    const probe = h.run(partDoc(4, 4, 5))
    const q2 = edgeQueryOf(probe, 1, 4)
    const r = h.run(doc({
      count: 2, count_2: 2, second_direction: true,
      direction_mode: 'manual', direction: [10, 0, 5],
      direction_2_mode: 'directive_length', direction_2_query: q2,
    }))
    const res = h.res(r, 'lp1')
    expect(res.status, String(res.exception)).toBe('ok')
    expect(res.resolved_pitch).toBeCloseTo(Math.hypot(10, 5), 6)
    expect(res.resolved_pitch_2).toBeCloseTo(4, 6)
    expect(round(boxes(r))).toEqual([
      [0, 0, 0, 4, 4, 5],
      [0, 4, 0, 4, 8, 5],
      [10, 0, 5, 14, 4, 10],
      [10, 4, 5, 14, 8, 10],
    ])
  })
})
