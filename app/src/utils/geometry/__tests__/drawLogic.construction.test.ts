import { describe, it, expect } from 'vitest'
import { computeDrawClick, type DrawSnapState } from '@/utils/geometry/drawLogic'
import { computeDrawFinish } from '@/utils/geometry/drawFinish'
import { ELLIPSE_MINOR_RATIO } from '@/utils/geometry/drawGeometry'
import type { Entity, Mutation } from '@/types/cad'

const FEATURE = 'S1'
const newId = () => 'ID'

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

function draw(
  tool: string,
  points: [number, number][],
  raw: [number, number],
  construction: boolean,
  snap: DrawSnapState = emptySnap(),
  otherSketches?: Record<string, Record<string, Entity>>,
): Mutation[] {
  return computeDrawClick(
    tool, points, raw, snap, FEATURE, newId, undefined, otherSketches, undefined, construction,
  ).mutations
}

type AddMutation = Extract<
  Mutation,
  {
    type:
      | 'add_entity'
      | 'add_entity_with_constraint'
      | 'add_three_point_arc'
      | 'add_rect'
      | 'add_center_rect'
      | 'add_ngon'
      | 'add_projected_entity'
  }
>

function isAdd(mutation: Mutation): mutation is AddMutation {
  return mutation.type === 'add_entity'
    || mutation.type === 'add_entity_with_constraint'
    || mutation.type === 'add_three_point_arc'
    || mutation.type === 'add_rect'
    || mutation.type === 'add_center_rect'
    || mutation.type === 'add_ngon'
    || mutation.type === 'add_projected_entity'
}

function addConstruction(mutation: Mutation): Mutation {
  return isAdd(mutation) ? { ...mutation, construction: true } as Mutation : mutation
}

describe('draw construction flag', () => {
  it('leaves every tool byte-identical when the option is off', () => {
    const ellipseParams = [0, 0, 3, 3 * ELLIPSE_MINOR_RATIO, 0]
    const cases: Array<{
      name: string
      run: () => Mutation[]
      expected: Mutation[]
    }> = [
      {
        name: 'point',
        run: () => draw('point', [], [3, 4], false),
        expected: [{ type: 'add_entity', featureId: FEATURE, kind: 'point', params: [3, 4] }],
      },
      {
        name: 'line',
        run: () => draw('line', [[0, 0]], [5, 5], false),
        expected: [{ type: 'add_entity', featureId: FEATURE, kind: 'line', params: [0, 0, 5, 5], entityId: 'ID' }],
      },
      {
        name: 'circle',
        run: () => draw('circle', [[0, 0]], [3, 4], false),
        expected: [{ type: 'add_entity', featureId: FEATURE, kind: 'circle', params: [0, 0, 5], entityId: 'ID' }],
      },
      {
        name: 'ellipse',
        run: () => draw('ellipse', [[0, 0]], [3, 0], false),
        expected: [{ type: 'add_entity', featureId: FEATURE, kind: 'ellipse', params: ellipseParams, entityId: 'ID' }],
      },
      {
        name: 'spline',
        run: () => draw('spline', [[0, 0], [1, 3], [3, 3]], [4, 0], false),
        expected: [{ type: 'add_entity', featureId: FEATURE, kind: 'spline', params: [0, 0, 1, 3, 3, 3, 4, 0], entityId: 'ID' }],
      },
      {
        name: 'fit_spline finish',
        run: () => computeDrawFinish('fit_spline', [[0, 0], [5, 5]], [null, null], FEATURE, newId, undefined, false).mutations,
        expected: [{ type: 'add_entity', featureId: FEATURE, kind: 'fit_spline', params: [0, 0, 5, 5], entityId: 'ID' }],
      },
      {
        name: 'fit_spline close click',
        run: () => draw('fit_spline', [[0, 0], [5, 5]], [0, 0], false),
        expected: [{
          type: 'add_entity', featureId: FEATURE, kind: 'fit_spline',
          params: [0, 0, 5, 5, 0, 0], entityId: 'ID',
        }],
      },
      {
        name: 'arc',
        run: () => draw('arc', [[0, 0], [10, 0]], [5, 5], false),
        expected: [{
          type: 'add_three_point_arc', featureId: FEATURE,
          start: [0, 0], end: [10, 0], through: [5, 5],
          startRef: null, endRef: null, entityId: 'ID',
        }],
      },
      {
        name: 'rect',
        run: () => draw('rect', [[0, 0]], [5, 3], false),
        expected: [{
          type: 'add_rect', featureId: FEATURE, p0: [0, 0], p1: [5, 3], p0Ref: null, p1Ref: null,
        }],
      },
      {
        name: 'center rect',
        run: () => draw('center_rect', [[0, 0]], [3, 2], false),
        expected: [{
          type: 'add_center_rect', featureId: FEATURE, center: [0, 0], corner: [3, 2],
          centerRef: null, cornerRef: null,
        }],
      },
      {
        name: 'ngon',
        run: () => draw('ngon', [[0, 0]], [5, 0], false, { ...emptySnap(), ngonSides: 6 }),
        expected: [{
          type: 'add_ngon', featureId: FEATURE, center: [0, 0], corner: [5, 0], sides: 6,
          centerRef: null, cornerRef: null,
        }],
      },
      {
        name: 'project',
        run: () => draw('project', [], [0, 0], false,
          { ...emptySnap(), hoveredSelectionId: 'entity:S2:L1' },
          { S2: { L1: { start: [0, 0], end: [5, 0] } as Entity } }),
        expected: [{ type: 'add_projected_entity', featureId: FEATURE, kind: 'line', source: '@S2/L1' }],
      },
    ]
    for (const entry of cases) {
      const mutations = entry.run()
      expect(mutations, entry.name).toEqual(entry.expected)
      for (const mutation of mutations) {
        expect('construction' in mutation, entry.name).toBe(false)
      }
    }
  })

  it('marks every add a draw tool emits when the option is on', () => {
    const cases: Array<{ name: string; flagged: () => Mutation[]; plain: () => Mutation[] }> = [
      { name: 'point', flagged: () => draw('point', [], [3, 4], true), plain: () => draw('point', [], [3, 4], false) },
      { name: 'line', flagged: () => draw('line', [[0, 0]], [5, 5], true), plain: () => draw('line', [[0, 0]], [5, 5], false) },
      { name: 'circle', flagged: () => draw('circle', [[0, 0]], [3, 4], true), plain: () => draw('circle', [[0, 0]], [3, 4], false) },
      { name: 'ellipse', flagged: () => draw('ellipse', [[0, 0]], [3, 0], true), plain: () => draw('ellipse', [[0, 0]], [3, 0], false) },
      {
        name: 'spline',
        flagged: () => draw('spline', [[0, 0], [1, 3], [3, 3]], [4, 0], true),
        plain: () => draw('spline', [[0, 0], [1, 3], [3, 3]], [4, 0], false),
      },
      {
        name: 'fit_spline finish',
        flagged: () => computeDrawFinish('fit_spline', [[0, 0], [5, 5]], [null, null], FEATURE, newId, undefined, true).mutations,
        plain: () => computeDrawFinish('fit_spline', [[0, 0], [5, 5]], [null, null], FEATURE, newId, undefined, false).mutations,
      },
      {
        name: 'fit_spline close click',
        flagged: () => draw('fit_spline', [[0, 0], [5, 5]], [0, 0], true),
        plain: () => draw('fit_spline', [[0, 0], [5, 5]], [0, 0], false),
      },
      {
        name: 'arc',
        flagged: () => draw('arc', [[0, 0], [10, 0]], [5, 5], true),
        plain: () => draw('arc', [[0, 0], [10, 0]], [5, 5], false),
      },
      { name: 'rect', flagged: () => draw('rect', [[0, 0]], [5, 3], true), plain: () => draw('rect', [[0, 0]], [5, 3], false) },
      {
        name: 'center rect',
        flagged: () => draw('center_rect', [[0, 0]], [3, 2], true),
        plain: () => draw('center_rect', [[0, 0]], [3, 2], false),
      },
      {
        name: 'ngon',
        flagged: () => draw('ngon', [[0, 0]], [5, 0], true, { ...emptySnap(), ngonSides: 6 }),
        plain: () => draw('ngon', [[0, 0]], [5, 0], false, { ...emptySnap(), ngonSides: 6 }),
      },
      {
        name: 'project',
        flagged: () => draw('project', [], [0, 0], true,
          { ...emptySnap(), hoveredSelectionId: 'entity:S2:L1' },
          { S2: { L1: { start: [0, 0], end: [5, 0] } as Entity } }),
        plain: () => draw('project', [], [0, 0], false,
          { ...emptySnap(), hoveredSelectionId: 'entity:S2:L1' },
          { S2: { L1: { start: [0, 0], end: [5, 0] } as Entity } }),
      },
    ]
    for (const entry of cases) {
      const plain = entry.plain()
      const flagged = entry.flagged()
      expect(flagged, entry.name).toEqual(plain.map(addConstruction))
      for (const mutation of flagged) {
        if (isAdd(mutation)) expect(mutation.construction, entry.name).toBe(true)
        else expect('construction' in mutation, entry.name).toBe(false)
      }
    }
  })

  it('marks a snapped entity add and leaves its companion constraint untouched', () => {
    const snap = onVertex('vertex:S1:L1:end', [5, 0])
    const plain = draw('point', [], [5, 0], false, snap)
    expect(plain).toEqual([{
      type: 'add_entity_with_constraint', featureId: FEATURE, kind: 'point', params: [5, 0],
      vertexKey: 'xy', snapVertexId: 'vertex:S1:L1:end', constraintKind: 'coincident',
    }])
    const flagged = draw('point', [], [5, 0], true, snap)
    expect(flagged).toEqual([{ ...plain[0], construction: true }])

    // A line snapped at both ends emits the start pin on the add and an
    // explicit end coincident; only the add carries the flag.
    const lineSnap = onVertex('vertex:S1:L1:end', [5, 5])
    lineSnap.drawSnapRefs = ['vertex:S1:L1:start']
    const lineFlagged = draw('line', [[0, 0]], [5, 5], true, lineSnap)
    expect(lineFlagged.length).toBeGreaterThan(1)
    expect(lineFlagged[0]).toMatchObject({ type: 'add_entity_with_constraint', construction: true })
    for (const mutation of lineFlagged.slice(1)) {
      expect(mutation.type).toBe('add_constraint')
      expect('construction' in mutation).toBe(false)
    }
  })

  it('marks a snapped circle centre add', () => {
    const snap = emptySnap()
    snap.drawSnapRefs = ['vertex:S1:L1:end']
    const flagged = draw('circle', [[0, 0]], [3, 0], true, snap)
    expect(flagged[0]).toMatchObject({
      type: 'add_entity_with_constraint',
      kind: 'circle',
      vertexKey: 'center',
      constraintKind: 'coincident',
      construction: true,
    })
    const plain = draw('circle', [[0, 0]], [3, 0], false, snap)
    expect(plain[0]).not.toHaveProperty('construction')
  })
})
