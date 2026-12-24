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
  it('copies a source at the origin', async () => {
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
    expect(measured?.features).toEqual([])
    expect(measured!.measures.volume).toBeCloseTo(500, 4)
  }, 240_000)

  it('subtracts a cutter at three sketch points', async () => {
    const source = boxPart('src', 4, 4, 20)
    const host = seedBuiltins({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk_plate', 40, 20),
        { id: 'ex_plate', kind: 'extrude', extrude: { sketch: '@sk_plate', distance: 5, direction: 'normal', operation: 'new' } },
        { id: 'sk_pts', kind: 'sketch', plane: '@builtin_plane_front', entities: [{ id: 'p1', kind: 'point' }, { id: 'p2', kind: 'point' }, { id: 'p3', kind: 'point' }], initial: { p1: [5, 5], p2: [20, 10], p3: [35, 15] }, constraints: [] },
      ],
    } as unknown as PartDoc)
    const run = await runHeadless({
      doc: host,
      sources: new Map([['src', source]]),
      steps: [step({ type: 'add_derive_part', featureId: 'dv1', label: 'Punch', source: 'src', targets: ['@sk_pts'], operation: 'subtract', target_body: '@body_ex_plate' })],
    })
    if (!run.ok) console.log('DEBUG', JSON.stringify({ steps: run.outcome.steps, features: run.features }, null, 2))
    expect(run.ok).toBe(true)
    expect(run.features.filter(f => f.id === 'dv1')).toEqual([])
    const measured = await measureHeadless(run.doc!, { sources: new Map([['src', source]]) })
    expect(measured?.features.filter(f => f.id === 'dv1')).toEqual([])
    expect(measured!.measures.volume).toBeCloseTo(4000 - 3 * 4 * 4 * 5, 4)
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
        { id: 'sk_pts', kind: 'sketch', plane: '@builtin_plane_front', entities: [{ id: 'p1', kind: 'point' }], initial: { p1: [20, 0] }, constraints: [] },
        { id: 'dv1', kind: 'derive_part', label: 'Copy', derive_part: { source: 'src', targets: ['@sk_pts'] } },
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
  it('runs a subtract derive with a bound source, measures it and replays its journal', async () => {
    const source = boxPart('cutter', 4, 4, 20)
    const host = seedBuiltins({
      version: 1, kind: 'part',
      features: [
        rectSketch('sk_plate', 40, 20),
        { id: 'ex_plate', kind: 'extrude', extrude: { sketch: '@sk_plate', distance: 5, direction: 'normal', operation: 'new' } },
        { id: 'sk_pts', kind: 'sketch', plane: '@builtin_plane_front', entities: [{ id: 'p1', kind: 'point' }], initial: { p1: [20, 10] }, constraints: [] },
      ],
    } as unknown as PartDoc)
    const sources = new Map([['cutter', source]])
    const { createDriveJournal } = await import('../journal')
    const journal = createDriveJournal(host)
    const run = await runHeadless({
      doc: host,
      sources,
      journal,
      steps: [step({ type: 'add_derive_part', featureId: 'dv1', label: 'Punch', source: 'cutter', targets: ['@sk_pts'], operation: 'subtract', target_body: '@body_ex_plate' })],
    })
    expect(run.ok).toBe(true)
    expect(run.features.find(f => f.id === 'dv1')).toBeUndefined()
    expect(run.bodies).toEqual(['body_ex_plate'])
    const measured = await measureHeadless(run.doc!, { sources })
    expect(measured?.features.find(f => f.id === 'dv1')).toBeUndefined()
    expect(measured!.measures.volume).toBeCloseTo(4000 - 4 * 4 * 5, 4)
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

  it('a pick on the cap of one copy is red once that copy is gone', async () => {
    const points = (ids: string[]): Record<string, unknown> => ({
      id: 'skPts', kind: 'sketch', plane: '@builtin_plane_front', constraints: [],
      entities: ids.map((id) => ({ id, kind: 'point' })),
      initial: Object.fromEntries(ids.map((id) => [id, [20 * Number(id.slice(1)), 0]])),
    })
    const host = (ids: string[], ...after: Record<string, unknown>[]): Record<string, unknown> => ({
      version: 1, kind: 'part',
      features: [
        points(ids),
        { id: 'dv1', kind: 'derive_part', label: 'Copy', derive_part: { source: 'src', targets: ['@skPts'] } },
        ...after,
      ],
    })
    const before = await derivedRun(sourceBox(4, 6, 2), host(['p0', 'p1', 'p2']))
    const mesh = h.part(before, 'body_dv1_p2_body_ex1').mesh as {
      face_data: { normal: number[] }[]; face_queries: string[]
    }
    const pick = mesh.face_queries[mesh.face_data.findIndex((f) => f.normal[2] > 0.999)]
    const use = [
      { id: 'pl1', kind: 'plane', definition: { mode: 'on_face', face: pick } },
      { id: 'sh1', kind: 'shell', shell: { faces: [pick], thickness: 0.5 } },
    ]
    const kept = await derivedRun(sourceBox(4, 6, 2), host(['p1', 'p2'], ...use))
    expect(['pl1', 'sh1'].map((id) => h.res(kept, id).status)).toEqual(['ok', 'ok'])
    const gone = await derivedRun(sourceBox(4, 6, 2), host(['p0', 'p1'], ...use))
    expect(['pl1', 'sh1'].map((id) => h.res(gone, id).status)).toEqual(['exception', 'exception'])
  }, 240_000)

  it('places three copies on a tilted plane, aligning the normal, rotating 90 and translating fixed', async () => {
    const source = sourceBox(4, 6, 2)
    const hostFeatures = (extra: Record<string, unknown>) => [
      { id: 'plTilt', kind: 'plane', definition: { mode: 'origin_rotation', origin: [10, 0, 0], rotation_axis: 'x', rotation_angle: 30 } },
      {
        id: 'skPts', kind: 'sketch', plane: '@plTilt',
        entities: [{ id: 'p0', kind: 'point' }, { id: 'p1', kind: 'point' }, { id: 'p2', kind: 'point' }],
        initial: { p0: [0, 0], p1: [20, 0], p2: [0, 20] }, constraints: [],
      },
      { id: 'dv1', kind: 'derive_part', label: 'Copy', derive_part: { source: 'src', targets: ['@skPts'], ...extra } },
    ]
    const normal = await derivedRun(source, { version: 1, kind: 'part', features: hostFeatures({}) })
    expect(h.res(normal, 'dv1').status, JSON.stringify(h.res(normal, 'dv1'))).toBe('ok')
    expect(h.res(normal, 'dv1').target_count).toBe(3)
    const ids = ['p0', 'p1', 'p2'].map(key => `body_dv1_${key}_body_ex1`)
    for (const id of ids) expect(partStore(normal, 'dv1')[id]).toBeDefined()

    const plane = h.res(normal, 'plTilt').plane as {
      origin: number[]; x_axis: number[]; y_axis: number[]; normal: number[]
    }
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const spans = (r: BuildResponse, id: string, origin: number[], bx: number[], by: number[], bn: number[]) => {
      const verts = (h.part(r, id).vertices as number[][] | undefined) ?? []
      expect(verts.length).toBeGreaterThan(0)
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minN = Infinity, maxN = -Infinity
      let minWx = Infinity, maxWx = -Infinity, minWy = Infinity, maxWy = -Infinity, minWz = Infinity, maxWz = -Infinity
      for (const v of verts) {
        const rel = [v[0] - origin[0], v[1] - origin[1], v[2] - origin[2]]
        const x = dot(rel, bx), y = dot(rel, by), n = dot(rel, bn)
        minX = Math.min(minX, x); maxX = Math.max(maxX, x)
        minY = Math.min(minY, y); maxY = Math.max(maxY, y)
        minN = Math.min(minN, n); maxN = Math.max(maxN, n)
        minWx = Math.min(minWx, v[0]); maxWx = Math.max(maxWx, v[0])
        minWy = Math.min(minWy, v[1]); maxWy = Math.max(maxWy, v[1])
        minWz = Math.min(minWz, v[2]); maxWz = Math.max(maxWz, v[2])
      }
      return {
        x: maxX - minX, y: maxY - minY, n: maxN - minN,
        wx: maxWx - minWx, wy: maxWy - minWy, wz: maxWz - minWz,
      }
    }
    // p0 sits at the plane origin [10, 0, 0].
    const p0 = [10, 0, 0]
    const normalSpans = spans(normal, ids[0], p0, plane.x_axis, plane.y_axis, plane.normal)
    expect(normalSpans.x).toBeCloseTo(4, 2)
    expect(normalSpans.y).toBeCloseTo(6, 2)
    expect(normalSpans.n).toBeCloseTo(2, 2)
    expect(normalSpans.wz).toBeGreaterThan(4)

    const rotated = await derivedRun(source, {
      version: 1, kind: 'part', features: hostFeatures({ rotation: 90 }),
    })
    expect(h.res(rotated, 'dv1').status).toBe('ok')
    const rotatedSpans = spans(rotated, ids[0], p0, plane.x_axis, plane.y_axis, plane.normal)
    expect(rotatedSpans.x).toBeCloseTo(6, 2)
    expect(rotatedSpans.y).toBeCloseTo(4, 2)
    expect(rotatedSpans.n).toBeCloseTo(2, 2)

    const fixed = await derivedRun(source, {
      version: 1, kind: 'part', features: hostFeatures({ orientation: 'fixed' }),
    })
    expect(h.res(fixed, 'dv1').status).toBe('ok')
    const fixedSpans = spans(fixed, ids[0], p0, plane.x_axis, plane.y_axis, plane.normal)
    expect(fixedSpans.wx).toBeCloseTo(4, 2)
    expect(fixedSpans.wy).toBeCloseTo(6, 2)
    expect(fixedSpans.wz).toBeCloseTo(2, 2)
  })

  it('keeps the second copy faces when the first location is deleted', async () => {
    const source = sourceBox(4, 6, 2)
    const host = (points: string[]) => ({
      version: 1, kind: 'part',
      features: [
        {
          id: 'skPts', kind: 'sketch', plane: '@builtin_plane_front',
          entities: points.map(id => ({ id, kind: 'point' })),
          initial: Object.fromEntries(points.map((id, i) => [id, [i * 10, 0]])), constraints: [],
        },
        { id: 'dv1', kind: 'derive_part', label: 'Copy', derive_part: { source: 'src', targets: ['@skPts'] } },
      ],
    })
    const before = await derivedRun(source, host(['p0', 'p1', 'p2']))
    expect(h.res(before, 'dv1').status).toBe('ok')
    const secondBefore = [...(partStore(before, 'dv1').body_dv1_p2_body_ex1.face_uuids ?? [])]
    const after = await derivedRun(source, host(['p1', 'p2']))
    expect(h.res(after, 'dv1').status).toBe('ok')
    const secondAfter = [...(partStore(after, 'dv1').body_dv1_p2_body_ex1.face_uuids ?? [])]
    expect(secondAfter).toEqual(secondBefore)
    expect(secondAfter.some(uuid => uuid !== null)).toBe(true)
  })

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
