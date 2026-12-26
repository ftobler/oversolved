import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { PartDoc, PartConstraint, Sketch } from '@/types/cad'
import { applyAddConstraint, applySetConstraintValue, applySetConstraintPos } from '@/utils/yamlMutations'
import { computeAngleDimension } from '@/utils/geometry/angleDimensionLogic'
import { computeAnglePlacementIsSupplement, computeNaturalDimensionValue } from '@/utils/geometry/dimensionNaturalValue'
import { featureAt } from '@/testing/featureAccess'
import { healedPartDoc } from '@/testing/healedPartDoc'
import { sketchAt } from '@/testing/featureAccess'

const constraints0 = (doc: PartDoc) => featureAt(doc, 0, 'sketch').constraints!
const entities0 = (doc: PartDoc) => featureAt(doc, 0, 'sketch').entities!
const initial0 = (doc: PartDoc) => featureAt(doc, 0, 'sketch').initial!

const makeSampleDoc = (): PartDoc => ({
  version: 1,
  kind: 'part',
  features: [
    {
      id: 'Sketch1',
      kind: 'sketch',
      initial: {
        line1: [0, 0, 10, 0],
        circ1: [5, 5, 3],
        pt1: [1, 2],
      },
      entities: [
        { id: 'line1', kind: 'line' },
        { id: 'circ1', kind: 'circle' },
        { id: 'pt1', kind: 'point' },
      ],
      constraints: [
        { id: 'c_horiz', kind: 'horizontal', target: '$line1' },
        { id: 'c_len', kind: 'length', target: '$line1', value: 10 },
      ],
    },
  ],
})

describe('applyAddConstraint', () => {
  it('adds a single-target constraint', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'vertical', ['entity:Sketch1:line1'])
    const constraints = constraints0(doc)
    const added = constraints.find(c => c.id.startsWith('c_vertical'))
    expect(added).toBeDefined()
    expect(added!.kind).toBe('vertical')
    expect(added!.target).toEqual('$line1')
  })

  it('adds a two-target constraint', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'normal', ['entity:Sketch1:line1', 'entity:Sketch1:circ1'])
    const constraints = constraints0(doc)
    const added = constraints.find(c => c.id.startsWith('c_normal'))
    expect(added).toBeDefined()
    expect(added!.a).toEqual('$line1')
    expect(added!.b).toEqual('$circ1')
  })

  it('honours a caller-supplied constraint id and refuses to reuse a stored one', () => {
    // The placement editor names the row it is about to open for, so the id has
    // to be the caller's.
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'vertical', ['entity:Sketch1:line1'], undefined, undefined, undefined, 'c_placed')
    expect(constraints0(doc).at(-1)!.id).toBe('c_placed')

    // A collision with a stored row would conflate two constraints in every
    // document-wide lookup, so the applier mints a fresh id instead.
    applyAddConstraint(doc, 'Sketch1', 'fixed', ['entity:Sketch1:line1'], undefined, undefined, undefined, 'c_placed')
    const ids = constraints0(doc).map(c => c.id)
    expect(ids.filter(id => id === 'c_placed')).toHaveLength(1)
    expect(ids.at(-1)).toMatch(/^c_fixed_/)
  })

  it('leaves a sketch unchanged when a pair kind is picked with one line', () => {
    // The bugreport document, trimmed to its two free lines: pressing [e] with
    // one line selected stored `equal_length` with a lone `target`, which the
    // solver has no row for and the canvas could not render.
    const doc: PartDoc = {
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        initial: { L1: [-10.05, 12.08, 15.69, 12.08], L2: [-8.14, 2.11, 18.21, 8.01] },
        entities: [{ id: 'L1', kind: 'line' }, { id: 'L2', kind: 'line' }],
        constraints: [],
      }],
    }
    const before = JSON.stringify(doc)
    applyAddConstraint(doc, 'sk1', 'equal_length', ['entity:sk1:L1'])
    expect(JSON.stringify(doc)).toBe(before)
  })

  it('leaves the bugreport sketch unchanged when the host plane is named as an operand', () => {
    // The reported document: a closed four-line loop on Top, every corner
    // coincident. Pressing [e] with Top still carried in the selection authored
    // `a: @builtin_plane_top`, a row the solver can only drop.
    const doc: PartDoc = {
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_top',
        initial: {
          L1: [0, 0, -10.100069, 5.63341],
          L2: [-10.100069, 5.63341, 0.352596, 23.722263],
          L3: [0.352596, 23.722263, 11.086573, 17.805966],
          L4: [11.086573, 17.805966, 0, 0],
        },
        entities: [
          { id: 'L1', kind: 'line' },
          { id: 'L2', kind: 'line' },
          { id: 'L3', kind: 'line' },
          { id: 'L4', kind: 'line' },
        ],
        constraints: [
          { id: 'c1', kind: 'coincident', a: '$L1start', b: '@builtin_origin' },
          { id: 'c2', kind: 'coincident', a: '$L2start', b: '$L1end' },
          { id: 'c3', kind: 'coincident', a: '$L3start', b: '$L2end' },
          { id: 'c4', kind: 'coincident', a: '$L4start', b: '$L3end' },
          { id: 'c5', kind: 'coincident', a: '$L4end', b: '$L1start' },
        ],
      }],
    }
    const before = JSON.stringify(doc)
    applyAddConstraint(doc, 'sk1', 'equal_length', ['@builtin_plane_top', '$L3'])
    expect(JSON.stringify(doc)).toBe(before)
  })

  it('stores a point-first line_distance line-first, keeping the value and sign', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(
      doc, 'Sketch1', 'line_distance',
      ['vertex:Sketch1:pt1:xy', 'entity:Sketch1:line1'], 5, undefined, -1,
    )
    const added = constraints0(doc).find(c => c.id.startsWith('c_line_distance'))
    expect(added).toBeDefined()
    // The solver and the renderer read `a` as the line; the pick order the
    // author used must not decide whether the row exists.
    expect(added!.a).toBe('$line1')
    expect(added!.b).toBe('$pt1xy')
    // A point/line swap must not flip the side: the same line measures it.
    expect(added!.value).toBe(5)
    expect(added!.sign).toBe(-1)
  })

  it('canonicalises a stored local point ref and a point entity first', () => {
    const localDoc = makeSampleDoc()
    applyAddConstraint(localDoc, 'Sketch1', 'line_distance', ['$pt1xy', '$line1'], 5)
    const local = constraints0(localDoc).find(c => c.id.startsWith('c_line_distance'))
    expect(local!.a).toBe('$line1')
    expect(local!.b).toBe('$pt1xy')

    const entityDoc = makeSampleDoc()
    applyAddConstraint(entityDoc, 'Sketch1', 'line_distance', ['entity:Sketch1:pt1', 'entity:Sketch1:line1'], 5)
    const entity = constraints0(entityDoc).find(c => c.id.startsWith('c_line_distance'))
    expect(entity!.a).toBe('$line1')
    expect(entity!.b).toBe('$pt1')
  })

  it('also canonicalises a builtin point first in a line_distance', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'line_distance', ['@builtin_origin', 'entity:Sketch1:line1'], 5)
    const added = constraints0(doc).find(c => c.id.startsWith('c_line_distance'))
    expect(added!.a).toBe('$line1')
    expect(added!.b).toBe('@builtin_origin')
  })

  it('canonicalises a curve-first line_distance', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'line_distance', ['entity:Sketch1:circ1', 'entity:Sketch1:line1'], 5)
    const added = constraints0(doc).find(c => c.id.startsWith('c_line_distance'))
    // The solver reads the non-line side through point(), so a circle is the
    // point side and the line belongs in `a`.
    expect(added!.a).toBe('$line1')
    expect(added!.b).toBe('$circ1')
  })

  it('keeps the two-line line_distance in pick order', () => {
    const doc = makeSampleDoc()
    entities0(doc).push({ id: 'line2', kind: 'line' })
    initial0(doc).line2 = [0, 5, 10, 5]
    applyAddConstraint(
      doc, 'Sketch1', 'line_distance',
      ['entity:Sketch1:line2', 'entity:Sketch1:line1'], 5,
    )
    const added = constraints0(doc).find(c => c.id.startsWith('c_line_distance'))
    // Only a vertex/builtin point in `a` with a line in `b` is repositioned;
    // the parallel line-line form is not a point-to-line dimension.
    expect(added!.a).toBe('$line2')
    expect(added!.b).toBe('$line1')
  })

  it('adds constraint with vertex point reference', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'coincident', ['vertex:Sketch1:line1:end', 'vertex:Sketch1:circ1:center'])
    const constraints = constraints0(doc)
    const added = constraints.find(c => c.id.startsWith('c_coincident'))
    expect(added).toBeDefined()
    expect(added!.a).toEqual('$line1end')
    expect(added!.b).toEqual('$circ1center')
  })

  it('generates unique constraint ids', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'vertical', ['entity:Sketch1:line1'])
    applyAddConstraint(doc, 'Sketch1', 'vertical', ['entity:Sketch1:circ1'])
    const ids = constraints0(doc).map((c: PartConstraint) => c.id)
    const vertIds = ids.filter((id: string) => id.startsWith('c_vertical'))
    expect(new Set(vertIds).size).toBe(vertIds.length)
  })

  it('adds constraint with value', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'length', ['entity:Sketch1:line1'], 42)
    const constraints = constraints0(doc)
    const added = constraints.find(c => c.id.startsWith('c_length'))
    expect(added!.value).toBe(42)
  })

  it('adds coincident constraint with @builtin_origin target', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'coincident', [
      'vertex:Sketch1:line1:start',
      '@builtin_origin',
    ])
    const constraints = constraints0(doc)
    const added = constraints.find(c => c.kind === 'coincident')
    expect(added).toBeDefined()
    expect(added!.a).toBe('$line1start')
    expect(added!.b).toBe('@builtin_origin')
  })

  it('horizontal with two vertices sets a and b refs', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'horizontal', ['vertex:Sketch1:line1:start', 'vertex:Sketch1:line1:end'])
    const constraints = constraints0(doc)
    const added = constraints.find(c => c.kind === 'horizontal' && c.a !== undefined)
    expect(added).toBeDefined()
    expect(added!.a).toBe('$line1start')
    expect(added!.b).toBe('$line1end')
    expect(added!.target).toBeUndefined()
  })

  it('vertical with two vertices sets a and b refs', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'vertical', ['vertex:Sketch1:line1:start', 'vertex:Sketch1:line1:end'])
    const constraints = constraints0(doc)
    const added = constraints.find(c => c.kind === 'vertical' && c.a !== undefined)
    expect(added).toBeDefined()
    expect(added!.a).toBe('$line1start')
    expect(added!.b).toBe('$line1end')
    expect(added!.target).toBeUndefined()
  })

  it('horizontal with single line target uses target ref', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'horizontal', ['entity:Sketch1:line1'])
    const constraints = constraints0(doc)
    const added = constraints.find(c => c.kind === 'horizontal' && c.target !== undefined)
    expect(added).toBeDefined()
    expect(added!.target).toBe('$line1')
    expect(added!.a).toBeUndefined()
  })

  // Regression: bugreports/vertical_constraint_20260621_102915.md. A vertical
  // applied with a circle picked up alongside the line authored `a: circle,
  // b: line`, whose a/b residual (circle.center.x == line.start.x) was already
  // satisfied, so the line never turned vertical. Two whole entities are not two
  // points: the constraint must be rejected, not authored as a dead a/b.
  it('vertical with two whole entities is rejected (not authored as a/b)', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'vertical', ['entity:Sketch1:circ1', 'entity:Sketch1:line1'])
    const constraints = constraints0(doc)
    expect(constraints.find(c => c.kind === 'vertical')).toBeUndefined()
  })

  it('horizontal with an entity in the a/b slot is rejected', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'horizontal', ['vertex:Sketch1:line1:start', 'entity:Sketch1:circ1'])
    const constraints = constraints0(doc)
    expect(constraints.find(c => c.kind === 'horizontal' && c.a !== undefined)).toBeUndefined()
  })
})

describe('applyAddConstraint midpoint', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  it('entity+vertex combo sets line and point', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'midpoint', [
      'entity:Sketch1:line1',
      'vertex:Sketch1:pt1:xy',
    ])
    const constraints = constraints0(doc)
    const added = constraints.find(c => c.kind === 'midpoint')
    expect(added).toBeDefined()
    expect(added!.line).toBe('$line1')
    expect(added!.point).toBe('$pt1xy')
    expect(added!.a).toBeUndefined()
  })

  it('three-vertex combo sets point_a, point_b, point', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'midpoint', [
      'vertex:Sketch1:line1:start',
      'vertex:Sketch1:line1:end',
      'vertex:Sketch1:pt1:xy',
    ])
    const constraints = constraints0(doc)
    const added = constraints.find(c => c.kind === 'midpoint')
    expect(added).toBeDefined()
    expect(added!.point_a).toBe('$line1start')
    expect(added!.point_b).toBe('$line1end')
    expect(added!.point).toBe('$pt1xy')
  })

  it('unrecognized target combo does not add constraint and calls console.warn in dev mode', () => {
    const doc = makeSampleDoc()
    const countBefore = constraints0(doc).length
    // Two entity targets, not a recognized midpoint pattern
    applyAddConstraint(doc, 'Sketch1', 'midpoint', [
      'entity:Sketch1:line1',
      'entity:Sketch1:circ1',
    ])
    expect(constraints0(doc).length).toBe(countBefore)
    // warn is called in dev mode (vitest runs with DEV=true via import.meta.env.DEV)
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('midpoint'),
      expect.anything(),
    )
  })
})

// The catalog promises every spelling it lists for a constraint target, but the
// midpoint applied only the `entity:`/`vertex:` prefix pair. A `$<id>` line, a
// `$<id><key>` vertex, a whole point entity and `@builtin_origin` all name the
// same operands, so each pair must author the same line/point keys.
describe('applyAddConstraint midpoint target spellings', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  const midpointDoc = (): PartDoc => ({
    version: 1,
    kind: 'part',
    features: [{
      id: 'sk1',
      kind: 'sketch',
      initial: { ax: [-2, 0, 2, 0], o: [1, 1], p: [3, 3] },
      entities: [
        { id: 'ax', kind: 'line' },
        { id: 'o', kind: 'point' },
        { id: 'p', kind: 'point' },
      ],
      constraints: [],
    }],
  })

  const midpointOf = (targets: string[]) => {
    const doc = midpointDoc()
    applyAddConstraint(doc, 'sk1', 'midpoint', targets)
    return constraints0(doc).find(c => c.kind === 'midpoint')
  }

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  it.each([
    ['@builtin_origin first', ['@builtin_origin', '$ax']],
    ['@builtin_origin last', ['$ax', '@builtin_origin']],
  ])('stores the builtin origin and a stored line, %s', (_label, targets) => {
    const added = midpointOf(targets)
    expect(added).toBeDefined()
    expect(added!.line).toBe('$ax')
    expect(added!.point).toBe('@builtin_origin')
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('stores an explicit entity line with a stored vertex key', () => {
    const added = midpointOf(['entity:sk1:ax', '$oxy'])
    expect(added!.line).toBe('$ax')
    expect(added!.point).toBe('$oxy')
  })

  it.each([
    ['vertex first', ['vertex:sk1:o:xy', '$ax']],
    ['stored line first', ['$ax', 'vertex:sk1:o:xy']],
  ])('stores the mixed stored/vertex pair, %s', (_label, targets) => {
    const added = midpointOf(targets)
    expect(added!.line).toBe('$ax')
    expect(added!.point).toBe('$oxy')
  })

  it('stores a whole point entity as the point operand', () => {
    const added = midpointOf(['$o', '$ax'])
    expect(added!.line).toBe('$ax')
    expect(added!.point).toBe('$o')
  })

  it('stores three stored vertex refs as point_a/point_b/point', () => {
    const added = midpointOf(['$axstart', '$axend', '$oxy'])
    expect(added!.point_a).toBe('$axstart')
    expect(added!.point_b).toBe('$axend')
    expect(added!.point).toBe('$oxy')
  })

  it('still refuses two points and a curve with a line', () => {
    expect(midpointOf(['$o', '$p'])).toBeUndefined()
    const doc = midpointDoc()
    sketchAt(doc).entities!.push({ id: 'c1', kind: 'circle' })
    sketchAt(doc).initial!.c1 = [0, 0, 2]
    applyAddConstraint(doc, 'sk1', 'midpoint', ['$ax', '$c1'])
    expect(constraints0(doc).find(c => c.kind === 'midpoint')).toBeUndefined()
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('midpoint needs a line and a point, or three points'),
      expect.anything(),
    )
  })
})

// A generic kind used to fall through every branch when its target list was
// empty (or a single pick for coincident), authoring an operand-less constraint.
describe('applyAddConstraint operand guards', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  it('a generic kind with no targets adds nothing and warns', () => {
    const doc = makeSampleDoc()
    const countBefore = constraints0(doc).length
    applyAddConstraint(doc, 'Sketch1', 'parallel', [])
    expect(constraints0(doc).length).toBe(countBefore)
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Parallel needs two operands'),
      expect.anything(),
    )
  })

  it('a kind outside the registry with no target adds nothing instead of throwing', () => {
    // The registry arity rule owns every real kind; a hand-authored mutation can
    // still name one it does not own, and the applier must refuse the empty pick
    // rather than index it.
    const doc = makeSampleDoc()
    const before = JSON.stringify(doc)
    expect(() => applyAddConstraint(doc, 'Sketch1', 'not_a_constraint', [])).not.toThrow()
    expect(JSON.stringify(doc)).toBe(before)
  })

  it('coincident with a single target is rejected rather than authored half-picked', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'coincident', ['entity:Sketch1:circ1'])
    expect(constraints0(doc).find(c => c.kind === 'coincident')).toBeUndefined()
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Coincident needs two operands, got one'),
      expect.anything(),
    )
  })

  it('a valid two-target coincident still adds', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'coincident', ['vertex:Sketch1:line1:end', 'vertex:Sketch1:circ1:center'])
    const added = constraints0(doc).find(c => c.kind === 'coincident')
    expect(added).toBeDefined()
    expect(added!.a).toEqual('$line1end')
    expect(added!.b).toEqual('$circ1center')
  })

  it('a single-target generic kind keeps its target form', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'length', ['entity:Sketch1:line1'], 42)
    const added = constraints0(doc).find(c => c.kind === 'length')
    expect(added).toBeDefined()
    expect(added!.target).toBe('$line1')
    expect(warnSpy).not.toHaveBeenCalled()
  })

  // L19: the h/v branch had no min-guard of its own, so an empty pick fell
  // through both the a/b and target forms and authored an operand-less
  // constraint (latent behind the store's empty-selection gate). It must
  // behave exactly like the generic kinds above.
  it('an axis kind with no targets adds nothing and warns', () => {
    const doc = makeSampleDoc()
    const countBefore = constraints0(doc).length
    applyAddConstraint(doc, 'Sketch1', 'horizontal', [])
    applyAddConstraint(doc, 'Sketch1', 'vertical', [])
    expect(constraints0(doc).length).toBe(countBefore)
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('horizontal'),
      expect.anything(),
    )
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('vertical'),
      expect.anything(),
    )
  })
})

describe('applyAddConstraint colinear operands', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  const colinearDoc = (): PartDoc => ({
    version: 1,
    kind: 'part',
    features: [{
      id: 'Sketch1',
      kind: 'sketch',
      initial: { line1: [0, 0, 10, 0], line2: [2, 2, 6, 4], circ1: [5, 5, 3], pt1: [1, 2], pt2: [3, 4] },
      entities: [
        { id: 'line1', kind: 'line' }, { id: 'line2', kind: 'line' }, { id: 'circ1', kind: 'circle' },
        { id: 'pt1', kind: 'point' }, { id: 'pt2', kind: 'point' },
      ],
      constraints: [],
    }],
  })

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  it('stores two lines as the a/b pair', () => {
    const doc = colinearDoc()
    applyAddConstraint(doc, 'Sketch1', 'colinear', ['entity:Sketch1:line1', 'entity:Sketch1:line2'])
    const added = constraints0(doc).find(c => c.kind === 'colinear')
    expect(added).toBeDefined()
    expect(added!.a).toBe('$line1')
    expect(added!.b).toBe('$line2')
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('stores a point and a line in the picked order', () => {
    const doc = colinearDoc()
    applyAddConstraint(doc, 'Sketch1', 'colinear', ['vertex:Sketch1:line1:start', 'entity:Sketch1:line2'])
    applyAddConstraint(doc, 'Sketch1', 'colinear', ['entity:Sketch1:line2', 'vertex:Sketch1:pt1:xy'])
    const added = constraints0(doc).filter(c => c.kind === 'colinear')
    expect(added.map(c => [c.a, c.b])).toEqual([
      ['$line1start', '$line2'],
      ['$line2', '$pt1xy'],
    ])
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('refuses a circle and a line, naming the accepted shapes', () => {
    const doc = colinearDoc()
    applyAddConstraint(doc, 'Sketch1', 'colinear', ['entity:Sketch1:circ1', 'entity:Sketch1:line1'])
    expect(constraints0(doc).find(c => c.kind === 'colinear')).toBeUndefined()
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('colinear needs two lines or a point and a line'),
      expect.anything(),
    )
  })

  it('refuses two points and a lone operand', () => {
    const doc = colinearDoc()
    const countBefore = constraints0(doc).length
    applyAddConstraint(doc, 'Sketch1', 'colinear', ['entity:Sketch1:pt1', 'entity:Sketch1:pt2'])
    applyAddConstraint(doc, 'Sketch1', 'colinear', ['entity:Sketch1:line1'])
    expect(constraints0(doc).length).toBe(countBefore)
    expect(warnSpy).toHaveBeenCalledTimes(2)
  })
})

describe('applySetConstraintPos', () => {
  it('sets pos on an existing constraint', () => {
    const doc = makeSampleDoc()
    applySetConstraintPos(doc, 'Sketch1', 'c_len', [3.5, -2.0])
    const c = constraints0(doc).find(c => c.id === 'c_len')
    expect(c!.pos).toEqual([3.5, -2.0])
  })

  it('rounds pos to 6 decimal places', () => {
    const doc = makeSampleDoc()
    applySetConstraintPos(doc, 'Sketch1', 'c_len', [1.23456789, -9.87654321])
    const c = constraints0(doc).find(c => c.id === 'c_len')
    expect(c!.pos![0]).toBe(1.234568)
    expect(c!.pos![1]).toBe(-9.876543)
  })

  it('no-ops for unknown constraint', () => {
    const doc = makeSampleDoc()
    applySetConstraintPos(doc, 'Sketch1', 'c_nonexistent', [1, 2])
    // No pos set on any constraint
    for (const c of constraints0(doc)) {
      expect(c.pos).toBeUndefined()
    }
  })

  it('no-ops for unknown feature', () => {
    const doc = makeSampleDoc()
    applySetConstraintPos(doc, 'NoSuchFeature', 'c_len', [1, 2])
    const c = constraints0(doc).find(c => c.id === 'c_len')
    expect(c!.pos).toBeUndefined()
  })

  it('ignores a non-finite pos instead of persisting NaN into the document', () => {
    const doc = makeSampleDoc()
    applySetConstraintPos(doc, 'Sketch1', 'c_len', [NaN, Infinity])
    expect(constraints0(doc).find(c => c.id === 'c_len')!.pos).toBeUndefined()
  })
})

const docWithSketch = (id: string): PartDoc => ({
  version: 1, kind: 'part',
  features: [{ id, kind: 'sketch', entities: [{ id: 'lineA', kind: 'line' }], initial: { lineA: [0,0,10,0] }, constraints: [] }],
})

// applyAddConstraint stores face query verbatim
describe('applyAddConstraint with face target', () => {
  it('stores face ancestry query verbatim as constraint field', () => {
    const doc = docWithSketch('sketch1')
    applyAddConstraint(doc, 'sketch1', 'coincident',
      ['vertex:sketch1:lineA:start', 'face:sketch0:?3;@sketch0abc'])
    const c = constraints0(doc)[0]
    expect(c.b).toBe('?3;@sketch0abc')
  })

  it('stores face query with type restriction verbatim', () => {
    const doc = docWithSketch('sketch1')
    applyAddConstraint(doc, 'sketch1', 'coincident',
      ['vertex:sketch1:lineA:start', 'face:sketch0:?9,9;@sketch0la@sketch0lb:face'])
    const c = constraints0(doc)[0]
    expect(c.b).toBe('?9,9;@sketch0la@sketch0lb:face')
  })
})

describe('dropDeadAxisConstraints', () => {
  // Mirrors the stale doc in bugreports/weird_constraint_20260621_214037.md: a
  // vertical whose a/b operands are a whole circle and a whole line. Each resolves
  // to a single sub-point, so the constraint is degenerate and must be pruned.
  const docWithDeadVertical = (): PartDoc => ({
    version: 1,
    kind: 'part',
    features: [
      {
        id: 'Sketch1',
        kind: 'sketch',
        initial: { line1: [0, 0, 10, 0], circ1: [5, 5, 3], pt1: [1, 2], pt2: [3, 4] },
        entities: [
          { id: 'line1', kind: 'line' },
          { id: 'circ1', kind: 'circle' },
          { id: 'pt1', kind: 'point' },
          { id: 'pt2', kind: 'point' },
        ],
        constraints: [
          { id: 'c_dead', kind: 'vertical', a: '$circ1', b: '$line1' },
        ],
      },
    ],
  })

  it('removes a vertical between two whole entities', () => {
    const doc = healedPartDoc(docWithDeadVertical())
    expect(constraints0(doc)).toHaveLength(0)
  })

  it('removes a horizontal whose single operand is a whole entity', () => {
    const doc = docWithDeadVertical()
    sketchAt(doc).constraints = [
      { id: 'c_dead', kind: 'horizontal', a: '$circ1', b: '$pt1' },
    ]
    expect(constraints0(healedPartDoc(doc))).toHaveLength(0)
  })

  // A whole-entity ref whose id ends with a vertex key must not be read as that
  // other entity's sub-point. Here `$line1end` names the line entity `line1end`;
  // the suffix reading would mistake it for `line1`'s end vertex and keep the
  // degenerate constraint.
  it('removes a vertical over a whole entity whose id ends with a vertex key', () => {
    const doc = docWithDeadVertical()
    entities0(doc).push({ id: 'line1end', kind: 'line' })
    initial0(doc)['line1end'] = [1, 1, 2, 2]
    sketchAt(doc).constraints = [
      { id: 'c_dead', kind: 'vertical', a: '$line1end', b: '$pt1' },
    ]
    expect(constraints0(healedPartDoc(doc))).toHaveLength(0)
  })

  it('keeps a valid two-point vertical (point entity + line endpoint)', () => {
    const doc = docWithDeadVertical()
    sketchAt(doc).constraints = [
      { id: 'c_ok', kind: 'vertical', a: '$pt1', b: '$line1start' },
    ]
    expect(constraints0(healedPartDoc(doc))).toHaveLength(1)
  })

  it('keeps a valid two-point vertical between two point entities', () => {
    const doc = docWithDeadVertical()
    sketchAt(doc).constraints = [
      { id: 'c_ok', kind: 'vertical', a: '$pt1', b: '$pt2' },
    ]
    expect(constraints0(healedPartDoc(doc))).toHaveLength(1)
  })

  it('keeps the single-line target form (no a/b)', () => {
    const doc = docWithDeadVertical()
    sketchAt(doc).constraints = [
      { id: 'c_ok', kind: 'horizontal', target: '$line1' },
    ]
    expect(constraints0(healedPartDoc(doc))).toHaveLength(1)
  })

  it('leaves non-axis constraints untouched', () => {
    const doc = docWithDeadVertical()
    sketchAt(doc).constraints = [
      { id: 'c_coin', kind: 'coincident', a: '$circ1', b: '$line1' },
    ]
    expect(constraints0(healedPartDoc(doc))).toHaveLength(1)
  })
})

describe('constraint dimension value stored precision', () => {
  it('stores an add_constraint value of 0.3125 exactly', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'length', ['entity:Sketch1:line1'], 0.3125)
    const added = constraints0(doc).find(c => c.id.startsWith('c_length'))
    expect(added!.value).toBe(0.3125)
  })

  it('stores a set_constraint_value of 0.03125 exactly', () => {
    const doc = makeSampleDoc()
    applySetConstraintValue(doc, 'Sketch1', 'c_len', 0.03125)
    const c = constraints0(doc).find(c => c.id === 'c_len')
    expect(c!.value).toBe(0.03125)
  })

  it('rounds a set_constraint_value to the 1e-6 document grid', () => {
    const doc = makeSampleDoc()
    applySetConstraintValue(doc, 'Sketch1', 'c_len', 0.1234567)
    const c = constraints0(doc).find(c => c.id === 'c_len')
    expect(c!.value).toBe(0.123457)
  })

  it('passes rescale_about through so the ported reducer scales the sketch', () => {
    const doc = makeSampleDoc()
    applySetConstraintValue(doc, 'Sketch1', 'c_len', 20, [0, 0])
    // The same scaling write the editor sends: one width dimension, no other
    // size in an otherwise empty document, so every entity doubles.
    expect(initial0(doc).line1).toEqual([0, 0, 20, 0])
    expect(initial0(doc).circ1).toEqual([10, 10, 6])
    expect(initial0(doc).pt1).toEqual([2, 4])
    expect(constraints0(doc).find(c => c.id === 'c_len')!.value).toBe(20)
  })

  it('stores a set_constraint_value expression as typed', () => {
    const doc = makeSampleDoc()
    applySetConstraintValue(doc, 'Sketch1', 'c_len', 'width/2')
    const c = constraints0(doc).find(c => c.id === 'c_len')
    expect(c!.value).toBe('width/2')
  })

  it('stores an add_constraint expression as typed', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'length', ['entity:Sketch1:line1'], 'width/2')
    const added = constraints0(doc).find(c => c.id.startsWith('c_length'))
    expect(added!.value).toBe('width/2')
  })

  it('ignores a non-finite set_constraint_value', () => {
    const doc = makeSampleDoc()
    applySetConstraintValue(doc, 'Sketch1', 'c_len', NaN)
    const c = constraints0(doc).find(c => c.id === 'c_len')
    expect(c!.value).toBe(10)
  })

  it('keeps an angle constraint value of 22.5 exact', () => {
    const doc = makeSampleDoc()
    // An angle is a pair: one line has no wedge to measure.
    entities0(doc).push({ id: 'line2', kind: 'line' })
    initial0(doc).line2 = [0, 0, 0, 10]
    applyAddConstraint(doc, 'Sketch1', 'angle', ['entity:Sketch1:line1', 'entity:Sketch1:line2'], 22.5)
    const added = constraints0(doc).find(c => c.kind === 'angle')
    expect(added!.value).toBe(22.5)
  })

  it('still ignores a non-finite add_constraint value', () => {
    const doc = makeSampleDoc()
    applyAddConstraint(doc, 'Sketch1', 'length', ['entity:Sketch1:line1'], NaN)
    const added = constraints0(doc).find(c => c.id.startsWith('c_length'))
    // The value is dropped at the boundary, not rounded into the document; the
    // constraint itself is still authored as a value-less dimension.
    expect(added).toBeDefined()
    expect('value' in added!).toBe(false)
  })
})

describe('angle value is the number the label shows', () => {
  // The bug-1 trapezoid corner: the stored directions make theta 135, while the
  // corner drawn inside the slot is its supplement (45). The vertex is (6.5, 0).
  const trapezoidDoc = (constraints: PartConstraint[] = []): PartDoc => ({
    features: [{
      id: 'Sketch1',
      kind: 'sketch',
      initial: { l1: [2.5, 0, 6.5, 0], l2: [6.5, 0, 6, 0.5] },
      entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
      constraints,
    }],
  })
  const angleOf = (doc: PartDoc) => constraints0(doc).find(c => c.kind === 'angle')!

  it('stores a displayed 45 on the trapezoid corner as typed, flagged supplement, with its pos', () => {
    const doc = trapezoidDoc()
    applyAddConstraint(doc, 'Sketch1', 'angle', ['entity:Sketch1:l1', 'entity:Sketch1:l2'], 45)
    const added = angleOf(doc)
    expect(added.value).toBe(45)
    expect(added.supplement).toBe(true)
    expect(added.pos).toBeDefined()
    const geo = computeAngleDimension(
      [2.5, 0], [6.5, 0], [6.5, 0], [6, 0.5],
      added.pos as [number, number],
    )
    expect(geo.isSupplement).toBe(true)
  })

  it('stores a displayed 135 on the same corner as theta, unflagged, with no pos', () => {
    const doc = trapezoidDoc()
    applyAddConstraint(doc, 'Sketch1', 'angle', ['entity:Sketch1:l1', 'entity:Sketch1:l2'], 135)
    const added = angleOf(doc)
    expect(added.value).toBe(135)
    expect(added.supplement).toBeUndefined()
    expect(added.pos).toBeUndefined()
  })

  it('set_constraint_value stores the typed number and leaves the wedge to the flag', () => {
    // The pos points into a supplement wedge, but the row is unflagged: the
    // geometry never re-reads the wedge, so 30 stays 30.
    const doc = trapezoidDoc([{ id: 'c_angle', kind: 'angle', a: '$l1', b: '$l2', value: 135, pos: [-2, 1] }])
    applySetConstraintValue(doc, 'Sketch1', 'c_angle', 30)
    expect(angleOf(doc).value).toBe(30)
    expect(angleOf(doc).supplement).toBeUndefined()
    const flagged = trapezoidDoc([{
      id: 'c_angle', kind: 'angle', a: '$l1', b: '$l2', value: 45, supplement: true, pos: [-2, 1],
    }])
    applySetConstraintValue(flagged, 'Sketch1', 'c_angle', 30)
    expect(angleOf(flagged).value).toBe(30)
    expect(angleOf(flagged).supplement).toBe(true)
  })

  it('set_constraint_pos only moves the label, whatever wedge it lands in', () => {
    const row: PartConstraint = { id: 'c_angle', kind: 'angle', a: '$l1', b: '$l2', value: 135, pos: [2, 1] }
    const doc = trapezoidDoc([{ ...row }])
    applySetConstraintPos(doc, 'Sketch1', 'c_angle', [-2, 1])
    expect(angleOf(doc)).toEqual({ ...row, pos: [-2, 1] })
    applySetConstraintPos(doc, 'Sketch1', 'c_angle', [2, 1])
    expect(angleOf(doc)).toEqual(row)
  })

  it.each([
    [15, 30, undefined],
    [105, 150, true],
    [195, 30, undefined],
    [285, 150, true],
  ])('a placement click at %d degrees authors the number and flag of that wedge', (deg, shown, supplement) => {
    // Lines at 0 and 30 degrees crossing at the origin. The insert carries the
    // number the preview shows, as finalizeDimensionPlacement sends it.
    const end: [number, number] = [10 * Math.cos(Math.PI / 6), 10 * Math.sin(Math.PI / 6)]
    const doc: PartDoc = {
      features: [{
        id: 'Sketch1', kind: 'sketch',
        initial: { a: [0, 0, 10, 0], b: [0, 0, ...end] },
        entities: [{ id: 'a', kind: 'line' }, { id: 'b', kind: 'line' }],
        constraints: [],
      }],
    }
    const sketch = { a: { start: [0, 0], end: [10, 0] }, b: { start: [0, 0], end } } as unknown as Sketch
    const targets = ['entity:Sketch1:a', 'entity:Sketch1:b']
    const rad = deg * Math.PI / 180
    const click: [number, number] = [5 * Math.cos(rad), 5 * Math.sin(rad)]
    const theta = computeNaturalDimensionValue('angle', targets, sketch, 'Sketch1')!
    const value = computeAnglePlacementIsSupplement(targets, sketch, 'Sketch1', click) ? 180 - theta : theta
    applyAddConstraint(doc, 'Sketch1', 'angle', targets, value, click)
    expect(angleOf(doc).value).toBeCloseTo(shown, 6)
    expect(angleOf(doc).supplement).toBe(supplement)
  })

  it('set_constraint_value on a theta-wedge label stores the typed value unchanged', () => {
    const doc: PartDoc = {
      features: [{
        id: 'Sketch1', kind: 'sketch',
        initial: { a: [0, 0, 10, 0], b: [0, 0, 0, 10] },
        entities: [{ id: 'a', kind: 'line' }, { id: 'b', kind: 'line' }],
        constraints: [{ id: 'c_angle', kind: 'angle', a: '$a', b: '$b', value: 90 }],
      }],
    }
    applySetConstraintValue(doc, 'Sketch1', 'c_angle', 40)
    expect(angleOf(doc).value).toBe(40)
  })
})

describe('point_distance value 0', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  const zeroDoc = (): PartDoc => ({
    version: 1,
    kind: 'part',
    features: [{
      id: 'Sketch1',
      kind: 'sketch',
      initial: { pt1: [0, 0], pt2: [1, 0] },
      entities: [{ id: 'pt1', kind: 'point' }, { id: 'pt2', kind: 'point' }],
      constraints: [{ id: 'c_dist', kind: 'point_distance', a: '$pt1', b: '$pt2', value: 5 }],
    }],
  })

  // A zero euclidean distance asks for two coincident points: two equations
  // that one row cannot express, so authoring it would leave the DOF free.
  it('refuses to author a zero euclidean point_distance and names coincident', () => {
    const doc = zeroDoc()
    applyAddConstraint(doc, 'Sketch1', 'point_distance', ['entity:Sketch1:pt1', 'entity:Sketch1:pt2'], 0)
    expect(constraints0(doc).filter(c => c.kind === 'point_distance')).toHaveLength(1)
    expect(warnSpy.mock.calls.flat().join(' ')).toContain('coincident')
  })

  it('refuses a value that rounds to zero on the document grid', () => {
    const doc = zeroDoc()
    applyAddConstraint(doc, 'Sketch1', 'point_distance', ['entity:Sketch1:pt1', 'entity:Sketch1:pt2'], 1e-9)
    expect(constraints0(doc).filter(c => c.kind === 'point_distance')).toHaveLength(1)
  })

  it('refuses to set an existing point_distance to zero and keeps the old value', () => {
    const doc = zeroDoc()
    applySetConstraintValue(doc, 'Sketch1', 'c_dist', 0)
    expect(constraints0(doc).find(c => c.id === 'c_dist')!.value).toBe(5)
    expect(warnSpy.mock.calls.flat().join(' ')).toContain('coincident')
  })

  // The axis kinds keep an analytic row at the kink, so their zero stays
  // authorable.
  it('still authors a zero point_distance_x', () => {
    const doc = zeroDoc()
    applyAddConstraint(doc, 'Sketch1', 'point_distance_x', ['entity:Sketch1:pt1', 'entity:Sketch1:pt2'], 0)
    expect(constraints0(doc).some(c => c.kind === 'point_distance_x' && c.value === 0)).toBe(true)
    expect(warnSpy).not.toHaveBeenCalled()
  })
})
