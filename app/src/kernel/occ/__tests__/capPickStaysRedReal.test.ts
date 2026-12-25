// @vitest-environment node
//
// The other half of capPickSurvivesSketchEditReal: a pick whose face is gone
// must not be answered by a face that merely resembles it. Copies of one cap,
// the pieces a cut left of it, a cap that was moved, and two areas that share a
// sketch line all have the same feature and side in their lineage; each case
// here deletes the picked one and leaves its look-alike standing.
//
// Skips when OCC.js or the Rust sketch solver is absent.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../loadOcc'
import { SharedHarness } from '../sharedHarness'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import type { BuildResponse } from '../../builder'
import {
  HEIGHT, PLATE, capFace, extrude, faces, fillet, onlyFace, probe, rect, rimEdge, shell, sketch, withoutKeys,
  type FaceRow, type Feature, type Shapes, type Vec,
} from './capPickDocs'

const oc = await loadOcc()
const solveBytes = loadSolver()

const moveFace = (id: string, face: string): Feature =>
  ({ id, kind: 'move_face', move_face: { faces: [face], distance: 3, direction: 'normal' } })
const datum = (id: string, face: string): Feature => ({ id, kind: 'plane', definition: { mode: 'on_face', face } })
const topPlane: Feature = {
  id: 'pl1', kind: 'plane', definition: { mode: 'offset', plane: '@builtin_plane_front', offset: HEIGHT },
}

describe.skipIf(!oc || !solveBytes)('a cap pick whose face is gone is red (real OCC + Rust solver)', { timeout: 60_000 }, () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  const run = (...features: Feature[]): BuildResponse => h.run({ features })
  const outcome = (r: BuildResponse, id: string): string => {
    const s = String(h.res(r, id).status)
    return s === 'exception' ? 'red' : s === 'underconstrained' ? 'ok' : s
  }
  const height = (r: BuildResponse, id: string): number =>
    (h.res(r, id).plane_transform as { origin: Vec }).origin[2]
  const base = (shapes: Shapes, fields: Feature = {}): Feature[] => [sketch('sk1', shapes), extrude('ex1', 'sk1', fields)]

  const upward = (r: BuildResponse): FaceRow[] => faces(r).filter((f) => f.type === 'flatface' && f.normal[2] > 0.999)
  const near = (r: BuildResponse, at: Vec): FaceRow =>
    onlyFace(r, (f) => f.type === 'flatface' && f.normal[2] > 0.999
      && at.every((c, i) => Math.abs(f.centroid[i] - c) < 0.01))
  // The rim edge of the picked cap at `y`, on the body that owns the cap.
  const rimOf = (r: BuildResponse, cap: FaceRow, y: number): string => {
    const only = { ...r, bodies: { [cap.part]: (r.bodies as Record<string, unknown>)[cap.part] } } as BuildResponse
    return rimEdge(only, cap.centroid[2], y)
  }

  // What each consumer of the pick does once `doc` no longer has the face.
  const consumers = (doc: Feature[], face: string, rim?: string): Record<string, string> => {
    const out: Record<string, string> = {
      sketch: outcome(run(...doc, probe('use', face)), 'use'),
      datum: outcome(run(...doc, datum('use', face)), 'use'),
      shell: outcome(run(...doc, shell('use', face)), 'use'),
      move: outcome(run(...doc, moveFace('use', face)), 'use'),
    }
    if (rim !== undefined) out.fillet = outcome(run(...doc, fillet('use', rim)), 'use')
    return out
  }
  const ALL_RED = { sketch: 'red', datum: 'red', shell: 'red', move: 'red', fillet: 'red' }
  const OK = { sketch: 'ok', datum: 'ok', shell: 'ok', move: 'ok', fillet: 'ok' }
  const PLANE_ONLY = { sketch: 'ok', datum: 'ok', shell: 'red', move: 'red' }

  describe('copies', () => {
    const linear = (direction: Vec) => (count: number): Feature => ({
      id: 'cp1', kind: 'linear_pattern',
      linear_pattern: { subject: 'body', source_body: '@body_ex1', operation: 'new', count, pitch: 60, direction },
    })
    const circular = (count: number): Feature => ({
      id: 'cp1', kind: 'circular_pattern',
      circular_pattern: {
        subject: 'body', source_body: '@body_ex1', operation: 'new', count, angle: 90 * (count - 1),
        axis_origin: [-50, 15, 0], axis_direction: [0, 0, 1],
      },
    })
    // The rim is looked up on the copy itself: a circular copy is turned, so its
    // rim does not run along y.
    const cases: [string, (count: number) => Feature, Vec, Vec, number | null][] = [
      ['a linear pattern', linear([1, 0, 0]), [80, 15, HEIGHT], [140, 15, HEIGHT], 30],
      ['a linear pattern along the extrude', linear([0, 0, 1]), [20, 15, 60 + HEIGHT], [20, 15, 120 + HEIGHT], 30],
      ['a circular pattern', circular, [-50, 85, HEIGHT], [-120, 15, HEIGHT], null],
    ]

    it.each(cases)('%s: a pick on the last copy is red when the count drops', (_name, copy, _second, third, y) => {
      const before = run(...base(PLATE), copy(3))
      const cap = near(before, third)
      const after = [...base(PLATE), copy(2)]
      const expected: Record<string, string> = { ...ALL_RED }
      if (y === null) delete expected.fillet
      expect(consumers(after, cap.query, y === null ? undefined : rimOf(before, cap, y))).toEqual(expected)
    })

    it.each(cases)('%s: a pick on a copy that stays holds over a hole and a second area', (_name, copy, second, _t, y) => {
      const before = run(...base(PLATE), copy(3))
      const cap = near(before, second)
      const rim = y === null ? undefined : rimOf(before, cap, y)
      const holed = [...base({ ...PLATE, hole: [10, 10, 3] }), copy(2)]
      const expected: Record<string, string> = { ...OK }
      if (rim === undefined) delete expected.fillet
      expect(consumers(holed, cap.query, rim)).toEqual(expected)
      const used = run(...holed, probe('use', cap.query))
      expect(height(used, 'use')).toBeCloseTo(cap.centroid[2], 6)
    })

    it('transform copies: the copy of the dropped source is red', () => {
      const two = (sources: string[]): Feature[] => [
        ...base({ ...PLATE, ...rect('q', 60, 0, 10, 10) }),
        { id: 'cp1', kind: 'transform', transform: { bodies: sources, translation: [0, 0, 50], operation: 'new' } },
      ]
      const before = run(...two(['@body_ex1', '@body_ex1_1']))
      const cap = near(before, [65, 5, 50 + HEIGHT])
      expect(consumers(two(['@body_ex1']), cap.query, rimOf(before, cap, 10))).toEqual(ALL_RED)
    })

    it('a mirror inside a pattern: each copy answers for itself only', () => {
      const doc = (count: number): Feature[] => [
        ...base(PLATE), { id: 'mi1', kind: 'mirror', mirror: { body: '@body_ex1', plane: '@builtin_plane_right', merge: false } },
        {
          id: 'cp1', kind: 'linear_pattern',
          linear_pattern: { subject: 'body', source_body: '@body_mi1', operation: 'new', count, pitch: 60, direction: [0, 0, 1] },
        },
      ]
      const before = run(...doc(3))
      const cap = near(before, [-20, 15, 120 + HEIGHT])
      expect(consumers(doc(2), cap.query, rimOf(before, cap, 30))).toEqual(ALL_RED)
    })

    it('pocket copies: the floor of the dropped copy is red', () => {
      const doc = (count: number): Feature[] => [
        ...base(PLATE), topPlane, sketch('skc', rect('c', 3, 5, 6, 20), '@pl1'),
        extrude('cu1', 'skc', { operation: 'cut', distance: 4, direction: 'reverse' }),
        {
          id: 'cp1', kind: 'linear_pattern',
          linear_pattern: { subject: 'feature', source_feature: '@cu1', count, pitch: 12, direction: [1, 0, 0] },
        },
      ]
      const before = run(...doc(3))
      expect(outcome(before, 'cp1')).toBe('ok')
      const floor = near(before, [30, 15, HEIGHT - 4])
      const { fillet: _none, ...noRim } = ALL_RED
      expect(consumers(doc(2), floor.query)).toEqual(noRim)
    })

    it('one cut through two bodies: the floor in the deleted body is red', () => {
      const doc = (two: boolean): Feature[] => [
        topPlane, ...base(PLATE),
        ...(two ? [sketch('sk2', rect('q', 60, 0, 40, 30)), extrude('ex2', 'sk2')] : []),
        sketch('skc', rect('c', 10, 10, 80, 5), '@pl1'),
        extrude('cu1', 'skc', { operation: 'cut', distance: 4, direction: 'reverse' }),
      ]
      const floor = near(run(...doc(true)), [75, 12.5, HEIGHT - 4])
      const { fillet: _none, ...noRim } = ALL_RED
      expect(consumers(doc(false), floor.query)).toEqual(noRim)
    })
  })

  describe('pieces of one cap', () => {
    const slot = (width: number): Feature[] => [
      sketch('skc', rect('c', 18, -5, width, 40)), extrude('cu1', 'skc', { operation: 'cut' }),
    ]

    it('the piece the slot swallowed is red; its plane still holds', () => {
      const before = run(...base(PLATE), ...slot(4))
      const right = near(before, [31, 15, HEIGHT])
      const after = [...base(PLATE), ...slot(30)]
      expect(consumers(after, right.query, rimOf(before, right, 30))).toEqual({ ...PLANE_ONLY, fillet: 'red' })
      expect(height(run(...after, probe('use', right.query)), 'use')).toBeCloseTo(HEIGHT, 6)
    })

    it('a pick on the whole cap never becomes one of its pieces', () => {
      const whole = capFace(run(...base(PLATE)), HEIGHT)
      expect(consumers([...base(PLATE), ...slot(4)], whole.query)).toEqual(PLANE_ONLY)
    })
  })

  describe('a cap that was moved', () => {
    const AREAS: Shapes = { ...rect('a', 0, 0, 10, 10), ...rect('b', 30, 0, 10, 10) }

    it('gives its plane to no pick on another area', () => {
      const plain = run(...base(AREAS))
      const [left, right] = [near(plain, [5, 5, HEIGHT]), near(plain, [35, 5, HEIGHT])]
      const after = run(
        ...base(rect('b', 30, 0, 10, 10)), moveFace('mf1', right.query), probe('use', left.query), datum('use2', left.query))
      expect(outcome(after, 'mf1')).toBe('ok')
      expect([outcome(after, 'use'), outcome(after, 'use2')]).toEqual(['red', 'red'])
    })

    it('takes no plane from an area that stayed behind', () => {
      const plain = run(...base(AREAS))
      const right = near(plain, [35, 5, HEIGHT])
      const moved = near(run(...base(AREAS), moveFace('mf1', right.query)), [35, 5, HEIGHT + 3])
      const after = run(...base(rect('a', 0, 0, 10, 10)), probe('use', moved.query))
      expect(outcome(after, 'use')).toBe('red')
    })

    it('keeps its own pick when a second area renames it', () => {
      const one = rect('b', 30, 0, 10, 10)
      const cap = capFace(run(...base(one)), HEIGHT)
      const moved = near(run(...base(one), moveFace('mf1', cap.query)), [35, 5, HEIGHT + 3])
      const after = run(...base(AREAS), moveFace('mf1', cap.query), probe('use', moved.query))
      expect([outcome(after, 'mf1'), outcome(after, 'use')]).toEqual(['ok', 'ok'])
      expect(height(after, 'use')).toBeCloseTo(HEIGHT + 3, 6)
    })

    it('counts a body transformed in place as moved', () => {
      const lift = (id: string): Feature =>
        ({ id: 'tf1', kind: 'transform', transform: { bodies: [id], translation: [0, 0, 40], operation: 'replace' } })
      const before = run(...base(AREAS), lift('@body_ex1_1'))
      const lifted = upward(before).find((f) => Math.abs(f.centroid[2] - 50) < 0.01)!
      const after = run(...base(rect('a', 0, 0, 10, 10)), probe('use', lifted.query))
      expect(outcome(after, 'use')).toBe('red')
    })
  })

  describe('areas that share a sketch line', () => {
    const triangle = (p: string, x: number): Shapes => ({ [`${p}1`]: [x, 0, x + 5, 8], [`${p}2`]: [x + 5, 8, x + 10, 0] })
    const ground: Shapes = { base: [0, 0, 30, 0] }
    const both: Shapes = { ...ground, ...triangle('a', 0), ...triangle('b', 20) }
    const withRight: Shapes = { ...ground, ...triangle('b', 20) }
    const withLeft: Shapes = { ...ground, ...triangle('a', 0) }

    it('the deleted area is red for a consumer of the face or its rim', () => {
      const before = run(...base(both))
      const left = near(before, [5, 8 / 3, HEIGHT])
      expect(consumers(base(withRight), left.query, rimOf(before, left, 0))).toEqual({ ...PLANE_ONLY, fillet: 'red' })
    })

    it('the area that stays keeps its face and its shared rim', () => {
      const before = run(...base(both))
      const left = near(before, [5, 8 / 3, HEIGHT])
      const doc = base(withLeft)
      expect(consumers(doc, left.query, rimOf(before, left, 0))).toEqual(OK)
    })
  })

  describe('a rim of one of several areas', () => {
    const triangle = (p: string, x: number): Shapes => ({ [`${p}1`]: [x, 0, x + 5, 8], [`${p}2`]: [x + 5, 8, x + 10, 0] })
    const other = rect('r', 50, 5, 10, 10)
    const ground: Shapes = { base: [0, 0, 70, 0] }
    const picked: Shapes = { ...ground, ...triangle('a', 0) }
    const holed: Shapes = { ...picked, hole: [5, 3, 1] }
    // What a fillet on the picked triangle's rim on `base` does in `after`.
    const rimAfter = (before: Shapes, after: Shapes): string => {
      const built = run(...base(before))
      const rim = rimOf(built, upward(built).find((f) => f.centroid[0] < 10)!, 0)
      return outcome(run(...base(after), fillet('use', rim)), 'use')
    }

    it('does not move to an area drawn later on the same line', () => {
      expect(rimAfter({ ...picked, ...other }, { ...ground, ...triangle('n', 30), ...other })).toBe('red')
      expect(rimAfter({ ...picked, ...other }, { ...ground, ...triangle('n', 30) })).toBe('red')
    })

    it('is red once an outer line of the area was redrawn', () => {
      const redrawn = { ...withoutKeys(picked, 'a1'), a3: [0, 0, 5, 8] }
      expect(rimAfter({ ...picked, ...other }, { ...redrawn, ...other })).toBe('red')
    })

    it('keeps its rim over a hole drawn into the area or taken out of it', () => {
      expect(rimAfter({ ...picked, ...other }, { ...holed, ...other })).toBe('ok')
      expect(rimAfter({ ...holed, ...other }, { ...picked, ...other })).toBe('ok')
    })

    it('keeps its rim when it becomes the only area', () => {
      expect(rimAfter({ ...picked, ...other }, picked)).toBe('ok')
      expect(rimAfter({ ...holed, ...other }, holed)).toBe('ok')
      expect(rimAfter({ ...holed, ...other }, picked)).toBe('ok')
    })
  })

  describe('an up-to extrude', () => {
    const upTo = (shapes: Shapes): Feature[] => [topPlane, ...base(shapes, { termination: 'up_to', up_to: '@pl1' })]
    const EDITS: Record<string, Shapes> = {
      'a length change': rect('p', 0, 0, 60, 30),
      'a separate second rectangle': { ...PLATE, ...rect('q', 60, 0, 10, 10) },
      'a hole': { ...PLATE, hole: [10, 10, 3] },
      'the bottom line redrawn': { ...withoutKeys(PLATE, 'pb'), pb2: [0, 0, 40, 0] },
      'a line drawn across': { ...PLATE, cross: [0, 12, 40, 12] },
    }

    it.each(Object.entries(EDITS))('keeps its trimmed end over %s', (_name, edited) => {
      const before = run(...upTo(PLATE))
      const cap = capFace(before, HEIGHT)
      expect(cap.uuid).toBeTruthy()
      expect(consumers(upTo(edited), cap.query, rimOf(before, cap, 30))).toEqual(OK)
    })
  })
})
