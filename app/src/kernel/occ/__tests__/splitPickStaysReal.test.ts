// @vitest-environment node
//
// A pick on one piece of a cut face or edge must hold or go red when a sibling
// is added, moved or taken away. Every case checks WHERE the pick landed: the
// bug it guards against reported `ok` while the feature worked on another piece.
//
// Skips when OCC.js or the Rust sketch solver is absent.
import { describe, it, expect, beforeAll, afterEach } from 'vitest'
import { loadOcc } from '../loadOcc'
import { yieldToEventLoop } from '@/testing/yieldToEventLoop'
import { SharedHarness } from '../sharedHarness'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import type { BuildResponse } from '../../builder'
import { AmbiguousQueryError } from '../../query'
import { HEIGHT, PLATE, extrude, faces, fillet, rect, repoAfter, shell, sketch, type FaceRow, type Feature, type Shapes, type Vec } from './capPickDocs'

const oc = await loadOcc()
const solveBytes = loadSolver()

const topPlane: Feature = {
  id: 'pl1', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_front', offset: HEIGHT },
}
const plate = (shapes: Shapes = PLATE): Feature[] => [topPlane, sketch('sk1', shapes), extrude('ex1', 'sk1')]
/** A cut from the top, 4 deep, so the plate stays one body. */
const pocket = (id: string, shapes: Shapes): Feature[] => [
  sketch(`s${id}`, shapes, '@pl1'), extrude(id, `s${id}`, { operation: 'cut', distance: 4, direction: 'reverse' }),
]
const through = (id: string, shapes: Shapes): Feature[] => [sketch(`s${id}`, shapes), extrude(id, `s${id}`, { operation: 'cut' })]
const slotAt = (prefix: string, x: number, w = 4): Shapes => rect(prefix, x, -5, w, 40)
const notchAt = (prefix: string, x: number, w = 4): Shapes => rect(prefix, x, -5, w, 10)
const MOVE = 3
const move = (face: string): Feature =>
  ({ id: 'use', kind: 'move_face', move_face: { faces: [face], distance: MOVE, direction: 'normal' } })

type Edge = { kind: string; start: Vec; end: Vec }

describe.skipIf(!oc || !solveBytes)('a pick on one piece (real OCC + Rust solver)', { timeout: 60_000 }, () => {
  const h = new SharedHarness(oc!)
  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })
  // Every case is a synchronous real-OCC build. Yield a macrotask between them
  // so the worker can read its RPC replies instead of timing out at 120 s.
  afterEach(async () => { await yieldToEventLoop() })

  const run = (...features: Feature[]): BuildResponse => h.run({ features })
  const ok = (r: BuildResponse, id = 'use'): boolean => String(h.res(r, id).status) === 'ok'

  const topsAt = (r: BuildResponse, z: number): FaceRow[] => faces(r)
    .filter((f) => f.type === 'flatface' && f.normal[2] > 0.999 && Math.abs(f.centroid[2] - z) < 1e-6)
    .sort((a, b) => a.centroid[0] - b.centroid[0] || a.centroid[1] - b.centroid[1])
  const topNear = (r: BuildResponse, x: number, y = 15): FaceRow => topsAt(r, HEIGHT).reduce((a, b) =>
    Math.hypot(a.centroid[0] - x, a.centroid[1] - y) <= Math.hypot(b.centroid[0] - x, b.centroid[1] - y) ? a : b)
  // Where a move of the picked face raised material, or 'red'.
  const raised = (doc: Feature[], face: string): string => {
    const r = run(...doc, move(face))
    if (!ok(r)) return 'red'
    return topsAt(r, HEIGHT + MOVE).map((f) => f.centroid.slice(0, 2).map((c) => c.toFixed(1)).join(',')).join(' ')
  }

  const fronts = (r: BuildResponse): { span: string; query: string }[] =>
    Object.values(r.bodies as Record<string, Record<string, unknown>>).flatMap((part) => {
      const queries = part.edge_queries as string[]
      return (part.edges as Edge[]).map((e, i) => ({ e, query: queries[i] }))
    }).filter(({ e }) => e.kind === 'line' && [e.start, e.end].every((p) => Math.abs(p[2] - HEIGHT) < 1e-6 && Math.abs(p[1]) < 1e-6))
      .map(({ e, query }) => ({ span: [e.start[0], e.end[0]].sort((a, b) => a - b).map((x) => x.toFixed(0)).join('..'), query }))
      .sort((a, b) => parseFloat(a.span) - parseFloat(b.span))
  const frontEdge = (r: BuildResponse, span: string): string => {
    const hit = fronts(r).find((f) => f.span === span)
    if (hit === undefined) throw new Error(`no front edge ${span}: ${fronts(r).map((f) => f.span).join(' ')}`)
    return hit.query
  }
  // The front edges a fillet of the pick consumed, or 'red'.
  const rounded = (doc: Feature[], edge: string): string => {
    const r = run(...doc, fillet('use', edge))
    if (!ok(r)) return 'red'
    const left = fronts(r).map((f) => f.span)
    return fronts(run(...doc)).map((f) => f.span).filter((s) => !left.includes(s)).join(' ')
  }

  describe('of a cut face', () => {
    const one = [...plate(), ...pocket('cu1', slotAt('a', 10))]

    it('holds over a slot added elsewhere, in the same sketch or as its own feature', () => {
      const left = topNear(run(...one), 5).query
      expect(raised(one, left)).toBe('5.0,15.0')
      expect(raised([...plate(), ...pocket('cu1', { ...slotAt('a', 10), ...slotAt('b', 26) })], left)).toBe('5.0,15.0')
      expect(raised([...one, ...pocket('cu2', slotAt('b', 26))], left)).toBe('5.0,15.0')
      expect(['5.0,15.0', 'red']).toContain(raised([...plate(), ...pocket('cu0', slotAt('b', 26)), ...pocket('cu1', slotAt('a', 10))], left))
    })

    it('is red once the piece itself is cut, and once its sibling is gone', () => {
      const right = topNear(run(...one), 27).query
      expect(raised(one, right)).toBe('27.0,15.0')
      expect(raised([...plate(), ...pocket('cu1', { ...slotAt('a', 10), ...slotAt('b', 26) })], right)).toBe('red')
      expect(raised([...plate(), ...pocket('cu1', slotAt('a', -5, 19))], topNear(run(...one), 5).query)).toBe('red')
    })

    it('holds over a hole drilled into the piece', () => {
      const left = topNear(run(...one), 5).query
      expect(raised([...plate(), ...pocket('cu1', { ...slotAt('a', 10), hole: [5, 15, 2] })], left)).toBe('5.0,15.0')
    })

    it('of a bar with a wide bore stays on its side when the slot changes sides', () => {
      const bar = plate(rect('p', 0, 0, 100, 10))
      const doc = (x: number): Feature[] => [...bar, ...pocket('cu1', { w: [50, 5, 8], ...rect('s', x, -5, 4, 20) })]
      const right = topsAt(run(...doc(30)), HEIGHT).at(-1)!
      expect(right.centroid[0]).toBeGreaterThan(58)
      expect(raised(doc(70), right.query)).toBe('red')
    })

    it('of a forked plate stays on its arm when the arms change length', () => {
      const fork = (left: number, right: number): Shapes => {
        const at: Vec[] = [[0, 0], [30, 0], [30, right], [20, right], [20, 10], [10, 10], [10, left], [0, left]]
        return Object.fromEntries(at.map((p, i) => [`f${i}`, [...p, ...at[(i + 1) % at.length]]]))
      }
      const doc = (left: number, right: number): Feature[] =>
        [...plate(fork(left, right)), ...pocket('cu1', rect('s', -5, 25, 40, 4))]
      const tip = topNear(run(...doc(50, 20)), 5, 40)
      expect(tip.centroid[1]).toBeGreaterThan(29)
      expect(raised(doc(20, 50), tip.query)).toBe('red')
    })

    it('of a whole wall is red once a sketch edit cuts the wall, also when one piece lies like the whole', () => {
      const at: Vec[] = [[0, 0], [44, 0], [44, -10], [120, -10], [120, 30], [0, 30]]
      const outline: Shapes = Object.fromEntries(at.map((q, i) => [`w${i}`, [...q, ...at[(i + 1) % at.length]]]))
      const walls = (r: BuildResponse): FaceRow[] => faces(r).filter((f) =>
        f.type === 'flatface' && f.normal[1] < -0.999 && Math.abs(f.centroid[1]) < 1e-6)
      const [whole, ...others] = walls(run(...plate(outline)))
      expect(others).toEqual([])
      const cut = plate({ ...outline, bump: [22, 0, 8] })
      expect(walls(run(...cut))).toHaveLength(2)
      const useOn = (doc: Feature[]): unknown => h.res(run(...doc, move(whole.query)), 'use').exception ?? 'ok'
      expect(useOn(plate(outline))).toBe('ok')
      expect(useOn(cut)).toBe('move_face: no picked face could be applied')
    })

    it('of a ring cut by bars holds or goes red when a bar is added', () => {
      const ring = plate({ o: [0, 0, 20], i: [0, 0, 12] })
      const bars = (n: number): Feature[] => pocket('cu1', Object.assign({}, ...Array.from({ length: n }, (_, k) =>
        rect(`b${k}`, -25, -10 + k * 9, 50, 2))))
      const built = run(...ring, ...bars(1))
      expect(topsAt(built, HEIGHT).length).toBe(2)
      for (const piece of topsAt(built, HEIGHT)) {
        const now = raised([...ring, ...bars(2)], piece.query)
        const at = piece.centroid.slice(0, 2).map((c) => c.toFixed(1)).join(',')
        expect([at, 'red']).toContain(now)
      }
    })

    // Two round pockets break a ring into halves that meet the same rim, the same
    // bore and the same pockets: only their place tells them apart.
    describe('that shares all its neighbours with another', () => {
      const ring = (shapes: Shapes, outer = 20): Feature[] => [...plate({ o: [0, 0, outer], i: [0, 0, 12] }), ...pocket('cu1', shapes)]
      const pockets: Shapes = { l: [-16, 0, 6], r: [16, 0, 6] }
      const halfAt = (r: BuildResponse, uuid: string): 'upper' | 'lower' | 'red' => {
        const hit = topsAt(r, HEIGHT).find((f) => f.uuid === uuid)
        return hit === undefined ? 'red' : hit.centroid[1] > 0 ? 'upper' : 'lower'
      }
      const halves = (): Record<'upper' | 'lower', string> => {
        const tops = topsAt(run(...ring(pockets)), HEIGHT)
        expect(tops).toHaveLength(2)
        return { upper: tops.find((f) => f.centroid[1] > 0)!.uuid!, lower: tops.find((f) => f.centroid[1] < 0)!.uuid! }
      }

      it.each<[string, Shapes, number]>([
        ['a hole in the upper half', { ...pockets, h: [-6, 15, 2] }, 20],
        ['a hole in the upper half, on the other side', { ...pockets, h: [6, 15, 2] }, 20],
        ['a hole in the lower half', { ...pockets, h: [6, -15, 2] }, 20],
        ['a larger pocket', { ...pockets, l: [-16, 0, 6.3] }, 20],
        ['a pocket moved up', { ...pockets, l: [-16, 0.5, 6] }, 20],
        ['a pocket moved down', { ...pockets, l: [-16, -0.5, 6] }, 20],
        ['a larger ring', pockets, 21.3],
      ])('stays on its own half over %s', (_, shapes, outer) => {
        const { upper, lower } = halves()
        const now = run(...ring(shapes, outer))
        expect([halfAt(now, upper), halfAt(now, lower)]).toEqual(['upper', 'lower'])
      })

      it('is red when a third appears', () => {
        const { upper, lower } = halves()
        const now = run(...ring({ ...pockets, t: [0, 16, 6] }))
        expect(topsAt(now, HEIGHT)).toHaveLength(3)
        expect([halfAt(now, upper), halfAt(now, lower)]).toEqual(['red', 'red'])
      })
    })

    it('is told apart after a rib was added on top', () => {
      const rib = (id: string, x: number): Feature[] =>
        [sketch(`s${id}`, rect(id, x, 0, 4, 30), '@pl1'), extrude(id, `s${id}`, { operation: 'add', distance: 5 })]
      const left = topNear(run(...plate(), ...rib('r1', 10)), 5).query
      expect(raised([...plate(), ...rib('r1', 10)], left)).toBe('5.0,15.0')
      expect(raised([...plate(), ...rib('r1', 10), ...rib('r2', 26)], left)).toBe('5.0,15.0')
    })
  })

  describe('of a cut edge', () => {
    const one = [...plate(), ...through('cu1', notchAt('a', 10))]
    const two = [...plate(), ...through('cu1', { ...notchAt('a', 10), ...notchAt('b', 26) })]

    it('holds over a notch added elsewhere and never moves to another piece', () => {
      const built = run(...one)
      expect(fronts(built).map((f) => f.span)).toEqual(['0..10', '14..40'])
      expect(rounded(one, frontEdge(built, '0..10'))).toBe('0..10')
      expect(rounded(two, frontEdge(built, '0..10'))).toBe('0..10')
      expect(rounded(two, frontEdge(built, '14..40'))).toBe('red')
      expect(rounded(one, frontEdge(run(...two), '30..40'))).toBe('red')
    })

    it('is red when the notch swallowed it, though one piece is left on the same line', () => {
      const right = frontEdge(run(...one), '14..40')
      expect(rounded([...plate(), ...through('cu1', notchAt('a', 10, 35))], right)).toBe('red')
    })

    const lastPieceLeft = (cut: typeof through) => (): void => {
      const doc = (x: number, w: number): Feature[] =>
        [...plate(), ...cut('cu1', notchAt('a', 10)), ...cut('cu2', notchAt('b', x, w))]
      const [onlyLeft, onlyRight] = [doc(12, 33), doc(-5, 17)]
      expect(fronts(run(...onlyLeft)).map((f) => f.span)).toEqual(['0..10'])
      expect(fronts(run(...onlyRight)).map((f) => f.span)).toEqual(['14..40'])
      const left = frontEdge(run(...onlyLeft), '0..10')
      const right = frontEdge(run(...onlyRight), '14..40')
      expect(rounded(onlyLeft, left)).toBe('0..10')
      expect(rounded(onlyRight, left)).toBe('red')
      expect(rounded(onlyLeft, right)).toBe('red')
    }
    it('is red when it was the last piece left and another one is now', lastPieceLeft(through))
    it('is red when blind cuts left it as the last piece', lastPieceLeft(pocket))

    it('is not taken over from the whole edge', () => {
      expect(rounded(one, frontEdge(run(...plate()), '0..40'))).toBe('red')
    })
  })

  // A blind cut leaves the wall and the top whole, so the last piece of the edge
  // between them has the plain name of the whole edge, whichever piece it is.
  describe('of an edge cut by blind pockets', () => {
    const corner = (id: string, ...at: [number, number][]): Feature => ({
      id, kind: 'fillet', fillet: { radius: 1, edges: at.map(([x, y]) => uprightAt(run(...plate()), x, y)) },
    })
    const uprightAt = (r: BuildResponse, x: number, y: number): string => {
      for (const part of Object.values(r.bodies as Record<string, Record<string, unknown>>)) {
        const i = (part.edges as Edge[]).findIndex((e) => e.kind === 'line'
          && [e.start, e.end].every((p) => Math.abs(p[0] - x) < 1e-6 && Math.abs(p[1] - y) < 1e-6))
        if (i >= 0) return (part.edge_queries as string[])[i]
      }
      throw new Error(`no upright edge at ${x},${y}`)
    }
    const onlyLeft = pocket('cu1', notchAt('a', 10, 35))
    const onlyRight = pocket('cu1', notchAt('a', -5, 19))
    const pickLeft = (): string => frontEdge(run(...plate(), ...onlyLeft), '0..10')

    it('is red when one moved pocket leaves the other end', () => {
      expect(rounded([...plate(), ...onlyLeft], pickLeft())).toBe('0..10')
      expect(rounded([...plate(), ...onlyRight], pickLeft())).toBe('red')
      expect(rounded([...plate(), ...onlyLeft], frontEdge(run(...plate(), ...onlyRight), '14..40'))).toBe('red')
    })

    // One round wall bounds the piece on either side of it.
    it('is red when a round pocket changes sides', () => {
      const round = (x: number): Feature[] => [...plate(), ...pocket('cu1', { c: [x, 0, 10] })]
      const [left, right] = [round(38), round(2)]
      expect(fronts(run(...left)).map((f) => f.span)).toEqual(['0..28'])
      expect(fronts(run(...right)).map((f) => f.span)).toEqual(['12..40'])
      expect(rounded(left, frontEdge(run(...left), '0..28'))).toBe('0..28')
      expect(rounded(right, frontEdge(run(...left), '0..28'))).toBe('red')
      expect(rounded(left, frontEdge(run(...right), '12..40'))).toBe('red')
    })

    it('holds while the pocket moves, goes, or takes the other end too', () => {
      expect(rounded([...plate(), ...pocket('cu1', notchAt('a', 20, 25))], pickLeft())).toBe('0..20')
      expect(rounded(plate(), pickLeft())).toBe('0..40')
      expect(rounded([...plate(), ...onlyLeft, ...pocket('cu2', notchAt('b', -5, 8))], pickLeft())).toBe('3..10')
    })

    it('holds when both pockets go, whatever else was cut', () => {
      const hole = through('cu9', { h: [20, 20, 3] })
      const middle = [...plate(), ...pocket('cu1', notchAt('a', -5, 10)), ...pocket('cu2', notchAt('b', 30, 15))]
      const pick = frontEdge(run(...middle, ...hole), '5..30')
      expect(rounded([...plate(), ...hole], pick)).toBe('0..40')
    })

    it('holds for a whole edge over one notched corner and over both', () => {
      const whole = frontEdge(run(...plate()), '0..40')
      expect(rounded([...plate(), ...pocket('cu1', notchAt('a', -5, 8))], whole)).toBe('3..40')
      expect(rounded([...plate(), ...pocket('cu1', { ...notchAt('a', -5, 8), ...notchAt('b', 36, 8) })], whole)).toBe('3..36')
    })

    it('holds over rounded corners, made or taken away', () => {
      const whole = frontEdge(run(...plate()), '0..40')
      const [one, both] = [[...plate(), corner('fi1', [0, 0])], [...plate(), corner('fi1', [0, 0], [40, 0])]]
      expect(rounded(one, whole)).not.toBe('red')
      expect(rounded(both, whole)).not.toBe('red')
      expect(rounded(plate(), frontEdge(run(...both), '1..39'))).toBe('0..40')
      expect(rounded([...plate(), corner('fi1', [0, 0]), ...onlyLeft], pickLeft())).not.toBe('red')
      expect(rounded([...plate(), corner('fi1', [0, 0]), ...onlyRight], pickLeft())).toBe('red')
    })

    it('holds over a shell that opens both ends of the edge, made or taken away', () => {
      const caps = faces(run(...plate())).filter((f) => Math.abs(f.normal[2]) > 0.999).map((f) => f.query)
      expect(caps).toHaveLength(2)
      const hollow = [...plate(), { id: 'sh1', kind: 'shell', shell: { faces: caps, thickness: 2 } }]
      const [solidPick, hollowPick] = [uprightAt(run(...plate()), 0, 0), uprightAt(run(...hollow), 0, 0)]
      expect(hollowPick).toContain('end|')
      expect(ok(run(...plate(), fillet('use', hollowPick)))).toBe(true)
      expect(ok(run(...hollow, fillet('use', solidPick)))).toBe(true)
    })

    // A second area renames the top, so the pick goes through the cap hand-off.
    it('is checked when the top was renamed too', () => {
      const two = plate({ ...PLATE, ...rect('q', 60, 0, 10, 10) })
      const top = (r: BuildResponse): string | null => topNear(r, 5, 20).uuid
      expect(top(run(...two, ...onlyLeft))).not.toBe(top(run(...plate(), ...onlyLeft)))
      expect(rounded([...two, ...onlyLeft], pickLeft())).toBe('0..10')
      expect(rounded([...two, ...onlyRight], pickLeft())).toBe('red')
    })

    it('is red on a moved copy of the plate as well', () => {
      const copied = (cut: Feature[]): Feature[] => [...plate(), ...cut, {
        id: 'cp1', kind: 'linear_pattern',
        linear_pattern: { subject: 'body', source_body: '@ex1', count: 2, pitch: 100, direction: [1, 0, 0] },
      }]
      const at = (doc: Feature[], span: string): string => frontEdge(run(...doc), span)
      const [left, right] = [copied(onlyLeft), copied(onlyRight)]
      expect(rounded(left, at(left, '100..110'))).toBe('100..110')
      expect(rounded(right, at(left, '100..110'))).toBe('red')
    })

    it('is red on a moved copy too when one sketch drew the plate and the pocket', () => {
      // The pocket is a block drawn beside the plate, moved over its edge and subtracted.
      const drawn = sketch('sk1', { ...PLATE, ...rect('q', 0, -45, 45, 10) }, '@pl1')
      const { surfaces } = h.res(run(topPlane, drawn), 'sk1').topology as { surfaces: { query: string }[] }
      const area = (line: string): string[] => surfaces.map((s) => s.query).filter((q) => q.includes(`@sk1/${line}`))
      const doc = (blockAt: number): Feature[] => [
        topPlane, drawn,
        extrude('ex1', 'sk1', { sketch: area('pt'), direction: 'reverse' }),
        extrude('ex2', 'sk1', { sketch: area('qt'), direction: 'reverse', distance: 4 }),
        { id: 'tr1', kind: 'transform', transform: { bodies: ['@body_ex2'], operation: 'replace', translation: [blockAt, 40, 0] } },
        { id: 'bo1', kind: 'boolean', boolean: { operation: 'subtract', target: '@body_ex1', tools: ['@body_ex2'] } },
        {
          id: 'cp1', kind: 'linear_pattern',
          linear_pattern: {
            subject: 'body', source_body: '@body_ex1', count: 2, pitch: 100, direction: [1, 0, 0], operation: 'new',
          },
        },
      ]
      const pick = frontEdge(run(...doc(10)), '100..110')
      expect(fronts(run(...doc(-31))).map((f) => f.span)).toEqual(['14..40', '114..140'])
      expect(rounded(doc(10), pick)).toBe('100..110')
      expect(rounded(doc(-31), pick)).toBe('red')
    })

    it('records the ends on a trimmed edge only', () => {
      expect(frontEdge(run(...plate()), '0..40')).not.toContain('end|')
      expect(pickLeft()).toContain('end|')
    })
  })

  describe('left by other operations', () => {
    // Where the face a pick resolves to lies after the last feature, or 'red'.
    const landed = (doc: Feature[], query: string): string => {
      const r = run(...doc)
      let uuid: string | undefined
      try {
        uuid = (repoAfter(r, String(doc.at(-1)!.id)).query(query) as { uuid?: string } | null)?.uuid
      } catch (e) {
        if (!(e instanceof AmbiguousQueryError)) throw e
      }
      return uuid === undefined ? 'red' : place(faces(r).find((f) => f.uuid === uuid)!)
    }
    const place = (f: FaceRow): string => f.centroid.map((c) => c.toFixed(1)).join(',')

    it('slots from a pattern whose count changes', () => {
      const doc = (count: number): Feature[] => [...plate(), ...pocket('cu1', slotAt('a', 4)), {
        id: 'cp1', kind: 'linear_pattern',
        linear_pattern: { subject: 'feature', source_feature: '@cu1', count, pitch: 14, direction: [1, 0, 0] },
      }]
      const picks = topsAt(run(...doc(2)), HEIGHT)
      expect(picks.map((f) => f.centroid[0])).toEqual([2, 13, 31].map((x) => expect.closeTo(x, 5)))
      expect(picks.map((f) => landed(doc(2), f.query))).toEqual(picks.map(place))
      expect(picks.map((f) => landed(doc(3), f.query))).toEqual([place(picks[0]), place(picks[1]), 'red'])
    })

    it('a round wall cut into arcs', () => {
      const notches: Record<string, Shapes> = {
        r: rect('r', 15, -2, 10, 4), t: rect('t', -2, 15, 4, 10), l: rect('l', -25, -2, 10, 4),
      }
      const doc = (...at: string[]): Feature[] =>
        [...plate({ o: [0, 0, 20] }), ...through('cu1', Object.assign({}, ...at.map((k) => notches[k])))]
      const walls = faces(run(...doc('r', 't'))).filter((f) => f.type !== 'flatface')
      expect(walls).toHaveLength(2)
      const quarter = walls.find((f) => f.centroid[0] > 5 && f.centroid[1] > 5)!
      const rest = walls.find((f) => f !== quarter)!
      expect(landed(doc('r', 't', 'l'), quarter.query)).toBe(place(quarter))
      expect(landed(doc('r', 't', 'l'), rest.query)).toBe('red')
      expect(landed(doc('r', 'l'), quarter.query)).toBe('red')
    })

    it('a split by a plane that keeps both halves, a fillet and a shell', () => {
      const plane: Feature = { id: 'pl2', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_right', offset: 20 } }
      const cut: Feature = { id: 'sp1', kind: 'split', split: { bodies: ['@ex1'], plane: '@pl2', keep: 'both' } }
      const halves = (...extra: Feature[]): Feature[] => [...plate(), plane, ...extra, cut]
      for (const half of topsAt(run(...halves()), HEIGHT)) {
        expect(landed(halves(), half.query)).toBe(place(half))
        // A slot in one half leaves the other half alone.
        expect([place(half), 'red']).toContain(landed(halves(...pocket('cu1', slotAt('a', 30))), half.query))
      }
      const one = [...plate(), ...pocket('cu1', slotAt('a', 10))]
      const two = [...plate(), ...pocket('cu1', { ...slotAt('a', 10), ...slotAt('b', 26) })]
      const under = faces(run(...one)).find((f) => f.normal[2] < -0.999 && Math.abs(f.centroid[2]) < 1e-6)!
      const hollow = shell('sh1', under.query)
      const left = topNear(run(...one, hollow), 5)
      expect(landed([...two, hollow], left.query)).toBe(place(left))
      // Rounding the picked piece moves its middle a little, never to another piece.
      const round = fillet('fi1', frontEdge(run(...one), '0..10'))
      const rounded1 = topNear(run(...one, round), 5)
      expect(landed([...two, round], rounded1.query)).toBe(place(rounded1))
    })

    it('every name is unique, and the same at another size', () => {
      const scaled = (k: number): Record<string, Feature[]> => {
        const s = (shapes: Shapes): Shapes => Object.fromEntries(Object.entries(shapes).map(([id, v]) => [id, v.map((x) => x * k)]))
        const block = (shapes: Shapes): Feature[] =>
          [{ ...topPlane, definition: { mode: 'offset', plane: '@builtin_plane_front', offset: HEIGHT * k } },
            sketch('sk1', s(shapes)), extrude('ex1', 'sk1', { distance: HEIGHT * k })]
        const cut = (shapes: Shapes, plane?: string): Feature[] => [sketch('scu1', s(shapes), plane),
          extrude('cu1', 'scu1', { operation: 'cut', ...(plane ? { distance: 4 * k, direction: 'reverse' } : { distance: HEIGHT * k }) })]
        const slots = { ...slotAt('a', 10), ...slotAt('b', 26) }
        return {
          slots: [...block(PLATE), ...cut(slots, '@pl1')],
          crossed: [...block(PLATE), ...cut({ ...slotAt('a', 10), ...rect('c', 20, 10, 25, 4) }, '@pl1')],
          notches: [...block(PLATE), ...cut({ ...notchAt('a', 10), ...notchAt('b', 26) })],
          ring: [...block({ o: [0, 0, 20], i: [0, 0, 12] }), ...cut({ ...rect('a', -25, -10, 50, 2), ...rect('b', -25, 1, 50, 2) }, '@pl1')],
        }
      }
      const names = (doc: Feature[]): string[] => Object.values(run(...doc).bodies as Record<string, Record<string, unknown>>)
        .flatMap((part) => [
          ...((part.mesh as { face_uuids: (string | null)[] }).face_uuids),
          ...(part.edge_queries as string[]).map((q) => /@u\|([^@:]+)/.exec(q)?.[1] ?? null),
        ]).map(String).sort()
      const [small, large] = [scaled(1), scaled(2.37)]
      for (const key of Object.keys(small)) {
        const own = names(small[key])
        expect(own, key).not.toContain('null')
        expect(new Set(own).size, key).toBe(own.length)
        expect(names(large[key]), key).toEqual(own)
      }
    })
  })

  // Whatever is done to the cutters, a pick is on an element that overlaps the
  // picked one, or red.
  describe('under every cutter edit', () => {
    // Keyed by the cutter's own entities: "between a and b" is the same piece
    // wherever a and b go, so an added cutter must be a new one.
    type Cutters = Record<string, [x: number, width: number]>
    const cutters: Record<string, Cutters> = {
      A: { a: [10, 4] }, B: { b: [26, 4] }, AB: { a: [10, 4], b: [26, 4] },
      ABC: { a: [10, 4], b: [26, 4], c: [4, 2] }, ABD: { a: [10, 4], b: [26, 4], d: [19, 2] },
      'A moved': { a: [24, 4] }, 'A wide': { a: [10, 20] }, 'AB moved': { a: [4, 4], b: [16, 4] },
      'AB swapped': { a: [26, 4], b: [10, 4] },
    }
    const shapes = (set: Cutters, at: typeof slotAt): Shapes =>
      Object.assign({}, ...Object.entries(set).map(([id, [x, w]]) => at(id, x, w)))
    const names = Object.keys(cutters)
    // The stretch of the top between two cutters that `x` lies on.
    const stretch = (x: number, set: Cutters): [number, number] => {
      const stops = [0, ...Object.values(set).flatMap(([at, w]) => [at, at + w]), 40].sort((a, b) => a - b)
      const i = stops.findIndex((s) => s > x)
      return [stops[i - 1], stops[i]]
    }

    it.each(names)('faces picked with %s', (from) => {
      const built = run(...plate(), ...pocket('cu1', shapes(cutters[from], slotAt)))
      for (const piece of topsAt(built, HEIGHT)) {
        const [lo, hi] = stretch(piece.centroid[0], cutters[from])
        for (const to of names) {
          const hit = raised([...plate(), ...pocket('cu1', shapes(cutters[to], slotAt))], piece.query)
          if (to === from) expect(hit).not.toBe('red')
          if (hit === 'red') continue
          const [a, b] = stretch(parseFloat(hit), cutters[to])
          expect(Math.min(hi, b) - Math.max(lo, a), `${from} ${lo}..${hi} -> ${to} ${a}..${b}`).toBeGreaterThan(0)
        }
      }
    })

    it.each(names)('edges picked with %s', (from) => {
      const built = run(...plate(), ...through('cu1', shapes(cutters[from], notchAt)))
      for (const piece of fronts(built)) {
        const [lo, hi] = piece.span.split('..').map(Number)
        for (const to of names) {
          const hit = rounded([...plate(), ...through('cu1', shapes(cutters[to], notchAt))], piece.query)
          if (to === from) expect(hit).toBe(piece.span)
          if (hit === 'red') continue
          const [a, b] = hit.split('..').map(Number)
          expect(Math.min(hi, b) - Math.max(lo, a), `${from} ${piece.span} -> ${to} ${hit}`).toBeGreaterThan(0)
        }
      }
    })
  })
})
