// @vitest-environment node
//
// A union tool that touches the target but does not merge with it must be
// skipped with a warning, exactly like a disjoint pick, and the tool body kept
// under its own id. Before the fix the connectivity walk counted any zero
// distance contact as connected, the tool was fused and consumed, OCC returned
// two solids, and the resplit handed both lumps to the parts list as `ok`.
//
// The report's case is a pin whose end face exactly covers the open mouth of a
// pocket: the solids share no volume and no face area, only the four edges of
// the mouth, so no single manifold solid can be made from them. This file
// rebuilds that shape from rectangle sketches and extrudes, plus the edge,
// point and chain variants, so no test reads the report's STEP.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect } from 'vitest'
import type { BuildResponse } from '@/kernel/builder'
import type { SharedHarness } from '@/kernel/occ/sharedHarness'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { volumeOf } from '@/kernel/occ/booleans'
import type { OccShape } from '@/kernel/occ/occTypes'
import { featureFailure } from '@/utils/core/featureFailure'
import { oc, solveBytes, extrudeTestHarness, extrudeSpec } from '../extrudeRealSupport'

/** A rectangle sketch at an arbitrary (x, y) corner on `plane`, fully
 *  constrained except for its position, which the extrude does not need. */
function rectAt(
  sketchId: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  plane = '@builtin_plane_front',
) {
  return {
    id: sketchId, kind: 'sketch' as const, label: 'Rectangle', plane,
    entities: [
      { id: 'bottom', kind: 'line' as const }, { id: 'right', kind: 'line' as const },
      { id: 'top', kind: 'line' as const }, { id: 'left', kind: 'line' as const },
    ],
    initial: {
      bottom: [x0, y0, x1, y0],
      right: [x1, y0, x1, y1],
      top: [x1, y1, x0, y1],
      left: [x0, y1, x0, y0],
    },
    constraints: [
      { id: 'c1', kind: 'coincident' as const, a: { entity: 'bottom', point: 'end' as const }, b: { entity: 'right', point: 'start' as const } },
      { id: 'c2', kind: 'coincident' as const, a: { entity: 'right', point: 'end' as const }, b: { entity: 'top', point: 'start' as const } },
      { id: 'c3', kind: 'coincident' as const, a: { entity: 'top', point: 'end' as const }, b: { entity: 'left', point: 'start' as const } },
      { id: 'c4', kind: 'coincident' as const, a: { entity: 'left', point: 'end' as const }, b: { entity: 'bottom', point: 'start' as const } },
      { id: 'c5', kind: 'horizontal' as const, target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal' as const, target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical' as const, target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical' as const, target: { entity: 'left' } },
      { id: 'c9', kind: 'length' as const, target: { entity: 'bottom' }, value: x1 - x0 },
      { id: 'c10', kind: 'length' as const, target: { entity: 'left' }, value: y1 - y0 },
    ],
  }
}

/** One axis-aligned box as the drive builds it: a rectangle sketch and an
 *  extrude. `plane` places the sketch, so the default Front plane starts the
 *  box at z 0 and an offset plane starts it at that z. */
function boxAt(
  sketchId: string,
  extrudeId: string,
  [x0, y0, x1, y1]: [number, number, number, number],
  opts: { plane?: string; distance?: number; operation?: string } = {},
) {
  return [
    rectAt(sketchId, x0, y0, x1, y1, opts.plane ?? '@builtin_plane_front'),
    extrudeSpec(sketchId, extrudeId, {
      distance: opts.distance ?? 10,
      operation: opts.operation ?? 'new',
    }),
  ]
}

function frontOffset(id: string, offset: number) {
  return { id, kind: 'plane' as const, definition: { mode: 'offset', plane: '@builtin_plane_front', offset } }
}

function unionFeature(tools: string[]) {
  return {
    id: 'join', kind: 'boolean' as const,
    boolean: { operation: 'union', target: '@body_exA', tools },
  }
}

/** The volume of one body at the state its feature left behind. */
function partVolume(h: SharedHarness, result: BuildResponse, atFeature: string, partId: string): number {
  const store = result._build_state!.checkpoints[atFeature].body_store_snapshot
  const scope = new DisposeScope()
  try {
    return volumeOf(oc!, scope, h.table.get<OccShape>(store[partId].shape!))
  } finally {
    scope.dispose()
  }
}

function totalVolume(h: SharedHarness, result: BuildResponse, atFeature: string, ids: string[]): number {
  return ids.reduce((sum, id) => sum + partVolume(h, result, atFeature, id), 0)
}

const TOUCH_SKIP = 'touches the target but does not merge with it; skipped'

describe.skipIf(!oc || !solveBytes)('union of a tool that only touches the target (real OCC + Rust solver)', () => {
  const h = extrudeTestHarness()

  /** The skip shape every touch case must show: a warning mark on the row with
   *  the sentence, the target id on the target's solid, the tool still a part
   *  under its own id, and neither body's volume changed. */
  function expectSkipped(
    result: BuildResponse,
    volumes: { before: string; a: number; b: number },
    tools: string[],
  ): void {
    const join = h.res(result, 'join')
    const sentences = tools.map((_, i) => `union: tool ${i + 1} ${TOUCH_SKIP}`)
    for (const sentence of sentences) expect(String(join.solver_warning)).toContain(sentence)
    expect(join.body_ids).toEqual(['body_exA'])
    expect(Object.keys(result.bodies).sort()).toEqual(['body_exA', 'body_exB'])
    // The tree row carries a warning mark, not an unmarked ok.
    const mark = featureFailure('join', { join }, null)
    expect(mark.level).toBe('warning')
    expect(mark.message).toBe(join.solver_warning)
    // The target lost nothing and the tool was not consumed: the union did
    // nothing at all, so the total material is what it was before it ran.
    expect(partVolume(h, result, 'join', 'body_exA')).toBeCloseTo(volumes.a, 3)
    expect(partVolume(h, result, 'join', 'body_exB')).toBeCloseTo(volumes.b, 3)
    expect(totalVolume(h, result, 'join', ['body_exA', 'body_exB']))
      .toBeCloseTo(totalVolume(h, result, volumes.before, ['body_exA', 'body_exB']), 3)
  }

  it('skips a tool whose end face exactly covers a pocket mouth, keeping both parts', () => {
    // The report's shape at model scale: A is 10 mm cubed with a 2 x 1 pocket
    // cut 4 deep into its +y face; B's -y end face is exactly that mouth and B
    // runs 5 mm outward. They share no volume and no face area, only the four
    // edges around the mouth.
    const result = h.run({
      features: [
        ...boxAt('skA', 'exA', [0, 0, 10, 10]),
        frontOffset('plPocket', 4.5),
        ...boxAt('skPocket', 'exPocket', [4, 6, 6, 10], { plane: '@plPocket', distance: 1, operation: 'cut' }),
        ...boxAt('skB', 'exB', [4, 10, 6, 15], { plane: '@plPocket', distance: 1 }),
        unionFeature(['@body_exB']),
      ],
    })
    expect(partVolume(h, result, 'exB', 'body_exA')).toBeCloseTo(1000 - 2 * 1 * 4, 3)
    expect(partVolume(h, result, 'exB', 'body_exB')).toBeCloseTo(2 * 1 * 5, 3)
    expectSkipped(result, { before: 'exB', a: 992, b: 10 }, ['@body_exB'])
  })

  it('skips a tool that meets the target only along an edge', () => {
    // A 0..10 cubed and B 10..20 squared in x/y with the same z span: the two
    // share the vertical edge x=10, y=10 and nothing else.
    const result = h.run({
      features: [
        ...boxAt('skA', 'exA', [0, 0, 10, 10]),
        ...boxAt('skB', 'exB', [10, 10, 20, 20]),
        unionFeature(['@body_exB']),
      ],
    })
    expectSkipped(result, { before: 'exB', a: 1000, b: 1000 }, ['@body_exB'])
  })

  it('skips a tool that meets the target only at one point', () => {
    // B is A's diagonal neighbour: 10..20 in every axis, so the only common
    // point is the corner (10, 10, 10).
    const result = h.run({
      features: [
        ...boxAt('skA', 'exA', [0, 0, 10, 10]),
        frontOffset('plTen', 10),
        ...boxAt('skB', 'exB', [10, 10, 20, 20], { plane: '@plTen' }),
        unionFeature(['@body_exB']),
      ],
    })
    expectSkipped(result, { before: 'exB', a: 1000, b: 1000 }, ['@body_exB'])
  })

  it('skips a tool that only reaches the base through a skipped tool', () => {
    // B edge-touches A; C overlaps B but not A. The walk still accepts both
    // (C reaches A through B), and C then folds onto the unchanged A, where it
    // merges with nothing: the same check skips it too.
    const result = h.run({
      features: [
        ...boxAt('skA', 'exA', [0, 0, 10, 10]),
        ...boxAt('skB', 'exB', [10, 10, 20, 20]),
        ...boxAt('skC', 'exC', [11, 11, 21, 21]),
        unionFeature(['@body_exB', '@body_exC']),
      ],
    })
    const join = h.res(result, 'join')
    expect(String(join.solver_warning)).toContain(`union: tool 1 ${TOUCH_SKIP}`)
    expect(String(join.solver_warning)).toContain(`union: tool 2 ${TOUCH_SKIP}`)
    expect(join.body_ids).toEqual(['body_exA'])
    expect(Object.keys(result.bodies).sort()).toEqual(['body_exA', 'body_exB', 'body_exC'])
    for (const id of ['body_exA', 'body_exB', 'body_exC']) {
      expect(partVolume(h, result, 'join', id)).toBeCloseTo(1000, 3)
    }
  })

  it('still fuses a tool that shares a face patch with the target', () => {
    // B stands on A's top face over a 5 x 5 patch: no volume shared, but the
    // two faces weld into one manifold solid, so the count does not grow and
    // the check must not refuse it.
    const result = h.run({
      features: [
        ...boxAt('skA', 'exA', [0, 0, 10, 10]),
        frontOffset('plTen', 10),
        ...boxAt('skB', 'exB', [0, 0, 5, 5], { plane: '@plTen' }),
        unionFeature(['@body_exB']),
      ],
    })
    const join = h.res(result, 'join')
    expect(join.status).toBe('ok')
    expect(join.solver_warning).toBeUndefined()
    expect(join.body_ids).toEqual(['body_exA'])
    expect(Object.keys(result.bodies)).toEqual(['body_exA'])
    expect(partVolume(h, result, 'join', 'body_exA')).toBeCloseTo(1000 + 5 * 5 * 10, 3)
  })

  it('still fuses a tool that overlaps the target', () => {
    // B spans z 5..15, overlapping A's corner over 5 x 5 x 5. The union law is
    // VA + VB - Vintersection.
    const result = h.run({
      features: [
        ...boxAt('skA', 'exA', [0, 0, 10, 10]),
        frontOffset('plFive', 5),
        ...boxAt('skB', 'exB', [5, 5, 15, 15], { plane: '@plFive' }),
        unionFeature(['@body_exB']),
      ],
    })
    const join = h.res(result, 'join')
    expect(join.status).toBe('ok')
    expect(join.solver_warning).toBeUndefined()
    expect(join.body_ids).toEqual(['body_exA'])
    expect(Object.keys(result.bodies)).toEqual(['body_exA'])
    expect(partVolume(h, result, 'join', 'body_exA')).toBeCloseTo(1000 + 1000 - 5 * 5 * 5, 3)
  })

  it('a disconnecting cut keeps the target id in the geometric sibling order', () => {
    // The second operation that can still split after the union check: a slab
    // cut straight through A leaves the 1 mm chip on one side and the 8 mm body
    // on the other. Each lump keeps its own original walls, so the target faces
    // the cut carried lie on both and identify no single lump: the geometric
    // order (relative centroid in the parent frame) puts the -x chip first and
    // it keeps the id. Pinning the id's volume makes an explorer-order swap to
    // the bulk lump fail here.
    const result = h.run({
      features: [
        ...boxAt('skA', 'exA', [0, 0, 10, 10]),
        ...boxAt('skTool', 'exTool', [1, -1, 2, 11], { distance: 12 }),
        { id: 'cut', kind: 'boolean' as const, boolean: { operation: 'subtract', target: '@body_exA', tools: ['@body_exTool'] } },
      ],
    })
    const cut = h.res(result, 'cut')
    expect(cut.status).toBe('ok')
    expect(cut.solver_warning).toBeUndefined()
    const ids = cut.body_ids as string[]
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe('body_exA')
    expect(partVolume(h, result, 'cut', ids[0])).toBeCloseTo(1 * 10 * 10, 3)
    expect(partVolume(h, result, 'cut', ids[1])).toBeCloseTo(8 * 10 * 10, 3)
    expect(partVolume(h, result, 'cut', ids[0]) + partVolume(h, result, 'cut', ids[1]))
      .toBeCloseTo(9 * 10 * 10, 3)
  })

  it('gives the same result in either tool order', () => {
    // The skip is decided after each fold, so it must follow the walk and never
    // the authored list: [B, C] and [C, B] fold in the same order and skip both.
    // Only the sentence order differs, because each sentence names the authored
    // pick position of the tool it reports.
    const run = (tools: string[]) => {
      const result = h.run({
        features: [
          ...boxAt('skA', 'exA', [0, 0, 10, 10]),
          ...boxAt('skB', 'exB', [10, 10, 20, 20]),
          ...boxAt('skC', 'exC', [11, 11, 21, 21]),
          unionFeature(tools),
        ],
      })
      const warning = String(h.res(result, 'join').solver_warning)
      return {
        warning,
        ids: Object.keys(result.bodies).sort(),
        volume: partVolume(h, result, 'join', 'body_exA'),
      }
    }
    const listed = run(['@body_exB', '@body_exC'])
    const reversed = run(['@body_exC', '@body_exB'])
    expect(reversed.ids).toEqual(listed.ids)
    expect(reversed.volume).toBeCloseTo(listed.volume, 3)
    // The same two tools are refused in both runs; only the order of the
    // sentences follows the fold order, and each names its authored pick.
    for (const attempt of [listed, reversed]) {
      expect(attempt.warning).toContain(`union: tool 1 ${TOUCH_SKIP}`)
      expect(attempt.warning).toContain(`union: tool 2 ${TOUCH_SKIP}`)
    }
  })
})
