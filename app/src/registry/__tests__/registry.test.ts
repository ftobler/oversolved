import { describe, it, expect } from 'vitest'
import type { ActiveTool } from '@/types/cad'
import {
  CONSTRAINTS,
  CONSTRAINT_BY_KIND,
  RENDER_KIND_TO_ICON,
  TOOLBAR_CONSTRAINTS,
  CONSTRAINT_SHORTCUTS,
  DIMENSION_RULES,
  dimensionTrigger,
  resolveDimension,
  isDimensionKind,
  constraintOperandArity,
  constraintOperandProblem,
} from '@/registry/constraintRegistry'
import {
  ENTITIES,
  ENTITY_BY_KIND,
  ENTITY_BY_ACTIVE_TOOL,
  ENTITY_SHORTCUTS,
  VERTEX_INDICES,
  ALL_COORD_INDICES,
  entityCoordPairs,
  entityPointKeys,
  entityVertexIndices,
  fitSplineHandlesFromFlags,
  fitSplineVertices,
  getDefaultParams,
} from '@/registry/entityRegistry'
import { VERTEX_POINT_KEYS, isVertexPointKey } from '@/types/vertexKeys'
import { iconUrl } from '@/components/Toolbar/tools/toolUtils'
import { isConstraintKindName } from '@/wasm-kernel/codec'
import { LOWERED_KINDS } from '@/wasm-kernel/partDocToSketches'

// ─── Constraint registry consistency ───

describe('constraintRegistry', () => {
  it('every constraint has a unique kind', () => {
    const kinds = CONSTRAINTS.map(c => c.kind)
    expect(new Set(kinds).size).toBe(kinds.length)
  })

  it('CONSTRAINT_BY_KIND contains all constraints', () => {
    for (const c of CONSTRAINTS) {
      expect(CONSTRAINT_BY_KIND.get(c.kind)).toBe(c)
    }
  })

  it('every shortcut maps to exactly one constraint', () => {
    const shortcuts = CONSTRAINTS.filter(c => c.shortcut).map(c => c.shortcut!)
    expect(new Set(shortcuts).size).toBe(shortcuts.length)
  })

  it('CONSTRAINT_SHORTCUTS derives from registry shortcuts', () => {
    for (const c of CONSTRAINTS) {
      if (c.shortcut) {
        expect(CONSTRAINT_SHORTCUTS.get(c.shortcut)).toBe(`apply_${c.kind}`)
      }
    }
  })

  it('TOOLBAR_CONSTRAINTS includes only constraints with showInToolbar', () => {
    expect(TOOLBAR_CONSTRAINTS.every(c => c.showInToolbar)).toBe(true)
    expect(TOOLBAR_CONSTRAINTS.length).toBe(CONSTRAINTS.filter(c => c.showInToolbar).length)
  })

  it('every toolbar constraint has a toolbarIcon', () => {
    for (const c of TOOLBAR_CONSTRAINTS) {
      // The name has to resolve to a real asset: a typo passes a truthiness
      // check but leaves the toolbar button with a blank image.
      expect(iconUrl(c.toolbarIcon!), c.kind).not.toBe('')
    }
  })

  it('the group holds N whole refs and is reachable from the toolbar', () => {
    const group = CONSTRAINT_BY_KIND.get('group')!
    expect(group).toMatchObject({
      label: 'Group',
      category: 'geometric',
      hasValue: false,
      refPattern: 'targets',
      renderKind: 'symbol_group',
      symbolIcon: 'constraint-group',
      toolbarIcon: 'constraint-group',
      showInToolbar: true,
    })
    // The glyph is a real asset, and the shortcut is unique (checked above).
    expect(iconUrl(group.symbolIcon!)).not.toBe('')
  })

  it('RENDER_KIND_TO_ICON maps every constraint with a symbolIcon', () => {
    for (const c of CONSTRAINTS) {
      if (c.symbolIcon) {
        expect(RENDER_KIND_TO_ICON[c.renderKind]).toBe(c.symbolIcon)
      }
    }
  })

  it('dimensional constraints have hasValue=true', () => {
    for (const c of CONSTRAINTS) {
      if (c.category === 'dimensional') {
        expect(c.hasValue).toBe(true)
      }
    }
  })

  it('geometric constraints have hasValue=false', () => {
    for (const c of CONSTRAINTS) {
      if (c.category === 'geometric') {
        expect(c.hasValue).toBe(false)
      }
    }
  })

  it('isDimensionKind follows the registry category and rejects unknowns', () => {
    for (const c of CONSTRAINTS) {
      expect(isDimensionKind(c.kind)).toBe(c.category === 'dimensional')
    }
    expect(isDimensionKind('not_a_constraint')).toBe(false)
  })

  it('every registry kind reaches the solver as a wire code or a named lowering', () => {
    // A kind with neither shipped inert: `colinear` was declared, drawable and
    // authorable here while the wire table had no code for it and the lowering
    // dropped it without a word. A new document kind must add one or the other.
    const uncovered = CONSTRAINTS
      .filter(c => !isConstraintKindName(c.kind) && !LOWERED_KINDS.has(c.kind))
      .map(c => c.kind)
    expect(uncovered).toEqual([])
  })

  it('every constraint declares a resolvable operand arity', () => {
    // The arity is a registry fact read by the add-time rule, the command, the
    // applier and the solve lowering. An unresolved kind would fall back to the
    // old "at least one" and could store a pair row the solver cannot read, so
    // the table must stay complete.
    for (const c of CONSTRAINTS) {
      expect(constraintOperandArity(c.kind), c.kind).not.toBeNull()
      expect(['one', 'pair', 'one_or_pair', 'own'], c.kind).toContain(c.operands)
    }
    // The sugar kinds are not registry constraints and own their shapes.
    expect(constraintOperandArity('ngon')).toBeNull()
    expect(constraintOperandProblem('ngon', 0)).toBeNull()
  })
})

// ─── Dimension tool rules ───

describe('dimension rules', () => {
  it('every rule references a valid constraint kind', () => {
    for (const r of DIMENSION_RULES) {
      expect(CONSTRAINT_BY_KIND.has(r.constraintKind)).toBe(true)
    }
  })

  it('resolveDimension single pick: arc → radius, circle → diameter, line → length', () => {
    expect(resolveDimension([{ isVertex: false, target: 'E1', entityKind: 'arc' }]))
      .toEqual({ constraintKind: 'radius' })
    expect(resolveDimension([{ isVertex: false, target: 'E2', entityKind: 'circle' }]))
      .toEqual({ constraintKind: 'diameter' })
    expect(resolveDimension([{ isVertex: false, target: 'L1', entityKind: 'line' }]))
      .toEqual({ constraintKind: 'length' })
  })

  it('dimensionTrigger names the rule trigger every resolveDimension answer comes from', () => {
    const line = (target: string) => ({ isVertex: false, target, entityKind: 'line' })
    const curve = (target: string, entityKind: 'arc' | 'circle') => ({ isVertex: false, target, entityKind })
    const vertex = (target: string) => ({ isVertex: true, target })
    expect(dimensionTrigger([line('L1')])).toEqual({ type: 'single_entity', entityKind: 'line' })
    expect(dimensionTrigger([vertex('V1')])).toBeNull()
    expect(dimensionTrigger([line('L1'), line('L1')])).toEqual({ type: 'single_entity', entityKind: 'line' })
    expect(dimensionTrigger([vertex('V1'), vertex('V2')])).toEqual({ type: 'two_vertices' })
    expect(dimensionTrigger([line('L1'), line('L2')])).toEqual({ type: 'two_lines' })
    expect(dimensionTrigger([curve('A1', 'arc'), curve('C1', 'circle')])).toEqual({ type: 'two_curves' })
    expect(dimensionTrigger([line('L1'), curve('C1', 'circle')])).toEqual({ type: 'two_entities' })
    expect(dimensionTrigger([vertex('V1'), line('L1')])).toEqual({ type: 'mixed' })
    expect(dimensionTrigger([curve('C1', 'circle'), vertex('V1')])).toEqual({ type: 'point_and_curve' })
    expect(dimensionTrigger([])).toBeNull()
    // Each trigger maps to its own rule's kind.
    for (const rule of DIMENSION_RULES) {
      const picks = {
        single_entity: [curve('X', 'arc')],
        two_vertices: [vertex('V1'), vertex('V2')],
        two_lines: [line('L1'), line('L2')],
        two_curves: [curve('A1', 'arc'), curve('A2', 'arc')],
        two_entities: [line('L1'), curve('C1', 'circle')],
        mixed: [vertex('V1'), line('L1')],
        point_and_curve: [vertex('V1'), curve('C1', 'circle')],
      }[rule.trigger.type]
      if (rule.trigger.type === 'single_entity') {
        const single = [{ isVertex: false, target: 'X', entityKind: rule.trigger.entityKind }]
        expect(resolveDimension(single)).toEqual({ constraintKind: rule.constraintKind })
      } else {
        expect(resolveDimension(picks)).toEqual({ constraintKind: rule.constraintKind })
      }
    }
  })

  it('resolveDimension single pick: vertex or unknown returns null', () => {
    expect(resolveDimension([{ isVertex: true, target: 'V1' }])).toBeNull()
    expect(resolveDimension([{ isVertex: false, target: 'X', entityKind: 'point' }]))
      .toBeNull()
    expect(resolveDimension([{ isVertex: false, target: 'X', entityKind: null }]))
      .toBeNull()
  })

  it('resolveDimension two picks: same line clicked twice → length', () => {
    const pick = { isVertex: false, target: 'L1', entityKind: 'line' as const }
    expect(resolveDimension([pick, pick])).toEqual({ constraintKind: 'length' })
  })

  it('resolveDimension two picks: same arc/circle clicked twice → single-entity dim', () => {
    // A pair dim between an entity and itself is degenerate; same-target picks
    // resolve to the entity's own dim, not a distance.
    const arc = { isVertex: false, target: 'A1', entityKind: 'arc' as const }
    expect(resolveDimension([arc, arc])).toEqual({ constraintKind: 'radius' })
    const circle = { isVertex: false, target: 'C1', entityKind: 'circle' as const }
    expect(resolveDimension([circle, circle])).toEqual({ constraintKind: 'diameter' })
  })

  it('resolveDimension two picks: vertex+vertex → point_distance', () => {
    expect(resolveDimension([
      { isVertex: true, target: 'V1' },
      { isVertex: true, target: 'V2' },
    ])).toEqual({ constraintKind: 'point_distance' })
  })

  it('resolveDimension two picks: two different lines → angle (no sketch)', () => {
    expect(resolveDimension([
      { isVertex: false, target: 'L1', entityKind: 'line' },
      { isVertex: false, target: 'L2', entityKind: 'line' },
    ])).toEqual({ constraintKind: 'angle' })
  })

  it('resolveDimension two picks: two non-parallel lines (with sketch) → angle', () => {
    const sketch = {
      L1: { start: [0, 0] as [number, number], end: [10, 0] as [number, number] },
      L2: { start: [0, 0] as [number, number], end: [0, 10] as [number, number] },
    }
    expect(resolveDimension(
      [
        { isVertex: false, target: 'entity:S1:L1', entityKind: 'line' },
        { isVertex: false, target: 'entity:S1:L2', entityKind: 'line' },
      ],
      sketch,
      'S1',
    )).toEqual({ constraintKind: 'angle' })
  })

  it('resolveDimension two picks: two parallel lines (with sketch) → line_distance', () => {
    // Two horizontal lines on different y -- parallel -> distance, not angle.
    const sketch = {
      L1: { start: [0, 0] as [number, number], end: [10, 0] as [number, number] },
      L2: { start: [0, 5] as [number, number], end: [10, 5] as [number, number] },
    }
    expect(resolveDimension(
      [
        { isVertex: false, target: 'entity:S1:L1', entityKind: 'line' },
        { isVertex: false, target: 'entity:S1:L2', entityKind: 'line' },
      ],
      sketch,
      'S1',
    )).toEqual({ constraintKind: 'line_distance' })
  })

  it('resolveDimension two picks: anti-parallel lines (with sketch) → line_distance', () => {
    // Same direction but reversed -- still parallel (just opposite orientation).
    const sketch = {
      L1: { start: [0, 0] as [number, number], end: [10, 0] as [number, number] },
      L2: { start: [10, 5] as [number, number], end: [0, 5] as [number, number] },
    }
    expect(resolveDimension(
      [
        { isVertex: false, target: 'entity:S1:L1', entityKind: 'line' },
        { isVertex: false, target: 'entity:S1:L2', entityKind: 'line' },
      ],
      sketch,
      'S1',
    )).toEqual({ constraintKind: 'line_distance' })
  })

  it('resolveDimension two picks: two circles/arcs → point_distance between the rims', () => {
    expect(resolveDimension([
      { isVertex: false, target: 'A1', entityKind: 'arc' },
      { isVertex: false, target: 'C1', entityKind: 'circle' },
    ])).toEqual({ constraintKind: 'point_distance' })
    expect(resolveDimension([
      { isVertex: false, target: 'C1', entityKind: 'circle' },
      { isVertex: false, target: 'C2', entityKind: 'circle' },
    ])).toEqual({ constraintKind: 'point_distance' })
  })

  it('resolveDimension two picks: a line and a curve → line_distance', () => {
    expect(resolveDimension([
      { isVertex: false, target: 'L1', entityKind: 'line' },
      { isVertex: false, target: 'C1', entityKind: 'circle' },
    ])).toEqual({ constraintKind: 'line_distance' })
  })

  it.each(['circle', 'arc'])('resolveDimension two picks: a point and a %s → point_distance', entityKind => {
    const round = { isVertex: false, target: 'C1', entityKind }
    // An edge seen end-on is projected to a point entity, not a vertex.
    for (const point of [{ isVertex: true, target: 'V1' }, { isVertex: false, target: 'P1', entityKind: 'point' }]) {
      expect(resolveDimension([point, round])).toEqual({ constraintKind: 'point_distance' })
      expect(resolveDimension([round, point])).toEqual({ constraintKind: 'point_distance' })
    }
  })

  it('resolveDimension two picks: two point entities → point_distance, a point entity and a line → line_distance', () => {
    const point = (target: string) => ({ isVertex: false, target, entityKind: 'point' })
    expect(resolveDimension([point('P1'), point('P2')])).toEqual({ constraintKind: 'point_distance' })
    expect(resolveDimension([point('P1'), { isVertex: false, target: 'L1', entityKind: 'line' }]))
      .toEqual({ constraintKind: 'line_distance' })
  })

  it.each([
    ['a point and a spline', { isVertex: true, target: 'V1' }, 'spline'],
    ['a point and a fit spline', { isVertex: true, target: 'V1' }, 'fit_spline'],
    ['a point and an ellipse', { isVertex: true, target: 'V1' }, 'ellipse'],
    ['a line and an ellipse', { isVertex: false, target: 'L1', entityKind: 'line' }, 'ellipse'],
    ['a circle and an ellipse', { isVertex: false, target: 'C1', entityKind: 'circle' }, 'ellipse'],
  ])('resolveDimension two picks: %s have no dimension', (_name, first, entityKind) => {
    const second = { isVertex: false, target: 'X1', entityKind }
    expect(resolveDimension([first, second])).toBeNull()
    expect(resolveDimension([second, first])).toBeNull()
  })

  it('resolveDimension two picks: vertex+line → line_distance', () => {
    expect(resolveDimension([
      { isVertex: true, target: 'V1' },
      { isVertex: false, target: 'L1', entityKind: 'line' },
    ])).toEqual({ constraintKind: 'line_distance' })
  })

  it('resolveDimension two picks: same target but null entityKind falls through (bug guard)', () => {
    // Mirrors DimensionTool null-entityKind bug guard: not 'line'+'line' so the
    // same-target shortcut is skipped and we fall through to two_entities.
    const pick = { isVertex: false, target: 'L1', entityKind: null }
    expect(resolveDimension([pick, pick])).toEqual({ constraintKind: 'line_distance' })
  })

  it('resolveDimension returns null outside the 1 or 2 pick contract', () => {
    const line = { isVertex: false, target: 'L1', entityKind: 'line' }
    expect(resolveDimension([])).toBeNull()
    expect(resolveDimension([line, line, line])).toBeNull()
  })

  it('resolveDimension two picks: same entity of a kind with no single-entity dim resolves to nothing', () => {
    // A repeated pick of a point entity is not a pair dimension and has no
    // single-entity dimension either, so the resolver yields no constraint
    // rather than falling through to a bogus distance.
    const point = { isVertex: false, target: 'P1', entityKind: 'point' }
    expect(resolveDimension([point, point])).toBeNull()
  })

  it('resolveDimension treats a malformed or non-entity target as not parallel', () => {
    // The parallel check is best-effort: a target that is a vertex selection or
    // cannot be parsed at all must not throw, it just falls back to angle.
    const sketch = { L2: { start: [0, 0], end: [10, 0] } }
    expect(resolveDimension([
      { isVertex: false, target: 'vertex:S1:V1', entityKind: 'line' },
      { isVertex: false, target: 'entity:S1:L2', entityKind: 'line' },
    ], sketch)).toEqual({ constraintKind: 'angle' })
    expect(resolveDimension([
      { isVertex: false, target: 'not a selection id', entityKind: 'line' },
      { isVertex: false, target: 'entity:S1:L2', entityKind: 'line' },
    ], sketch)).toEqual({ constraintKind: 'angle' })
  })

  it('resolveDimension falls back to angle when a sketch entity has no line geometry', () => {
    // The sketch lookup can yield null or a non-object; neither may crash the
    // parallel check, both must degrade to the pair default.
    const malformed = { L1: null, L2: 'not an entity' }
    expect(resolveDimension([
      { isVertex: false, target: 'entity:S1:L1', entityKind: 'line' },
      { isVertex: false, target: 'entity:S1:L2', entityKind: 'line' },
    ], malformed)).toEqual({ constraintKind: 'angle' })
  })
})

// ─── Entity registry consistency ───

describe('entityRegistry', () => {
  it('every entity has a unique kind', () => {
    const kinds = ENTITIES.map(e => e.kind)
    expect(new Set(kinds).size).toBe(kinds.length)
  })

  it('every entity declares whether it closes an area on its own', () => {
    // A profile pick reads this fact: a `never` kind is refused at the chip so
    // the build cannot be the first to reject it. A new kind has to state it.
    for (const e of ENTITIES) {
      expect(['always', 'never', 'maybe'], e.kind).toContain(e.closesAlone)
    }
  })

  it('ENTITY_BY_KIND contains all entities', () => {
    for (const e of ENTITIES) {
      expect(ENTITY_BY_KIND.get(e.kind)).toBe(e)
    }
  })

  it('defaultParams length matches paramCount', () => {
    for (const e of ENTITIES) {
      expect(e.defaultParams.length).toBe(e.paramCount)
    }
  })

  it('vertex indices are within param bounds', () => {
    for (const e of ENTITIES) {
      for (const v of e.vertices) {
        expect(v.indices[0]).toBeLessThan(e.paramCount)
        expect(v.indices[1]).toBeLessThan(e.paramCount)
      }
    }
  })

  it('coordPairs indices are within param bounds', () => {
    for (const e of ENTITIES) {
      for (const [xi, yi] of e.coordPairs) {
        expect(xi).toBeLessThan(e.paramCount)
        expect(yi).toBeLessThan(e.paramCount)
      }
    }
  })

  it('VERTEX_INDICES matches entity vertex definitions', () => {
    for (const e of ENTITIES) {
      const vi = VERTEX_INDICES[e.kind]
      expect(vi).toBeDefined()
      for (const v of e.vertices) {
        expect(vi[v.key]).toEqual(v.indices)
      }
    }
  })

  it('ALL_COORD_INDICES matches entity coordPairs', () => {
    for (const e of ENTITIES) {
      expect(ALL_COORD_INDICES[e.kind]).toEqual(e.coordPairs)
    }
  })

  it('getDefaultParams returns correct defaults', () => {
    expect(getDefaultParams('line')).toEqual([0, 0, 0, 0])
    expect(getDefaultParams('circle')).toEqual([0, 0, 0])
    expect(getDefaultParams('arc')).toEqual([0, 0, 0, 0, 0])
    expect(getDefaultParams('point')).toEqual([0, 0])
    expect(getDefaultParams('ellipse')).toEqual([0, 0, 0, 0, 0])
    expect(getDefaultParams('unknown')).toEqual([])
  })

  it('registers the ellipse entity with 5 params and a center vertex', () => {
    const el = ENTITY_BY_KIND.get('ellipse')
    expect(el).toBeDefined()
    expect(el!.paramCount).toBe(5)
    expect(el!.activeTool).toBe('ellipse')
    expect(el!.showInToolbar).toBe(true)
    expect(el!.toolbarIcon).toBe('toolbar-ellipse')
    expect(el!.vertices.map(v => v.key)).toEqual(['center'])
    expect(VERTEX_INDICES['ellipse'].center).toEqual([0, 1])
  })

  it('every toolbar entity has toolbarIcon and activeTool', () => {
    for (const e of ENTITIES.filter(e => e.showInToolbar)) {
      // The icon name must resolve to a real asset, or EntityTools renders it blank.
      expect(iconUrl(e.toolbarIcon!), e.kind).not.toBe('')
      expect(e.activeTool).toBeTruthy()
    }
  })

  it('ENTITY_BY_ACTIVE_TOOL maps every activeTool to its definition', () => {
    for (const e of ENTITIES) {
      if (e.activeTool) {
        expect(ENTITY_BY_ACTIVE_TOOL.get(e.activeTool)).toBe(e)
      }
    }
  })

  it('ENTITY_BY_ACTIVE_TOOL has no entries for entities without activeTool', () => {
    const toolValues = new Set(ENTITIES.filter(e => e.activeTool).map(e => e.activeTool!))
    for (const key of ENTITY_BY_ACTIVE_TOOL.keys()) {
      expect(toolValues.has(key as Exclude<ActiveTool, null>)).toBe(true)
    }
  })

  it('every ENTITY_SHORTCUTS command resolves to an entity via ENTITY_BY_ACTIVE_TOOL', () => {
    for (const [, command] of ENTITY_SHORTCUTS) {
      const activeTool = command.replace(/^set_tool_/, '')
      expect(
        ENTITY_BY_ACTIVE_TOOL.has(activeTool),
        `no entity found for activeTool "${activeTool}" (command "${command}")`
      ).toBe(true)
    }
  })
})

// ─── Entity registry shortcuts ───

describe('entityRegistry shortcuts', () => {
  it('every shortcut maps to exactly one entity', () => {
    const shortcuts = ENTITIES.filter(e => e.shortcut).map(e => e.shortcut!)
    expect(new Set(shortcuts).size).toBe(shortcuts.length)
  })

  it('ENTITY_SHORTCUTS derives correct command names', () => {
    for (const e of ENTITIES) {
      if (e.shortcut) {
        expect(ENTITY_SHORTCUTS.get(e.shortcut)).toBe('set_tool_' + e.activeTool)
      }
    }
  })

  it('ENTITY_SHORTCUTS has an entry for each entity with a shortcut', () => {
    const entitiesWithShortcut = ENTITIES.filter(e => e.shortcut)
    expect(ENTITY_SHORTCUTS.size).toBe(entitiesWithShortcut.length)
  })

  it('entity shortcuts do not conflict with constraint shortcuts', () => {
    for (const key of ENTITY_SHORTCUTS.keys()) {
      expect(CONSTRAINT_SHORTCUTS.has(key)).toBe(false)
    }
  })
})

// ─── Variable-size entity lookups ───

describe('fit spline instance layout', () => {
  it('derives start/fit<k>/end/c1/c2 from the authored block', () => {
    const { vertices, coordPairs } = fitSplineVertices(4, 'both')
    expect(vertices.map(v => v.key)).toEqual(['start', 'fit1', 'fit2', 'end', 'c1', 'c2'])
    expect(vertices.map(v => v.indices)).toEqual([[0, 1], [2, 3], [4, 5], [6, 7], [8, 9], [10, 11]])
    expect(coordPairs).toHaveLength(6)

    // The instance-aware lookup is what the drag path reads: the same keys for
    // the 12-scalar block (4 points + 2 handles).
    expect(entityVertexIndices('fit_spline', 12, 'both')).toEqual(
      Object.fromEntries(vertices.map(v => [v.key, v.indices])),
    )
    expect(entityCoordPairs('fit_spline', 12, 'both')).toEqual(coordPairs)
  })

  it('maps the wire flag bits to the handles the block carries', () => {
    expect(fitSplineHandlesFromFlags(0)).toBeUndefined()
    expect(fitSplineHandlesFromFlags(1)).toBe('start')
    expect(fitSplineHandlesFromFlags(2)).toBe('end')
    expect(fitSplineHandlesFromFlags(3)).toBe('both')
  })

  it('keeps the static kinds on their registry rows', () => {
    expect(entityVertexIndices('line')).toBe(VERTEX_INDICES['line'])
    expect(entityCoordPairs('line')).toBe(ALL_COORD_INDICES['line'])
  })

  it('returns undefined for an unknown kind or a malformed fit block', () => {
    expect(entityVertexIndices('unknown')).toBeUndefined()
    expect(entityCoordPairs('unknown')).toBeUndefined()
    expect(entityVertexIndices('fit_spline', 11, 'both')).toBeUndefined()
    expect(entityCoordPairs('fit_spline', 4, 'both')).toBeUndefined()
  })
})

describe('constraint point keys', () => {
  it('lists the keys a constraint may name on each kind', () => {
    expect([...entityPointKeys('line')!]).toEqual(['start', 'end'])
    expect(entityPointKeys('circle')!.has('center')).toBe(true)
    expect(entityPointKeys('arc')!.has('start')).toBe(true)
    expect(entityPointKeys('arc')!.has('end')).toBe(true)
    expect(entityPointKeys('ellipse')!.has('major1')).toBe(true)
    expect(entityPointKeys('ellipse')!.has('minor2')).toBe(true)
    expect(entityPointKeys('spline')!.has('c1')).toBe(true)
    expect(entityPointKeys('point')!.has('xy')).toBe(true)
    // A fit spline's interior points come from the authored block.
    expect(entityPointKeys('fit_spline', 6)).toEqual(new Set(['start', 'fit1', 'end']))
    expect(entityPointKeys('fit_spline', 12, 'both')!.has('fit2')).toBe(true)
  })

  it('only names keys the ref parser and the wire table accept', () => {
    for (const kind of ['line', 'circle', 'arc', 'ellipse', 'spline', 'point']) {
      for (const key of entityPointKeys(kind)!) expect(VERTEX_POINT_KEYS).toContain(key)
    }
    for (const key of entityPointKeys('fit_spline', 12, 'both')!) expect(isVertexPointKey(key)).toBe(true)
  })

  it('returns undefined for a kind or block it cannot describe', () => {
    expect(entityPointKeys('unknown')).toBeUndefined()
    expect(entityPointKeys('fit_spline', 11, 'both')).toBeUndefined()
  })
})
