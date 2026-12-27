import { describe, it, expect } from 'vitest'
import { assemblyTimingRows, featureTimingRows } from '@/components/rebuild/timingRows'
import type { PartFeature, PartInstance } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import { featureRowName } from '@/utils/core/displayNames'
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

  it('reproduces the part editor rows: tree names, feature order, timed only', () => {
    const rows = featureTimingRows(
      { cut1: 4, sketch1: 2.3, extrude1: 1.1, ghost: 9 },
      features,
    )
    expect(rows).toEqual([
      { id: 'sketch1', label: "sketch 'Sketch 1'", ms: 2.3 },
      { id: 'extrude1', label: "extrude 'Extrude 1'", ms: 1.1 },
      { id: 'cut1', label: 'cut 1', ms: 4 },
    ])
  })

  it('gives two unlabelled features of one kind distinct ordinals', () => {
    // The report: both rows read `extrude` in the popover, so they looked the
    // same while the tree told them apart.
    const rows = featureTimingRows({ ex1: 1, ex2: 2 }, [
      { id: 'ex1', kind: 'extrude' },
      { id: 'ex2', kind: 'extrude' },
    ] as PartFeature[])
    expect(rows.map(row => row.label)).toEqual(['extrude 1', 'extrude 2'])
  })

  it('names a variable row by its own label', () => {
    const rows = featureTimingRows({ v1: 0.5 }, [
      { id: 'v1', kind: 'variable', label: 'width', variable: { expression: '20' } },
    ] as PartFeature[])
    expect(rows[0].label).toBe('width')
  })

  it('names a timed built-in row as the tree names it', () => {
    const rows = featureTimingRows({ Origin: 0.1, Top: 0.2 }, [
      { id: 'Origin', kind: 'origin' },
      { id: 'Top', kind: 'plane' },
    ] as PartFeature[])
    expect(rows.map(row => row.label)).toEqual(['Origin', 'Top'])
  })

  it('labels every row exactly as the feature tree names it', () => {
    // The parity ratchet: labelled, unlabelled, variable, built-in and a label
    // that repeats its kind word. The popover and the tree read one rule now.
    const mixed = [
      { id: 'Origin', kind: 'origin' },
      { id: 'Top', kind: 'plane' },
      { id: 'sk1', kind: 'sketch', label: 'Base profile' },
      { id: 'ex1', kind: 'extrude' },
      { id: 'ex2', kind: 'extrude' },
      { id: 'sw1', kind: 'sweep', label: 'Sweep' },
      { id: 'v1', kind: 'variable', label: 'width', variable: { expression: '20' } },
      { id: 'v2', kind: 'variable', variable: { expression: '3' } },
    ] as PartFeature[]
    const timings = { Origin: 0.1, Top: 0.1, sk1: 2, ex1: 1, ex2: 1, sw1: 1, v1: 0.5, v2: 0.5 }
    expect(featureTimingRows(timings, mixed).map(row => row.label))
      .toEqual(mixed.map(feature => featureRowName(feature, mixed)))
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
      // Never the handle or doc id: without a workspace name the row says it is missing.
      { id: 'hB', label: 'Missing part', ms: 1 },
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
    expect(rows[1].label).toBe('Missing part')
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
