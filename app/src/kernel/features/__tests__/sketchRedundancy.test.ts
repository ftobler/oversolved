// @vitest-environment node
//
// The phase 4 flip of the plan's redundancy pin: what used to be "documents
// current behaviour" (a consistent redundant set reads Fully/Under with
// nothing flagged) is now "flagged". The Rust solver walks the constraint rows
// in authoring order on a satisfied cold solve and marks a constraint whose
// rows all lie in the earlier span as redundant; the kernel maps that back to
// the authored constraint id as `superfluous` (the non-driver language the
// overlays already render) and refuses a would-be redundant constraint at
// authoring time through `probeRedundantConstraint`.
//
// Runs against the real node wasm; skips when the gitignored pkg-node build is
// absent (run `just wasm`).

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { solveSketch, probeRedundantConstraint, setSketchSolver, resetSketchSolver } from '../sketch'
import { classifyPendingAdd, draftPendingConstraint } from '../constraintProbe'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { initGlobalRepo } from '../../query'
import type { PartDoc, SketchFeature } from '@/types/cad'

const solveBytes = loadSolver()

type Dict = Record<string, unknown>

/** One line from (0,0) to (10,0): origin-coincident start, horizontal, and the
 *  given dimension(s). The origin coincident stands in for a fixed start. */
function lineSketch(constraints: Dict[]): SketchFeature {
  return {
    id: 'sk1',
    kind: 'sketch',
    label: 'Line',
    plane: '@builtin_plane_front',
    entities: [{ id: 'l1', kind: 'line' }],
    initial: { l1: [0, 0, 10, 0] },
    constraints,
  } as unknown as SketchFeature
}

const originPin = { id: 'c_origin', kind: 'coincident', a: { entity: 'l1', point: 'start' }, b: '@builtin_origin' }
const horizontal = { id: 'c_h', kind: 'horizontal', target: { entity: 'l1' } }
const length = (id: string, value: number) => ({ id, kind: 'length', target: { entity: 'l1' }, value })

/** The rectangle from solveLocallySketchSolverReal.test.ts: four coincident
 *  corners, horizontal on bottom/top, vertical on right/left, dimensions. */
function rectSketch(extra: Dict[] = []): SketchFeature {
  return {
    id: 'sk1',
    kind: 'sketch',
    label: 'Rectangle',
    plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' }, { id: 'right', kind: 'line' },
      { id: 'top', kind: 'line' }, { id: 'left', kind: 'line' },
    ],
    initial: { bottom: [0, 0, 10, 0], right: [10, 0, 10, 6], top: [10, 6, 0, 6], left: [0, 6, 0, 0] },
    constraints: [
      { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
      { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
      { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
      { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
      { id: 'c5', kind: 'horizontal', target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal', target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical', target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical', target: { entity: 'left' } },
      { id: 'c9', kind: 'length', target: { entity: 'bottom' }, value: 10 },
      { id: 'c10', kind: 'length', target: { entity: 'left' }, value: 6 },
      ...extra,
    ],
  } as unknown as SketchFeature
}

const solve = (feature: SketchFeature) =>
  solveSketch(feature as unknown as Dict, initGlobalRepo(), {})

const flagged = (out: ReturnType<typeof solve>): string[] =>
  Object.entries(out.constraints ?? {})
    .filter(([, c]) => c.superfluous)
    .map(([id]) => id)

const culprits = (out: ReturnType<typeof solve>): string[] =>
  Object.entries(out.constraints ?? {})
    .filter(([, c]) => c.culprit)
    .map(([id]) => id)

describe.skipIf(!solveBytes)('redundant constraints are flagged, not errors', () => {
  beforeAll(() => resetSketchSolver())
  afterAll(() => resetSketchSolver())

  it('a duplicated dimension still solves and is flagged on the later id', () => {
    setSketchSolver(solveBytes!)
    const out = solve(lineSketch([originPin, horizontal, length('c_len', 10), length('c_dup', 10)]))
    // The sketch stays usable: no overconstrained verdict just because a
    // redundant measurement is present.
    expect(out.status).toBe('fully_constrained')
    expect(flagged(out)).toEqual(['c_dup'])
    expect(out.constraints!.c_dup.residual).toBe(0)
  })

  it('a parallel already implied by the rectangle reads as redundant', () => {
    setSketchSolver(solveBytes!)
    const parallel = {
      id: 'c_par', kind: 'parallel',
      a: { entity: 'bottom' }, b: { entity: 'top' },
    }
    const out = solve(rectSketch([parallel]))
    expect(out.status).not.toBe('overconstrained')
    expect(flagged(out)).toEqual(['c_par'])
  })

  it('a clean sketch reports zero flags', () => {
    setSketchSolver(solveBytes!)
    const out = solve(rectSketch())
    expect(flagged(out)).toEqual([])
  })

  it('an unsatisfied sketch marks the conflicting dimensions as culprits', () => {
    setSketchSolver(solveBytes!)
    const out = solve(lineSketch([originPin, horizontal, length('c_ten', 10), length('c_eleven', 11)]))
    expect(out.status).toBe('overconstrained')
    // The whole sketch is red (entity_status short-circuits), and the two
    // dimensions carrying the miss are the deeper-red culprits; the satisfied
    // constraints are not.
    expect(out.features!.l1.status).toBe('overconstrained')
    expect(culprits(out).sort()).toEqual(['c_eleven', 'c_ten'])
    expect(out.constraints!.c_h.culprit).toBeUndefined()
    expect(out.constraints!.c_ten.residual).toBeGreaterThan(0)
    // Redundancy is not claimed on an unsatisfied solve.
    expect(flagged(out)).toEqual([])
  })

  it('a redundant bit on an unsatisfied solve is ignored, never painted', () => {
    // The wire contract is "flags are only meaningful on a satisfied solve":
    // solve.rs only walks the rows then. Patch every flag byte of an
    // unsatisfied output to the redundant bit and the read side must still
    // paint nothing, because the miss, not the flag, is that solve's signal.
    setSketchSolver((input: Uint8Array) => {
      const buf = solveBytes!(input)
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
      const nParams = view.getUint32(4, true)
      const nStatus = view.getUint32(8, true)
      const vfLen = view.getUint32(12, true)
      const nVerdicts = view.getUint32(16, true)
      const flagsAt = 21 + nParams * 8 + nStatus + vfLen * 8
      for (let i = 0; i < nVerdicts; i++) view.setUint8(flagsAt + i, 0xff)
      return buf
    })
    const out = solve(lineSketch([originPin, horizontal, length('c_ten', 10), length('c_eleven', 11)]))
    expect(out.status).toBe('overconstrained')
    expect(flagged(out)).toEqual([])
    expect(culprits(out).sort()).toEqual(['c_eleven', 'c_ten'])
  })
})

describe.skipIf(!solveBytes)('the point-on-line twin is the flagged row, not the coincident it duplicates', () => {
  beforeAll(() => setSketchSolver(solveBytes!))
  afterAll(() => resetSketchSolver())

  /** The report's corner (bugreports/20261123_1834_deletable_constraint.md):
   *  two lines joined by a point-point coincident, plus a later point-on-line
   *  coincident of the same vertex onto the line it is already joined to. The
   *  solver blames the later row, which is right: the point-point joiner is the
   *  driver and the locus restates it. */
  function cornerSketch({ twin = true, joint = true }: { twin?: boolean; joint?: boolean } = {}): SketchFeature {
    const constraints: Dict[] = [
      { id: 'c_start', kind: 'coincident', a: { entity: 'E4f', point: 'start' }, b: '@builtin_origin' },
      { id: 'c_h', kind: 'horizontal', target: { entity: 'E4f' } },
      { id: 'c_len_e', kind: 'length', target: { entity: 'E4f' }, value: 10 },
      { id: 'c_v', kind: 'vertical', target: { entity: 'rml' } },
      { id: 'c_len_r', kind: 'length', target: { entity: 'rml' }, value: 10 },
    ]
    if (joint) constraints.push({ id: 'c_joint', kind: 'coincident', a: { entity: 'rml', point: 'start' }, b: { entity: 'E4f', point: 'end' } })
    if (twin) constraints.push({ id: 'c_twin', kind: 'coincident', a: { entity: 'E4f', point: 'end' }, b: { entity: 'rml' } })
    return {
      id: 'sk1',
      kind: 'sketch',
      label: 'Corner',
      plane: '@builtin_plane_front',
      entities: [{ id: 'E4f', kind: 'line' }, { id: 'rml', kind: 'line' }],
      initial: { E4f: [0, 0, 10, 0], rml: [10, 0, 10, 10] },
      constraints,
    } as unknown as SketchFeature
  }

  it('flags exactly the twin and leaves the sketch fully constrained', () => {
    const out = solve(cornerSketch())
    expect(out.status).toBe('fully_constrained')
    expect(flagged(out)).toEqual(['c_twin'])
  })

  it('stays fully constrained with the twin gone', () => {
    const out = solve(cornerSketch({ twin: false }))
    expect(out.status).toBe('fully_constrained')
    expect(flagged(out)).toEqual([])
  })

  it('is underconstrained when the point-point joiner goes and only the twin remains', () => {
    const out = solve(cornerSketch({ joint: false }))
    expect(out.status).toBe('underconstrained')
  })

  it('the authoring gate holds the twin on this sketch', () => {
    // The constraint tool's pick is vertex + line, which the probe must read as
    // the row the twin would author: locally implied and satisfied, so it is
    // kept with `hold` (option B) rather than refused. An exact duplicate of
    // the point-point joiner would still be `redundant`.
    const doc = { id: 'd1', features: [cornerSketch({ twin: false })] } as unknown as PartDoc
    expect(classifyPendingAdd(doc, {
      featureId: 'sk1', kind: 'coincident', targets: ['vertex:sk1:E4f:end', 'entity:sk1:rml'],
    })).toBe('redundant_satisfied')
  })
})

describe.skipIf(!solveBytes)('authoring probe', () => {
  beforeAll(() => resetSketchSolver())
  afterAll(() => resetSketchSolver())

  it('refuses a constraint that adds no rank', () => {
    setSketchSolver(solveBytes!)
    const feature = lineSketch([originPin, horizontal, length('c_len', 10), length('c_dup', 10)])
    expect(probeRedundantConstraint(feature, 'c_dup')).toBe(true)
  })

  it('allows a constraint that drives something new', () => {
    setSketchSolver(solveBytes!)
    // The same sketch, but the draft dims the line to 11: that conflicts with
    // the existing 10, it is not redundant, so authoring is allowed (the solve
    // then reports the conflict).
    const conflicting = lineSketch([originPin, horizontal, length('c_len', 10), length('c_alt', 11)])
    expect(probeRedundantConstraint(conflicting, 'c_alt')).toBeNull()
    // A genuinely new driver: a second horizontal on another line.
    const feature = rectSketch()
    expect(probeRedundantConstraint(feature, 'c9')).toBe(false)
  })

  it('answers null when the solver is not loaded', () => {
    resetSketchSolver()
    const feature = lineSketch([originPin, horizontal, length('c_len', 10), length('c_dup', 10)])
    expect(probeRedundantConstraint(feature, 'c_dup')).toBeNull()
  })
})

describe.skipIf(!solveBytes)('the authoring gate (classifyPendingAdd)', () => {
  beforeAll(() => setSketchSolver(solveBytes!))
  afterAll(() => resetSketchSolver())

  /** The gate's question in the page's own form: Part.tsx refuses the add when
   *  `classifyPendingAdd` answers `redundant`. */
  const redundant = (doc: PartDoc | null, pending: Parameters<typeof classifyPendingAdd>[1]): boolean =>
    classifyPendingAdd(doc, pending) === 'redundant'

  const docWith = (constraints: Dict[]): PartDoc =>
    ({ id: 'd1', features: [lineSketch(constraints)] }) as unknown as PartDoc

  /** Two lines; only the first is driven, so adding a constraint on the second
   *  is a genuinely new driver. */
  const twoLineDoc = (): PartDoc => ({
    id: 'd1',
    features: [{
      id: 'sk1', kind: 'sketch', label: 'Two lines', plane: '@builtin_plane_front',
      entities: [{ id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }],
      initial: { l1: [0, 0, 10, 0], l2: [0, 5, 10, 5] },
      constraints: [originPin, horizontal, length('c_len', 10)],
    }],
  }) as unknown as PartDoc

  it('refuses a duplicate dimension with the value the dimension dialog collects', () => {
    // The pending here is the shape finalizeDimensionPlacement builds for the
    // gate (value/pos/sign), pinned end to end by the store suite; the value is
    // what makes the duplicate a probe candidate at all.
    const doc = docWith([originPin, horizontal, length('c_len', 10)])
    expect(redundant(doc, {
      featureId: 'sk1', kind: 'length', targets: ['entity:sk1:l1'], value: 10,
    })).toBe(true)
  })

  it('cannot judge a value-less dimension, so a bare command-path add falls open', () => {
    // applyConstraint carries no value for a dimensional kind; that draft adds
    // no solver rows, so the gate must not claim redundancy and the add
    // proceeds (the solve reports whatever the value-less dimension means).
    const doc = docWith([originPin, horizontal, length('c_len', 10)])
    expect(redundant(doc, {
      featureId: 'sk1', kind: 'length', targets: ['entity:sk1:l1'],
    })).toBe(false)
  })

  it('ignores the label pos in the verdict', () => {
    const doc = docWith([originPin, horizontal, length('c_len', 10)])
    expect(redundant(doc, {
      featureId: 'sk1', kind: 'length', targets: ['entity:sk1:l1'], value: 10, pos: [0, 7],
    })).toBe(true)
  })

  it('refuses a dimension that conflicts instead of duplicating', () => {
    // A different value on the same line is a conflict, not a new driver. The
    // user's decision refuses unsatisfied drafts even when no exact duplicate
    // exists; a redundant value that is satisfied is the driven feature.
    const doc = docWith([originPin, horizontal, length('c_len', 10)])
    expect(classifyPendingAdd(doc, {
      featureId: 'sk1', kind: 'length', targets: ['entity:sk1:l1'], value: 12,
    })).toBe('conflict')
  })

  it('allows a genuinely new driver', () => {
    // The second line is undriven, so a length on it adds rank.
    expect(redundant(twoLineDoc(), {
      featureId: 'sk1', kind: 'length', targets: ['entity:sk1:l2'], value: 4,
    })).toBe(false)
  })

  it('refuses a conflicting constraint before a mutation exists', () => {
    // Vertical on a horizontal line cannot hold; the draft set is unsatisfied.
    // The user's decision is to refuse that add, not to author it and let the
    // solve paint culprits. The redundant() helper only reads one verdict, so
    // ask for the full answer here.
    const doc = docWith([originPin, horizontal, length('c_len', 10)])
    expect(classifyPendingAdd(doc, {
      featureId: 'sk1', kind: 'vertical', targets: ['entity:sk1:l1'],
    })).toBe('conflict')
  })

  it('leaves the live document untouched', () => {
    const base = docWith([originPin, horizontal, length('c_len', 10)])
    const before = JSON.stringify(base)
    redundant(base, {
      featureId: 'sk1', kind: 'length', targets: ['entity:sk1:l1'], value: 10,
    })
    expect(JSON.stringify(base)).toBe(before)
  })

  it('applies the planned projection before probing the add', () => {
    // Without the prelude the target names an entity the draft does not have,
    // so the mutation layer drops the add and there is nothing to probe. With
    // it, the draft carries both the projection and the coincident.
    const doc = {
      id: 'd1',
      features: [lineSketch([originPin, horizontal, length('c_len', 10)])],
    } as unknown as PartDoc
    const pending = {
      featureId: 'sk1', kind: 'coincident',
      targets: ['vertex:sk1:l1:start', 'vertex:sk1:p0:xy'],
      prelude: [{
        type: 'add_projected_entity' as const,
        featureId: 'sk1', kind: 'point', source: '@builtin_origin', entityId: 'p0',
      }],
    }
    const drafted = draftPendingConstraint(doc, pending)
    expect(drafted?.draft.kind).toBe('coincident')
    expect(drafted?.probeFeature.entities?.some(e => e.id === 'p0')).toBe(true)
    const without = draftPendingConstraint(doc, { ...pending, prelude: [] })
    expect(without?.probeFeature.entities?.some(e => e.id === 'p0')).toBe(false)
  })

  it('does not mistake a prelude projection for the drafted constraint when the add drops', () => {
    // One-target coincident: the mutation layer appends nothing. The prelude's
    // projection is the last constraint, but it is not the draft: counting from
    // before the prelude used to accept it and hide the drop.
    const doc = {
      id: 'd1',
      features: [lineSketch([originPin, horizontal, length('c_len', 10)])],
    } as unknown as PartDoc
    const pending = {
      featureId: 'sk1', kind: 'coincident',
      targets: ['vertex:sk1:l1:start'],
      prelude: [{
        type: 'add_projected_entity' as const,
        featureId: 'sk1', kind: 'point', source: '@builtin_origin', entityId: 'p0',
      }],
    }
    expect(draftPendingConstraint(doc, pending)).toBeNull()
    expect(classifyPendingAdd(doc, pending)).toBe('dropped')
  })

  it('answers false without a document, a feature or a solver, but still refuses an exact duplicate', () => {
    const doc = docWith([originPin, horizontal, length('c_len', 10)])
    const pending = { featureId: 'sk1', kind: 'length', targets: ['entity:sk1:l1'], value: 10 }
    expect(redundant(null, pending)).toBe(false)
    expect(redundant(doc, { ...pending, featureId: 'nope' })).toBe(false)
    resetSketchSolver()
    // The duplicate check is static: an add the applier would drop stays
    // redundant with no solve. An implied-but-not-duplicate add falls open.
    expect(redundant(doc, pending)).toBe(true)
    expect(redundant(doc, { ...pending, value: 11 })).toBe(false)
  })
})
