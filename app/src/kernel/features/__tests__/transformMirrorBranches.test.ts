// OCC-free branch tests for the transform/mirror leaf. The heavy OCC path is
// replaced by recording doubles so the query-driven trsf composition, the
// operation-selection results, and the defensive body_ids:[] results can be
// asserted directly instead of only through a kernel. The real-kernel geometry
// parity lives in transformGroupReal.test.ts.

import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  transformCopyWithMapping: vi.fn(),
  rekeyNamesForTransformedPart: vi.fn(),
  rebuildNamesForTransformedCopy: vi.fn(),
  readSourceFaceRows: vi.fn(),
  booleanWithDiff: vi.fn(),
  transferBooleanNames: vi.fn(),
  registerSplitParts: vi.fn(),
  resplitPart: vi.fn(),
  makeMirrorTrsf: vi.fn(),
  makeTranslationTrsf: vi.fn(),
  makeRotationTrsf: vi.fn(),
  makeScaleTrsf: vi.fn(),
}))

vi.mock('../../occ/transformLineage', () => ({
  transformCopyWithMapping: mocks.transformCopyWithMapping,
  rekeyNamesForTransformedPart: mocks.rekeyNamesForTransformedPart,
  rebuildNamesForTransformedCopy: mocks.rebuildNamesForTransformedCopy,
  readSourceFaceRows: mocks.readSourceFaceRows,
}))
vi.mock('../../occ/booleans', () => ({
  booleanWithDiff: mocks.booleanWithDiff,
}))
vi.mock('../booleanLineage', () => ({
  transferBooleanNames: mocks.transferBooleanNames,
}))
vi.mock('../partSplit', () => ({
  registerSplitParts: mocks.registerSplitParts,
  resplitPart: mocks.resplitPart,
}))
// Reading a body's names walks its OCC shape; these bodies have none.
vi.mock('../../occ/partNames', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../occ/partNames')>()
  return { ...actual, readPartNames: () => actual.emptyShapeNames() }
})
vi.mock('../../occ/transforms', () => ({
  makeMirrorTrsf: mocks.makeMirrorTrsf,
  makeTranslationTrsf: mocks.makeTranslationTrsf,
  makeRotationTrsf: mocks.makeRotationTrsf,
  makeScaleTrsf: mocks.makeScaleTrsf,
}))

import { Repository, initGlobalRepo } from '../../query'
import { solveTransform, solveMirror } from '../transformMirror'
import type { DisposeScope } from '../../occ/disposeScope'
import type { HandleTable } from '../../occ/handleTable'
import type { OccModule } from '../../occ/occTypes'
import type { PartSolid } from '../../types3d'

// The composed gp_Trsf: one instance per solve, recording what Multiply got so
// the query-driven translation/rotation/scale can be read back.
type TrsfOp = { tag: string; [k: string]: unknown }
const trsfOps: TrsfOp[] = []
class FakeTrsf {
  Multiply(t: TrsfOp): void {
    trsfOps.push(t)
  }
}

const oc = { gp_Trsf_1: FakeTrsf } as unknown as OccModule
const scope = {
  track: <T>(x: T): T => x,
  release: (): void => {},
  dispose: (): void => {},
} as unknown as DisposeScope
const table = { get: (h: unknown): unknown => h } as unknown as HandleTable

const NAMES = { faceNames: {}, faceAncestry: {}, edgeNames: {}, edgeAncestry: {} }

function part(id = 'body_a', shape: number | null = 1): PartSolid {
  return {
    id,
    created_by: 'ex',
    modified_by: [],
    shape: shape as never,
    sketch_id: 'sk',
    brep_diff: null,
    profile_queries: [],
  }
}

beforeEach(() => {
  trsfOps.length = 0
  for (const m of Object.values(mocks)) m.mockReset()
  mocks.transformCopyWithMapping.mockReturnValue({ shape: {}, builder: {} })
  mocks.rekeyNamesForTransformedPart.mockReturnValue(NAMES)
  mocks.rebuildNamesForTransformedCopy.mockReturnValue(NAMES)
  mocks.readSourceFaceRows.mockReturnValue([])
  mocks.booleanWithDiff.mockReturnValue({ shape: {}, faceOrigin: [], diff: {} })
  mocks.transferBooleanNames.mockReturnValue({ faceNames: {}, faceAncestry: {}, edgeNames: {}, edgeAncestry: {} })
  mocks.resplitPart.mockReturnValue(['body_a'])
  mocks.registerSplitParts.mockReturnValue(['body_t1'])
  mocks.makeTranslationTrsf.mockImplementation((_oc: unknown, _sc: unknown, dx: number, dy: number, dz: number) => ({ tag: 'translate', dx, dy, dz }))
  mocks.makeRotationTrsf.mockImplementation((_oc: unknown, _sc: unknown, origin: number[], dir: number[], angle: number) => ({ tag: 'rotate', origin, dir, angle }))
  mocks.makeScaleTrsf.mockImplementation((_oc: unknown, _sc: unknown, center: number[], factor: number) => ({ tag: 'scale', center, factor }))
  mocks.makeMirrorTrsf.mockImplementation((_oc: unknown, _sc: unknown, origin: number[], normal: number[]) => ({ tag: 'mirror', origin, normal }))
})

describe('solveTransform composed trsf', () => {
  it('turns query-resolved translation_from/to into the point delta', () => {
    const repo = new Repository()
    repo.register('from', { origin: [1, 1, 1] })
    repo.register('to', { origin: [4, 6, 9] })
    solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], translation_from: '@from', translation_to: '@to' },
    }, repo, { body_a: part() })
    expect(trsfOps).toContainEqual({ tag: 'translate', dx: 3, dy: 5, dz: 8 })
  })

  it('lifts a sketch-space rotation_axis line through its _pt_ plane and normalizes the direction', () => {
    const repo = new Repository()
    repo.register('axis', { kind: 'line', external_params: [0, 0, 2, 0], sketch_id: 'sk' })
    repo.elements.set('_pt_sk', { origin: [10, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] })
    solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: '@axis' },
    }, repo, { body_a: part() })
    expect(trsfOps).toContainEqual({ tag: 'rotate', origin: [10, 0, 0], dir: [1, 0, 0], angle: Math.PI / 2 })
  })

  it('refuses a cylinder face payload with no analytic frame instead of its centroid', () => {
    // A bundle built before the frame was registered carries only the centroid,
    // which on a partially wrapped wall is off the axis. There is no axis point
    // to give, so the pick refuses rather than rotating about a line beside it.
    const repo = new Repository()
    repo.register('axis', {
      type: 'cylinderface', body_id: 'body_a', face_index: 0,
      centroid: [9, 9, 4], normal: [1, 0, 0], origin: [9, 9, 4], axis: [0, 0, 1],
    })
    expect(() => solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: '@axis' },
    }, repo, { body_a: part() })).toThrow(/is not an axis/)
  })

  it('rotates about a cylinder face pick: the registered frame origin wins over the centroid', () => {
    // The builder registers the analytic frame beside the centroid origin, and
    // the resolver takes the frame: a partially wrapped wall's centroid is off
    // its axis, so the axis line must come from here.
    const repo = new Repository()
    repo.register('axis', {
      type: 'cylinderface', body_id: 'body_a', face_index: 0,
      centroid: [9, 9, 4], normal: [1, 0, 0], origin: [9, 9, 4], axis: [0, 0, 1],
      surface_frame: { origin: [5, 5, 0], axis: [0, 0, 1], radius: 2 },
    })
    solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: '@axis' },
    }, repo, { body_a: part() })
    // The raw axis sense is used (no axisSense pass), pinned here on purpose.
    expect(trsfOps).toContainEqual({ tag: 'rotate', origin: [5, 5, 0], dir: [0, 0, 1], angle: Math.PI / 2 })
  })

  it('refuses a flat face pick as a rotation axis', () => {
    // A flat face gives a direction, not an axis: its centroid is an arbitrary
    // line, off-centre the same way the gear's rim face was. The refusal names
    // the picks that do carry an axis.
    const repo = new Repository()
    repo.register('axis', { type: 'flatface', origin: [1, 2, 3], normal: [0, 1, 0] })
    expect(() => solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: '@axis' },
    }, repo, { body_a: part() })).toThrow(/gives a direction, not an axis/)
  })

  it('rotates about a plane pick: Front is world Z through the origin', () => {
    // The same trsf carries a body centred at (10, 0) to (0, 10): a +90 degree
    // turn about +Z. The plane is read through the shared strict resolver.
    solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: '@builtin_plane_front' },
    }, initGlobalRepo(), { body_a: part() })
    expect(trsfOps).toContainEqual({ tag: 'rotate', origin: [0, 0, 0], dir: [0, 0, 1], angle: Math.PI / 2 })
  })

  it('takes the bare Top plane name, which no repository key holds', () => {
    // The field's guard reads the pick through the plane spelling path too, so a
    // bare name is a resolved plane rather than "no longer resolves".
    solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: 'Top' },
    }, initGlobalRepo(), { body_a: part() })
    expect(trsfOps).toContainEqual({ tag: 'rotate', origin: [0, 0, 0], dir: [0, 1, 0], angle: Math.PI / 2 })
  })

  it('still refuses a rotation_axis pick that names nothing', () => {
    expect(() =>
      solveTransform(oc, scope, table, {
        id: 't1',
        transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: '@missing' },
      }, initGlobalRepo(), { body_a: part() }),
    ).toThrow(/the rotation axis pick.*no longer resolves/)
  })

  it('rotates about a datum plane at the plane origin, along its own normal', () => {
    const repo = initGlobalRepo()
    repo.register('pl1', {
      type: 'plane', origin: [5, 0, 0], x_axis: [0, 1, 0], y_axis: [0, 0, 1], normal: [1, 0, 0],
    })
    solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: '@pl1' },
    }, repo, { body_a: part() })
    expect(trsfOps).toContainEqual({ tag: 'rotate', origin: [5, 0, 0], dir: [1, 0, 0], angle: Math.PI / 2 })
  })

  it('rotates about a sketch circle pick: its centre plus the sketch plane normal', () => {
    const repo = new Repository()
    repo.register('axis', { kind: 'circle', external_params: [2, 3, 4], sketch_id: 'sk' })
    repo.elements.set('_pt_sk', { origin: [10, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] })
    solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: '@axis' },
    }, repo, { body_a: part() })
    expect(trsfOps).toContainEqual({ tag: 'rotate', origin: [12, 3, 0], dir: [0, 0, 1], angle: Math.PI / 2 })
  })

  it('rotates about a circular edge pick: its centre plus axis', () => {
    const repo = new Repository()
    repo.register('axis', { center: [2, 3, 4], axis: [0, 1, 0] })
    solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: '@axis' },
    }, repo, { body_a: part() })
    expect(trsfOps).toContainEqual({ tag: 'rotate', origin: [2, 3, 4], dir: [0, 1, 0], angle: Math.PI / 2 })
  })

  it('rotates about a straight edge pick: its start and normalized direction', () => {
    const repo = new Repository()
    repo.register('axis', { start: [1, 2, 3], end: [4, 6, 3] })
    solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: '@axis' },
    }, repo, { body_a: part() })
    expect(trsfOps).toContainEqual({ tag: 'rotate', origin: [1, 2, 3], dir: [0.6, 0.8, 0], angle: Math.PI / 2 })
  })

  it('refuses a sketch-space axis line with no registered plane instead of lifting it to z=0', () => {
    // The old fallback rotated about a world-XY line the user never picked. The
    // strict resolver has no plane to lift through, so the pick is refused.
    const repo = new Repository()
    repo.register('axis', { kind: 'line', external_params: [1, 2, 3, 4], sketch_id: 'sk' })
    expect(() =>
      solveTransform(oc, scope, table, {
        id: 't1',
        transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: '@axis' },
      }, repo, { body_a: part() }),
    ).toThrow(/transform: the rotation axis pick.* is not an axis/)
  })

  it('refuses a rotation_axis pick that is not an axis, naming what the field takes', () => {
    const repo = new Repository()
    repo.register('axis', { type: 'vertex', origin: [0, 0, 0] })
    let message = ''
    try {
      solveTransform(oc, scope, table, {
        id: 't1',
        transform: { bodies: ['body_a'], rotation_angle: 90, rotation_axis: '@axis' },
      }, repo, { body_a: part() })
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toMatch(/transform: the rotation axis pick.* is not an axis/)
    expect(message).toContain('a cylinder face')
    expect(message).toContain('a plane')
    expect(message).not.toContain('cone')
    expect(message).not.toContain('edge reference has no line coordinates')
  })

  it('accepts an unreadable pick when an explicit direction already resolves the axis', () => {
    // The stored direction is the author's axis spelling; the query only
    // supplements it, so a pick that derives nothing is not a solve error.
    const repo = new Repository()
    repo.register('axis', { type: 'vertex', origin: [0, 0, 0] })
    solveTransform(oc, scope, table, {
      id: 't1',
      transform: {
        bodies: ['body_a'], rotation_angle: 45, rotation_axis: '@axis',
        rotation_axis_direction: [0, 1, 0],
      },
    }, repo, { body_a: part() })
    expect(trsfOps).toContainEqual({ tag: 'rotate', origin: [0, 0, 0], dir: [0, 1, 0], angle: Math.PI / 4 })
  })

  it('resolves scale_center_from to the queried point', () => {
    const repo = new Repository()
    repo.register('center', { origin: [5, 5, 5] })
    solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], scale: 2, scale_center_from: '@center' },
    }, repo, { body_a: part() })
    expect(trsfOps).toContainEqual({ tag: 'scale', center: [5, 5, 5], factor: 2 })
  })
})

describe('solveTransform operation selection', () => {
  it('replace resplits in place and records the feature on the source', () => {
    mocks.resplitPart.mockReturnValue(['body_a'])
    const source = part('body_a')
    const result = solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], operation: 'replace', translation: [1, 0, 0] },
    }, new Repository(), { body_a: source })
    expect(result).toEqual({ status: 'ok', body_id: 'body_a', body_ids: ['body_a'], operation: 'replace' })
    expect(source.modified_by).toEqual(['t1'])
  })

  it('new registers a fresh body off the feature id', () => {
    mocks.registerSplitParts.mockReturnValue(['body_t1'])
    const source = part('body_a')
    const result = solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], operation: 'new', translation: [1, 0, 0] },
    }, new Repository(), { body_a: source })
    expect(result).toEqual({ status: 'ok', body_id: 'body_t1', body_ids: ['body_t1'], operation: 'new' })
    expect(source.modified_by).toEqual([])
  })

  it('reports body_ids:[] with a naming warning when the replace consumes its source', () => {
    // Defensive: a transform copy cannot consume its source, but the contract
    // when the resplit ever deletes it is that nothing survives and body_id
    // names the body the feature row points at.
    mocks.resplitPart.mockReturnValue([])
    const source = part('body_a')
    const result = solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], operation: 'replace', translation: [1, 0, 0] },
    }, new Repository(), { body_a: source })
    expect(result).toEqual({
      status: 'ok',
      body_id: 'body_a',
      body_ids: [],
      operation: 'replace',
      solver_warning: expect.stringMatching(/the replace removed all of part 'body_a'/),
    })
    expect(source.modified_by).toEqual([])
  })
})

describe('solveTransform rotation axis guard', () => {
  it('throws on a zero rotation_axis_direction rather than rotating about Z', () => {
    expect(() =>
      solveTransform(oc, scope, table, {
        id: 't1',
        transform: { bodies: ['body_a'], rotation_angle: 45, rotation_axis_direction: [0, 0, 0] },
      }, new Repository(), { body_a: part() }),
    ).toThrow(/rotation axis direction must be a non-zero vector/)
  })

  it('refuses a zero-length rotation_axis pick instead of rotating about Z', () => {
    // A degenerate edge (common on imported B-rep geometry) yields no usable
    // direction, and the composition fallback then rotated about world Z while
    // the non-zero guard passed. The pick was requested, so it must fail loud.
    const repo = new Repository()
    repo.register('axis', { start: [1, 1, 1], end: [1, 1, 1] })
    expect(() =>
      solveTransform(oc, scope, table, {
        id: 't1',
        transform: { bodies: ['body_a'], rotation_angle: 45, rotation_axis: '@axis' },
      }, repo, { body_a: part() }),
    ).toThrow(/transform: the rotation axis pick.* is not an axis/)
  })
})

describe('solveTransform rotation_euler conflict', () => {
  it('refuses an all-zero Euler triple beside an angle of 0, naming both sides', () => {
    // Presence is by key: an all-zero triple is still the Euler spelling, and a
    // stored angle of 0 is still the axis spelling, so this pair is ambiguous
    // even though neither value rotates the body.
    expect(() =>
      solveTransform(oc, scope, table, {
        id: 't1',
        transform: { bodies: ['body_a'], rotation_euler: [0, 0, 0], rotation_angle: 0 },
      }, new Repository(), { body_a: part() }),
    ).toThrow(/rotation_euler cannot be combined with rotation_angle.*null/)
  })

  it('refuses the triple beside an axis pick and names the clear', () => {
    expect(() =>
      solveTransform(oc, scope, table, {
        id: 't1',
        transform: { bodies: ['body_a'], rotation_euler: [10, 20, 300], rotation_axis: '@axis' },
      }, new Repository(), { body_a: part() }),
    ).toThrow(/rotation_euler cannot be combined with rotation_axis.*null/)
  })

  it('refuses the triple beside a direction vector', () => {
    expect(() =>
      solveTransform(oc, scope, table, {
        id: 't1',
        transform: { bodies: ['body_a'], rotation_euler: [10, 20, 300], rotation_axis_direction: [0, 0, 1] },
      }, new Repository(), { body_a: part() }),
    ).toThrow(/rotation_euler cannot be combined with rotation_axis_direction.*null/)
  })

  it('refuses a malformed triple instead of solving it as identity', () => {
    expect(() =>
      solveTransform(oc, scope, table, {
        id: 't1',
        transform: { bodies: ['body_a'], rotation_euler: [10, 20] },
      }, new Repository(), { body_a: part() }),
    ).toThrow(/rotation_euler must be three finite numbers/)
  })
})

describe('solveMirror plane payloads and operation selection', () => {
  function partStore(): Record<string, PartSolid> {
    return { body_a: part('body_a') }
  }

  it('reads a numeric plane payload without a type tag via x_axis/normal/origin', () => {
    const repo = new Repository()
    repo.register('plane_q', { origin: [0, 0, 0], x_axis: [1, 0, 0], normal: [0, 0, 1] })
    const result = solveMirror(oc, scope, table, {
      id: 'm1', mirror: { body: 'body_a', plane: '@plane_q', keep_original: true, merge: false },
    }, repo, partStore())
    expect(mocks.makeMirrorTrsf).toHaveBeenCalledWith(oc, scope, [0, 0, 0], [0, 0, 1])
    expect(result).toEqual({ status: 'ok', body_id: 'body_t1', body_ids: ['body_t1'], operation: 'new' })
  })

  it('reads a flatface payload from its origin/normal', () => {
    const repo = new Repository()
    repo.register('plane_q', { type: 'flatface', origin: [0, 0, 3], normal: [0, 0, 1] })
    solveMirror(oc, scope, table, {
      id: 'm1', mirror: { body: 'body_a', plane: '@plane_q', keep_original: true, merge: false },
    }, repo, partStore())
    expect(mocks.makeMirrorTrsf).toHaveBeenCalledWith(oc, scope, [0, 0, 3], [0, 0, 1])
  })

  it('throws when the source body exists but has no shape', () => {
    const repo = new Repository()
    repo.register('plane_q', { type: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] })
    expect(() =>
      solveMirror(oc, scope, table, {
        id: 'm1', mirror: { body: 'body_a', plane: '@plane_q' },
      }, repo, { body_a: part('body_a', null) }),
    ).toThrow(/part not found for ref 'body_a'|mirror: the part pick no longer resolves/)
  })

  it('refuses a zero-length mirror normal', () => {
    const repo = new Repository()
    repo.register('plane_q', { type: 'plane', origin: [0, 0, 0], normal: [0, 0, 0] })
    expect(() =>
      solveMirror(oc, scope, table, {
        id: 'm1', mirror: { body: 'body_a', plane: '@plane_q' },
      }, repo, partStore()),
    ).toThrow(/plane normal must be a non-zero vector/)
  })

  it('replace rekeys the source in place and records the feature', () => {
    mocks.resplitPart.mockReturnValue(['body_a'])
    const repo = new Repository()
    repo.register('plane_q', { type: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] })
    const store = partStore()
    const result = solveMirror(oc, scope, table, {
      id: 'm1', mirror: { body: 'body_a', plane: '@plane_q', keep_original: false },
    }, repo, store)
    expect(result).toEqual({ status: 'ok', body_id: 'body_a', body_ids: ['body_a'], operation: 'replace' })
    expect(store.body_a.modified_by).toEqual(['m1'])
  })

  it('replace reports body_ids:[] when the resplit consumes the source', () => {
    mocks.resplitPart.mockReturnValue([])
    const repo = new Repository()
    repo.register('plane_q', { type: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] })
    const result = solveMirror(oc, scope, table, {
      id: 'm1', mirror: { body: 'body_a', plane: '@plane_q', keep_original: false },
    }, repo, partStore())
    expect(result).toEqual({
      status: 'ok',
      body_id: 'body_a',
      body_ids: [],
      operation: 'replace',
      solver_warning: expect.stringMatching(/the replace removed all of part 'body_a'/),
    })
  })

  it('merge fuses the source and its mirror, then resplits', () => {
    mocks.resplitPart.mockReturnValue(['body_a'])
    const repo = new Repository()
    repo.register('plane_q', { type: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] })
    const store = partStore()
    const result = solveMirror(oc, scope, table, {
      id: 'm1', mirror: { body: 'body_a', plane: '@plane_q', keep_original: true, merge: true },
    }, repo, store)
    expect(mocks.booleanWithDiff).toHaveBeenCalledWith(oc, scope, 1, {}, 'fuse', { unifyFaces: true })
    expect(result).toEqual({ status: 'ok', body_id: 'body_a', body_ids: ['body_a'], operation: 'merge' })
    expect(store.body_a.modified_by).toEqual(['m1'])
  })

  it('merge reports body_ids:[] when the resplit consumes the source', () => {
    mocks.resplitPart.mockReturnValue([])
    const repo = new Repository()
    repo.register('plane_q', { type: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] })
    const result = solveMirror(oc, scope, table, {
      id: 'm1', mirror: { body: 'body_a', plane: '@plane_q', keep_original: true, merge: true },
    }, repo, partStore())
    expect(result).toEqual({
      status: 'ok',
      body_id: 'body_a',
      body_ids: [],
      operation: 'merge',
      solver_warning: expect.stringMatching(/the merge removed all of part 'body_a'/),
    })
  })
})

describe('solveTransform translation kinds', () => {
  function translate(transform: Record<string, unknown>, repo: Repository, featuresById: Record<string, Record<string, unknown>> = {}): unknown {
    trsfOps.length = 0
    solveTransform(oc, scope, table, {
      id: 't1',
      transform: { bodies: ['body_a'], ...transform },
    }, repo, { body_a: part() }, featuresById)
    // The identity / zero translation is still recorded: the composition
    // multiplies every non-null translation, matching the old manual path.
    return trsfOps.find(op => op.tag === 'translate')
  }

  it('leaves manual translation unchanged with or without an explicit kind', () => {
    expect(translate({ translation: [1, 2, 3] }, new Repository())).toEqual({
      tag: 'translate', dx: 1, dy: 2, dz: 3,
    })
    expect(translate({ kind: 'manual', translation: [4, 5, 6] }, new Repository())).toEqual({
      tag: 'translate', dx: 4, dy: 5, dz: 6,
    })
  })

  it('ignores a lone legacy point ref and keeps the manual vector', () => {
    const repo = new Repository()
    repo.register('v0', { type: 'vertex', origin: [9, 9, 9] })
    expect(translate({ translation: [1, 2, 3], translation_from: '@v0' }, repo))
      .toEqual({ tag: 'translate', dx: 1, dy: 2, dz: 3 })
  })

  it('resolves target picks with the point picker and defaults missing ends to the origin', () => {
    const repo = new Repository()
    repo.register('from', { type: 'vertex', origin: [1, 1, 1] })
    repo.register('to', { type: 'vertex', origin: [4, 6, 9] })
    expect(translate({ kind: 'target', translation_from: '@from', translation_to: '@to' }, repo))
      .toEqual({ tag: 'translate', dx: 3, dy: 5, dz: 8 })
    // Target with no reference moves by the target's own coordinates.
    expect(translate({ kind: 'target', translation_to: '@to' }, repo))
      .toEqual({ tag: 'translate', dx: 4, dy: 6, dz: 9 })
    // A reference with no target moves by the negated reference.
    expect(translate({ kind: 'target', translation_from: '@from' }, repo))
      .toEqual({ tag: 'translate', dx: -1, dy: -1, dz: -1 })
    // Both empty is a zero move, not a missing pick.
    expect(translate({ kind: 'target' }, repo)).toEqual({ tag: 'translate', dx: 0, dy: 0, dz: 0 })
  })

  it('resolves a sketch vertex target point through its sketch plane', () => {
    const repo = new Repository()
    repo.elements.set('_pt_sk1', {
      origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
    })
    const features = {
      sk1: {
        id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
        entities: [{ id: 'p1', kind: 'point' }], initial: { p1: [7, 2] },
      },
    }
    expect(translate({
      kind: 'target', translation_from: '@builtin_origin', translation_to: '@sk1/p1/xy',
    }, repo, features)).toEqual({ tag: 'translate', dx: 7, dy: 2, dz: 0 })
  })

  it('refuses a whole sketch in target mode with pick one of its points', () => {
    const repo = new Repository()
    const features = {
      sk1: { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [{ id: 'p1', kind: 'point' }] },
    }
    expect(() => translate({ kind: 'target', translation_to: '@sk1' }, repo, features))
      .toThrow(/transform: the target pick.*is a whole sketch.*pick one of its points/)
  })

  it('refuses a target ref that names no point site by name', () => {
    const repo = new Repository()
    repo.register('missing', { type: 'vertex', origin: [0, 0, 0] })
    expect(() => translate({ kind: 'target', translation_to: '@nope' }, repo))
      .toThrow(/transform: the translation to pick.*no longer resolves/)
  })

  it('reads a direction_distance pick with the typed length and invert', () => {
    const repo = new Repository()
    repo.register('edge', { start: [0, 0, 0], end: [3, 4, 0] })
    expect(translate({
      kind: 'direction_distance', direction_query: '@edge', distance: 10,
    }, repo)).toEqual({ tag: 'translate', dx: 6, dy: 8, dz: 0 })
    expect(translate({
      kind: 'direction_distance', direction_query: '@edge', distance: 10, invert: true,
    }, repo)).toEqual({ tag: 'translate', dx: -6, dy: -8, dz: 0 })
  })

  it('reads a direction_distance pick along a sketch line and a plane normal', () => {
    const repo = new Repository()
    repo.elements.set('_pt_sk', {
      origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
    })
    repo.register('sk/l1', { external_params: [0, 0, 5, 0], kind: 'line', sketch_id: 'sk' })
    expect(translate({
      kind: 'direction_distance', direction_query: '@sk/l1', distance: 6,
    }, repo)).toEqual({ tag: 'translate', dx: 6, dy: 0, dz: 0 })
    expect(translate({
      kind: 'direction_distance', direction_query: '@builtin_plane_front', distance: 7,
    }, initGlobalRepo())).toEqual({ tag: 'translate', dx: 0, dy: 0, dz: 7 })
  })

  it('refuses a missing direction_distance pick as needs_pick and a zero-length edge pick', () => {
    const repo = new Repository()
    expect(() => translate({ kind: 'direction_distance', distance: 5 }, repo))
      .toThrow(/transform: direction is required/)
    repo.register('zero', { start: [1, 1, 1], end: [1, 1, 1] })
    expect(() => translate({ kind: 'direction_distance', direction_query: '@zero', distance: 5 }, repo))
      .toThrow(/transform: .*is not an edge, sketch line, face or plane/)
  })

  it('refuses a negative distance and a non-finite one', () => {
    const repo = new Repository()
    repo.register('edge', { start: [0, 0, 0], end: [1, 0, 0] })
    expect(() => translate({ kind: 'direction_distance', direction_query: '@edge', distance: -1 }, repo))
      .toThrow(/distance must be 0 or more/)
    expect(() => translate({ kind: 'direction_distance', direction_query: '@edge', distance: NaN }, repo))
      .toThrow(/distance must be a finite number/)
  })

  it('reads directive_length from a straight edge and a sketch line, ignoring distance', () => {
    const repo = new Repository()
    repo.register('edge', { start: [0, 0, 0], end: [0, 12, 0] })
    expect(translate({
      kind: 'directive_length', direction_query: '@edge', distance: 99,
    }, repo)).toEqual({ tag: 'translate', dx: 0, dy: 12, dz: 0 })
    expect(translate({
      kind: 'directive_length', direction_query: '@edge', distance: 99, invert: true,
    }, repo)).toEqual({ tag: 'translate', dx: 0, dy: -12, dz: 0 })
    repo.elements.set('_pt_sk', {
      origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
    })
    repo.register('sk/l1', { external_params: [0, 0, 10, 0], kind: 'line', sketch_id: 'sk' })
    expect(translate({ kind: 'directive_length', direction_query: '@sk/l1' }, repo))
      .toEqual({ tag: 'translate', dx: 10, dy: 0, dz: 0 })
  })

  it('refuses an empty directive_length with the directive-specific pick hint', () => {
    expect(() => translate({ kind: 'directive_length' }, new Repository()))
      .toThrow(/transform: direction needs a pick with a length in directive_length mode; pick a straight edge, sketch line, cylinder or cone/)
  })

  it('falls back to the point picker for a legacy pair ref getPoint3d cannot read', () => {
    const repo = new Repository()
    repo.register('from', { origin: [0, 0, 0] })
    repo.register('to', { type: 'straightedge', kind: 'line', start: [4, 4, 0], end: [4, 8, 0] })
    expect(translate({
      translation_from: '@from', translation_to: '@to',
    }, repo)).toEqual({ tag: 'translate', dx: 4, dy: 6, dz: 0 })
  })

  it('refuses directive_length picks that carry no length, each by name', () => {
    const repo = new Repository()
    repo.register('circleEdge', { center: [0, 0, 0], axis: [0, 0, 1], radius: 5 })
    expect(() => translate({ kind: 'directive_length', direction_query: '@circleEdge' }, repo))
      .toThrow(/directive length needs a pick with a length.*a circle has none/)
    repo.register('planeFace', { type: 'flatface', normal: [0, 0, 1], centroid: [0, 0, 0] })
    expect(() => translate({ kind: 'directive_length', direction_query: '@planeFace' }, repo))
      .toThrow(/directive length needs a pick with a length.*a planar face has none/)
    expect(() => translate({ kind: 'directive_length', direction_query: '@builtin_plane_front' }, initGlobalRepo()))
      .toThrow(/directive length needs a pick with a length.*a plane has none/)
    const sketchRepo = new Repository()
    sketchRepo.elements.set('_pt_sk', {
      origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
    })
    sketchRepo.register('sk/c1', { external_params: [0, 0, 5], kind: 'circle', sketch_id: 'sk' })
    expect(() => translate({ kind: 'directive_length', direction_query: '@sk/c1' }, sketchRepo))
      .toThrow(/directive length needs a pick with a length.*a circle has none/)
    sketchRepo.register('sk/zero', { external_params: [0, 0, 0, 0], kind: 'line', sketch_id: 'sk' })
    // A zero-length sketch line does not resolve a direction at all; it is not
    // silently treated as a stored vector.
    expect(() => translate({ kind: 'directive_length', direction_query: '@sk/zero' }, sketchRepo))
      .toThrow(/is not an edge, sketch line, face or plane/)
  })

  it('matches the linear pattern step for the same direction pick', () => {
    const repo = new Repository()
    repo.register('edge', { start: [0, 0, 0], end: [3, 4, 0] })
    const step = translate({
      kind: 'direction_distance', direction_query: '@edge', distance: 7, invert: true,
    }, repo) as { tag: string; dx: number; dy: number; dz: number }
    expect(step.tag).toBe('translate')
    expect(step.dx).toBeCloseTo(-4.2, 12)
    expect(step.dy).toBeCloseTo(-5.6, 12)
    expect(step.dz).toBe(0)
  })
})
