import { describe, it, expect } from 'vitest'
import { evalExpr, evalFeatureParams, laterVariableRef, exprRefusal, EXPR_FIELDS_BY_KIND } from '../evalExpr'

describe('evalExpr', () => {
  it('returns a plain number string via the fast path', () => {
    expect(evalExpr('42')).toBe(42)
    expect(evalExpr('  42  ')).toBe(42)
  })

  it('evaluates simple arithmetic', () => {
    expect(evalExpr('2+2')).toBe(4)
  })

  it('resolves variables from context', () => {
    expect(evalExpr('width+10', { width: 5 })).toBe(15)
  })

  it('evaluates nested functions', () => {
    expect(evalExpr('sqrt(16)*3')).toBe(12)
  })

  it('knows mathjs constants', () => {
    expect(evalExpr('pi*2')).toBeCloseTo(6.283185, 4)
  })

  it('returns NaN for an empty string', () => {
    expect(evalExpr('')).toBeNaN()
    expect(evalExpr('   ')).toBeNaN()
  })

  it('returns NaN for invalid syntax', () => {
    expect(evalExpr('2+/')).toBeNaN()
  })

  it('rejects division by zero (Infinity)', () => {
    expect(evalExpr('1/0')).toBeNaN()
  })

  it('returns NaN for an unknown variable', () => {
    expect(evalExpr('x+1', {})).toBeNaN()
  })

  it('rejects non-numeric results (matrix)', () => {
    expect(evalExpr('[1,2]')).toBeNaN()
  })

  it('returns NaN for a non-numeric string', () => {
    expect(evalExpr('hello')).toBeNaN()
  })

  it('handles negative numbers', () => {
    expect(evalExpr('-5+3')).toBe(-2)
    expect(evalExpr('-5')).toBe(-5)
  })

  it('handles decimals', () => {
    expect(evalExpr('2.5*4')).toBe(10)
    expect(evalExpr('2.5')).toBe(2.5)
  })
})

describe('evalFeatureParams', () => {
  it('evaluates a string field', () => {
    const sub: Record<string, unknown> = { distance: '10+5' }
    evalFeatureParams(sub, ['distance'])
    expect(sub.distance).toBe(15)
  })

  it('leaves a number field unchanged', () => {
    const sub: Record<string, unknown> = { distance: 15 }
    evalFeatureParams(sub, ['distance'])
    expect(sub.distance).toBe(15)
  })

  it('resolves against context', () => {
    const sub: Record<string, unknown> = { distance: 'width*2' }
    evalFeatureParams(sub, ['distance'], { width: 6 })
    expect(sub.distance).toBe(12)
  })

  it('sets a <key>_error and keeps the string on failure', () => {
    const sub: Record<string, unknown> = { distance: '2+/' }
    evalFeatureParams(sub, ['distance'])
    expect(sub.distance).toBe('2+/')
    expect(sub.distance_error).toBe('Cannot evaluate "2+/"')
  })

  it('handles mixed string and number fields', () => {
    const sub: Record<string, unknown> = { count_x: '2+1', count_y: 4 }
    evalFeatureParams(sub, ['count_x', 'count_y'])
    expect(sub.count_x).toBe(3)
    expect(sub.count_y).toBe(4)
  })

  it('ignores absent fields', () => {
    const sub: Record<string, unknown> = {}
    evalFeatureParams(sub, ['distance'])
    expect(sub.distance).toBeUndefined()
  })

  it('lists and evaluates the shell thickness expression', () => {
    expect(EXPR_FIELDS_BY_KIND.shell).toEqual(['thickness'])
    const sub: Record<string, unknown> = { thickness: 'wall' }
    evalFeatureParams(sub, EXPR_FIELDS_BY_KIND.shell, { wall: 2.5 })
    expect(sub.thickness).toBe(2.5)
  })

  it('lists and evaluates both chamfer legs', () => {
    expect(EXPR_FIELDS_BY_KIND.chamfer).toEqual(['distance', 'angle', 'distance2'])
    const sub: Record<string, unknown> = { kind: 'two_distance', distance: 'w', distance2: 'w / 2', angle: 30 }
    evalFeatureParams(sub, EXPR_FIELDS_BY_KIND.chamfer, { w: 4 })
    expect(sub.distance).toBe(4)
    expect(sub.distance2).toBe(2)
    expect(sub.angle).toBe(30)
  })

  it('lists and evaluates the move-face distance expression to a signed number', () => {
    expect(EXPR_FIELDS_BY_KIND.move_face).toEqual(['distance'])
    const sub: Record<string, unknown> = { distance: '2*h' }
    evalFeatureParams(sub, EXPR_FIELDS_BY_KIND.move_face, { h: -3 })
    expect(sub.distance).toBe(-6)
  })

  it('lists and evaluates the plane numeric fields, rotation_angle among them', () => {
    // The origin_rotation turn is numeric like offset/angle/rotation, so the
    // solve evaluates its expression before the plane leaf sees it.
    expect(EXPR_FIELDS_BY_KIND.plane).toEqual(['offset', 'angle', 'rotation', 'rotation_angle'])
    const sub: Record<string, unknown> = { mode: 'origin_rotation', rotation_angle: 'tilt / 2' }
    evalFeatureParams(sub, EXPR_FIELDS_BY_KIND.plane, { tilt: 60 })
    expect(sub.rotation_angle).toBe(30)
  })

  it('reports a variable defined later by name and log index', () => {
    const sub: Record<string, unknown> = { distance: 'width*2' }
    evalFeatureParams(sub, ['distance'], {}, { width: 7 })
    expect(sub.distance).toBe('width*2')
    expect(sub.distance_error).toBe(
      "distance: name 'width' is defined after this feature (at index 7); "
      + 'move it up with reorder_features',
    )
  })
})

describe('sheet metal expressions', () => {
  it('lists the Convert and edge flange fields that take expressions', () => {
    expect(EXPR_FIELDS_BY_KIND.sheet_metal_start).toEqual([
      'thickness', 'k_factor', 'default_radius', 'rips.gap',
    ])
    expect(EXPR_FIELDS_BY_KIND.sheet_edge_flange).toEqual([
      'length', 'angle', 'radius', 'k', 'start_offset', 'end_offset',
    ])
  })

  it('evaluates Convert fields and a nested rips.gap without mutating the source bag', () => {
    const rips = { targets: ['?e1'], gap: 'w/2' }
    const sub: Record<string, unknown> = { thickness: 't', k_factor: 0.44, default_radius: 1, rips }
    evalFeatureParams(sub, EXPR_FIELDS_BY_KIND.sheet_metal_start, { t: 2, w: 1.2 })
    expect(sub.thickness).toBe(2)
    expect(sub.default_radius).toBe(1)
    expect((sub.rips as { gap: number }).gap).toBe(0.6)
    expect(rips.gap).toBe('w/2')
    expect(sub.rips).not.toBe(rips)
  })

  it('writes a nested rips.gap error and keeps the expression string', () => {
    const sub: Record<string, unknown> = { rips: { targets: ['?e1'], gap: '2+*' } }
    evalFeatureParams(sub, EXPR_FIELDS_BY_KIND.sheet_metal_start)
    expect((sub.rips as { gap: string }).gap).toBe('2+*')
    expect(sub['rips.gap_error']).toBe('Cannot evaluate "2+*"')
  })

  it('evaluates edge flange length, angle, radius and k against variables', () => {
    const sub: Record<string, unknown> = { length: 'w*2', angle: 90, radius: 'r+1', k: 0.44 }
    evalFeatureParams(sub, EXPR_FIELDS_BY_KIND.sheet_edge_flange, { w: 5, r: 1 })
    expect(sub).toEqual({ length: 10, angle: 90, radius: 2, k: 0.44 })
  })
})

describe('laterVariableRef', () => {
  it('finds a real identifier and its index', () => {
    expect(laterVariableRef('width*2 + height', { width: 3, height: 4 }))
      .toEqual({ name: 'width', index: 3 })
  })

  it('does not read a function name or a string literal as a variable', () => {
    expect(laterVariableRef('sqrt(width)', { sqrt: 1, width: 3 })).toEqual({ name: 'width', index: 3 })
    expect(laterVariableRef('"width"', { width: 3 })).toBeNull()
  })

  it('returns null when no later variable is named or the expression does not parse', () => {
    expect(laterVariableRef('2+2', { width: 3 })).toBeNull()
    expect(laterVariableRef('2+/', { width: 3 })).toBeNull()
  })

  it('finds a bare symbol, which is the root node with no parent', () => {
    // The traversal callback's parent is null at the root; it must not be read
    // as a FunctionNode. This is the one-symbol expression a field holds.
    expect(laterVariableRef('width', { width: 3 })).toEqual({ name: 'width', index: 3 })
  })
})

describe('exprRefusal', () => {
  it('is null for an expression that evaluates', () => {
    expect(exprRefusal('width*2', { width: 3 })).toBeNull()
    expect(exprRefusal('pi*2', {})).toBeNull()
  })

  it('names a syntax failure', () => {
    expect(exprRefusal('#var', {})).toEqual({ kind: 'syntax' })
    expect(exprRefusal('2+/', {})).toEqual({ kind: 'syntax' })
  })

  it('calls an object literal a syntax failure, not an unknown symbol', () => {
    expect(exprRefusal('{var}', {})).toEqual({ kind: 'syntax' })
  })

  it('names an unknown symbol, skipping functions and builtins', () => {
    expect(exprRefusal('sqrt(width) + depth', { width: 3 })).toEqual({ kind: 'unknown', name: 'depth' })
    expect(exprRefusal('width', {})).toEqual({ kind: 'unknown', name: 'width' })
  })

  it('names the unknown symbol when a forward reference sits beside it', () => {
    // Moving the later variable up would still leave the typo, so the typo is
    // the fix that always helps.
    expect(exprRefusal('depth + foo', {}, { depth: 4 })).toEqual({ kind: 'unknown', name: 'foo' })
    expect(exprRefusal('depth*2', {}, { depth: 4 })).toEqual({ kind: 'later', name: 'depth', index: 4 })
  })
})

describe('boolean clearance expression', () => {
  it('is an expression-capable field of the boolean kind', () => {
    expect(EXPR_FIELDS_BY_KIND.boolean).toContain('clearance')
  })

  it('evaluates a boolean sub clearance against a variable context', () => {
    const sub: Record<string, unknown> = { operation: 'subtract', clearance: 'tol' }
    evalFeatureParams(sub, EXPR_FIELDS_BY_KIND.boolean, { tol: 0.2 })
    expect(sub.clearance).toBe(0.2)
  })

  it('writes clearance_error on a bad expression and keeps the string', () => {
    const sub: Record<string, unknown> = { operation: 'subtract', clearance: '2+/' }
    evalFeatureParams(sub, EXPR_FIELDS_BY_KIND.boolean)
    expect(sub.clearance).toBe('2+/')
    expect(sub.clearance_error).toBe('Cannot evaluate "2+/"')
  })
})

describe('hole thread_depth expression', () => {
  it('evaluates a tapped depth against a variable context, like depth', () => {
    const sub: Record<string, unknown> = { depth: 'drill', thread_depth: 'drill * 0.75' }
    evalFeatureParams(sub, EXPR_FIELDS_BY_KIND.hole, { drill: 20 })
    expect(sub.depth).toBe(20)
    expect(sub.thread_depth).toBe(15)
  })
})

describe('hole thread_depth through the solve-time resolver', () => {
  it('resolves an expression on a stored hole feature before the leaf sees it', async () => {
    const { resolveFeatureExpressions } = await import('../featureExpressions')
    const feature = { id: 'h1', kind: 'hole', hole: { sketch: '@s', diameter: 5, depth_mode: 'blind', depth: 20,
      thread: { designation: 'M6x1', nominal: 6, pitch: 1 }, thread_depth: 'tap' } }
    const out = resolveFeatureExpressions(feature, { tap: 15 })
    expect('feature' in out && (out.feature.hole as Record<string, unknown>).thread_depth).toBe(15)
    // The document keeps the authored expression.
    expect(feature.hole.thread_depth).toBe('tap')
  })
})
