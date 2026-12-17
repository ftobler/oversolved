// @vitest-environment node
//
// The circular pattern's angle law through the real kernel: equal spacing over a
// full turn and over a smaller sweep, the increment form, the centered sweep and
// Skip Instances. The pure angle arithmetic is pinned in array.test.ts; here the
// instances are built and their placement is measured, so a law that reads right
// and places wrong still fails.
//
// Skips when OCC.js or the sketch solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { shapeBndBox } from '../../occ/primitives'
import { volumeOf } from '../../occ/volume'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { BuildResponse } from '../../builder'
import type { PartSolid } from '../../types3d'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

function rectSketch(id: string, w: number, h: number, x0 = 0, y0 = 0): Dict {
  const points: [number, number][] = [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]]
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

function doc(pattern: Dict): Record<string, unknown> {
  return {
    version: 9,
    kind: 'part',
    features: [
      rectSketch('sk1', 4, 4),
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 5, direction: 'normal', operation: 'new' } },
      { id: 'cp1', kind: 'circular_pattern', circular_pattern: { subject: 'body', source_body: '@body_ex1', operation: 'new', ...pattern } },
    ],
  }
}

/** A 4 x 4 x 5 cube centred 30 mm from the Y axis: sketch x 28..32, y -2..2,
 *  symmetric extrude z -2.5..2.5, so the bbox centre is (30, 0, 0). */
function offsetDoc(pattern: Dict): Record<string, unknown> {
  return {
    version: 9,
    kind: 'part',
    features: [
      rectSketch('sk1', 4, 4, 28, -2),
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 5, direction: 'symmetric', operation: 'new' } },
      { id: 'cp1', kind: 'circular_pattern', circular_pattern: { subject: 'body', source_body: '@body_ex1', operation: 'new', ...pattern } },
    ],
  }
}

/** A cube whose bbox centre is the origin, on the Y axis. */
function onAxisDoc(pattern: Dict): Record<string, unknown> {
  return {
    version: 9,
    kind: 'part',
    features: [
      rectSketch('sk1', 4, 4, -2, -2),
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 5, direction: 'symmetric', operation: 'new' } },
      { id: 'cp1', kind: 'circular_pattern', circular_pattern: { subject: 'body', source_body: '@body_ex1', operation: 'new', ...pattern } },
    ],
  }
}

describe.skipIf(!oc || !solveBytes)('circular pattern through the real kernel', () => {
  const h = new SharedHarness(oc!)
  const occ = oc as OccModule

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  function boxes(r: BuildResponse): number[][] {
    const store = r._build_state!.checkpoints.cp1.body_store_snapshot as Record<string, PartSolid>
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

  function volume(r: BuildResponse): number {
    const store = r._build_state!.checkpoints.cp1.body_store_snapshot as Record<string, PartSolid>
    const scope = new DisposeScope()
    try {
      return Object.values(store)
        .map((part) => volumeOf(occ, scope, h.table.get<OccShape>(part.shape!)))
        .reduce((a, b) => a + b, 0)
    } finally {
      scope.dispose()
    }
  }

  const axis = { axis_origin: [0, 0, 0], axis_direction: [0, 0, 1] }
  const yAxis = { axis_origin: [0, 0, 0], axis_direction: [0, 1, 0] }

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

  it('emits an angle handle at the sweep end with the bbox-centre radius scale', () => {
    const r = h.run(offsetDoc({ count: 4, angle: 90, equal_spacing: true, ...yAxis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    const handles = patternHandles(r, 'cp1')
    expect(handles).toHaveLength(1)
    expect(handles[0].field).toBe('angle')
    expect(handles[0].value).toBe(90)
    // 90 degrees about +Y from +X lands on -Z; the drag tangent points -X.
    closeVec(handles[0].anchor, [0, 0, -30])
    closeVec(handles[0].direction, [-1, 0, 0])
    expect(handles[0].unit_scale).toBeCloseTo((30 * Math.PI) / 180, 9)
    expect(handles[0].max).toBe(360)
  })

  it('puts the centered handle at +angle / 2 with the half-angle scale', () => {
    const r = h.run(offsetDoc({ count: 4, angle: 90, equal_spacing: true, centered: true, ...yAxis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    const handles = patternHandles(r, 'cp1')
    expect(handles).toHaveLength(1)
    const half = Math.PI / 4
    closeVec(handles[0].anchor, [30 * Math.cos(half), 0, -30 * Math.sin(half)])
    expect(handles[0].unit_scale).toBeCloseTo((30 * Math.PI * 0.5) / 180, 9)
  })

  it('puts the increment handle at (count - 1) * angle with the coincidence cap', () => {
    const r = h.run(offsetDoc({ count: 4, angle: 20, equal_spacing: false, ...yAxis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    const handles = patternHandles(r, 'cp1')
    expect(handles).toHaveLength(1)
    const sixty = Math.PI / 3
    closeVec(handles[0].anchor, [30 * Math.cos(sixty), 0, -30 * Math.sin(sixty)])
    expect(handles[0].unit_scale).toBeCloseTo((30 * Math.PI * 3) / 180, 9)
    expect(handles[0].max).toBe(120)
  })

  it('puts the full-turn handle on the last slot before the source', () => {
    const r = h.run(offsetDoc({ count: 4, angle: 360, equal_spacing: true, ...yAxis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    const handles = patternHandles(r, 'cp1')
    expect(handles).toHaveLength(1)
    // 3 * 90 = 270 degrees about +Y from +X lands on +Z.
    closeVec(handles[0].anchor, [0, 0, 30])
    closeVec(handles[0].direction, [1, 0, 0])
    expect(handles[0].unit_scale).toBeCloseTo((30 * Math.PI * 0.75) / 180, 9)
    expect(handles[0].max).toBe(360)
  })

  it('puts a centered full-turn handle on the last positive slot of 2 * count - 1', () => {
    const r = h.run(offsetDoc({ count: 4, angle: 360, equal_spacing: true, centered: true, ...yAxis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    const handles = patternHandles(r, 'cp1')
    expect(handles).toHaveLength(1)
    // total = 7 slots, last positive instance index 3 at 3 * 360 / 7 degrees.
    const theta = (3 * 2 * Math.PI) / 7
    closeVec(handles[0].anchor, [30 * Math.cos(theta), 0, -30 * Math.sin(theta)])
    expect(handles[0].unit_scale).toBeCloseTo((30 * Math.PI * (3 / 7)) / 180, 9)
    expect(handles[0].max).toBe(360)
  })

  it('emits no angle handle for count 1', () => {
    const r = h.run(offsetDoc({ count: 1, angle: 90, equal_spacing: true, ...yAxis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    expect(patternHandles(r, 'cp1')).toHaveLength(0)
    expect(h.res(r, 'cp1').handles).toBeUndefined()
  })

  it('flips the tangent when invert_axis reverses the turn', () => {
    const forward = h.run(offsetDoc({ count: 4, angle: 180, equal_spacing: true, ...yAxis }))
    const reversed = h.run(offsetDoc({
      count: 4, angle: 180, equal_spacing: true, invert_axis: true, ...yAxis,
    }))
    expect(h.res(forward, 'cp1').status).toBe('ok')
    expect(h.res(reversed, 'cp1').status).toBe('ok')
    const f = patternHandles(forward, 'cp1')[0]
    const b = patternHandles(reversed, 'cp1')[0]
    closeVec(f.anchor, [-30, 0, 0])
    closeVec(b.anchor, [-30, 0, 0])
    closeVec(f.direction, [0, 0, 1])
    closeVec(b.direction, [0, 0, -1])
  })

  it('emits no angle handle when the subject sits on the axis', () => {
    const r = h.run(onAxisDoc({ count: 4, angle: 90, equal_spacing: true, ...yAxis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    expect(patternHandles(r, 'cp1')).toHaveLength(0)
    expect(h.res(r, 'cp1').handles).toBeUndefined()
  })

  const roundBoxes = (b: number[][]): number[][] =>
    b.map((box) => box.map((n) => {
      const rounded = Math.round(n * 1e6) / 1e6
      return rounded === 0 ? 0 : rounded
    })).sort((a, b) => a[0] - b[0] || a[1] - b[1])

  it('spreads an equal-spaced full turn over 360 / count', () => {
    const r = h.run(doc({ count: 4, angle: 360, equal_spacing: true, ...axis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    // Source 0..4, then rotations by 90, 180, 270 degrees about the origin.
    expect(roundBoxes(boxes(r))).toEqual([
      [-4, -4, 0, 0, 0, 5],
      [-4, 0, 0, 0, 4, 5],
      [0, -4, 0, 4, 0, 5],
      [0, 0, 0, 4, 4, 5],
    ])
    expect(volume(r)).toBeCloseTo(4 * 80, 6)
  })

  it('puts the ends of a smaller equal-spaced sweep on the sweep ends', () => {
    const r = h.run(doc({ count: 3, angle: 180, equal_spacing: true, ...axis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    expect(boxes(r)).toHaveLength(3)
    // Instances at 0, 90 and 180 degrees.
    expect(roundBoxes(boxes(r))).toEqual([
      [-4, -4, 0, 0, 0, 5],
      [-4, 0, 0, 0, 4, 5],
      [0, 0, 0, 4, 4, 5],
    ])
  })

  it('reads the angle as the neighbour increment when equal spacing is off', () => {
    const r = h.run(doc({ count: 3, angle: 30, equal_spacing: false, ...axis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    expect(boxes(r)).toHaveLength(3)
  })

  it('spreads a centered full turn over 2 * count - 1 slots', () => {
    const r = h.run(doc({ count: 3, centered: true, ...axis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    // Five instances: the source plus +-72 and +-144 degrees.
    expect(boxes(r)).toHaveLength(5)
  })

  it('centers a smaller sweep around the source', () => {
    const r = h.run(doc({ count: 2, angle: 120, equal_spacing: true, centered: true, ...axis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    expect(boxes(r)).toHaveLength(3)
  })

  it('leaves a skipped instance out and keeps its siblings', () => {
    const r = h.run(doc({ count: 4, skip: [2], ...axis }))
    expect(h.res(r, 'cp1').status).toBe('ok')
    expect(boxes(r)).toHaveLength(3)
    expect(h.res(r, 'cp1').solver_warning).toBeUndefined()
  })

  it('makes no copy for count 1, quietly', () => {
    const r = h.run(doc({ count: 1, operation: 'add', ...axis }))
    const res = h.res(r, 'cp1')
    expect(res.status).toBe('ok')
    expect(res.body_ids).toEqual(['body_ex1'])
    expect(res.solver_warning).toBeUndefined()
  })

  it('refuses an increment that lands a copy on the source', () => {
    const r = h.run(doc({ count: 4, angle: 120, equal_spacing: false, ...axis }))
    expect(String(h.res(r, 'cp1').exception ?? h.res(r, 'cp1').status)).toContain('lands on instance 0')
  })

  // A plane pick is an axis: its normal through its origin, so Front turns the
  // copies about world Z. The bare name resolves through the same spelling path
  // the builtin ref uses, which the repo's builtin_plane_front key alone cannot.
  it('takes the Front plane as the axis, bare name and builtin ref alike', () => {
    const bossDoc = (planeAxis: string): Record<string, unknown> => ({
      version: 9,
      kind: 'part',
      features: [
        // A 4 x 4 boss centred at (20, 0) so a 90 degree turn is visible.
        rectSketch('sk1', 4, 4, 18, -2),
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 5, direction: 'normal', operation: 'new' } },
        {
          id: 'cp1', kind: 'circular_pattern',
          circular_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'new',
            count: 4, angle: 360, equal_spacing: true, axis: planeAxis,
          },
        },
      ],
    })
    const expected = [
      [18, -2, 0, 22, 2, 5],
      [-2, 18, 0, 2, 22, 5],
      [-22, -2, 0, -18, 2, 5],
      [-2, -22, 0, 2, -18, 5],
    ]
    for (const pick of ['Front', '@builtin_plane_front']) {
      const r = h.run(bossDoc(pick))
      expect(h.res(r, 'cp1').status, pick).toBe('ok')
      expect(roundBoxes(boxes(r)), pick).toEqual(roundBoxes(expected))
    }
  })
})
