import { describe, it, expect } from 'vitest'
import { assemblyTimingRows, featureTimingRows } from '@/components/rebuild/timingRows'
import type { PartFeature, PartInstance } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

function instance(handle: string): PartInstance {
  return { handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM } }
}

function status(overrides: Partial<AssemblySolveStatus> = {}): AssemblySolveStatus {
  return {
    verdict: 'none', residualNorm: 0, rank: 0, dof: 0, iters: 0,
    mates: {}, parts: {},
    ...overrides,
  }
}

describe('featureTimingRows', () => {
  const features = [
    { id: 'sketch1', kind: 'sketch', label: 'Sketch 1' },
    { id: 'extrude1', kind: 'extrude', label: 'Extrude 1' },
    { id: 'cut1', kind: 'cut' },
  ] as PartFeature[]

  it('reproduces the part editor rows: feature order, label or kind, timed only', () => {
    const rows = featureTimingRows(
      { cut1: 4, sketch1: 2.3, extrude1: 1.1, ghost: 9 },
      features,
    )
    expect(rows).toEqual([
      { id: 'sketch1', label: 'Sketch 1', ms: 2.3 },
      { id: 'extrude1', label: 'Extrude 1', ms: 1.1 },
      { id: 'cut1', label: 'cut', ms: 4 },
    ])
  })

  it('returns no rows when nothing was timed', () => {
    expect(featureTimingRows({}, features)).toEqual([])
  })
})

describe('assemblyTimingRows', () => {
  const instances = [instance('hA'), instance('hB')]
  const labelFor = (handle: string) => (handle === 'hA' ? 'Bracket' : undefined)

  it('lists parts in tree order by display name, then Mates', () => {
    const rows = assemblyTimingRows(
      status({ timings: { parts: { hA: 4, hB: 1 }, cached: [], mates: 2 } }),
      instances,
      labelFor,
    )
    expect(rows).toEqual([
      { id: 'hA', label: 'Bracket', ms: 4 },
      // Never the handle: without a workspace name the row shows the doc id.
      { id: 'hB', label: 'doc-hB', ms: 1 },
      { id: 'mates', label: 'Mates', ms: 2 },
    ])
  })

  it('marks a cache-hit part as cached', () => {
    const rows = assemblyTimingRows(
      status({ timings: { parts: { hA: 0.1, hB: 30 }, cached: ['hA'], mates: 1 } }),
      instances,
      labelFor,
    )
    expect(rows[0].label).toBe('Bracket (cached)')
    expect(rows[1].label).toBe('doc-hB')
  })

  it('adds a Sub-assemblies row only when that phase was measured and non-zero', () => {
    const measured = assemblyTimingRows(
      status({ timings: { parts: {}, cached: [], mates: 1, subassemblies: 7 } }),
      instances,
    )
    expect(measured.map(row => row.id)).toEqual(['subassemblies', 'mates'])

    const zero = assemblyTimingRows(
      status({ timings: { parts: {}, cached: [], mates: 1, subassemblies: 0 } }),
      instances,
    )
    expect(zero.map(row => row.id)).toEqual(['mates'])
  })

  it('returns no rows for a status without timings (old worker or failed solve)', () => {
    expect(assemblyTimingRows(status(), instances, labelFor)).toEqual([])
    expect(assemblyTimingRows(null, instances, labelFor)).toEqual([])
  })
})
