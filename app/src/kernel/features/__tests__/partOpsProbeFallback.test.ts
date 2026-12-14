// Always-on coverage for the cut path's intersection-probe failure handling.
// shapesIntersect (a bare Common with history off) returns TRUE when its own
// probe throws: a failed probe must not be treated as a zero-volume miss, which
// reported "does not intersect" for cuts the real cut would have performed.
// Mocks stand in for OCC so both probe outcomes are drivable.

import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  booleanWithDiff: vi.fn(),
  volumeOf: vi.fn(),
  shapesIntersect: vi.fn(),
}))

vi.mock('../../occ/booleans', () => ({
  booleanWithDiff: mocks.booleanWithDiff,
  volumeOf: mocks.volumeOf,
  countSolids: () => 1,
  shapesIntersect: mocks.shapesIntersect,
  // partOps compares against this class to name the refused body; the mock's
  // fuses throw plain errors, so the identity never matches here.
  BooleanSoundnessError: class extends Error {},
}))
vi.mock('../booleanLineage', () => ({
  transferBooleanNames: () => ({
    faceNames: {}, edgeNames: {}, faceAncestry: {}, edgeAncestry: {},
  }),
}))
// Reading a body's names walks its OCC shape; these bodies have none.
vi.mock('../../occ/partNames', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../occ/partNames')>()
  return { ...actual, readPartNames: () => actual.emptyShapeNames() }
})
vi.mock('../partSplit', () => ({
  registerSplitParts: () => ['body_t'],
  resplitPart: () => ['body_t'],
  solidHoldingFaces: () => null,
}))

import { HandleTable } from '../../occ/handleTable'
import { DisposeScope } from '../../occ/disposeScope'
import { applyPartOperation } from '../partOps'
import { emptyBrepDiff } from '../../types3d'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { PartSolid } from '../../types3d'

const oc = null as unknown as OccModule

function store(table: HandleTable): Record<string, PartSolid> {
  const scope = new DisposeScope()
  return {
    body_t: {
      id: 'body_t',
      created_by: 'featT',
      modified_by: [],
      shape: table.register(scope.track({ delete: () => {} }), 'featT'),
      sketch_id: '',
      brep_diff: null,
      profile_queries: [],
    },
  }
}

function cut(table: HandleTable, storeOverride: Record<string, PartSolid>) {
  return applyPartOperation(oc, new DisposeScope(), table, {
    toolShape: { delete: () => {} } as unknown as OccShape,
    partStore: storeOverride,
    operation: 'cut',
    mergeTarget: 'body_t',
    partId: 'body_f',
    featureId: 'featF',
    sketchId: 'skF',
    opName: 'extrude',
  })
}

describe('cut intersection probe failures', () => {
  beforeEach(() => {
    mocks.booleanWithDiff.mockReset()
    mocks.volumeOf.mockReset()
    mocks.shapesIntersect.mockReset()
  })

  it('falls through to the real cut when the probe throws', () => {
    // shapesIntersect returns TRUE when its own probe throws (its docstring
    // contract: a failed probe is not evidence of disjointness), so the throw
    // must not read as a skip. The real cut runs.
    mocks.shapesIntersect.mockReturnValue(true)
    const table = new HandleTable()
    const parts = store(table)
    mocks.booleanWithDiff.mockImplementation(
      (_oc: unknown, _s: unknown, _a: unknown, _b: unknown, op: string) => {
        if (op !== 'cut') throw new Error(`unexpected op ${op}`)
        return { shape: { delete: () => {} }, diff: emptyBrepDiff(), faceOrigin: [] }
      },
    )
    const result = cut(table, parts)
    expect(result.status).toBe('ok')
    expect(result.operation).toBe('cut')
    expect(parts.body_t.modified_by).toEqual(['featF'])
  })

  it('surfaces the real cut failure, not "does not intersect"', () => {
    // Probe and cut fail alike; the error the user sees must be the cut's.
    mocks.shapesIntersect.mockReturnValue(true)
    mocks.booleanWithDiff.mockImplementation(
      (_oc: unknown, _s: unknown, _a: unknown, _b: unknown, op: string) => {
        throw new Error(`${op} boom`)
      },
    )
    const table = new HandleTable()
    expect(() => cut(table, store(table))).toThrow(/cut boom/)
  })

  it('falls through to the real cut when the probe is unavailable (OCC null)', () => {
    // The probe is now shapesIntersect (a bare BRepAlgoAPI_Common, history
    // off), so it cannot be intercepted via the booleanWithDiff mock. When oc
    // is null the Common throws inside shapesIntersect, which answers true,
    // and the real cut proceeds -- exactly one booleanWithDiff call, nothing
    // from the probe.
    mocks.shapesIntersect.mockReturnValue(true)
    mocks.booleanWithDiff.mockImplementation(
      (_oc: unknown, _s: unknown, _a: unknown, _b: unknown, op: string) => {
        if (op !== 'cut') throw new Error(`unexpected op ${op}`)
        return { shape: { delete: () => {} }, diff: emptyBrepDiff(), faceOrigin: [] }
      },
    )
    const table = new HandleTable()
    const result = cut(table, store(table))
    expect(result.status).toBe('ok')
    expect(result.operation).toBe('cut')
    const cutCalls = mocks.booleanWithDiff.mock.calls.filter((c) => c[4] === 'cut')
    expect(cutCalls).toHaveLength(1)
  })

  it('wraps an add fuse failure with the operation name', () => {
    // The add path's fuse throw used to propagate the raw kernel error; the
    // caller needs the feature and operation in the message to name what
    // failed.
    mocks.shapesIntersect.mockReturnValue(true)
    mocks.booleanWithDiff.mockImplementation(
      (_oc: unknown, _s: unknown, _a: unknown, _b: unknown, op: string) => {
        if (op !== 'fuse') throw new Error(`unexpected op ${op}`)
        throw new Error('fuse boom')
      },
    )
    const table = new HandleTable()
    expect(() =>
      applyPartOperation(oc, new DisposeScope(), table, {
        toolShape: { delete: () => {} } as unknown as OccShape,
        partStore: store(table),
        operation: 'add',
        mergeTarget: 'body_t',
        partId: 'body_f',
        featureId: 'featF',
        sketchId: 'skF',
        opName: 'extrude',
      }),
    ).toThrow(/extrude: add operation failed: Error: fuse boom/)
  })

  it('warns when an add fuse produces no geometry change', () => {
    // A fuse that reports success but leaves the diff empty changed nothing
    // visible; the user must see the warning rather than a silent green ok.
    mocks.shapesIntersect.mockReturnValue(true)
    mocks.booleanWithDiff.mockReturnValue({
      shape: { delete: () => {} },
      diff: emptyBrepDiff(),
      faceOrigin: [],
    })
    const table = new HandleTable()
    const parts = store(table)
    const result = applyPartOperation(oc, new DisposeScope(), table, {
      toolShape: { delete: () => {} } as unknown as OccShape,
      partStore: parts,
      operation: 'add',
      mergeTarget: 'body_t',
      partId: 'body_f',
      featureId: 'featF',
      sketchId: 'skF',
      opName: 'extrude',
    })
    expect(result.status).toBe('ok')
    expect(result.operation).toBe('add')
    expect(result.solver_warning).toMatch(/operation produced no geometry change/)
  })
})
