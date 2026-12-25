// @vitest-environment node
//
// A pick on the front or back face of an extrude holds as long as the extrude
// has that face, whatever the sketch behind it turns into (plan
// bug-cap-pick-lost-on-sketch-edit; the user's rule: "its ancestry not
// position"). Every case stores a query read off one build and solves it
// against an edited sketch, through the real kernel.
//
// The pick may only be answered by lineage. Each case that must stay red is as
// much a part of the contract as the ones that must hold.
//
// Skips when OCC.js or the Rust sketch solver is absent.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../loadOcc'
import { SharedHarness } from '../sharedHarness'
import { DisposeScope } from '../disposeScope'
import { makeEdgeIndexCache, resolveEdgesByQuery } from '../../features/filletChamfer'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import type { BuildResponse } from '../../builder'
import { AmbiguousQueryError, parseAncestry } from '../../query'
import {
  HEIGHT, PLATE, capFace, extrude, faces, fillet, onlyFace, probe, rect, repoAfter, rimEdge, shell, sketch, withoutKeys,
  type FaceRow, type Feature, type Shapes, type Vec,
} from './capPickDocs'

const oc = await loadOcc()
const solveBytes = loadSolver()

/** The five edits of the report's table. */
const EDITS: Record<string, Shapes> = {
  'a length change': rect('p', 0, 0, 60, 30),
  'a separate second rectangle': { ...PLATE, ...rect('q', 60, 0, 10, 10) },
  'a hole': { ...PLATE, hole: [10, 10, 3] },
  'the bottom line redrawn': { ...withoutKeys(PLATE, 'pb'), pb2: [0, 0, 40, 0] },
  'a line drawn across': { ...PLATE, cross: [0, 12, 40, 12] },
}

describe.skipIf(!oc || !solveBytes)('a cap pick survives a sketch edit (real OCC + Rust solver)', { timeout: 60_000 }, () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  const status = (r: BuildResponse, id: string): string => {
    const res = h.res(r, id)
    // The fixture sketches are free on purpose; what they are about is identity.
    return res.status === 'ok' || res.status === 'underconstrained' ? 'ok' : `${String(res.status)}: ${String(res.exception ?? '')}`
  }
  const isRed = (r: BuildResponse, id: string): boolean => h.res(r, id).status === 'exception'
  const frame = (r: BuildResponse, id: string): { origin: Vec; rotation: Vec } =>
    h.res(r, id).plane_transform as { origin: Vec; rotation: Vec }

  const base = (shapes: Shapes, fields: Feature = {}): Feature[] => [sketch('sk1', shapes), extrude('ex1', 'sk1', fields)]

  describe.each([['end', HEIGHT], ['start', 0]] as const)('the %s cap', (_side, z) => {
    it.each(Object.entries(EDITS))('holds a face sketch and a rim fillet over %s', (_name, edited) => {
      const before = h.run({ features: base(PLATE) })
      const cap = capFace(before, z).query
      const rim = rimEdge(before, z, 30)
      const unedited = h.run({ features: [...base(PLATE), probe('sk2', cap)] })

      const after = h.run({ features: [...base(edited), probe('sk2', cap), fillet('fil1', rim)] })
      expect(status(after, 'ex1')).toBe('ok')
      expect(status(after, 'sk2')).toBe('ok')
      expect(status(after, 'fil1')).toBe('ok')
      expect(frame(after, 'sk2').origin[2]).toBeCloseTo(z, 6)
      expect(frame(after, 'sk2').rotation).toEqual(frame(unedited, 'sk2').rotation)
    })

    it('holds the face sketch when every line became a circle; the rim is gone', () => {
      const before = h.run({ features: base(PLATE) })
      const after = h.run({
        features: [
          ...base({ round: [20, 15, 9] }),
          probe('sk2', capFace(before, z).query), fillet('fil1', rimEdge(before, z, 30)),
        ],
      })
      expect(status(after, 'sk2')).toBe('ok')
      expect(frame(after, 'sk2').origin[2]).toBeCloseTo(z, 6)
      expect(isRed(after, 'fil1')).toBe(true)
    })

    it('keeps one face uuid while a hole comes and goes', () => {
      const uuids = [PLATE, EDITS['a hole'], PLATE].map((shapes) => capFace(h.run({ features: base(shapes) }), z).uuid)
      expect(uuids[0]).toBeTruthy()
      expect(new Set(uuids).size).toBe(1)
    })

    it('keeps a pick on the rim fillet\'s own face over a hole', () => {
      const before = h.run({ features: base(PLATE) })
      const rim = rimEdge(before, z, 30)
      const blend = onlyFace(
        h.run({ features: [...base(PLATE), fillet('fil1', rim)] }), (f) => f.type === 'cylinderface')
      const after = h.run({ features: [...base(EDITS['a hole']), fillet('fil1', rim)] })
      expect(faces(after).filter((f) => f.uuid === blend.uuid)).toHaveLength(1)
      expect(repoAfter(after, 'fil1').query(blend.query)).not.toBeNull()
    })
  })

  // Three separate areas, each its own body.
  const AREAS = { a: rect('a', -30, 0, 10, 10), b: rect('b', 0, 0, 10, 10), c: rect('c', 30, 0, 10, 10) }

  it('several areas: a pick on B stays on B when A goes and when B gains a hole', () => {
    const b = capFace(h.run({ features: base({ ...AREAS.a, ...AREAS.b, ...AREAS.c }) }), HEIGHT, 5)

    for (const shapes of [
      { ...AREAS.b, ...AREAS.c },
      { ...AREAS.b, hole: [5, 5, 1], ...AREAS.c },
      { ...AREAS.c, ...AREAS.b, hole: [5, 5, 1] },
    ]) {
      const after = h.run({ features: [...base(shapes), probe('sk2', b.query), shell('sh1', b.query)] })
      expect(status(after, 'sk2')).toBe('ok')
      expect(frame(after, 'sk2').origin[0]).toBeGreaterThan(4)
      expect(frame(after, 'sk2').origin[0]).toBeLessThan(6)
      expect(status(after, 'sh1')).toBe('ok')
      expect(h.res(after, 'sh1').body_id).toBe(capFace(h.run({ features: base(shapes) }), HEIGHT, 5).part)
    }
  })

  it('several areas: with B deleted the plane still holds, a pick of the face itself is red', () => {
    const b = capFace(h.run({ features: base({ ...AREAS.a, ...AREAS.b }) }), HEIGHT, 5)
    for (const shapes of [AREAS.a, { ...AREAS.a, ...AREAS.c }]) {
      const after = h.run({
        features: [
          ...base(shapes),
          probe('sk2', b.query),
          { id: 'pl1', kind: 'plane', definition: { mode: 'on_face', face: b.query } },
          shell('sh1', b.query),
        ],
      })
      expect(status(after, 'sk2')).toBe('ok')
      expect(frame(after, 'sk2').origin[2]).toBeCloseTo(HEIGHT, 6)
      expect(status(after, 'pl1')).toBe('ok')
      expect(isRed(after, 'sh1')).toBe(true)
    }
  })

  it('an up-to target needs only the plane too', () => {
    const b = capFace(h.run({ features: base({ ...AREAS.a, ...AREAS.b }) }), HEIGHT, 5)
    const after = h.run({
      features: [
        ...base({ ...AREAS.a, ...AREAS.c }),
        sketch('sk3', rect('u', 60, 0, 5, 5)),
        extrude('ex3', 'sk3', { termination: 'up_to', up_to: b.query }),
      ],
    })
    expect(status(after, 'ex3')).toBe('ok')
    expect(h.res(after, 'ex3').solver_warning).toBeUndefined()
    expect(capFace(after, HEIGHT, 62.5).part).toBe('body_ex3')
  })

  it('a face pick names the face\'s edges too, with no shared face index at hand', () => {
    const cap = capFace(h.run({ features: base(PLATE) }), HEIGHT)
    const after = h.run({ features: base(EDITS['a separate second rectangle']) })
    const part = after._build_state!.checkpoints.ex1.body_store_snapshot[capFace(after, HEIGHT, 20).part]
    const scope = new DisposeScope()
    const indexFor = makeEdgeIndexCache(oc!, scope, h.table, repoAfter(after, 'ex1'))
    expect(resolveEdgesByQuery(oc!, scope, h.table, part, indexFor(part), [cap.query]).get(cap.query)).toHaveLength(4)
    scope.dispose()
  })

  it('one line bounding two areas never hands a pick to the wrong one', () => {
    // Two bodies whose profiles both lie on the line `base`; the pick names the
    // left one, and the left one is then redrawn beyond recognition. The right
    // cap shares `base` with it and with nothing else.
    const left: Shapes = { a1: [0, 0, 5, 8], a2: [5, 8, 10, 0] }
    const right: Shapes = { b1: [20, 0, 25, 8], b2: [25, 8, 30, 0] }
    const ground: Shapes = { base: [0, 0, 30, 0] }
    const before = h.run({ features: base({ ...ground, ...left, ...right }) })
    const pick = capFace(before, HEIGHT, 5)
    const redrawn: Shapes = { a1x: [0, 0, 5, 9], a2x: [5, 9, 10, 0] }
    const after = h.run({ features: [...base({ ...ground, ...redrawn, ...right }), shell('sh1', pick.query)] })
    expect(isRed(after, 'sh1')).toBe(true)
  })

  it('one side never answers for the other, nor for another extrude', () => {
    const before = h.run({ features: base({ ...AREAS.a, ...AREAS.b }) })
    const end = capFace(before, HEIGHT, 5).query
    // A taper to a point leaves no end cap; the start cap and ex9's end cap are
    // both live and both bounded by lines of the same names.
    const roof = h.run({
      features: [
        ...base(rect('b', 0, 0, 10, 10), { taper: 45, distance: 5 }),
        sketch('sk9', { ...AREAS.b }), extrude('ex9', 'sk9'),
        probe('sk2', end),
      ],
    })
    expect(status(roof, 'ex9')).toBe('ok')
    expect(faces(roof).filter((f) => f.part === 'body_ex1')).toHaveLength(5)
    expect(isRed(roof, 'sk2')).toBe(true)
  })

  it('a chamfer that ate the rim never answers for it', () => {
    // The rim's own line still runs along the chamfer, so the two edges the
    // chamfer left carry the line; neither is the edge that was picked.
    const before = h.run({ features: base({ ...PLATE, ...rect('q', 60, 0, 10, 10) }) })
    const rim = rimEdge(before, HEIGHT, 30)
    const after = h.run({
      features: [
        ...base(PLATE),
        { id: 'ch1', kind: 'chamfer', chamfer: { edges: [rim], distance: 2 } },
        fillet('fil1', rim),
      ],
    })
    expect(status(after, 'ch1')).toBe('ok')
    expect(isRed(after, 'fil1')).toBe(true)
  })

  describe('on top of another body', () => {
    // A 40 x 30 plate 10 high; the boss stands on it, or hangs over its side so
    // that its top runs flush into the plate's.
    const boss = (extra: Shapes): Shapes => ({ ...rect('s', 5, 5, 20, 20), ...extra })
    const added = (extra: Shapes): Feature[] => [
      ...base(PLATE), { id: 'pl1', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_front', offset: HEIGHT } },
      sketch('skb', boss(extra), '@pl1'), extrude('ex2', 'skb', { operation: 'add', distance: 4 }),
    ]

    it.each([
      ['a hole', { hole: [10, 10, 2] }],
      ['a second boss', rect('v', 30, 5, 5, 5)],
    ] as [string, Shapes][])('an added boss keeps its top and rim over %s', (_name, extra) => {
      const before = h.run({ features: added({}) })
      const top = capFace(before, HEIGHT + 4)
      const rim = rimEdge(before, HEIGHT + 4, 25)
      const after = h.run({ features: [...added(extra), probe('sk2', top.query), fillet('fil1', rim)] })
      expect(status(after, 'sk2')).toBe('ok')
      expect(frame(after, 'sk2').origin[2]).toBeCloseTo(HEIGHT + 4, 6)
      expect(status(after, 'fil1')).toBe('ok')
    })

    it.each([['the added', 'skb'], ['the older', 'sk1']])('a flush merged top holds a hole in %s sketch', (_name, holed) => {
      const flush = (hole: boolean): Feature[] => [
        ...base(hole && holed === 'sk1' ? EDITS['a hole'] : PLATE),
        sketch('skb', { ...rect('s', 30, 5, 30, 20), ...(hole && holed === 'skb' ? { hole2: [50, 15, 3] } : {}) }),
        extrude('ex2', 'skb', { operation: 'add' }),
      ]
      const top = capFace(h.run({ features: flush(false) }), HEIGHT)
      const after = h.run({ features: [...flush(true), probe('sk2', top.query), shell('sh1', top.query)] })
      expect(status(after, 'sk2')).toBe('ok')
      expect(frame(after, 'sk2').origin[2]).toBeCloseTo(HEIGHT, 6)
      expect(status(after, 'sh1')).toBe('ok')
    })
  })

  describe('every producer that caps a profile', () => {
    const RING: Shapes = rect('w', 20, 0, 10, 10)
    const RING_HOLE: Shapes = { ...RING, hole: [25, 5, 2] }
    const RING_SPLIT: Shapes = { ...RING, cross: [20, 4, 30, 4] }

    // The two flat faces a producer closes its profile with.
    const capsOf = (r: BuildResponse, featureId: string): FaceRow[] =>
      faces(r).filter((f) => parseAncestry(f.query)[0].some((id) => id.startsWith(`@${featureId}/cap|`)))

    const axis = sketch('ska', { ax: [0, 0, 0, 10] })
    const path = sketch('ska', { ax: [25, 0, 25, 20] }, '@builtin_plane_top')
    const producers: Record<string, (shapes: Shapes) => Feature[]> = {
      revolve: (s) => [axis, sketch('sk1', s), { id: 'f1', kind: 'revolve', sketch: '@sk1', axis: '@ska/ax', angle: 120, operation: 'new' }],
      'symmetric revolve': (s) => [axis, sketch('sk1', s), { id: 'f1', kind: 'revolve', sketch: '@sk1', axis: '@ska/ax', angle: 120, direction: 'symmetric', operation: 'new' }],
      sweep: (s) => [path, sketch('sk1', s), { id: 'f1', kind: 'sweep', sweep: { sketch: ['@sk1'], path: '@ska', operation: 'new' } }],
      taper: (s) => [sketch('sk1', s), extrude('f1', 'sk1', { taper: 5 })],
      twist: (s) => [sketch('sk1', s), extrude('f1', 'sk1', { twist: 20 })],
    }

    it.each(Object.keys(producers))('%s: both caps keep their name over a hole', (name) => {
      const before = h.run({ features: producers[name](RING) })
      expect(status(before, 'f1')).toBe('ok')
      const after = h.run({ features: producers[name](RING_HOLE) })
      expect(status(after, 'f1')).toBe('ok')
      const uuids = (r: BuildResponse): (string | null)[] => capsOf(r, 'f1').map((f) => f.uuid).sort()
      expect(uuids(before)).toHaveLength(2)
      expect(new Set(uuids(before)).size).toBe(2)
      expect(uuids(after)).toEqual(uuids(before))
    })

    it('revolve: a line drawn across folds back to one cap of the same name', () => {
      const uuids = [RING, RING_SPLIT].map((s) =>
        capsOf(h.run({ features: producers.revolve(s) }), 'f1').map((f) => f.uuid).sort())
      expect(uuids[0]).toHaveLength(2)
      expect(uuids[1]).toEqual(uuids[0])
    })

    it('wrap: the raised pad keeps its outer face over a hole', () => {
      const cylinder = [sketch('skc', { round: [0, 0, 10] }, '@builtin_plane_top'), extrude('ex1', 'skc', { distance: 30 })]
      const skin = onlyFace(h.run({ features: cylinder }), (f) => f.type === 'cylinderface').query
      const pad = (extra: Shapes): Feature[] => [
        ...cylinder,
        sketch('skw', { ...rect('w', -4, 9, 8, 12), ...extra }),
        { id: 'f1', kind: 'wrap', wrap: { sketch: '@skw', height: 1, operation: 'new', target: skin } },
      ]
      const uuids = [pad({}), pad({ hole: [0, 15, 2] })].map((features) => {
        const r = h.run({ features })
        expect(status(r, 'f1')).toBe('ok')
        return capsOf(r, 'f1').map((f) => f.uuid).sort()
      })
      expect(uuids[0]).toHaveLength(2)
      expect(uuids[1]).toEqual(uuids[0])
    })
  })

  describe('steps that carry the cap on', () => {
    const copies: Record<string, (target: string) => Feature> = {
      mirror: () => ({ id: 'cp1', kind: 'mirror', mirror: { body: '@body_ex1', plane: '@builtin_plane_right', merge: false } }),
      cut: () => extrude('cp1', 'skcut', { operation: 'cut', distance: 3 }),
      shell: (start) => shell('cp1', start),
    }

    it.each(Object.keys(copies))('%s: a cap that changed its name is still found by its side', (name) => {
      const doc = (shapes: Shapes): Feature[] => {
        const plain = h.run({ features: base(PLATE) })
        return [...base(shapes), sketch('skcut', { bite: [30, 20, 2] }), copies[name](capFace(plain, 0).query)]
      }
      const end = (r: BuildResponse): FaceRow => {
        const hits = faces(r).filter((f) =>
          Math.abs(f.normal[2]) > 0.999 && Math.abs(f.centroid[2] - HEIGHT) < 1e-6 && f.normal[2] > 0
          && Math.abs(f.centroid[0]) < 45 && (name !== 'mirror' || f.centroid[0] < 0))
        expect(hits).toHaveLength(1)
        return hits[0]
      }
      const before = h.run({ features: doc(PLATE) })
      expect(status(before, 'cp1')).toBe('ok')
      const pick = end(before)
      expect(parseAncestry(pick.query)[0].some((id) => id.startsWith('@ex1/cap|end'))).toBe(true)

      const two = doc({ ...PLATE, ...rect('q', 60, 0, 10, 10) })
      const after = h.run({ features: [...two, probe('sk2', pick.query)] })
      expect(status(after, 'sk2')).toBe('ok')
      expect(frame(after, 'sk2').origin[2]).toBeCloseTo(HEIGHT, 6)
      expect(Math.abs(frame(after, 'sk2').origin[0])).toBeLessThan(45)
    })

    it('no face grown from a cap or its rim claims the cap', () => {
      const plain = h.run({ features: base(PLATE) })
      const rim = rimEdge(plain, HEIGHT, 30)
      for (const step of [fillet('f1', rim), shell('f1', capFace(plain, HEIGHT).query)]) {
        const r = h.run({ features: [...base(PLATE), step] })
        const claims = faces(r).filter((f) => parseAncestry(f.query)[0].includes('@ex1/cap|end'))
        expect(claims.map((f) => f.uuid)).toEqual(
          step.kind === 'fillet' ? [capFace(plain, HEIGHT).uuid] : [])
      }
    })
  })

  it('queryAll answers exactly what the single query answers', () => {
    const plain = h.run({ features: base(PLATE) })
    const two = h.run({ features: base({ ...AREAS.a, ...AREAS.b }) })
    const picks = [
      capFace(plain, HEIGHT).query, capFace(plain, 0).query, rimEdge(plain, HEIGHT, 30),
      capFace(two, HEIGHT, 5).query, capFace(two, 0, 5).query,
    ]
    const edits = [...Object.values(EDITS), AREAS.a, { ...AREAS.a, ...AREAS.c }, { ...AREAS.b, hole: [5, 5, 1], ...AREAS.c }]
    let found = 0
    for (const shapes of edits) {
      const repo = repoAfter(h.run({ features: base(shapes) }), 'ex1')
      for (const pick of picks) {
        let single: unknown = null
        try {
          single = repo.query(pick)
        } catch (e) {
          if (!(e instanceof AmbiguousQueryError)) throw e
        }
        expect(repo.queryAll(pick)).toEqual(single === null ? [] : [single])
        if (single !== null) found++
      }
    }
    expect(found).toBeGreaterThan(10)
  })
})
