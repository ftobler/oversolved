import { describe, it, expect } from 'vitest'
import { computeDrawClick, resolveDrawCursor } from '@/utils/geometry/drawLogic'
import type { DrawSnapState } from '@/utils/geometry/drawLogic'
import type { Entity, Mutation } from '@/types/cad'

// The preview draws to resolveDrawCursor's point and the commit writes
// computeDrawClick's; these tests pin that both read the snap state the same way.

const FEATURE = 'S1'

const emptySnap = (): DrawSnapState => ({
  hoveredVertexId: null,
  hoveredVertexPosition: null,
  hoveredSnapKind: null,
  hoveredSelectionId: null,
  drawSnapRefs: [],
  alignmentSnapPoint: null,
  alignmentSnapKind: null,
})

const onVertex = (id: string, at: [number, number]): DrawSnapState => ({
  ...emptySnap(),
  hoveredVertexId: id,
  hoveredVertexPosition: at,
  hoveredSnapKind: 'vertex',
})

const horizontalFrom = (anchor: [number, number]): DrawSnapState => ({
  ...emptySnap(),
  alignmentSnapPoint: anchor,
  alignmentSnapKind: 'kinda_horizontal',
})

const LINE: Record<string, Entity> = {
  L1: { start: [0, 0], end: [10, 0] } as Entity,
}

function params(m: Mutation): number[] {
  if (m.type !== 'add_entity' && m.type !== 'add_entity_with_constraint') {
    throw new Error(`unexpected mutation ${m.type}`)
  }
  return m.params
}

describe('resolveDrawCursor', () => {
  it('returns the raw cursor when nothing is snapped', () => {
    expect(resolveDrawCursor('line', [[0, 0]], [3, 4], emptySnap())).toEqual([3, 4])
  })

  it('moves a line end onto the hovered vertex', () => {
    const snap = onVertex('vertex:S1:V1:end', [5, 5])
    expect(resolveDrawCursor('line', [[0, 0]], [5.2, 4.9], snap)).toEqual([5, 5])
  })

  it('projects a line end onto the alignment axis', () => {
    expect(resolveDrawCursor('line', [[0, 2]], [7, 2.3], horizontalFrom([0, 2]))).toEqual([7, 2])
  })

  it('moves the cursor onto the foot on a hovered curve', () => {
    const snap: DrawSnapState = { ...emptySnap(), hoveredSelectionId: 'entity:S1:L1' }
    expect(resolveDrawCursor('circle', [[0, 5]], [4, 3], snap, LINE)).toEqual([4, 0])
  })

  it.each(['rect', 'center_rect'])(
    '%s second click ignores the alignment snap, as its commit does',
    (tool) => {
      expect(resolveDrawCursor(tool, [[0, 2]], [7, 2.3], horizontalFrom([0, 2]))).toEqual([7, 2.3])
    },
  )

  it('projects an n-gon corner onto the alignment axis', () => {
    expect(resolveDrawCursor('ngon', [[0, 2]], [7, 2.3], horizontalFrom([0, 2]))).toEqual([7, 2])
  })

  it.each(['rect', 'center_rect', 'ngon'])(
    '%s second click still follows a vertex snap',
    (tool) => {
      const snap = onVertex('vertex:S1:V1:end', [5, 5])
      expect(resolveDrawCursor(tool, [[0, 0]], [5.2, 4.9], snap)).toEqual([5, 5])
    },
  )
})

describe('resolveDrawCursor matches the committed coordinate', () => {
  const snaps: [string, DrawSnapState, Record<string, Entity> | undefined][] = [
    ['no snap', emptySnap(), undefined],
    ['vertex snap', onVertex('vertex:S1:V1:end', [5, 5]), undefined],
    ['alignment snap', horizontalFrom([0, 2]), undefined],
    ['path snap', { ...emptySnap(), hoveredSelectionId: 'entity:S1:L1' }, LINE],
  ]

  it.each(snaps)('line end with %s', (_label, snap, sketch) => {
    const raw: [number, number] = [5.2, 4.9]
    const cursor = resolveDrawCursor('line', [[0, 2]], raw, snap, sketch)
    const click = computeDrawClick('line', [[0, 2]], raw, snap, FEATURE, () => 'L9', sketch)
    expect(params(click.mutations[0]).slice(2, 4)).toEqual(cursor)
  })

  // The compound tools' second click commits p1 / corner; the alignment snap
  // row is the case where both sides must agree on falling back to raw.
  const secondCorner = (m: Mutation): [number, number] => {
    if (m.type === 'add_rect') return m.p1
    if (m.type === 'add_center_rect' || m.type === 'add_ngon') return m.corner
    throw new Error(`unexpected mutation ${m.type}`)
  }
  const compound = ['rect', 'center_rect', 'ngon'].flatMap(tool =>
    snaps.map(([label, snap, sketch]) => [tool, label, snap, sketch] as const))

  it.each(compound)('%s second click with %s', (tool, label, snap, sketch) => {
    const raw: [number, number] = [5.2, 4.9]
    const cursor = resolveDrawCursor(tool, [[0, 2]], raw, snap, sketch)
    const click = computeDrawClick(tool, [[0, 2]], raw, snap, FEATURE, () => 'R9', sketch)
    // Only an axis-snapped n-gon appends a second mutation, its spoke constraint.
    expect(click.mutations).toHaveLength(tool === 'ngon' && label === 'alignment snap' ? 2 : 1)
    expect(secondCorner(click.mutations[0])).toEqual(cursor)
  })

  it.each(snaps)('circle radius point with %s', (_label, snap, sketch) => {
    const raw: [number, number] = [5.2, 4.9]
    const cursor = resolveDrawCursor('circle', [[0, 2]], raw, snap, sketch)
    const click = computeDrawClick('circle', [[0, 2]], raw, snap, FEATURE, () => 'C9', sketch)
    expect(params(click.mutations[0])[2]).toBeCloseTo(Math.hypot(cursor[0] - 0, cursor[1] - 2), 12)
  })

  // Every drawing tool that places a point on the click (project takes its
  // entity from the hover instead) must agree between preview and commit while
  // an axis snap is active, including the two rectangles that refuse it.
  type AxisToolCase = {
    tool: string
    points: [number, number][]
    raw: [number, number]
    check: (cursor: [number, number], click: ReturnType<typeof computeDrawClick>) => void
  }
  const anchor: [number, number] = [0, 2]
  const raw: [number, number] = [5.2, 2.3]
  const axisCases: AxisToolCase[] = [
    {
      tool: 'point', points: [], raw,
      check: (cursor, click) => expect(params(click.mutations[0])).toEqual(cursor),
    },
    {
      tool: 'line', points: [anchor], raw,
      check: (cursor, click) => expect(params(click.mutations[0]).slice(2, 4)).toEqual(cursor),
    },
    {
      tool: 'circle', points: [anchor], raw,
      check: (cursor, click) => expect(params(click.mutations[0])[2])
        .toBeCloseTo(Math.hypot(cursor[0] - anchor[0], cursor[1] - anchor[1]), 12),
    },
    {
      tool: 'ellipse', points: [anchor], raw,
      check: (cursor, click) => {
        const p = params(click.mutations[0])
        expect(p[2]).toBeCloseTo(Math.hypot(cursor[0] - anchor[0], cursor[1] - anchor[1]), 12)
        expect(p[4]).toBeCloseTo(Math.atan2(cursor[1] - anchor[1], cursor[0] - anchor[0]) * 180 / Math.PI, 12)
      },
    },
    {
      tool: 'arc', points: [anchor], raw,
      check: (cursor, click) => expect(click.nextDrawPoints?.at(-1)).toEqual(cursor),
    },
    {
      tool: 'spline', points: [anchor, [1, 3], [3, 3]], raw,
      check: (cursor, click) => expect(params(click.mutations[0]).slice(6, 8)).toEqual(cursor),
    },
    {
      tool: 'fit_spline', points: [anchor], raw,
      check: (cursor, click) => expect(click.nextDrawPoints?.at(-1)).toEqual(cursor),
    },
    {
      tool: 'rect', points: [anchor], raw,
      check: (cursor, click) => {
        const m = click.mutations[0]
        if (m.type !== 'add_rect') throw new Error('expected add_rect')
        expect(m.p1).toEqual(cursor)
      },
    },
    {
      tool: 'center_rect', points: [anchor], raw,
      check: (cursor, click) => {
        const m = click.mutations[0]
        if (m.type !== 'add_center_rect') throw new Error('expected add_center_rect')
        expect(m.corner).toEqual(cursor)
      },
    },
    {
      tool: 'ngon', points: [anchor], raw,
      check: (cursor, click) => {
        const m = click.mutations[0]
        if (m.type !== 'add_ngon') throw new Error('expected add_ngon')
        expect(m.corner).toEqual(cursor)
      },
    },
  ]

  it.each(axisCases)('$tool agrees on the point with an axis snap active', (c) => {
    const snap = horizontalFrom(anchor)
    const cursor = resolveDrawCursor(c.tool, c.points, c.raw, snap)
    const click = computeDrawClick(c.tool, c.points, c.raw, snap, FEATURE, () => 'E9')
    c.check(cursor, click)
  })
})
