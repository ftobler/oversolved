// The one refusal source for `add_constraint`: the applier and the drive value
// rule must judge the same pick the same way, or a script learns a refusal only
// from an ok that changed nothing. The table is driven twice: the pure rule
// names the sentence, and the applier either authors the constraint or leaves
// the document byte-identical exactly when a problem is returned.
import { describe, it, expect } from 'vitest'
import type { PartConstraint, PartDoc } from '@/types/cad'
import {
  addConstraintProblem,
  brepOperandProblem,
  constraintOperandRefProblem,
  duplicateConstraintOf,
  midpointShapeReason,
} from '@/utils/constraintProblems'
import { CONSTRAINT_BY_KIND, CONSTRAINTS, constraintOperandProblem } from '@/registry'
import { applyAddConstraint } from '@/utils/yamlMutations'
import { sketchAt } from '@/testing/featureAccess'
import {
  AXIS_DISTANCE_REASON, COLINEAR_SHAPE_REASON, CURVE_DISTANCE_REASON, LINE_DISTANCE_SHAPE_REASON,
} from '@/utils/constraintOperands'

function shapeDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [{
      id: 'sk1',
      kind: 'sketch',
      initial: {
        ax: [-2, 0, 2, 0], bx: [0, 1, 2, 1], o: [1, 1], p: [3, 3],
        c1: [0, 0, 2], e1: [0, 0, 4, 2, 0], a1: [5, 5, 2, 0, 90], a2: [8, 8, 3, 0, 90],
        sp1: [0, 0, 1, 0, 2, 0, 3, 0], f1: [0, 0, 1, 1, 2, 0],
      },
      entities: [
        { id: 'ax', kind: 'line' },
        { id: 'bx', kind: 'line' },
        { id: 'o', kind: 'point' },
        { id: 'p', kind: 'point' },
        { id: 'c1', kind: 'circle' },
        { id: 'e1', kind: 'ellipse' },
        { id: 'a1', kind: 'arc' },
        { id: 'a2', kind: 'arc' },
        { id: 'sp1', kind: 'spline' },
        { id: 'f1', kind: 'fit_spline' },
      ],
      constraints: [],
    }],
  }
}

interface Case {
  name: string
  kind: string
  targets: string[]
  value?: number
  problem: string | null
}

const cases: Case[] = [
  {
    name: 'midpoint line then builtin point',
    kind: 'midpoint', targets: ['$ax', '@builtin_origin'], problem: null,
  },
  {
    name: 'midpoint builtin point then line',
    kind: 'midpoint', targets: ['@builtin_origin', '$ax'], problem: null,
  },
  {
    name: 'midpoint explicit line then stored vertex',
    kind: 'midpoint', targets: ['entity:sk1:ax', '$oxy'], problem: null,
  },
  {
    name: 'midpoint three stored points',
    kind: 'midpoint', targets: ['$axstart', '$axend', '$oxy'], problem: null,
  },
  {
    name: 'midpoint two points',
    kind: 'midpoint', targets: ['$o', '$p'], problem: midpointShapeReason(['$o', '$p']),
  },
  {
    name: 'midpoint two lines',
    kind: 'midpoint', targets: ['$ax', '$bx'], problem: midpointShapeReason(['$ax', '$bx']),
  },
  {
    name: 'midpoint curve and line',
    kind: 'midpoint', targets: ['$c1', '$ax'], problem: midpointShapeReason(['$c1', '$ax']),
  },
  {
    name: 'midpoint one operand',
    kind: 'midpoint', targets: ['$ax'], problem: midpointShapeReason(['$ax']),
  },
  {
    name: 'midpoint four operands',
    kind: 'midpoint', targets: ['$axstart', '$axend', '$o', '$p'],
    problem: midpointShapeReason(['$axstart', '$axend', '$o', '$p']),
  },
  // A handle names a point only after the applier materializes it, so the rule
  // must not refuse it before then.
  {
    name: 'midpoint with an inferred point handle',
    kind: 'midpoint', targets: ['$ax', 'dock:sk1:host'], problem: null,
  },
  { name: 'horizontal line', kind: 'horizontal', targets: ['entity:sk1:ax'], problem: null },
  {
    name: 'horizontal two vertices',
    kind: 'horizontal', targets: ['vertex:sk1:ax:start', 'vertex:sk1:ax:end'], problem: null,
  },
  { name: 'horizontal no target', kind: 'horizontal', targets: [], problem: 'horizontal needs a target' },
  // Both spellings of a whole non-point entity in the a/b slot reach the same
  // entity-kind sentence; only a substituted point-style sub-ref (a vertex) is a
  // legal point operand there.
  {
    name: 'horizontal line entity in the a/b slot',
    kind: 'horizontal', targets: ['entity:sk1:ax', 'vertex:sk1:ax:start'],
    problem: 'horizontal does not apply to line',
  },
  {
    name: 'horizontal dead pair, explicit refs',
    kind: 'horizontal', targets: ['entity:sk1:c1', 'entity:sk1:o'],
    problem: 'horizontal does not apply to circle and point',
  },
  {
    name: 'horizontal dead pair, stored refs',
    kind: 'horizontal', targets: ['$c1', '$o'],
    problem: 'horizontal does not apply to circle and point',
  },
  {
    name: 'horizontal three points',
    kind: 'horizontal', targets: ['$oxy', '$pxy', 'vertex:sk1:ax:start'],
    problem: 'horizontal needs one line or two points, got ["$oxy","$pxy","vertex:sk1:ax:start"]',
  },
  { name: 'vertical line', kind: 'vertical', targets: ['$ax'], problem: null },
  { name: 'colinear two lines', kind: 'colinear', targets: ['$ax', '$bx'], problem: null },
  { name: 'colinear point then line', kind: 'colinear', targets: ['$oxy', '$ax'], problem: null },
  { name: 'colinear one target', kind: 'colinear', targets: ['$ax'], problem: COLINEAR_SHAPE_REASON },
  { name: 'colinear curve and line', kind: 'colinear', targets: ['$c1', '$ax'], problem: COLINEAR_SHAPE_REASON },
  { name: 'coincident two refs', kind: 'coincident', targets: ['$oxy', '$pxy'], problem: null },
  {
    name: 'coincident one ref',
    kind: 'coincident', targets: ['$oxy'],
    problem: 'Coincident needs two operands, got one',
  },
  {
    name: 'equal_length with the sketch plane as an operand',
    kind: 'equal_length', targets: ['@builtin_plane_top', 'entity:sk1:ax'],
    problem: 'Equal takes sketch geometry; the picked target is a plane',
  },
  { name: 'length one ref', kind: 'length', targets: ['$ax'], value: 4, problem: null },
  {
    name: 'generic kind with no target',
    kind: 'parallel', targets: [],
    problem: 'Parallel needs two operands (two lines), got none',
  },
  { name: 'zero point_distance', kind: 'point_distance', targets: ['$oxy', '$pxy'], value: 0,
    problem: 'point_distance value 0 is a coincident, not a dimension; use the coincident constraint between the two points' },
  // A gap of zero to a rim is a touch, which its own constraint asks for.
  { name: 'zero point_distance to a circle', kind: 'point_distance', targets: ['$oxy', '$c1'], value: 0,
    problem: 'point_distance value 0 is a coincident, not a dimension; use the coincident constraint between the point and the circle or arc' },
  { name: 'zero point_distance to a circle center', kind: 'point_distance', targets: ['$c1center', '$oxy'], value: 0,
    problem: 'point_distance value 0 is a coincident, not a dimension; use the coincident constraint between the two points' },
  { name: 'zero point_distance between two rims', kind: 'point_distance', targets: ['entity:sk1:c1', 'entity:sk1:a1'], value: 0,
    problem: 'point_distance value 0 is a tangent, not a dimension; use the tangent constraint between the two circles or arcs' },
  { name: 'zero point_distance_x', kind: 'point_distance_x', targets: ['$oxy', '$pxy'], value: 0, problem: null },
  // The kind-applicability half: a well-formed pick whose entity kind the
  // constraint cannot represent is refused with the sentence the solve-time
  // lowering records in `dropped_constraints`, so a script cannot author a row
  // the next solve silently ignores.
  { name: 'horizontal on a point entity', kind: 'horizontal', targets: ['$o'], problem: 'horizontal does not apply to point' },
  { name: 'vertical on a curve entity', kind: 'vertical', targets: ['$c1'], problem: 'vertical does not apply to circle' },
  // The overloaded a/b pair is two points: a whole point entity is a legal
  // operand there even though the single-target form must be a line. The stored
  // `$` spelling and the explicit `entity:` spelling must agree.
  { name: 'vertical two point entities', kind: 'vertical', targets: ['$o', '$p'], problem: null },
  {
    name: 'vertical two point entities, explicit refs',
    kind: 'vertical', targets: ['entity:sk1:o', 'entity:sk1:p'], problem: null,
  },
  { name: 'length on an arc', kind: 'length', targets: ['$a1'], value: 3, problem: 'length does not apply to arc' },
  { name: 'radius on a line', kind: 'radius', targets: ['$ax'], value: 3, problem: 'radius does not apply to line' },
  { name: 'radius on an ellipse', kind: 'radius', targets: ['$e1'], value: 3, problem: 'radius does not apply to ellipse' },
  { name: 'diameter on an ellipse', kind: 'diameter', targets: ['$e1'], value: 6, problem: 'diameter does not apply to ellipse' },
  { name: 'diameter on an arc', kind: 'diameter', targets: ['$a1'], value: 4, problem: null },
  { name: 'angle with a curve operand', kind: 'angle', targets: ['$ax', '$c1'], value: 30,
    problem: 'angle does not apply to line and circle' },
  { name: 'radius_difference with a line operand', kind: 'radius_difference', targets: ['$c1', '$ax'], value: 1,
    problem: 'radius_difference does not apply to circle and line' },
  { name: 'equal_length across a line and an ellipse', kind: 'equal_length', targets: ['$ax', '$e1'],
    problem: 'equal_length does not apply to line and ellipse' },
  { name: 'equal_length on two arcs', kind: 'equal_length', targets: ['$a1', '$a2'], problem: null },
  // The tangent pair table: a spline is a curve only for this judgement, so the
  // line/ellipse and circle/arc arms must not swallow an ellipse/curve pair.
  { name: 'tangent arc and fit_spline', kind: 'tangent', targets: ['$a1', '$f1'], problem: null },
  { name: 'tangent circle and spline', kind: 'tangent', targets: ['$c1', '$sp1'], problem: null },
  { name: 'tangent two fit_splines', kind: 'tangent', targets: ['$f1', '$f1'], problem: null },
  { name: 'tangent ellipse and arc', kind: 'tangent', targets: ['$e1', '$a1'],
    problem: 'tangent does not apply to ellipse and arc' },
  { name: 'tangent point and line', kind: 'tangent', targets: ['$o', '$ax'],
    problem: 'tangent does not apply to point and line' },
  { name: 'concentric circle and ellipse', kind: 'concentric', targets: ['$c1', '$e1'], problem: null },
  { name: 'concentric with a line', kind: 'concentric', targets: ['$c1', '$ax'],
    problem: 'concentric does not apply to circle and line' },
  // A vertex names a point operand, not an entity kind: the group table has
  // nothing to say about it.
  { name: 'radius named by a vertex', kind: 'radius', targets: ['vertex:sk1:c1:center'], value: 3, problem: null },
  // A group holds whole entities and single points. The applier parity run
  // below proves a legal point member is authored and a duplicate/lone point is
  // not.
  { name: 'group whole line and circle', kind: 'group', targets: ['entity:sk1:ax', 'entity:sk1:c1'], problem: null },
  { name: 'group two point members', kind: 'group', targets: ['$axend', '$c1center'], problem: null },
  { name: 'group a point entity by its xy', kind: 'group', targets: ['$oxy'], problem: null },
  {
    name: 'group a whole entity and its own point', kind: 'group', targets: ['entity:sk1:ax', '$axend'],
    problem: 'group names line 1 both whole and by point; drop the duplicate',
  },
  {
    name: 'group a lone point member', kind: 'group', targets: ['$axend'],
    problem: 'group needs at least two points, or one whole entity',
  },
  {
    name: 'group a point key the kind lacks', kind: 'group', targets: ['$axc1', '$c1'],
    problem: 'group cannot hold the c1 point of line 1; it has no such point',
  },
  {
    name: 'group the origin', kind: 'group', targets: ['$ax', '@builtin_origin'],
    problem: 'group holds entities and points; the origin is not one',
  },
]

describe('addConstraintProblem', () => {
  it.each(cases)('$name', ({ kind, targets, value, problem }) => {
    expect(addConstraintProblem(sketchAt(shapeDoc()), kind, targets, value)).toBe(problem)
  })

  // The parity guarantee: the applier authors something exactly when the rule
  // sees no problem. A materializable handle is excluded because the applier
  // would need a real dock host to resolve it; its rule verdict is pinned above.
  it.each(cases.filter(entry => !entry.targets.some(target => target.startsWith('dock:'))))(
    'the applier agrees with the rule: $name',
    ({ kind, targets, value, problem }) => {
      const doc = shapeDoc()
      const before = JSON.stringify(doc)
      applyAddConstraint(doc, 'sk1', kind, targets, value)
      if (problem === null) {
        expect(JSON.stringify(doc)).not.toBe(before)
      } else {
        expect(JSON.stringify(doc)).toBe(before)
      }
    },
  )

  // The bugreport's row: the sketch's own host plane became operand `a`. A
  // plane, a named plane, another feature and a face query are not sketch
  // geometry, so no kind may take one, and the sentence says which kind of
  // thing the ref is when the name alone can classify it.
  const NON_SKETCH_TARGETS: ReadonlyArray<readonly [string, string]> = [
    ['@builtin_plane_top', 'a plane'],
    ['@builtin_plane_front', 'a plane'],
    ['@pl1', 'not sketch geometry'],
    ['@sk1', 'not sketch geometry'],
    ['@body_ex1/face/0', 'a face or edge query'],
    ['?face', 'a face or edge query'],
  ]

  it.each(CONSTRAINTS.map(c => c.kind))('%s refuses a non-sketch operand', kind => {
    const label = CONSTRAINT_BY_KIND.get(kind)!.label
    for (const [target, noun] of NON_SKETCH_TARGETS) {
      const problem = addConstraintProblem(sketchAt(shapeDoc()), kind, [target], undefined)
      expect(problem).toBe(`${label} takes sketch geometry; the picked target is ${noun}`)
      expect(problem).not.toContain(target)
    }
  })

  it('judges the non-sketch operand without a live document', () => {
    // The drive and MCP value rule call this with no sketch: the ref shape is
    // readable on its own, so the plane must still be refused there.
    expect(addConstraintProblem(undefined, 'equal_length', ['@builtin_plane_top', '$L1'], undefined))
      .toBe('Equal takes sketch geometry; the picked target is a plane')
  })

  it('accepts the builtin origin where the kind takes a point', () => {
    const sketch = sketchAt(shapeDoc())
    expect(addConstraintProblem(sketch, 'coincident', ['@builtin_origin', '$pxy'], undefined)).toBeNull()
    expect(addConstraintProblem(sketch, 'point_distance', ['@builtin_origin', '$pxy'], 5)).toBeNull()
    expect(addConstraintProblem(sketch, 'horizontal', ['@builtin_origin', '$oxy'], undefined)).toBeNull()
    expect(addConstraintProblem(sketch, 'midpoint', ['$ax', '@builtin_origin'], undefined)).toBeNull()
  })

  it('keeps the pinned face:/edge: wrappers on their add-time verbatim path', () => {
    // `yamlMutations.constraints.test.ts` pins that these wrappers are stored
    // verbatim by the applier. The closed-list rule still names them for the
    // lowering and for the editor filter, so the exception is add-time only.
    const sketch = sketchAt(shapeDoc())
    for (const wrapper of ['face:sketch0:?3;@sketch0abc', 'edge:sketch0:?4;@bodyx:edge']) {
      expect(addConstraintProblem(
        sketch, 'coincident', ['vertex:sk1:ax:start', wrapper], undefined,
      )).toBeNull()
      expect(constraintOperandRefProblem('coincident', wrapper))
        .toBe('Coincident takes sketch geometry; the picked target is a face or edge query')
    }
  })

  it('refuses a face-projection member as a group member', () => {
    const doc = shapeDoc()
    const sketch = doc.features![0]
    if (sketch.kind !== 'sketch') throw new Error('fixture is not a sketch')
    const member = 'proj_face.eaaaaaaa'
    sketch.constraints = [{
      id: 'proj_face', kind: 'projection', source: '?face',
      members: { 'u|e_aaaa': member },
    }]
    const problem = addConstraintProblem(sketch, 'group', [`entity:sk1:${member}`], undefined)
    // A derived member is not a document row, so it has no display name; the
    // sentence still refuses it without printing the id.
    expect(problem).toBe('group cannot include that entity; delete its projection first')
    expect(problem).not.toContain(member)
  })
})

// The operand count is a registry fact, so this table is driven from CONSTRAINTS:
// a new pair kind is covered without editing the test, and no kind can fall back
// to "at least one" silently.
const IDS_BY_KIND: Record<string, readonly string[]> = {
  line: ['ax', 'bx'], circle: ['c1'], arc: ['a1', 'a2'], ellipse: ['e1'], point: ['o', 'p'],
}

/** Two operands a pair kind can take: the first two ids of its first entity-kind
 *  group, or two vertex picks for a kind with no entity-kind restriction. */
function pairTargets(kind: string): string[] {
  // Tangent has a pair table rather than a group; a line and a circle is one
  // legal pair the two-element checks can use.
  if (kind === 'tangent') return ['entity:sk1:ax', 'entity:sk1:c1']
  // A line distance has no group either, but one operand is a whole line.
  if (kind === 'line_distance') return ['entity:sk1:ax', 'vertex:sk1:bx:start']
  const group = CONSTRAINT_BY_KIND.get(kind)?.entityKindGroups?.[0]
  const ids = (group ?? []).flatMap(entityKind => IDS_BY_KIND[entityKind] ?? []).slice(0, 2)
  return ids.length === 2
    ? ids.map(id => `entity:sk1:${id}`)
    : ['vertex:sk1:ax:start', 'vertex:sk1:ax:end']
}

describe('constraint operand arity', () => {
  const pairKinds = CONSTRAINTS.filter(c => c.operands === 'pair').map(c => c.kind)

  it('names the count and the pick a pair needs', () => {
    expect(constraintOperandProblem('equal_length', 1))
      .toBe('Equal needs two operands (two lines, or two arcs/circles), got one')
    expect(constraintOperandProblem('parallel', 3))
      .toBe('Parallel needs two operands (two lines), got three')
    expect(constraintOperandProblem('coincident', 1))
      .toBe('Coincident needs two operands, got one')
    expect(constraintOperandProblem('length', 2)).toBe('Length needs one operand, got two')
    expect(constraintOperandProblem('horizontal', 3))
      .toBe('Horizontal needs one or two operands, got three')
    // The kinds with their own shape rule own the count too.
    expect(constraintOperandProblem('group', 0)).toBeNull()
    expect(constraintOperandProblem('midpoint', 1)).toBeNull()
    expect(constraintOperandProblem('colinear', 1)).toBeNull()
    expect(constraintOperandProblem('ngon', 0)).toBeNull()
  })

  it.each(pairKinds)('%s refuses one operand with the pair sentence', kind => {
    expect(addConstraintProblem(sketchAt(shapeDoc()), kind, ['entity:sk1:ax'], undefined))
      .toBe(constraintOperandProblem(kind, 1))
    expect(constraintOperandProblem(kind, 1)).toContain('got one')
  })

  it.each(pairKinds)('%s accepts two operands', kind => {
    expect(addConstraintProblem(sketchAt(shapeDoc()), kind, pairTargets(kind), undefined)).toBeNull()
  })

  it.each(pairKinds)('%s refuses three operands', kind => {
    expect(addConstraintProblem(
      sketchAt(shapeDoc()), kind, [...pairTargets(kind), 'entity:sk1:o'], undefined,
    )).toBe(constraintOperandProblem(kind, 3))
  })

  it('the one-or-pair kinds accept one and two operands', () => {
    for (const kind of ['horizontal', 'vertical']) {
      expect(addConstraintProblem(sketchAt(shapeDoc()), kind, ['entity:sk1:ax'], undefined)).toBeNull()
      expect(addConstraintProblem(
        sketchAt(shapeDoc()), kind, ['vertex:sk1:ax:start', 'vertex:sk1:ax:end'], undefined,
      )).toBeNull()
    }
  })
})

describe('a distance needs operands it can measure', () => {
  it.each([
    ['point_distance_x', ['vertex:sk1:ax:end', 'entity:sk1:c1'], AXIS_DISTANCE_REASON],
    ['point_distance_y', ['$a1', '$axend'], AXIS_DISTANCE_REASON],
    ['point_distance_x', ['$axend', '$e1'], CURVE_DISTANCE_REASON],
    ['point_distance', ['entity:sk1:e1', 'vertex:sk1:ax:end'], CURVE_DISTANCE_REASON],
    ['line_distance', ['$ax', '$e1'], CURVE_DISTANCE_REASON],
  ])('refuses a %s between %j', (kind, targets, reason) => {
    expect(addConstraintProblem(sketchAt(shapeDoc()), kind, targets, 5)).toBe(reason)
    const doc = shapeDoc()
    expect(applyAddConstraint(doc, 'sk1', kind, targets, 5)).toBe('refused')
    expect(sketchAt(doc).constraints).toEqual([])
  })

  it.each([
    ['a point and a circle', ['vertex:sk1:ax:end', 'entity:sk1:c1']],
    ['two rims', ['$a1', '$c1']],
    ['a center', ['$axend', '$e1center']],
  ])('keeps a point distance between %s', (_name, targets) => {
    expect(addConstraintProblem(sketchAt(shapeDoc()), 'point_distance', targets, 5)).toBeNull()
  })
})

describe('a line distance needs a whole line', () => {
  it.each([
    ['two points', ['vertex:sk1:ax:end', 'vertex:sk1:bx:start']],
    ['a line end and a circle', ['vertex:sk1:ax:end', 'entity:sk1:c1']],
    ['a circle and a line end, stored refs', ['$c1', '$axend']],
    ['the origin and an ellipse', ['@builtin_origin', 'entity:sk1:e1']],
    ['two curves', ['entity:sk1:e1', 'entity:sk1:a1']],
  ])('refuses %s', (_name, targets) => {
    expect(addConstraintProblem(sketchAt(shapeDoc()), 'line_distance', targets, 5)).toBe(LINE_DISTANCE_SHAPE_REASON)
    // The applier refuses the same pick and stores nothing.
    const doc = shapeDoc()
    expect(applyAddConstraint(doc, 'sk1', 'line_distance', targets, 5)).toBe('refused')
    expect(sketchAt(doc).constraints).toEqual([])
  })

  it.each([
    ['a line and a point', ['entity:sk1:ax', 'entity:sk1:o']],
    ['a line end and another line', ['vertex:sk1:ax:end', 'entity:sk1:bx']],
    ['a circle and a line', ['entity:sk1:c1', 'entity:sk1:ax']],
    ['a line and an ellipse center', ['$ax', '$e1center']],
    ['two lines', ['$ax', '$bx']],
  ])('keeps %s', (_name, targets) => {
    expect(addConstraintProblem(sketchAt(shapeDoc()), 'line_distance', targets, 5)).toBeNull()
    expect(applyAddConstraint(shapeDoc(), 'sk1', 'line_distance', targets, 5)).toBe('added')
  })

  it('leaves an operand the sketch does not hold to the stale-ref path', () => {
    expect(addConstraintProblem(sketchAt(shapeDoc()), 'line_distance', ['$gone', '$oxy'], 5)).toBeNull()
  })
})

// Every insert path refuses an exact duplicate row, whatever the operand order
// (the user's rule in bugreports/20261120_1925_twist_state.md).
describe('duplicate constraint rows', () => {
  const withRows = (...rows: PartConstraint[]): PartDoc => {
    const doc = shapeDoc()
    const feature = doc.features![0]
    if (feature.kind !== 'sketch') throw new Error('fixture is not a sketch')
    feature.constraints = rows
    return doc
  }
  const stored: PartConstraint = { id: 'c_stored', kind: 'coincident', a: '$axstart', b: '$bxend' }
  const pointOnLine: PartConstraint = { id: 'c_on_line', kind: 'coincident', a: '$axstart', b: '$bx' }

  it('refuses the same coincident in the stored operand order', () => {
    const problem = addConstraintProblem(
      sketchAt(withRows(stored)), 'coincident',
      ['vertex:sk1:ax:start', 'vertex:sk1:bx:end'], undefined,
    )
    expect(problem).toContain('coincident 1')
    expect(problem).not.toContain('c_stored')
    expect(problem).toContain('line 1 start, line 2 end')
  })

  it('refuses the same coincident with the operands reversed', () => {
    const problem = addConstraintProblem(
      sketchAt(withRows(stored)), 'coincident',
      ['vertex:sk1:bx:end', 'vertex:sk1:ax:start'], undefined,
    )
    expect(problem).toContain('coincident 1')
    expect(problem).not.toContain('c_stored')
  })

  it('refuses a duplicate point-on-line coincident in either order', () => {
    for (const targets of [
      ['vertex:sk1:ax:start', 'entity:sk1:bx'],
      ['entity:sk1:bx', 'vertex:sk1:ax:start'],
    ]) {
      const problem = addConstraintProblem(sketchAt(withRows(pointOnLine)), 'coincident', targets, undefined)
      expect(problem).toContain('coincident 1')
      expect(problem).not.toContain('c_on_line')
    }
  })

  it('the applier leaves the document byte-identical for a duplicate', () => {
    const doc = withRows(pointOnLine)
    const before = JSON.stringify(doc)
    applyAddConstraint(doc, 'sk1', 'coincident', ['entity:sk1:bx', 'vertex:sk1:ax:start'])
    expect(JSON.stringify(doc)).toBe(before)
  })

  it('does not treat a different pick as a duplicate', () => {
    expect(addConstraintProblem(
      sketchAt(withRows(stored)), 'coincident',
      ['vertex:sk1:ax:end', 'vertex:sk1:bx:end'], undefined,
    )).toBeNull()
  })

  it('duplicateConstraintOf names the row for a reversed symmetric pick', () => {
    const row = duplicateConstraintOf(
      [stored], 'sk1', 'coincident', ['vertex:sk1:bx:end', 'vertex:sk1:ax:start'],
    )
    expect(row?.id).toBe('c_stored')
  })

  it('matches a symmetric row whose stored operands are dict refs', () => {
    // A hand-written document may name operands as {entity, point} instead of
    // the applier's `$` wire form. Both spellings are one row, in either order.
    const dictRow = {
      id: 'c_dict', kind: 'equal_length',
      a: { entity: 'L0' }, b: { entity: 'L2' },
    } as unknown as PartConstraint
    expect(duplicateConstraintOf(
      [dictRow], 'sk1', 'equal_length', ['entity:sk1:L2', 'entity:sk1:L0'],
    )?.id).toBe('c_dict')
  })

  it('compares a dimension value at the stored precision', () => {
    const withValue = withRows({ id: 'c_len', kind: 'length', target: '$ax', value: 0.123457 })
    const feature = withValue.features![0]
    if (feature.kind !== 'sketch') throw new Error('fixture is not a sketch')
    expect(duplicateConstraintOf(feature.constraints, 'sk1', 'length', ['$ax'], 0.1234567)?.id)
      .toBe('c_len')
  })

  it('does not treat another dimension value as a duplicate', () => {
    const withValue = withRows({ id: 'c_len', kind: 'length', target: '$ax', value: 10 })
    expect(addConstraintProblem(sketchAt(withValue), 'length', ['$ax'], 12)).toBeNull()
  })

  const drivenDimension: PartConstraint = {
    id: 'c_len_driven', kind: 'length', target: '$ax', value: 5, driven: true,
  }
  const drivingDimension: PartConstraint = {
    id: 'c_len_driving', kind: 'length', target: '$ax', value: 5,
  }

  it('allows a driving dimension over a driven row', () => {
    expect(duplicateConstraintOf([drivenDimension], 'sk1', 'length', ['$ax'], 5)).toBeNull()
    expect(addConstraintProblem(sketchAt(withRows(drivenDimension)), 'length', ['$ax'], 5)).toBeNull()
  })

  it('refuses a driven dimension over a driven row', () => {
    const problem = addConstraintProblem(
      sketchAt(withRows(drivenDimension)), 'length', ['$ax'], 5, undefined, undefined, true,
    )
    expect(problem).toContain('length 1')
    expect(duplicateConstraintOf(
      [drivenDimension], 'sk1', 'length', ['$ax'], 5, undefined, true,
    )?.id).toBe('c_len_driven')
  })

  it('refuses a driving dimension over a driving row', () => {
    const problem = addConstraintProblem(sketchAt(withRows(drivingDimension)), 'length', ['$ax'], 5)
    expect(problem).toContain('length 1')
    expect(duplicateConstraintOf(
      [drivingDimension], 'sk1', 'length', ['$ax'], 5,
    )?.id).toBe('c_len_driving')
  })

  it('matches a group row by member set, whatever the pick order', () => {
    const group: PartConstraint = { id: 'c_group', kind: 'group', refs: ['$ax', '$c1'] }
    expect(duplicateConstraintOf(
      [group], 'sk1', 'group', ['entity:sk1:c1', 'entity:sk1:ax'],
    )?.id).toBe('c_group')
  })

  it('matches an unsigned pair dimension with the operands reversed', () => {
    const dimension: PartConstraint = { id: 'c_pd', kind: 'point_distance', a: '$oxy', b: '$pxy', value: 3 }
    expect(duplicateConstraintOf(
      [dimension], 'sk1', 'point_distance', ['$pxy', '$oxy'], 3,
    )?.id).toBe('c_pd')
  })

  it('keeps a signed dimension order-sensitive', () => {
    const dimension: PartConstraint = {
      id: 'c_pdx', kind: 'point_distance_x', a: '$oxy', b: '$pxy', value: 3, sign: 1,
    }
    expect(duplicateConstraintOf(
      [dimension], 'sk1', 'point_distance_x', ['$pxy', '$oxy'], 3, 1,
    )).toBeNull()
    expect(duplicateConstraintOf(
      [dimension], 'sk1', 'point_distance_x', ['$oxy', '$pxy'], 3, 1,
    )?.id).toBe('c_pdx')
  })

  it('keeps the opposite-side signed dimension distinct', () => {
    const dimension: PartConstraint = {
      id: 'c_pdx', kind: 'point_distance_x', a: '$oxy', b: '$pxy', value: 3, sign: 1,
    }
    expect(duplicateConstraintOf(
      [dimension], 'sk1', 'point_distance_x', ['$oxy', '$pxy'], 3, -1,
    )).toBeNull()
  })

  it('matches a midpoint stored as line + point, but not the reversed pick', () => {
    const midpoint: PartConstraint = { id: 'c_mid', kind: 'midpoint', line: '$ax', point: '$oxy' }
    expect(duplicateConstraintOf([midpoint], 'sk1', 'midpoint', ['$ax', '$oxy'])?.id).toBe('c_mid')
    expect(duplicateConstraintOf([midpoint], 'sk1', 'midpoint', ['$oxy', '$ax'])).toBeNull()
  })

  it('matches a midpoint stored as point_a + point_b + point', () => {
    const midpoint: PartConstraint = {
      id: 'c_mid3', kind: 'midpoint', point_a: '$axstart', point_b: '$axend', point: '$oxy',
    }
    expect(duplicateConstraintOf(
      [midpoint], 'sk1', 'midpoint', ['$axstart', '$axend', '$oxy'],
    )?.id).toBe('c_mid3')
  })

  it('keeps the applicability sentence ahead of the duplicate check', () => {
    const withDiameter = withRows({ id: 'c_dia', kind: 'diameter', target: '$e1', value: 8 })
    expect(addConstraintProblem(sketchAt(withDiameter), 'diameter', ['$e1'], 8))
      .toBe('diameter does not apply to ellipse')
  })
})

// A body operand is a projection the solve pins. The rule refuses the sets that
// would leave nothing to move or that the projected kind makes degenerate; one
// test per usable and refused cell of the plan's table.
describe('brepOperandProblem', () => {
  const projected = (kind: string, degenerate = false) => ({ source: 'body' as const, kind, degenerate })
  const sketch = (kind: string) => ({ source: 'sketch' as const, kind })

  it('refuses every operand being body geometry', () => {
    expect(brepOperandProblem('parallel', [projected('line'), projected('line')]))
      .toBe('Both picks are body geometry; nothing in the sketch would move.')
    expect(brepOperandProblem('point_distance', [projected('point'), projected('point')]))
      .toBe('Both picks are body geometry; nothing in the sketch would move.')
  })

  it('coincident: a point with a body vertex, a body edge or a sketch curve', () => {
    expect(brepOperandProblem('coincident', [sketch('point'), projected('point')])).toBeNull()
    expect(brepOperandProblem('coincident', [sketch('point'), projected('line')])).toBeNull()
    expect(brepOperandProblem('coincident', [projected('point'), sketch('arc')])).toBeNull()
    expect(brepOperandProblem('coincident', [sketch('line'), projected('line')]))
      .toMatch(/two curves have no point to share/)
  })

  it('horizontal/vertical: two points with a body vertex, but never one body line', () => {
    expect(brepOperandProblem('horizontal', [projected('point'), sketch('point')])).toBeNull()
    expect(brepOperandProblem('vertical', [sketch('point'), projected('point')])).toBeNull()
    expect(brepOperandProblem('horizontal', [projected('line')])).toMatch(/nothing to move/)
    expect(brepOperandProblem('vertical', [projected('line')])).toMatch(/nothing to move/)
    expect(brepOperandProblem('horizontal', [projected('point')])).toMatch(/one body point has no direction/)
  })

  it('parallel/normal: a sketch line with a body line, but not an end-on body line', () => {
    expect(brepOperandProblem('parallel', [sketch('line'), projected('line')])).toBeNull()
    expect(brepOperandProblem('normal', [projected('line'), sketch('line')])).toBeNull()
    expect(brepOperandProblem('parallel', [sketch('line'), projected('line', true)])).toMatch(/end-on/)
    expect(brepOperandProblem('normal', [projected('line', true), sketch('line')])).toMatch(/end-on/)
  })

  it('colinear: a sketch line or point with a body line, but not an end-on line', () => {
    expect(brepOperandProblem('colinear', [sketch('line'), projected('line')])).toBeNull()
    expect(brepOperandProblem('colinear', [sketch('point'), projected('line')])).toBeNull()
    expect(brepOperandProblem('colinear', [projected('line', true), sketch('line')])).toMatch(/end-on/)
  })

  it('equal_length: line with line, arc with circle, but not a body ellipse', () => {
    expect(brepOperandProblem('equal_length', [sketch('line'), projected('line')])).toBeNull()
    expect(brepOperandProblem('equal_length', [sketch('arc'), projected('circle')])).toBeNull()
    expect(brepOperandProblem('equal_length', [sketch('circle'), projected('ellipse')])).toMatch(/ellipse/)
  })

  it('concentric: a curve with a body curve or centre, but not a body line', () => {
    expect(brepOperandProblem('concentric', [sketch('circle'), projected('arc')])).toBeNull()
    expect(brepOperandProblem('concentric', [sketch('ellipse'), projected('ellipse')])).toBeNull()
    expect(brepOperandProblem('concentric', [sketch('circle'), projected('point')])).toBeNull()
    expect(brepOperandProblem('concentric', [sketch('circle'), projected('line')])).toMatch(/body edge is a line/)
  })

  it('tangent: the pair table judges the projected kinds', () => {
    expect(brepOperandProblem('tangent', [sketch('line'), projected('circle')])).toBeNull()
    expect(brepOperandProblem('tangent', [sketch('line'), projected('line')])).toMatch(/tangent does not apply/)
  })

  it('midpoint: a point with a body line, a body vertex with a sketch line, three points', () => {
    expect(brepOperandProblem('midpoint', [sketch('point'), projected('line')])).toBeNull()
    expect(brepOperandProblem('midpoint', [projected('point'), sketch('line')])).toBeNull()
    expect(brepOperandProblem('midpoint', [projected('point'), projected('point'), sketch('point')])).toBeNull()
    expect(brepOperandProblem('midpoint', [sketch('point'), projected('circle')])).toMatch(/body edge is a curve/)
  })

  it('fixed, group and projection never take a body operand', () => {
    expect(brepOperandProblem('fixed', [projected('point')])).toMatch(/already pinned/)
    expect(brepOperandProblem('group', [projected('line')])).toMatch(/not a member/)
    // The projection command owns its source; a body pick is already one.
    expect(brepOperandProblem('projection', [projected('line')])).toMatch(/already a projection/)
  })

  it('single dimensions cannot measure a lone body edge', () => {
    expect(brepOperandProblem('length', [projected('line')])).toMatch(/pinned in place/)
    expect(brepOperandProblem('radius', [projected('circle')])).toMatch(/pinned in place/)
    expect(brepOperandProblem('diameter', [projected('arc')])).toMatch(/pinned in place/)
  })

  it('pair dimensions take one sketch and one body operand, not an end-on line', () => {
    expect(brepOperandProblem('point_distance', [sketch('point'), projected('point')])).toBeNull()
    expect(brepOperandProblem('angle', [sketch('line'), projected('line')])).toBeNull()
    expect(brepOperandProblem('line_distance', [sketch('point'), projected('line')])).toBeNull()
    expect(brepOperandProblem('angle', [sketch('line'), projected('line', true)])).toMatch(/end-on/)
    expect(brepOperandProblem('line_distance', [sketch('point'), projected('line', true)])).toMatch(/end-on/)
  })

  it('has nothing to say about a sketch-only pick', () => {
    expect(brepOperandProblem('parallel', [sketch('line'), sketch('line')])).toBeNull()
    expect(brepOperandProblem('fixed', [sketch('point')])).toBeNull()
  })
})
