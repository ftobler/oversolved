// The sheet feature policy (spine, "Feature policy"): every FeatureKind owes a
// decision, and each spec function is checked on both branches.

import { describe, it, expect } from 'vitest'
import { FEATURE_SCHEMA_BY_KIND, featureParamKey } from '@/persistence/partDocSchema'
import { nestedFeatureParams } from '@/kernel/features/shared/featureParams'
import { SHEET_POLICY, sheetPolicyRefusal, sheetOperationLabel, type SheetRole } from '@/kernel/sheet/sheetPolicy'
import type { FeatureKind } from '@/types/cad'

const featuresById: Record<string, Record<string, unknown>> = {
  ex1: { id: 'ex1', kind: 'extrude', extrude: { operation: 'cut' } },
  exAdd: { id: 'exAdd', kind: 'extrude', extrude: { operation: 'add' } },
  h1: { id: 'h1', kind: 'hole', hole: {} },
  lp1: { id: 'lp1', kind: 'linear_pattern', linear_pattern: { subject: 'body' } },
}

function decide(kind: FeatureKind, params: Record<string, unknown>, role: SheetRole = 'target'): string {
  const policy = SHEET_POLICY[kind]
  return typeof policy === 'function' ? policy(params, role, featuresById) : policy
}

/** The canonical params a leaf would see, folded from a flat feature. */
function paramsOf(kind: FeatureKind, flat: Record<string, unknown>): Record<string, unknown> {
  const folded = nestedFeatureParams({ kind, ...flat }).feature
  const key = featureParamKey(kind)
  return key === null ? folded : (folded[key] as Record<string, unknown>)
}

describe('the sheet policy table', () => {
  it('decides every feature kind and no others', () => {
    expect(Object.keys(SHEET_POLICY).sort()).toEqual(Object.keys(FEATURE_SCHEMA_BY_KIND).sort())
  })

  it('cuts are checked and adds are refused on every swept solid kind', () => {
    for (const kind of ['extrude', 'revolve', 'sweep'] as const) {
      expect(decide(kind, { operation: 'cut' }), kind).toBe('checked')
      expect(decide(kind, { operation: 'add' }), kind).toBe('refused')
      expect(decide(kind, { operation: 'new' }), kind).toBe('refused')
      // Absent means add.
      expect(decide(kind, {}), kind).toBe('refused')
    }
    expect(decide('wrap', { operation: 'cut' })).toBe('refused')
    expect(decide('wrap', { operation: 'add' })).toBe('refused')
  })

  it('holes and modifiers are checked', () => {
    expect(decide('hole', {})).toBe('checked')
    expect(decide('fillet', {})).toBe('checked')
    expect(decide('chamfer', {})).toBe('checked')
  })

  it('a feature pattern is checked only when its sources are', () => {
    for (const kind of ['linear_pattern', 'circular_pattern', 'curve_pattern', 'instance_pattern'] as const) {
      expect(decide(kind, { subject: 'feature', source_features: ['@ex1'] }), kind).toBe('checked')
      expect(decide(kind, { subject: 'feature', source_features: ['@exAdd'] }), kind).toBe('refused')
      // A pattern of a body-mode pattern inherits that refusal.
      expect(decide(kind, { subject: 'feature', source_features: ['@lp1'] }), kind).toBe('refused')
      expect(decide(kind, { subject: 'body' }), kind).toBe('refused')
      expect(decide(kind, {}), kind).toBe('refused')
    }
  })

  it('a feature mirror is checked only when its sources are', () => {
    expect(decide('mirror', { subject: 'feature', source_features: ['@h1'] })).toBe('checked')
    expect(decide('mirror', { subject: 'feature', source_features: ['@exAdd'] })).toBe('refused')
    expect(decide('mirror', { subject: 'body', body: '@body_ex1' })).toBe('refused')
    expect(decide('mirror', {})).toBe('refused')
  })

  it('a transform is rigid-checked at scale 1 and refused otherwise', () => {
    expect(decide('transform', { operation: 'replace' })).toBe('checked')
    expect(decide('transform', { operation: 'replace', scale: 1 })).toBe('checked')
    expect(decide('transform', { operation: 'replace', scale: 2 })).toBe('refused')
    expect(decide('transform', { operation: 'new' })).toBe('refused')
  })

  it('a boolean depends on the operation and the role', () => {
    expect(decide('boolean', { operation: 'subtract' }, 'target')).toBe('checked')
    expect(decide('boolean', { operation: 'union' }, 'target')).toBe('refused')
    expect(decide('boolean', { operation: 'intersect' }, 'target')).toBe('refused')
    expect(decide('boolean', { operation: 'subtract' }, 'tool')).toBe('refused')
    expect(decide('boolean', { operation: 'union' }, 'tool')).toBe('refused')
  })

  it('refuses the kinds the v1 whitelist leaves out', () => {
    for (const kind of ['split', 'shell', 'move_face', 'delete_face'] as const) {
      expect(decide(kind, {}), kind).toBe('refused')
    }
    expect(decide('delete_body', {})).toBe('checked')
  })

  it('reads params from the nested container, not the feature top level', () => {
    expect(decide('extrude', paramsOf('extrude', { operation: 'cut', sketch: '@sk1', distance: 5 })))
      .toBe('checked')
    expect(decide('extrude', paramsOf('extrude', { operation: 'add', sketch: '@sk1', distance: 5 })))
      .toBe('refused')
  })

  it('names the kind, the operation and the fix in one sentence', () => {
    const flat = 'is not a sheet operation; end the sheet first'
    expect(sheetPolicyRefusal('extrude', { operation: 'add' })).toBe(`Extrude add ${flat}`)
    expect(sheetPolicyRefusal('extrude', { operation: 'cut' })).toContain('Extrude cut')
    expect(sheetPolicyRefusal('split', {})).toBe(`Split ${flat}`)
    expect(sheetPolicyRefusal('boolean', { operation: 'union' })).toBe(`Boolean union ${flat}`)
    expect(sheetPolicyRefusal('transform', { operation: 'replace', scale: 2 }))
      .toBe(`Transform replace with scale 2 ${flat}`)
    expect(sheetPolicyRefusal('linear_pattern', { subject: 'body' }))
      .toBe(`Linear pattern body mode ${flat}`)
    expect(sheetOperationLabel('mirror', { subject: 'feature' })).toBe('feature')
  })
})
