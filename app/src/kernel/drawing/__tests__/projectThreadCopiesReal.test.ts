// @vitest-environment node
//
// A cosmetic thread follows its bore through every feature that copies or moves
// it (real OCC): the feature mirror, the part mirror, transform, part pattern
// and derive. Each case asserts the thread rows of the projection and that every
// row sits on the axis of the bore face it names, so a row left at the source's
// place fails even when the count is right.

import { beforeAll, describe, expect, it } from 'vitest'
import { projectViews } from '../projectViews'
import { decodeDvp, type DvpProjection } from '../dvpCodec'
import { FRAMES, extrude, installProjectionKernel, oc, rectSketch, solveBytes, threadedPlate } from './projectTestUtils'
import { resolveDerivedSources, runEphemeralBuild } from '../../solveLocally'
import { SharedHarness } from '../../occ/sharedHarness'
import { lookupOfSources } from '../../derivedSourceTypes'
import { collectThreadSites, tappedFaces } from '../../threadSites'
import { toPartBundle } from '../../partBundle'
import type { PartResult, SketchData } from '@/types/cad'

type Dict = Record<string, unknown>

/** The tapped plate (40 x 30 x 20, M6 at 20, 15) with features after its hole. */
const plateThen = (...extra: Dict[]): Dict => {
  const spec = threadedPlate()
  return { ...spec, features: [...(spec.features as Dict[]), ...extra] }
}

const plane = (id: string, base: 'front' | 'top' | 'right', offset: number): Dict =>
  ({ id, kind: 'plane', definition: { mode: 'offset', plane: `@builtin_plane_${base}`, offset } })
const mirror = (id: string, def: Dict): Dict => ({ id, kind: 'mirror', mirror: def })
const transform = (id: string, def: Dict): Dict => ({ id, kind: 'transform', transform: def })

/** A plain block beside the plate, sharing its x = 40 side. */
const block: Dict[] = [
  rectSketch('skBlock', 20, 30, '@builtin_plane_front', { offsetX: 40 }),
  { id: 'ex2', kind: 'extrude', extrude: { sketch: '$skBlock', distance: 20, direction: 'reverse', operation: 'new' } },
]

/** A block around the whole plate and deeper, so the plate's bore leaves a post in it. */
const enclosing: Dict[] = [
  rectSketch('skBlock', 60, 50, '@builtin_plane_front', { offsetX: -10, offsetY: -10 }),
  { id: 'ex2', kind: 'extrude', extrude: { sketch: '$skBlock', distance: 30, direction: 'reverse', operation: 'new' } },
]

/** A second tapped hole, M4 at (8, 8), so one part carries two thread sizes. */
const secondHole: Dict[] = [
  {
    id: 'skHole2', kind: 'sketch', plane: '@builtin_plane_front',
    entities: [{ id: 'hole', kind: 'point' }], initial: { hole: [8, 8] }, constraints: [],
  },
  {
    id: 'h2', kind: 'hole',
    hole: {
      sketch: '@skHole2', diameter: 3.3, depth_mode: 'blind', depth: 10, direction: 'reverse',
      target: '@body_ex1', thread: { designation: 'M4x0.7', nominal: 4, pitch: 0.7 },
    },
  },
]

async function project(spec: Dict, derived?: Parameters<typeof projectViews>[6]): Promise<DvpProjection> {
  const result = await projectViews(spec, undefined, [FRAMES.front], [], 1, undefined, derived)
  expect(result, 'OCC unavailable').not.toBeNull()
  return decodeDvp(result!.projections[0])
}

async function resultsOf(spec: Dict): Promise<Record<string, SketchData & { solver_warning?: string }>> {
  const results = await runEphemeralBuild(spec, undefined, built => structuredClone(built.response.result))
  return results as Record<string, SketchData & { solver_warning?: string }>
}

/** Every row's start lies on the axis of the bore face it names. */
function expectOnBores(dvp: DvpProjection): void {
  for (const row of dvp.threads!) {
    const face = dvp.faces[row.face]
    expect(face.surface).toBe('cylinderface')
    const { origin, axis } = face.frame!
    const d = row.center.map((c, i) => c - origin[i])
    const along = d.reduce((sum, c, i) => sum + c * axis[i], 0)
    expect(Math.hypot(...d.map((c, i) => c - along * axis[i]))).toBeLessThan(1e-6)
    expect(Math.abs(row.axis.reduce((sum, c, i) => sum + c * axis[i], 0))).toBeCloseTo(1, 9)
  }
}

/** The rows' centres, rounded and sorted, for a set comparison. */
const centres = (dvp: DvpProjection): number[][] =>
  dvp.threads!.map(row => row.center.map(c => Math.round(c * 1e6) / 1e6 + 0))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])

const HOME = [20, 15, 0]

describe.skipIf(!oc || !solveBytes)('cosmetic threads on copied and moved bores (real OCC)', () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  const cases: { name: string; extra: Dict[]; at: number[][] }[] = [
    {
      name: 'a mirror of the hole feature',
      extra: [plane('pl', 'right', 13), mirror('m1', { subject: 'feature', source_features: ['@h1'], plane: '@pl' })],
      at: [[6, 15, 0], HOME],
    },
    {
      name: 'a part mirrored into a new part',
      extra: [mirror('m1', { body: '@body_ex1', plane: '@builtin_plane_right', keep_original: true, merge: false })],
      at: [[-20, 15, 0], HOME],
    },
    {
      name: 'a part mirrored and merged',
      extra: [mirror('m1', { body: '@body_ex1', plane: '@builtin_plane_right', keep_original: true, merge: true })],
      at: [[-20, 15, 0], HOME],
    },
    {
      name: 'a part mirrored in place',
      extra: [mirror('m1', { body: '@body_ex1', plane: '@builtin_plane_right', keep_original: false })],
      at: [[-20, 15, 0]],
    },
    {
      name: 'a part transformed into a new part',
      extra: [transform('t1', {
        bodies: ['@body_ex1'], operation: 'new', translation: [100, 0, 0],
        rotation_axis_direction: [0, 0, 1], rotation_angle: 90,
      })],
      at: [HOME, [85, 20, 0]],
    },
    {
      name: 'a part transformed in place',
      extra: [transform('t1', {
        bodies: ['@body_ex1'], operation: 'replace', translation: [100, 0, 5],
        rotation_axis_direction: [0, 0, 1], rotation_angle: 90,
      })],
      at: [[85, 20, 5]],
    },
    {
      name: 'a part pattern of new parts',
      extra: [{
        id: 'p1', kind: 'linear_pattern',
        linear_pattern: {
          subject: 'body', source_body: '@body_ex1', operation: 'new', count: 3, pitch: 50, direction: [1, 0, 0],
        },
      }],
      at: [HOME, [70, 15, 0], [120, 15, 0]],
    },
    {
      name: 'a part pattern fused into the source',
      extra: [{
        id: 'p1', kind: 'linear_pattern',
        linear_pattern: {
          subject: 'body', source_body: '@body_ex1', operation: 'add', count: 2, pitch: 40, direction: [1, 0, 0],
        },
      }],
      at: [HOME, [60, 15, 0]],
    },
    {
      name: 'a mirror of a moved part',
      extra: [
        transform('t1', { bodies: ['@body_ex1'], operation: 'replace', translation: [10, 0, 0] }),
        mirror('m1', { body: '@body_ex1', plane: '@builtin_plane_right', keep_original: true, merge: false }),
      ],
      at: [[-30, 15, 0], [30, 15, 0]],
    },
    {
      name: 'a move of a mirrored copy',
      extra: [
        mirror('m1', { body: '@body_ex1', plane: '@builtin_plane_right', keep_original: true, merge: false }),
        transform('t1', { bodies: ['@body_m1'], operation: 'replace', translation: [0, 7, 0] }),
      ],
      at: [[-20, 22, 0], HOME],
    },
    {
      name: 'a kept tool of a union',
      extra: [
        ...block,
        { id: 'u1', kind: 'boolean', boolean: {
          operation: 'union', target: '@body_ex2', tools: ['@body_ex1'], keep_tools: true,
        } },
      ],
      at: [HOME, HOME],
    },
    {
      name: 'both parts of a two-part transform',
      extra: [
        mirror('m1', { body: '@body_ex1', plane: '@builtin_plane_right', keep_original: true, merge: false }),
        transform('t1', { bodies: ['@body_ex1', '@body_m1'], operation: 'new', translation: [100, 0, 0] }),
      ],
      at: [[-20, 15, 0], HOME, [80, 15, 0], [120, 15, 0]],
    },
    {
      // The kept tool keeps its thread; the post its bore left in the target
      // has none.
      name: 'a kept tool of a subtraction, not of the post',
      extra: [...enclosing, { id: 'u1', kind: 'boolean', boolean: {
        operation: 'subtract', target: '@body_ex2', tools: ['@body_ex1'], keep_tools: true,
      } }],
      at: [HOME],
    },
    {
      name: 'nothing when a subtraction consumes the tapped part',
      extra: [...enclosing, { id: 'u1', kind: 'boolean', boolean: {
        operation: 'subtract', target: '@body_ex2', tools: ['@body_ex1'], keep_tools: false,
      } }],
      at: [],
    },
  ]

  it.each(cases)('draws the thread of $name', async ({ extra, at }) => {
    const spec = plateThen(...extra)
    const results = await resultsOf(spec)
    const last = extra[extra.length - 1].id as string
    expect((results[last] as unknown as Dict).status, String((results[last] as unknown as Dict).exception)).toBe('ok')
    const dvp = await project(spec)
    expect(centres(dvp)).toEqual(at)
    expectOnBores(dvp)
    for (const row of dvp.threads!) {
      expect(row.major).toBeCloseTo(3, 9)
      expect(row.minor).toBeCloseTo(2.5, 9)
      expect(row.length).toBeCloseTo(8, 9)
    }
  }, 60_000)

  it('keeps each thread size on a copy of a part that carries two', async () => {
    const dvp = await project(plateThen(
      ...secondHole,
      mirror('m1', { body: '@body_ex1', plane: '@builtin_plane_right', keep_original: true, merge: false }),
    ))
    expectOnBores(dvp)
    const rows = dvp.threads!.map(row => [Math.round(row.center[0]), row.major]).sort((a, b) => a[0] - b[0])
    expect(rows).toEqual([[-20, 3], [-8, 2], [8, 2], [20, 3]])
  }, 60_000)

  it.each([
    { unit: 'mm', inch: false },
    { unit: 'inch', inch: true },
  ])('draws the thread of a part derived from an $unit source', async ({ inch }) => {
    const source = { ...threadedPlate({ inch }), id: 'src' }
    const sources = await resolveDerivedSources([{ docId: 'src', key: `threaded-${inch}`, name: 'Plate', spec: source as never }])
    expect(sources.get('src')!.failure).toBeUndefined()
    const lookup = lookupOfSources(sources)
    const spec = { features: [{ id: 'd1', kind: 'derive_part', derive_part: { source: 'src', operation: 'new', targets: [] } }] }
    const dvp = await project(spec, lookup)
    // The unit factor is a unit change, so an inch source keeps its M6.
    expect(centres(dvp)).toEqual([HOME])
    expectOnBores(dvp)
    expect(dvp.threads![0].major).toBeCloseTo(3, 9)
    expect(dvp.threads![0].minor).toBeCloseTo(2.5, 6)
    expect(dvp.threads![0].length).toBeCloseTo(8, 6)
  }, 60_000)

  // The derived bore continues a plain one of the host, which keeps its name.
  it('draws the thread of a part derived onto a plain bore', async () => {
    const sources = await resolveDerivedSources([{ docId: 'src', key: 'threaded-add', name: 'Plate', spec: { ...threadedPlate(), id: 'src' } as never }])
    const spec = { features: [
      rectSketch('sk1', 40, 30), extrude('sk1', 'ex1', 10),
      {
        id: 'skHole', kind: 'sketch', plane: '@builtin_plane_front',
        entities: [{ id: 'hole', kind: 'point' }], initial: { hole: [20, 15] }, constraints: [],
      },
      { id: 'h1', kind: 'hole', hole: { sketch: '@skHole', diameter: 5, depth_mode: 'through_all', direction: 'normal', target: '@body_ex1' } },
      { id: 'd1', kind: 'derive_part', derive_part: { source: 'src', operation: 'add', target_body: '@body_ex1', targets: [] } },
    ] }
    const dvp = await project(spec, lookupOfSources(sources))
    expect(centres(dvp)).toEqual([HOME])
    expectOnBores(dvp)
  }, 60_000)

  it.each(['new', 'replace'])('drops the thread of a scaled part and says so (%s)', async (operation) => {
    const spec = plateThen(transform('t1', { bodies: ['@body_ex1'], operation, scale: 2 }))
    const results = await resultsOf(spec)
    expect(results.t1.solver_warning).toMatch(/M6x1/)
    // A new part leaves the unscaled source behind, thread and all; in place
    // nothing is left to draw.
    expect(centres(await project(spec))).toEqual(operation === 'new' ? [HOME] : [])
  }, 60_000)

  it('shades a mirrored part in the viewport and in the assembly bundle', async () => {
    const spec = plateThen(
      mirror('m1', { body: '@body_ex1', plane: '@builtin_plane_right', keep_original: true, merge: false }),
    )
    const built = await runEphemeralBuild(spec, undefined, b => structuredClone(b.response))
    const bodies = built!.bodies as Record<string, PartResult>
    const results = built!.result as Record<string, SketchData>
    const sites = collectThreadSites([{ id: 'h1' }, { id: 'm1' }], results, 'mm')!
    expect(tappedFaces(bodies.body_m1.mesh!, sites)!.filter(site => site !== null)).toHaveLength(1)
    const bundle = toPartBundle('doc', 'h', bodies, undefined, undefined, results)
    const threads = bundle.bodies.map(body => body.threads?.map(face => Math.round(face.center[0])))
    expect(threads.sort()).toEqual([[-20], [20]])
  }, 60_000)

  it('draws the copy of a hole that was drilled across a gap', async () => {
    // The hole's own wall is two pieces, the repeat's tool has a whole one.
    const spec = threadedPlate({ slot: true })
    const dvp = await project({ ...spec, features: [
      ...(spec.features as Dict[]),
      plane('pl', 'right', 13), mirror('m1', { subject: 'feature', source_features: ['@h1'], plane: '@pl' }),
    ] })
    expect(centres(dvp)).toEqual([[6, 15, 0], HOME])
    expectOnBores(dvp)
  }, 60_000)

  it('copies the thread of a hole restored from a checkpoint', () => {
    const h = new SharedHarness(oc!)
    const at = (offset: number, hole: Dict = {}): Dict => {
      const spec = plateThen(
        plane('pl', 'right', offset), mirror('m1', { body: '@body_ex1', plane: '@pl', keep_original: true, merge: false }),
      )
      const h1 = (spec.features as Dict[]).find(feature => feature.id === 'h1')!
      h1.hole = { ...(h1.hole as Dict), ...hole }
      return spec
    }
    const sitesOf = (response: ReturnType<SharedHarness['run']>) =>
      structuredClone((h.res(response, 'm1') as unknown as SketchData).thread?.sites)
    try {
      const first = h.run(at(-10))
      const warm = h.run(at(-30), { prevState: first._build_state })
      expect(h.lastSolved).toContain('m1')
      expect(h.lastSolved).not.toContain('h1')
      expect(sitesOf(warm)![0].center[0]).toBeCloseTo(-80, 9)
      expect(sitesOf(warm)).toEqual(sitesOf(h.run(at(-30))))
      // The hole loses its thread: the copy must not find the old record.
      const plain = h.run(at(-30, { thread: undefined, thread_depth: undefined }), { prevState: warm._build_state })
      expect(h.lastSolved).toContain('h1')
      expect(sitesOf(plain)).toBeUndefined()
    } finally {
      h.table.disposeAll()
    }
  }, 120_000)

  it('keeps one thread on a bore a later cut splits, and on a copy of it', async () => {
    const spec = plateThen(
      rectSketch('skSlot', 31, 2, '@builtin_plane_top', { offsetX: -1, offsetY: 4 }),
      extrude('skSlot', 'ex2', 30, 'cut'),
      mirror('m1', { body: '@body_ex1', plane: '@builtin_plane_right', keep_original: true, merge: false }),
    )
    const results = await resultsOf(spec)
    expect(results.h1.thread!.sites[0].bore_uuids).toHaveLength(1)
    expect(results.ex2.thread!.sites[0].bore_uuids).toHaveLength(2)
    const dvp = await project(spec)
    expect(centres(dvp)).toEqual([[-20, 15, 0], HOME])
    expectOnBores(dvp)
  }, 60_000)
})
