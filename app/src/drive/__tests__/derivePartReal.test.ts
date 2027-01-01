// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { PartDoc, PartFeature } from '@/types/cad'
import { runHeadless, measureHeadless, seedBuiltins } from '../headlessOps'
import { resolveHeadlessDerivedSources } from '../headlessDerive'
import { solveLocally } from '@/kernel/solveLocally'
import { onFeatureStart } from '@/kernel/featureProgress'
import { derivedSourceCacheSize, resetDerivedSourceCache } from '@/kernel/derivedSourceCache'
import { partSolvePayload } from '../solveWriteBack'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader, setSolveLocalsForTest } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import type { ScriptStep } from '../scriptRunner'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import type { OccModule } from '@/kernel/occ/occTypes'
import type { BuildResponse } from '@/kernel/builder'
import type { PartSolid } from '@/kernel/types3d'

const oc = await loadOcc()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(async () => oc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc && solveBytes
const step = (mutation: Record<string, unknown>): ScriptStep => ({ mutation } as ScriptStep)

function rectSketch(id: string, w: number, h: number, x0 = 0, y0 = 0, plane = '@builtin_plane_front'): PartFeature {
  const points: [number, number][] = [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]]
  const entities = points.map((_, i) => ({ id: `l${i}`, kind: 'line' }))
  const initial: Record<string, number[]> = {}
  const constraints: Record<string, unknown>[] = []
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]
    initial[`l${i}`] = [a[0], a[1], b[0], b[1]]
    constraints.push({ id: `c${i}`, kind: 'coincident', a: { entity: `l${i}`, point: 'end' }, b: { entity: `l${(i + 1) % points.length}`, point: 'start' } })
    constraints.push({ id: `h${i}`, kind: a[1] === b[1] ? 'horizontal' : 'vertical', target: { entity: `l${i}` } })
  })
  return { id, kind: 'sketch', plane, entities, initial, constraints } as unknown as PartFeature
}

function boxPart(_id: string, w: number, h: number, d: number, unit?: 'inch'): PartDoc {
  return seedBuiltins({
    version: 1, kind: 'part', ...(unit ? { length_unit: unit } : {}),
    features: [
      rectSketch('sk1', w, h),
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: d, direction: 'normal', operation: 'new' } },
    ],
  } as unknown as PartDoc)
}

describe.skipIf(!ready)('derive part real', () => {
  it('copies a source once at the origin with the same geometry', async () => {
    const source = boxPart('src', 10, 10, 5)
    const host = seedBuiltins({ version: 1, kind: 'part', features: [] } as unknown as PartDoc)
    const run = await runHeadless({
      doc: host,
      sources: new Map([['src', source]]),
      steps: [step({ type: 'add_derive_part', featureId: 'dv1', label: 'Copy', source: 'src' })],
    })
    if (!run.ok) console.log('DEBUG', JSON.stringify({ steps: run.outcome.steps, features: run.features }, null, 2))
    expect(run.ok).toBe(true)
    expect(run.features).toEqual([])
    expect(run.bodies).toEqual(['body_dv1_origin_body_ex1'])
    const measured = await measureHeadless(run.doc!, { sources: new Map([['src', source]]) })
    const sourceMeasured = await measureHeadless(source)
    expect(measured?.features).toEqual([])
    expect(measured!.measures.volume).toBeCloseTo(500, 4)
    expect(measured!.measures.volume).toBeCloseTo(sourceMeasured!.measures.volume, 6)
    expect(measured!.measures.area).toBeCloseTo(sourceMeasured!.measures.area, 6)
    expect(measured!.measures.bbox).toEqual(sourceMeasured!.measures.bbox)
  }, 240_000)

  it('copies every source body once at the origin', async () => {
    const source = seedBuiltins({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 5, direction: 'normal', operation: 'new' } },
        rectSketch('sk2', 2, 2, 20, 0),
        { id: 'ex2', kind: 'extrude', extrude: { sketch: '@sk2', distance: 3, direction: 'normal', operation: 'new' } },
      ],
    } as unknown as PartDoc)
    const host = seedBuiltins({ version: 1, kind: 'part', features: [] } as unknown as PartDoc)
    const run = await runHeadless({
      doc: host,
      sources: new Map([['src', source]]),
      steps: [step({ type: 'add_derive_part', featureId: 'dv1', label: 'Copy', source: 'src' })],
    })
    expect(run.ok).toBe(true)
    expect(run.features).toEqual([])
    expect([...(run.bodies ?? [])].sort()).toEqual([
      'body_dv1_origin_body_ex1', 'body_dv1_origin_body_ex2',
    ])
    const measured = await measureHeadless(run.doc!, { sources: new Map([['src', source]]) })
    expect(measured?.features).toEqual([])
    expect(measured!.measures.volume).toBeCloseTo(4 * 4 * 5 + 2 * 2 * 3, 4)
  }, 240_000)

  it('refuses retired placement fields on the derive add step', async () => {
    const source = boxPart('src', 4, 4, 20)
    const host = seedBuiltins({ version: 1, kind: 'part', features: [] } as unknown as PartDoc)
    for (const field of [
      { targets: ['@sk1'] },
      { orientation: 'fixed' },
      { rotation: 90 },
      { flip: true },
    ]) {
      const run = await runHeadless({
        doc: host,
        sources: new Map([['src', source]]),
        steps: [step({ type: 'add_derive_part', featureId: 'dv1', source: 'src', ...field })],
      })
      expect(run.ok).toBe(false)
      expect(JSON.stringify(run.outcome)).toContain(Object.keys(field)[0])
    }
  }, 240_000)
})

describe.skipIf(!ready)('derive part edge cases real', () => {
  it('reports a source build failure on the derive', async () => {
    const broken = seedBuiltins({
      version: 1, kind: 'part',
      features: [
        { id: 'ex_bad', kind: 'extrude', extrude: { sketch: '@missing', distance: 5, direction: 'normal', operation: 'new' } },
      ],
    } as unknown as PartDoc)
    const host = seedBuiltins({ version: 1, kind: 'part', features: [] } as unknown as PartDoc)
    const run = await runHeadless({
      doc: host,
      sources: new Map([['broken', broken]]),
      steps: [step({ type: 'add_derive_part', featureId: 'dv1', label: 'Copy', source: 'broken' })],
    })
    const problem = run.features.find(f => f.id === 'dv1')
    expect(problem?.status).toBe('exception')
    expect(problem?.message).toContain('does not build')
    expect(problem?.message).toContain('extrude 1')
  }, 240_000)

  it('reports a missing source by name', async () => {
    const host = seedBuiltins({ version: 1, kind: 'part', features: [] } as unknown as PartDoc)
    const run = await runHeadless({
      doc: host,
      sources: new Map(),
      steps: [step({ type: 'add_derive_part', featureId: 'dv1', label: 'Bracket', source: 'missing' })],
    })
    const problem = run.features.find(f => f.id === 'dv1')
    expect(problem?.status).toBe('exception')
    expect(problem?.message).toContain('the source part')
    expect(problem?.message).toContain('Bracket')
    expect(problem?.message).toContain('is not in this workspace')
  }, 240_000)

  it('scales an inch source into a millimetre host by 25.4', async () => {
    const source = boxPart('src', 1, 1, 1, 'inch')
    const host = seedBuiltins({ version: 1, kind: 'part', features: [] } as unknown as PartDoc)
    const run = await runHeadless({
      doc: host,
      sources: new Map([['src', source]]),
      steps: [step({ type: 'add_derive_part', featureId: 'dv1', label: 'Copy', source: 'src' })],
    })
    expect(run.ok).toBe(true)
    expect(run.features.find(f => f.id === 'dv1')).toBeUndefined()
    const measured = await measureHeadless(run.doc!, { sources: new Map([['src', source]]) })
    expect(measured?.features.find(f => f.id === 'dv1')).toBeUndefined()
    expect(measured!.measures.volume).toBeCloseTo(25.4 ** 3, 1)
  }, 240_000)

  it('derives a derive and follows a source edit two levels up', async () => {
    const base = boxPart('base', 10, 10, 5)
    const mid = seedBuiltins({
      version: 1, kind: 'part',
      features: [{ id: 'dv_mid', kind: 'derive_part', label: 'Mid', derive_part: { source: 'base' } }],
    } as unknown as PartDoc)
    const top = seedBuiltins({
      version: 1, kind: 'part',
      features: [{ id: 'dv_top', kind: 'derive_part', label: 'Top', derive_part: { source: 'mid' } }],
    } as unknown as PartDoc)
    const sources = new Map([['base', base], ['mid', mid]])
    const measured = await measureHeadless(top, { sources })
    expect(measured?.features.find(f => f.id === 'dv_top')).toBeUndefined()
    expect(measured!.measures.volume).toBeCloseTo(500, 3)
    expect(measured!.measures.bodies).toBe(1)

    const base2 = boxPart('base', 10, 10, 8)
    const measured2 = await measureHeadless(top, { sources: new Map([['base', base2], ['mid', mid]]) })
    expect(measured2?.features.find(f => f.id === 'dv_top')).toBeUndefined()
    expect(measured2!.measures.volume).toBeCloseTo(800, 3)
  }, 240_000)

  it('is red on a cycle landed behind the guard and still finishes', async () => {
    const b = seedBuiltins({
      version: 1, kind: 'part',
      features: [{ id: 'dv_b', kind: 'derive_part', label: 'B', derive_part: { source: 'c' } }],
    } as unknown as PartDoc)
    const c = seedBuiltins({
      version: 1, kind: 'part',
      features: [{ id: 'dv_c', kind: 'derive_part', label: 'C', derive_part: { source: 'b' } }],
    } as unknown as PartDoc)
    const a = seedBuiltins({
      version: 1, kind: 'part',
      features: [{ id: 'dv_a', kind: 'derive_part', label: 'A', derive_part: { source: 'b' } }],
    } as unknown as PartDoc)
    const run = await runHeadless({
      doc: a,
      sources: new Map([['b', b], ['c', c]]),
      steps: [],
    })
    const problem = run.features.find(f => f.id === 'dv_a')
    expect(problem?.status).toBe('exception')
    expect(problem?.message).toBe('circular derive: b, c, b')
  }, 240_000)
})


describe.skipIf(!ready)('derive cache and prefix reuse real', () => {
  it('builds a source once, reuses the host prefix and rebuilds only the dirty tail', async () => {
    resetDerivedSourceCache({ dispose: true })
    const sourceOf = (d: number) => seedBuiltins({
      version: 1, kind: 'part',
      features: [
        rectSketch('src_sk1', 10, 10),
        { id: 'src_ex', kind: 'extrude', extrude: { sketch: '@src_sk1', distance: d, direction: 'normal', operation: 'new' } },
      ],
    } as unknown as PartDoc)
    const sourceA = sourceOf(5)
    const sourceB = sourceOf(7)
    const host = seedBuiltins({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 10, 10),
        { id: 'host_ex', kind: 'extrude', extrude: { sketch: '@sk1', distance: 2, direction: 'normal', operation: 'new' } },
        { id: 'dv1', kind: 'derive_part', label: 'Copy', derive_part: { source: 'src' } },
      ],
    } as unknown as PartDoc)
    const payload = partSolvePayload(host, 'host-cache')
    const marks: string[] = []
    const stop = onFeatureStart(id => marks.push(id))
    try {
      const lookupA = await resolveHeadlessDerivedSources(payload, 'host-cache', new Map([['src', sourceA]]), undefined)
      const first = await solveLocally(payload, { derivedSources: lookupA })
      expect((first?.result as Record<string, { status?: string }>).dv1?.status).toBe('ok')
      expect(marks).toContain('src_ex')
      expect(derivedSourceCacheSize()).toBe(1)

      // Same source: cache hit and clean prefix, no feature solved at all.
      marks.length = 0
      const lookupA2 = await resolveHeadlessDerivedSources(payload, 'host-cache', new Map([['src', sourceA]]), undefined)
      const second = await solveLocally(payload, { derivedSources: lookupA2 })
      expect((second?.result as Record<string, { status?: string }>).dv1?.status).toBe('ok')
      expect(marks).toEqual([])
      expect(derivedSourceCacheSize()).toBe(1)

      // Source edit: the derive and features below it rebuild, the host prefix
      // above it is carried over, and the old source stays cached for the LRU.
      marks.length = 0
      const lookupB = await resolveHeadlessDerivedSources(payload, 'host-cache', new Map([['src', sourceB]]), undefined)
      const third = await solveLocally(payload, { derivedSources: lookupB })
      expect((third?.result as Record<string, { status?: string }>).dv1?.status).toBe('ok')
      expect(marks).toContain('src_ex')
      expect(marks).toContain('dv1')
      expect(marks).not.toContain('sk1')
      expect(marks).not.toContain('host_ex')
      expect(derivedSourceCacheSize()).toBe(2)
    } finally {
      stop()
    }
  }, 240_000)
})

describe.skipIf(!ready)('derive part headless sources and replay', () => {
  it('runs a new-body derive with a bound source, measures it and replays its journal', async () => {
    const source = boxPart('cutter', 4, 4, 20)
    const host = seedBuiltins({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk_plate', 40, 20),
        { id: 'ex_plate', kind: 'extrude', extrude: { sketch: '@sk_plate', distance: 5, direction: 'normal', operation: 'new' } },
      ],
    } as unknown as PartDoc)
    const sources = new Map([['cutter', source]])
    const { createDriveJournal } = await import('../journal')
    const journal = createDriveJournal(host)
    const run = await runHeadless({
      doc: host,
      sources,
      journal,
      steps: [step({ type: 'add_derive_part', featureId: 'dv1', label: 'Copy', source: 'cutter' })],
    })
    expect(run.ok).toBe(true)
    expect(run.features.find(f => f.id === 'dv1')).toBeUndefined()
    expect(run.bodies).toEqual(['body_ex_plate', 'body_dv1_origin_body_ex1'])
    const measured = await measureHeadless(run.doc!, { sources })
    expect(measured?.features.find(f => f.id === 'dv1')).toBeUndefined()
    expect(measured!.measures.volume).toBeCloseTo(4000 + 4 * 4 * 20, 4)
    const repro = journal.repro()
    expect(repro).not.toBeNull()
    const { docHashOf } = await import('../docHash')
    expect(repro!.docHash).toBe(docHashOf(host))
    const { createHeadlessPart } = await import('../headlessPart')
    const { replayJournal } = await import('../replay')
    const replayed = createHeadlessPart({ doc: repro!.doc as PartDoc, docId: 'replay', sources })
    const outcome = await replayJournal(repro!, replayed.session, () => replayed.idle())
    expect(outcome.ok).toBe(true)
    expect(outcome.finalHash).toBe(run.docHash)
  }, 240_000)
})


describe.skipIf(!ready)('derive part placement and naming real', () => {
  const occ = oc as OccModule
  const h = new SharedHarness(occ)

  async function derivedRun(
    source: Record<string, unknown>,
    host: Record<string, unknown>,
  ): Promise<BuildResponse> {
    setSolveLocalsForTest(async () => occ)
    const lookup = await resolveHeadlessDerivedSources(
      host, 'derive-host', new Map([['src', source as unknown as PartDoc]]), undefined,
    )
    return h.run(host, lookup !== undefined ? { derivedSources: lookup } : {})
  }

  function partStore(r: BuildResponse, featureId: string): Record<string, PartSolid> {
    return r._build_state!.checkpoints[featureId].body_store_snapshot as Record<string, PartSolid>
  }

  function sourceBox(w: number, hgt: number, d: number): Record<string, unknown> {
    return {
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', w, hgt),
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: d, direction: 'normal', operation: 'new' } },
      ],
    }
  }

  function bboxOf(r: BuildResponse, id: string): number[] {
    const verts = (h.part(r, id).vertices as number[][] | undefined) ?? []
    expect(verts.length).toBeGreaterThan(0)
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (const v of verts) {
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i], v[i])
        max[i] = Math.max(max[i], v[i])
      }
    }
    return [...min, ...max].map((n) => {
      const rounded = Math.round(n * 1e6) / 1e6
      return rounded === 0 ? 0 : rounded
    })
  }

  it('derives a two-body source once, then Instance Pattern places copies at sketch points', async () => {
    const source = {
      version: 1, kind: 'part',
      features: [
        rectSketch('sk1', 4, 6, 0, 0),
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 2, direction: 'normal', operation: 'new' } },
        rectSketch('sk2', 2, 2, 20, 0),
        { id: 'ex2', kind: 'extrude', extrude: { sketch: '@sk2', distance: 2, direction: 'normal', operation: 'new' } },
      ],
    }
    const host = {
      version: 1, kind: 'part',
      features: [
        {
          id: 'skPts', kind: 'sketch', plane: '@builtin_plane_front',
          entities: [{ id: 'p0', kind: 'point' }, { id: 'p1', kind: 'point' }, { id: 'p2', kind: 'point' }],
          initial: { p0: [0, 0], p1: [50, 0], p2: [0, 50] }, constraints: [],
        },
        { id: 'dv1', kind: 'derive_part', label: 'Copy', derive_part: { source: 'src' } },
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_dv1_origin_body_ex1', operation: 'new',
            targets: ['@skPts'], reference: 'entity:skPts:p0',
          },
        },
      ],
    }
    const built = await derivedRun(source, host)
    expect(h.res(built, 'dv1').status, JSON.stringify(h.res(built, 'dv1'))).toBe('ok')
    expect(h.res(built, 'ip1').status, JSON.stringify(h.res(built, 'ip1'))).toBe('ok')
    expect(Object.keys(partStore(built, 'ip1')).sort()).toEqual([
      'body_dv1_origin_body_ex1', 'body_dv1_origin_body_ex2', 'body_ip1', 'body_ip1_1',
    ])
    // The two derived bodies stay at the origin, one per source body.
    expect(bboxOf(built, 'body_dv1_origin_body_ex1')).toEqual([0, 0, 0, 4, 6, 2])
    expect(bboxOf(built, 'body_dv1_origin_body_ex2')).toEqual([20, 0, 0, 22, 2, 2])
    // p0 is the reference slot (no copy); p1 and p2 carry the two copies.
    expect(bboxOf(built, 'body_ip1')).toEqual([50, 0, 0, 54, 6, 2])
    expect(bboxOf(built, 'body_ip1_1')).toEqual([0, 50, 0, 4, 56, 2])
    expect(partStore(built, 'dv1')['body_dv1_origin_body_ex1'].face_uuids)
      .toEqual(partStore(built, 'ip1')['body_dv1_origin_body_ex1'].face_uuids)
  }, 240_000)

  it('keeps a host sketch on a derived face and a fillet on a derived edge across a source edit', async () => {
    const hostBase = {
      id: 'host-base', kind: 'derive_part' as const, label: 'Copy' as const,
      derive_part: { source: 'src' },
    }
    const first = await derivedRun(sourceBox(10, 10, 5), {
      version: 1, kind: 'part',
      features: [
        rectSketch('skH', 2, 2, 20, 20),
        { id: 'exH', kind: 'extrude', extrude: { sketch: '@skH', distance: 1, direction: 'normal', operation: 'new' } },
        hostBase,
      ],
    })
    expect(h.res(first, 'host-base').status).toBe('ok')
    const derivedId = 'body_host-base_origin_body_ex1'
    const derivedPart = h.part(first, derivedId) as {
      mesh?: { face_data?: Array<{ surface_type?: string; normal?: number[] }>; face_queries?: string[] }
      edge_queries?: string[]
    }
    const faceData = derivedPart.mesh?.face_data ?? []
    const faceQueries = derivedPart.mesh?.face_queries ?? []
    const topIndex = faceData.findIndex(face =>
      face.surface_type === 'flatface' && (face.normal?.[2] ?? 0) > 0.99)
    expect(topIndex).toBeGreaterThanOrEqual(0)
    const faceQuery = faceQueries[topIndex]
    const edgeQuery = (derivedPart.edge_queries ?? [])[0]
    expect(edgeQuery).toBeTruthy()

    const withHostFeatures = (source: Record<string, unknown>) => derivedRun(source, {
      version: 1, kind: 'part',
      features: [
        rectSketch('skH', 2, 2, 20, 20),
        { id: 'exH', kind: 'extrude', extrude: { sketch: '@skH', distance: 1, direction: 'normal', operation: 'new' } },
        hostBase,
        { id: 'skOnDerived', kind: 'sketch', plane: faceQuery, entities: [], constraints: [] },
        { id: 'filOnDerived', kind: 'fillet', fillet: { edges: [edgeQuery], radius: 0.5 } },
      ],
    })
    const after = await withHostFeatures(sourceBox(12, 10, 5))
    expect(h.res(after, 'host-base').status, JSON.stringify(h.res(after, 'host-base'))).toBe('ok')
    expect(h.res(after, 'skOnDerived').status).not.toBe('exception')
    expect(h.res(after, 'filOnDerived').status, JSON.stringify(h.res(after, 'filOnDerived'))).toBe('ok')

    const directA = await derivedRun(sourceBox(10, 10, 5), { version: 1, kind: 'part', features: [hostBase] })
    const directB = await derivedRun(sourceBox(12, 10, 5), { version: 1, kind: 'part', features: [hostBase] })
    expect(partStore(directB, 'host-base')[derivedId].face_uuids).toEqual(
      partStore(directA, 'host-base')[derivedId].face_uuids,
    )
  })

  it('drops the warm source cache on a source-build trap and recovers on the fresh module', async () => {
    setSolveLocalsForTest(async () => occ)
    resetDerivedSourceCache({ dispose: true })
    const host = () => ({
      version: 1, kind: 'part',
      features: [{ id: 'dv1', kind: 'derive_part', label: 'Copy', derive_part: { source: 'src' } }],
    })
    const warm = host()
    const warmLookup = await resolveHeadlessDerivedSources(
      warm, 'warm', new Map([['src', sourceBox(4, 4, 2) as unknown as PartDoc]]), undefined,
    )
    const first = await solveLocally(partSolvePayload(warm as unknown as PartDoc, 'warm'), { derivedSources: warmLookup })
    expect((first?.result as Record<string, { status?: string }>).dv1?.status).toBe('ok')
    expect(derivedSourceCacheSize()).toBe(1)

    const trapping = new Proxy(occ, {
      get(target, prop) {
        if (prop === 'BRepBuilderAPI_MakeEdge_3') {
          return function trap(): never {
            throw new WebAssembly.RuntimeError('memory access out of bounds')
          }
        }
        if (prop === 'then') return undefined
        return Reflect.get(target, prop, target)
      },
    }) as OccModule
    let loads = 0
    setOccLoader(async () => {
      loads += 1
      return loads === 1 ? trapping : occ
    })
    const cold = host()
    const coldLookup = await resolveHeadlessDerivedSources(
      cold, 'cold', new Map([['src', sourceBox(5, 5, 3) as unknown as PartDoc]]), undefined,
    )
    const second = await solveLocally(partSolvePayload(cold as unknown as PartDoc, 'cold'), { derivedSources: coldLookup })
    expect((second?.result as Record<string, { status?: string }>).dv1?.status).toBe('ok')
    // The trapped build dropped the warm source; only the freshly built source is cached.
    expect(loads).toBe(2)
    expect(derivedSourceCacheSize()).toBe(1)
  }, 120_000)
})
