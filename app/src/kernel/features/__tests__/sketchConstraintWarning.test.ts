// @vitest-environment node
//
// The sketch constraint law at the kernel boundary: an underconstrained sketch
// carries its DOF count and the yellow build warning, a fully constrained one
// carries neither, and the drag path never invents a warning (only the cold
// solve runs the status pass). Runs against the real node wasm; skips when the
// gitignored pkg-node build is absent (run `just wasm`).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  prepareDragContext,
  resetSketchSolver,
  setSketchSolver,
  solveSketch,
  solveSketchDrag,
} from '../sketch'
import { applyAddConstraint, applyAddEntity } from '@/utils/yamlMutations/sketch'
import {
  applyAddCenterRect, applyAddNgon, applyAddRect,
} from '@/utils/yamlMutations/sketchSugar'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { initGlobalRepo } from '../../query'
import { partSpecFromText } from '@/utils/partExport'
import type { PartDoc, SketchFeature } from '@/types/cad'

const solveBytes = loadSolver()

type Dict = Record<string, unknown>

function emptySketch(label = 'Rectangle'): SketchFeature {
  return {
    id: 'sk1',
    kind: 'sketch',
    label,
    plane: '@builtin_plane_front',
    entities: [],
    initial: {},
    constraints: [],
  } as unknown as SketchFeature
}

function docOf(feature: SketchFeature): PartDoc {
  return { version: 1, kind: 'part', features: [feature] } as unknown as PartDoc
}

const solve = (feature: SketchFeature) =>
  solveSketch(feature as unknown as Dict, initGlobalRepo(), {}, {})

describe.skipIf(solveBytes === null)('sketch constraint warning (real solver)', () => {
  beforeAll(() => {
    if (solveBytes === null) throw new Error('unreachable: skipIf guards the suite')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })
  afterAll(() => resetSketchSolver())

  it('reports a bare rectangle as underconstrained with its DOF and its free lines', () => {
    const feature = emptySketch()
    applyAddRect(docOf(feature), 'sk1', [0, 0], [40, 30], null, null, ['l1', 'l2', 'l3', 'l4'])

    const out = solve(feature)
    expect(out.status).toBe('underconstrained')
    expect(out.dof).toBe(4)
    // The rectangle constrains its shape but not its size or position: all four
    // lines are free.
    expect(out.solver_warning).toBe(
      'Underconstrained: 4 degrees of freedom. Free: line 1, line 2, line 3, line 4.',
    )
    // The readable names are the message; the ids ride beside it for a machine.
    expect(out.free_entities).toEqual(['l1', 'l2', 'l3', 'l4'])
    for (const entity of feature.entities ?? []) {
      expect(out.solver_warning).not.toContain(entity.id)
      expect(out.solver_warning).not.toContain(`'${entity.id}'`)
    }
  })

  it('is fully constrained when the same rectangle is anchored and dimensioned', () => {
    const feature = emptySketch()
    const doc = docOf(feature)
    applyAddRect(doc, 'sk1', [0, 0], [40, 30], '@builtin_origin', null, ['l1', 'l2', 'l3', 'l4'])
    // add_rect names the lines bottom, right, top, left.
    applyAddConstraint(doc, 'sk1', 'length', ['entity:sk1:l1'], 40)
    applyAddConstraint(doc, 'sk1', 'length', ['entity:sk1:l2'], 30)

    const out = solve(feature)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
    expect(out.solver_warning).toBeUndefined()
  })

  it('lists five free ids and the remainder count for a larger free set', () => {
    const feature = emptySketch('Holes')
    const entities = feature.entities as Array<{ id: string; kind: string }>
    const initial = feature.initial as Record<string, number[]>
    for (let i = 0; i < 7; i++) {
      entities.push({ id: `p${i + 1}`, kind: 'point' })
      initial[`p${i + 1}`] = [i, 0]
    }

    const out = solve(feature)
    expect(out.status).toBe('underconstrained')
    expect(out.dof).toBe(14)
    expect(out.solver_warning).toBe(
      'Underconstrained: 14 degrees of freedom. Free: point 1, point 2, point 3, point 4, point 5 and 2 more.',
    )
    // The ids the names came from stay on the result for a machine to act on.
    expect(out.free_entities).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'])
  })

  it('anchors and dimensions a rectangle from its one-step sugar', () => {
    // Phase 3's incentive: `dimensions` plus an anchor ref must close every
    // DOF without a follow-up add_constraint per side.
    const feature = emptySketch()
    applyAddRect(docOf(feature), 'sk1', [0, 0], [40, 30], '@builtin_origin', null, ['l1', 'l2', 'l3', 'l4'], true)

    const out = solve(feature)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
    expect(out.solver_warning).toBeUndefined()
  })

  it('marks the at-extreme constraint record and names the free rotation', () => {
    // The report document's sketch: one axis distance equal to the inner arc's
    // derived radius. The row only repeats the radius, so the first-order
    // verdict is underconstrained by one rotation. The solve result is what the
    // store's constraint list and the dimension label paint from, so the mark
    // must be on the authored constraint record, not only in the warning text.
    const recipe = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../../../../regressions/arc-extreme-x-dimension/recipe.yaml'),
      'utf8',
    )
    const doc = partSpecFromText(recipe) as unknown as PartDoc
    const feature = (doc.features ?? []).find(f => f.id === 'sk1') as unknown as SketchFeature

    const out = solve(feature)
    expect(out.status).toBe('underconstrained')
    expect(out.dof).toBe(1)
    expect(out.solver_warning).toContain('x distance 2 equals the radius of arc 2')
    expect(out.solver_warning).toContain('can still turn')
    // One explanation, not two: the generic underconstrained sentence is
    // replaced by the at-extreme one.
    expect(out.solver_warning).not.toContain('Underconstrained:')
    expect(out.solver_warning).not.toContain('c_point_distance_x_OJPy7uYJ')
    expect(out.solver_warning).not.toMatch(/[A-Za-z0-9_-]{16,}/)
    expect(out.extreme_constraints).toEqual(['c_point_distance_x_OJPy7uYJ'])
    const marked = out.constraints?.['c_point_distance_x_OJPy7uYJ']
    expect(marked?.at_extreme).toBe(true)
    // REDUNDANT rides along, so the cleanup and the non-driver reading still
    // apply to the same row.
    expect(marked?.superfluous).toBe(true)
    // No other constraint carries the mark.
    for (const [cid, c] of Object.entries(out.constraints ?? {})) {
      if (cid === 'c_point_distance_x_OJPy7uYJ') continue
      expect(c.at_extreme, cid).toBeUndefined()
    }
  })

  it('anchors and dimensions a centre rectangle from its one-step sugar', () => {
    const feature = emptySketch()
    applyAddCenterRect(
      docOf(feature), 'sk1', [0, 0], [20, 15], '@builtin_origin', null,
      ['l1', 'l2', 'l3', 'l4', 'p1'], true,
    )

    const out = solve(feature)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
  })

  it('anchors and dimensions an n-gon from its one-step sugar', () => {
    const feature = emptySketch('Hexagon')
    const lines = Array.from({ length: 6 }, (_, i) => `l${i + 1}`)
    applyAddNgon(
      docOf(feature), 'sk1', [0, 0], [10, 0], 6, null, '@builtin_origin',
      [...lines, 'c1'], true,
    )

    const out = solve(feature)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
  })

  it('dimensions a circle radius, leaving only its centre to anchor', () => {
    const feature = emptySketch('Hole')
    const doc = docOf(feature)
    applyAddEntity(doc, 'sk1', 'circle', [0, 0, 5], 'c1', undefined, true)
    applyAddConstraint(doc, 'sk1', 'coincident', ['vertex:sk1:c1:center', '@builtin_origin'])

    const out = solve(feature)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
  })

  it('does not overconstrain a rectangle pinned by both corner refs', () => {
    // Both refs already fix the four DOF; the sugar must skip its dimensions.
    const feature = emptySketch()
    const doc = docOf(feature)
    const entities = feature.entities as Array<{ id: string; kind: string }>
    const initial = feature.initial as Record<string, number[]>
    entities.push({ id: 'p1', kind: 'point' })
    initial.p1 = [40, 30]
    applyAddConstraint(doc, 'sk1', 'point_distance_x', ['vertex:sk1:p1:xy', '@builtin_origin'], 40, undefined, -1)
    applyAddConstraint(doc, 'sk1', 'point_distance_y', ['vertex:sk1:p1:xy', '@builtin_origin'], 30, undefined, -1)
    applyAddRect(doc, 'sk1', [0, 0], [40, 30], '@builtin_origin', 'vertex:sk1:p1:xy', ['l1', 'l2', 'l3', 'l4'], true)

    const out = solve(feature)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
  })

  it('does not overconstrain an n-gon pinned by both centre and corner refs', () => {
    const feature = emptySketch('Hexagon')
    const doc = docOf(feature)
    const entities = feature.entities as Array<{ id: string; kind: string }>
    const initial = feature.initial as Record<string, number[]>
    entities.push({ id: 'p1', kind: 'point' })
    initial.p1 = [10, 0]
    applyAddConstraint(doc, 'sk1', 'point_distance_x', ['vertex:sk1:p1:xy', '@builtin_origin'], 10, undefined, -1)
    applyAddConstraint(doc, 'sk1', 'point_distance_y', ['vertex:sk1:p1:xy', '@builtin_origin'], 0, undefined, -1)
    const lines = Array.from({ length: 6 }, (_, i) => `l${i + 1}`)
    applyAddNgon(
      doc, 'sk1', [0, 0], [10, 0], 6, 'vertex:sk1:p1:xy', '@builtin_origin',
      [...lines, 'c1'], true,
    )

    const out = solve(feature)
    expect(out.status).toBe('fully_constrained')
    expect(out.dof).toBe(0)
  })

  it('reports a dropped constraint on an otherwise fully constrained sketch', () => {
    const feature = emptySketch('Hole')
    const doc = docOf(feature)
    applyAddEntity(doc, 'sk1', 'circle', [0, 0, 5], 'c1', undefined, true)
    applyAddConstraint(doc, 'sk1', 'coincident', ['vertex:sk1:c1:center', '@builtin_origin'])
    // A Length names a line; on a circle centre the solver has no slot to read,
    // so it drops the row. The sketch is still fully constrained by the
    // diameter and the centre pin, and the drop is still a warning.
    applyAddConstraint(doc, 'sk1', 'length', ['vertex:sk1:c1:center'], 3)

    const out = solve(feature)
    expect(out.status).toBe('fully_constrained')
    expect(out.solver_warning).toMatch(
      /^length 1 names geometry it cannot use \(operand kind\) and was ignored\.$/,
    )
    expect(out.solver_warning).not.toContain('c_length_')
    // The structured twin the editor tiles and the cleanup command read.
    expect(out.dropped_constraints).toHaveLength(1)
    expect(out.dropped_constraints![0]).toMatchObject({ kind: 'length', reason: 'operand kind' })
  })

  it('reports a constraint the live-doc lowering dropped for a stale ref', () => {
    const feature = emptySketch('Hole')
    const doc = docOf(feature)
    applyAddEntity(doc, 'sk1', 'circle', [0, 0, 5], 'c1', undefined, true)
    applyAddConstraint(doc, 'sk1', 'coincident', ['vertex:sk1:c1:center', '@builtin_origin'])
    // A ref to an entity the sketch no longer has: partDocToSketches drops the
    // constraint before the wire, so the solver cannot flag it.
    feature.constraints!.push({ id: 'c_missing', kind: 'coincident', a: '$ghost', b: '$c1center' })

    const out = solve(feature)
    expect(out.status).toBe('fully_constrained')
    expect(out.solver_warning).toMatch(
      /^coincident 2 names geometry it cannot use \(stale reference\) and was ignored\.$/,
    )
    expect(out.dropped_constraints).toEqual([
      { id: 'c_missing', kind: 'coincident', reason: 'stale reference' },
    ])
  })

  it('reports a colinear the lowering dropped for a shape it cannot read', () => {
    // A colinear between a circle and a line has no solver row. The applier
    // refuses that pick now, but a hand-edited or older document can still
    // carry one, and it must not vanish: the same warning channel names it.
    const feature = emptySketch('Colinear')
    const doc = docOf(feature)
    applyAddEntity(doc, 'sk1', 'circle', [0, 0, 5], 'c1')
    applyAddEntity(doc, 'sk1', 'line', [0, 0, 10, 0], 'l1')
    applyAddConstraint(doc, 'sk1', 'coincident', ['vertex:sk1:c1:center', '@builtin_origin'])
    applyAddConstraint(doc, 'sk1', 'diameter', ['entity:sk1:c1'], 10)
    applyAddConstraint(doc, 'sk1', 'horizontal', ['entity:sk1:l1'])
    applyAddConstraint(doc, 'sk1', 'coincident', ['vertex:sk1:l1:start', '@builtin_origin'])
    applyAddConstraint(doc, 'sk1', 'length', ['entity:sk1:l1'], 10)
    feature.constraints!.push({ id: 'c_colinear_bad', kind: 'colinear', a: '$c1', b: '$l1' })

    const out = solve(feature)
    expect(out.status).toBe('fully_constrained')
    expect(out.solver_warning).toMatch(
      /^colinear 1 names geometry it cannot use \(colinear needs two lines or a point and a line\) and was ignored\.$/,
    )
  })

  // The dimension tool used to store these for a point and a circle, and the
  // solver measured to the line that owned the point.
  it.each([
    ['point first', '$l1end', '$c1', undefined],
    ['curve first', '$c1', '$l1end', undefined],
    ['two points', '$l1end', '$c1center', undefined],
    ['the origin', '@builtin_origin', '$c1', undefined],
    ['driven', '$l1end', '$c1', true],
  ])('reports a line distance without a whole line and solves without it: %s', (_name, a, b, driven) => {
    const feature = emptySketch('Distance')
    const doc = docOf(feature)
    applyAddEntity(doc, 'sk1', 'line', [0, 0, 10, 0], 'l1')
    applyAddEntity(doc, 'sk1', 'circle', [13, 4, 2], 'c1')
    applyAddConstraint(doc, 'sk1', 'fixed', ['entity:sk1:l1'])
    const free = solve(feature)
    feature.constraints!.push({
      id: 'c_line_distance_old', kind: 'line_distance', a, b, value: 9, ...(driven && { driven }),
    })

    const out = solve(feature)
    const reason = 'line distance needs a whole line; use a point distance instead'
    expect(out.dropped_constraints).toEqual([{ id: 'c_line_distance_old', kind: 'line_distance', reason }])
    expect(out.solver_warning).toContain(
      `line distance 1 names geometry it cannot use (${reason}) and was ignored.`,
    )
    expect(out.solver_warning).not.toContain('c_line_distance_old')
    // The dropped tile is its only mark: no second tile or label beside it.
    expect(out.constraints?.c_line_distance_old).toBeUndefined()
    expect(out.geometry).toEqual(free.geometry)
    expect(out.dof).toBe(free.dof)
  })

  it.each([
    ['line_distance', '$l1', '$e1', 'a distance cannot be measured to a whole ellipse or spline; use one of its points'],
    ['point_distance', '$e1', '$l1end', 'a distance cannot be measured to a whole ellipse or spline; use one of its points'],
    ['point_distance_x', '$l1end', '$c1', 'a horizontal or vertical distance needs two points; use the center of a circle or arc'],
  ])('reports a stored %s from %s to %s and solves without it', (kind, a, b, reason) => {
    const feature = emptySketch('Distance')
    const doc = docOf(feature)
    applyAddEntity(doc, 'sk1', 'line', [0, 0, 10, 0], 'l1')
    applyAddEntity(doc, 'sk1', 'circle', [13, 4, 2], 'c1')
    applyAddEntity(doc, 'sk1', 'ellipse', [3, 9, 2, 1, 0], 'e1')
    const free = solve(feature)
    feature.constraints!.push({ id: 'old', kind, a, b, value: 9 })
    const out = solve(feature)
    expect(out.dropped_constraints).toEqual([{ id: 'old', kind, reason }])
    expect(out.geometry).toEqual(free.geometry)
  })

  it('a stored line and circle row reads the rim, driven or driving', () => {
    for (const driven of [false, true]) {
      const feature = emptySketch('Distance')
      const doc = docOf(feature)
      applyAddEntity(doc, 'sk1', 'line', [0, 0, 10, 0], 'l1')
      applyAddEntity(doc, 'sk1', 'circle', [3, 7, 2], 'c1')
      feature.constraints!.push({ id: 'd1', kind: 'line_distance', a: '$l1', b: '$c1', value: 5, ...(driven && { driven }) })
      const out = solve(feature)
      expect(out.constraints?.d1.render).toMatchObject({ p1: [3, 0], p2: [3, 5], value: 5 })
    }
  })

  it('keeps every line distance with a whole line', () => {
    for (const b of ['$p1', '$p1xy', '$c1', '$c1center', '$a1', '$a1center', '$e1center', '$l2end', '$l2', '@builtin_origin']) {
      const feature = emptySketch('Distance')
      const doc = docOf(feature)
      applyAddEntity(doc, 'sk1', 'line', [0, 0, 10, 0], 'l1')
      applyAddEntity(doc, 'sk1', 'line', [0, 5, 10, 5], 'l2')
      applyAddEntity(doc, 'sk1', 'point', [3, 5], 'p1')
      applyAddEntity(doc, 'sk1', 'circle', [3, 5, 1], 'c1')
      applyAddEntity(doc, 'sk1', 'arc', [3, 5, 1, 0, 90], 'a1')
      applyAddEntity(doc, 'sk1', 'ellipse', [3, 5, 2, 1, 0], 'e1')
      feature.constraints!.push({ id: 'd1', kind: 'line_distance', a: '$l1', b, value: 5 })
      const out = solve(feature)
      expect(out.dropped_constraints ?? [], b).toEqual([])
      expect((out.constraints?.d1.render as { dimKind?: string }).dimKind, b).toBe('line_distance')
    }
  })

  it('names the shared endpoint for a spline tangent the solve ignored', () => {
    // The pair is legal, so both the applier and the lowering keep the row; the
    // solver has no free spline tangent, so it drops it with a reason that names
    // what is missing rather than the generic operand-kind sentence.
    const feature = emptySketch('Flank')
    const doc = docOf(feature)
    applyAddEntity(doc, 'sk1', 'arc', [0, 0, 5, 0, 90], 'a1')
    applyAddEntity(doc, 'sk1', 'fit_spline', [0, 0, 1, 1, 2, 0], 'f1')
    applyAddConstraint(doc, 'sk1', 'tangent', ['entity:sk1:a1', 'entity:sk1:f1'])

    const out = solve(feature)
    expect(out.solver_warning).toContain(
      'tangent between an arc and a spline needs a shared endpoint '
      + "(a coincident at the spline's start or end)",
    )
    expect(out.dropped_constraints).toEqual([
      expect.objectContaining({
        kind: 'tangent',
        reason: 'tangent between an arc and a spline needs a shared endpoint '
          + "(a coincident at the spline's start or end)",
      }),
    ])
  })

  it('names the missing contact for a line/spline tangent the solve ignored', () => {
    // Nothing says where the line touches the spline. The row used to be read
    // at the Bezier midpoint (or the point nearest the line start) and solved
    // to a wrong shape; it is now dropped with a reason that names the fix.
    for (const [kind, params] of [
      ['spline', [0, 0, 1, 2, 3, 2, 4, 0]],
      ['fit_spline', [0, 0, 2, 2, 4, 0]],
    ] as const) {
      const feature = emptySketch('Flank')
      const doc = docOf(feature)
      applyAddEntity(doc, 'sk1', kind, [...params], 's1')
      applyAddEntity(doc, 'sk1', 'line', [0, 3, 4, 3], 'l1')
      applyAddConstraint(doc, 'sk1', 'tangent', ['entity:sk1:l1', 'entity:sk1:s1'])

      const reason = 'tangent between a line and a spline needs a coincident where they touch '
        + "(a line endpoint on the spline, or the spline's start or end)"
      const out = solve(feature)
      expect(out.solver_warning).toContain(reason)
      expect(out.dropped_constraints).toEqual([
        expect.objectContaining({ kind: 'tangent', reason }),
      ])
    }
  })

  it('still names the missing contact when the coincident lands on a fit point', () => {
    // A fit point is a vertex, not the locus or an end: the solver reads no
    // contact there, so the tangent stays dropped and the reason must say so.
    const feature = emptySketch('Flank')
    const doc = docOf(feature)
    applyAddEntity(doc, 'sk1', 'fit_spline', [0, 0, 2, 2, 4, 0], 's1')
    applyAddEntity(doc, 'sk1', 'line', [2, 2, 5, 2], 'l1')
    applyAddConstraint(doc, 'sk1', 'coincident', ['vertex:sk1:l1:start', 'vertex:sk1:s1:fit1'])
    applyAddConstraint(doc, 'sk1', 'tangent', ['entity:sk1:l1', 'entity:sk1:s1'])

    const out = solve(feature)
    expect(out.dropped_constraints).toEqual([
      expect.objectContaining({
        kind: 'tangent',
        reason: expect.stringContaining('tangent between a line and a spline needs a coincident'),
      }),
    ])
  })

  it('keeps a line tangent to a spline whose endpoint a coincident puts on the spline', () => {
    // The interior case: the line start sits on the spline locus, so the
    // tangency is read at that point and the row is live. This guards the new
    // drop against over-reach; the solved geometry is checked in
    // lineSplineTangentSolve.test.ts.
    for (const [kind, params] of [
      ['spline', [0, 0, 1, 2, 3, 2, 4, 0]],
      ['fit_spline', [0, 0, 2, 2, 4, 0]],
    ] as const) {
      const feature = emptySketch('Flank')
      const doc = docOf(feature)
      applyAddEntity(doc, 'sk1', kind, [...params], 's1')
      applyAddEntity(doc, 'sk1', 'line', [1, 1.2, 4, 3], 'l1')
      applyAddConstraint(doc, 'sk1', 'coincident', ['vertex:sk1:l1:start', 'entity:sk1:s1'])
      applyAddConstraint(doc, 'sk1', 'tangent', ['entity:sk1:l1', 'entity:sk1:s1'])

      const out = solve(feature)
      expect(out.dropped_constraints ?? []).toEqual([])
      expect(out.solver_warning ?? '').not.toContain('needs a coincident')
    }
  })

  it('keeps the underconstrained and dropped warnings together', () => {
    const feature = emptySketch()
    const doc = docOf(feature)
    applyAddRect(doc, 'sk1', [0, 0], [40, 30], null, null, ['l1', 'l2', 'l3', 'l4'])
    // A Length on a point entity is unreadable; the rectangle still needs its
    // size and anchor, so both facts ride the same field.
    applyAddEntity(doc, 'sk1', 'point', [5, 5], 'p1')
    applyAddConstraint(doc, 'sk1', 'length', ['vertex:sk1:p1:xy'], 1)

    const out = solve(feature)
    expect(out.status).toBe('underconstrained')
    expect(out.solver_warning).toContain('Underconstrained:')
    expect(out.solver_warning).toContain('names geometry it cannot use')
  })

  it('never puts the warning on a drag solve', () => {
    const feature = emptySketch()
    applyAddRect(docOf(feature), 'sk1', [0, 0], [40, 30], null, null, ['l1', 'l2', 'l3', 'l4'])
    const ctx = prepareDragContext(feature, 'l1', 'start')
    expect(ctx).not.toBeNull()
    const drag = solveSketchDrag(ctx!, ctx!.params0, [1, 1])
    expect(drag).not.toBeNull()
    expect(drag!.status).toBe('underconstrained')
    expect(drag).not.toHaveProperty('solver_warning')
  })
})
