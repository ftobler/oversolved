// The Rust `add_constraint` judges a pick with its own port of the shape and
// duplicate rules; the drive still judges a step with the TypeScript
// `addConstraintProblem` before dispatch. The two must refuse the same picks
// with the same sentence, or a drive step and the editor disagree about one
// pick. This sweeps every registry kind over a table of local operand shapes
// and compares the Rust reducer's first warning with the TypeScript sentence.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { PartConstraint, PartDoc } from '@/types/cad'
import { CONSTRAINTS } from '@/registry/constraintRegistry'
import { addConstraintProblem, duplicateConstraintProblem } from '@/utils/constraintProblems'
import { applyAddConstraint, applyAddEntity } from '@/utils/yamlMutations/sketch'
import { findSketchFeature } from '@/utils/yamlMutations/helpers'

function fixture(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [{
      id: 'sk',
      kind: 'sketch',
      entities: [
        { id: 'l1', kind: 'line' },
        { id: 'l2', kind: 'line' },
        { id: 'c1', kind: 'circle' },
        { id: 'a1', kind: 'arc' },
        { id: 'e1', kind: 'ellipse' },
        { id: 'p1', kind: 'point' },
        { id: 'p2', kind: 'point' },
      ],
      initial: {
        l1: [0, 0, 10, 0],
        l2: [0, 5, 10, 8],
        c1: [20, 0, 3],
        a1: [30, 0, 4, 0, 90],
        e1: [40, 0, 5, 2, 0],
        p1: [1, 2],
        p2: [3, 4],
      },
      constraints: [
        { id: 'c_par', kind: 'parallel', a: '$l1', b: '$l2' },
        { id: 'c_rad', kind: 'radius', target: '$c1', value: 3 },
        { id: 'c_co', kind: 'coincident', a: '$l1end', b: '$p1' },
        { id: 'c_tan', kind: 'tangent', a: '$l1', b: '$c1' },
      ],
    }],
  }
}

// Local operand shapes only: a cross-sketch operand is rewritten to its
// projection before either rule set reads it.
const PICKS: string[][] = [
  [],
  ['entity:sk:l1'],
  ['entity:sk:c1'],
  ['entity:sk:p1'],
  ['vertex:sk:p1:xy'],
  ['@builtin_origin'],
  ['entity:sk:l1', 'entity:sk:l2'],
  ['entity:sk:l2', 'entity:sk:l1'],
  ['entity:sk:c1', 'entity:sk:a1'],
  ['entity:sk:l1', 'entity:sk:c1'],
  ['entity:sk:c1', 'entity:sk:e1'],
  ['vertex:sk:l1:end', 'vertex:sk:p1:xy'],
  ['vertex:sk:l1:start', 'entity:sk:l2'],
  ['vertex:sk:p2:xy', 'entity:sk:l1'],
  ['vertex:sk:p1:xy', 'vertex:sk:p2:xy', 'entity:sk:l1'],
  ['vertex:sk:l1:start', 'vertex:sk:l1:end', 'vertex:sk:p2:xy'],
  ['$l1', '$c1'],
  ['$l1start', '@builtin_origin'],
  ['entity:sk:l1', 'vertex:sk:l1:start'],
  ['@builtin_plane_front'],
  ['vertex:sk:l1:nope', 'vertex:sk:p2:xy'],
  ['entity:sk:ghost'],
  ['entity:sk:l1', 'entity:sk:l2', 'entity:sk:c1'],
]

// NaN crosses as its spelling and still decides which rule refuses.
const VALUES: Array<number | undefined> = [undefined, 5, 0, -2, NaN]

describe('add_constraint refuses what addConstraintProblem refuses', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => warnSpy.mockRestore())

  const cases = CONSTRAINTS.flatMap(def => PICKS.flatMap(targets => VALUES.map(value => ({
    kind: def.kind, targets, value,
  }))))

  it.each(cases)('$kind $targets value $value', ({ kind, targets, value }) => {
    const doc = fixture()
    const feature = findSketchFeature(doc, 'sk')
    const expected = addConstraintProblem(feature, kind, targets, value, undefined, doc.features)
    warnSpy.mockClear()
    let outcome: string
    try {
      outcome = applyAddConstraint(doc, 'sk', kind, [...targets], value)
    } catch (error) {
      // A malformed selection id is an error on both sides; nothing to compare.
      expect(String(error)).toMatch(/selection ID|featureId/)
      return
    }
    const messages = warnSpy.mock.calls
      .map(call => String(call[0]))
      .filter(message => message.startsWith('applyAddConstraint: '))
    if (expected !== null) {
      expect(messages[0]).toBe(`applyAddConstraint: ${expected}`)
      // An exact copy of a stored row is the one refusal reported as a duplicate.
      const duplicate = duplicateConstraintProblem(feature, kind, targets, value) === expected
      expect(outcome).toBe(duplicate ? 'duplicate' : 'refused')
    } else if (outcome !== 'added') {
      // The only refusals after the shared rules are the applier's own
      // storage ones: a midpoint shape, a kind with no target.
      expect(messages[0]).toMatch(/midpoint|needs a target/)
    }
  })
})

describe('add_constraint driven rows match addConstraintProblem', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => warnSpy.mockRestore())

  const storedDimension = (driven: boolean): PartConstraint => ({
    id: driven ? 'c_len_driven' : 'c_len_driving',
    kind: 'length',
    target: '$l2',
    value: 7,
    ...(driven ? { driven: true } : {}),
  })

  const CASES = [
    { name: 'driving over driven', storedDriven: true, wantedDriven: false, duplicate: false },
    { name: 'driven over driven', storedDriven: true, wantedDriven: true, duplicate: true },
    { name: 'driving over driving', storedDriven: false, wantedDriven: false, duplicate: true },
  ]

  it.each(CASES)('$name', ({ storedDriven, wantedDriven, duplicate }) => {
    const doc = fixture()
    const feature = findSketchFeature(doc, 'sk')!
    feature.constraints = [...(feature.constraints ?? []), storedDimension(storedDriven)]
    const expected = addConstraintProblem(
      feature, 'length', ['entity:sk:l2'], 7, undefined, doc.features, wantedDriven,
    )
    warnSpy.mockClear()
    const outcome = applyAddConstraint(
      doc, 'sk', 'length', ['entity:sk:l2'], 7, undefined, undefined, undefined,
      wantedDriven ? true : undefined,
    )
    const messages = warnSpy.mock.calls
      .map(call => String(call[0]))
      .filter(message => message.startsWith('applyAddConstraint: '))
    if (duplicate) {
      expect(expected).toContain('length')
      expect(messages[0]).toBe(`applyAddConstraint: ${expected}`)
      expect(outcome).toBe('duplicate')
    } else {
      expect(expected).toBeNull()
      expect(outcome).toBe('added')
      expect(messages).toEqual([])
    }
  })
})

describe('add_constraint edge payloads', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => warnSpy.mockRestore())

  it('reads an untyped null value as NaN: a radius is refused, a length stored valueless', () => {
    const doc = fixture()
    const value = null as unknown as number
    expect(applyAddConstraint(doc, 'sk', 'radius', ['entity:sk:a1'], value)).toBe('refused')
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('radius NaN is not greater'), expect.anything())
    expect(applyAddConstraint(doc, 'sk', 'length', ['entity:sk:l2'], value)).toBe('added')
    const row = findSketchFeature(doc, 'sk')!.constraints!.at(-1)!
    expect(row.kind).toBe('length')
    expect(row.value).toBeUndefined()
  })

  it('prints the warning of a refused `dimensions: true` size dimension', () => {
    // The raw radius clears the size floor; its 1e-6 rounding lands on it.
    const doc = fixture()
    applyAddEntity(doc, 'sk', 'circle', [50, 0, 0.0000104], 'c9', undefined, true)
    expect(findSketchFeature(doc, 'sk')!.entities!.some(e => e.id === 'c9')).toBe(true)
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('applyAddConstraint: radius 0.00001 is not greater'), expect.anything())
  })
})
