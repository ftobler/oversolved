// @vitest-environment node
//
// The instance pattern's Cut operation through the real kernel: the placed
// copies subtract from the target part, the source stays untouched (or is the
// target itself), copies never become bodies, thread marks do not travel onto
// the target, and a cut that consumes the target deletes it with the named
// warning.
//
// Skips when OCC.js or the sketch solver is absent.

import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { DisposeScope } from '../../occ/disposeScope'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { shapeBndBox } from '../../occ/primitives'
import { volumeOf } from '../../occ/volume'
import type { OccModule, OccShape } from '../../occ/occTypes'
import type { BuildResponse } from '../../builder'
import type { PartSolid } from '../../types3d'
import type { ThreadDisplayData } from '@/types/cad'

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

const FRONT = '@builtin_plane_front'

/** A closed rectangle at (x0, y0) on the front plane, extruded upwards. */
function rectSketch(id: string, w: number, h: number, x0 = 0, y0 = 0, plane = FRONT): Dict {
  const points: [number, number][] = [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]]
  const entities = points.map((_, i) => ({ id: `l${i}`, kind: 'line' }))
  const initial: Record<string, number[]> = {}
  const constraints: Dict[] = []
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length]
    initial[`l${i}`] = [a[0], a[1], b[0], b[1]]
    constraints.push({
      id: `c${i}`, kind: 'coincident',
      a: { entity: `l${i}`, point: 'end' },
      b: { entity: `l${(i + 1) % points.length}`, point: 'start' },
    })
    constraints.push({ id: `h${i}`, kind: a[1] === b[1] ? 'horizontal' : 'vertical', target: { entity: `l${i}` } })
  })
  return { id, kind: 'sketch', plane, entities, initial, constraints }
}

function pointSketch(id: string, points: [number, number][], plane = FRONT): Dict {
  const entities = points.map((_, i) => ({ id: `p${i}`, kind: 'point' }))
  return {
    id, kind: 'sketch', plane, entities,
    initial: Object.fromEntries(points.map(([x, y], i) => [`p${i}`, [x, y]])),
    constraints: [],
  }
}

function extrude(id: string, sketch: string, distance: number, operation = 'new'): Dict {
  return { id, kind: 'extrude', extrude: { sketch: `@${sketch}`, distance, direction: 'normal', operation } }
}

function linePath(id: string, x0: number, y0: number, x1: number, y1: number): Dict {
  return {
    id, kind: 'sketch', plane: FRONT,
    entities: [{ id: 'p', kind: 'line' }],
    initial: { p: [x0, y0, x1, y1] },
    constraints: [],
  }
}

const planeAt = (id: string, offset: number): Dict =>
  ({ id, kind: 'plane', definition: { mode: 'offset', plane: FRONT, offset } })

describe.skipIf(!oc || !solveBytes)('instance pattern cut through the real kernel', () => {
  const h = new SharedHarness(oc!)
  const occ = oc as OccModule

  beforeAll(() => {
    if (!oc || !solveBytes) throw new Error('unreachable: skipIf guards this')
    resetSketchSolver()
    setSketchSolver(solveBytes)
  })

  function store(r: BuildResponse, featureId: string): Record<string, PartSolid> {
    return r._build_state!.checkpoints[featureId].body_store_snapshot as Record<string, PartSolid>
  }

  function boxOf(r: BuildResponse, featureId: string, partId: string): number[] {
    const truth = store(r, featureId)
    expect(Object.keys(truth)).toContain(partId)
    const scope = new DisposeScope()
    try {
      const box = shapeBndBox(occ, scope, h.table.get<OccShape>(truth[partId].shape!))
      return [...box.min, ...box.max].map((n) => {
        const rounded = Math.round(n * 1e6) / 1e6
        return rounded === 0 ? 0 : rounded
      })
    } finally {
      scope.dispose()
    }
  }

  function faceUuids(r: BuildResponse, featureId: string, partId: string): string[] {
    return [...(store(r, featureId)[partId].face_uuids ?? [])]
      .filter((uuid): uuid is string => uuid !== null)
      .sort()
  }

  function volumeOfPart(r: BuildResponse, featureId: string, partId: string): number {
    const scope = new DisposeScope()
    try {
      return volumeOf(occ, scope, h.table.get<OccShape>(store(r, featureId)[partId].shape!))
    } finally {
      scope.dispose()
    }
  }

  /** A 4 x 4 x 10 source and a much larger target plate; the copies land on
   *  two target points and cut through the plate's 5 mm thickness. */
  function twoTargetsDoc(extra: Dict = {}): Record<string, unknown> {
    return {
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 10),
        rectSketch('skPlate', 80, 40, 20, 0),
        extrude('exPlate', 'skPlate', 5),
        pointSketch('skPts', [[30, 10], [60, 10]]),
        pointSketch('skRef', [[0, 0]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'cut', target_body: '@body_exPlate',
            targets: ['@skPts'], reference: 'entity:skRef:p0', orientation: 'fixed', ...extra,
          },
        },
      ],
    }
  }

  it('cuts two copies out of the target, keeps the source untouched and mints no copy bodies', () => {
    const r = h.run(twoTargetsDoc())
    const result = h.res(r, 'ip1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(result.operation).toBe('cut')
    expect(result.body_id).toBe('body_exPlate')
    expect(result.body_ids).toEqual(['body_exPlate'])
    // Source and target only: the copies are tools, never bodies.
    expect(Object.keys(store(r, 'ip1')).sort()).toEqual(['body_ex1', 'body_exPlate'])
    expect(volumeOfPart(r, 'ip1', 'body_ex1')).toBeCloseTo(4 * 4 * 10, 6)
    expect(boxOf(r, 'ip1', 'body_ex1')).toEqual([0, 0, 0, 4, 4, 10])
    expect(volumeOfPart(r, 'ip1', 'body_exPlate')).toBeCloseTo(80 * 40 * 5 - 2 * 4 * 4 * 5, 6)
    expect(boxOf(r, 'ip1', 'body_exPlate')).toEqual([20, 0, 0, 100, 40, 5])
  })

  it('lets the source be the cut target and keeps its id', () => {
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 20, 10),
        extrude('ex1', 'sk1', 5),
        pointSketch('skPts', [[10, 0]]),
        pointSketch('skRef', [[0, 0]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'cut', target_body: '@body_ex1',
            targets: ['@skPts'], reference: 'entity:skRef:p0', orientation: 'fixed',
          },
        },
      ],
    })
    const result = h.res(r, 'ip1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(result.body_id).toBe('body_ex1')
    expect(result.body_ids).toEqual(['body_ex1'])
    expect(Object.keys(store(r, 'ip1')).sort()).toEqual(['body_ex1'])
    // The copy overlaps the source's right half.
    expect(volumeOfPart(r, 'ip1', 'body_ex1')).toBeCloseTo(10 * 10 * 5, 6)
  })

  it('ignores delete_original under cut', () => {
    const r = h.run(twoTargetsDoc({ delete_original: true }))
    const result = h.res(r, 'ip1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(Object.keys(store(r, 'ip1')).sort()).toEqual(['body_ex1', 'body_exPlate'])
    expect(volumeOfPart(r, 'ip1', 'body_ex1')).toBeCloseTo(4 * 4 * 10, 6)
    expect(volumeOfPart(r, 'ip1', 'body_exPlate')).toBeCloseTo(80 * 40 * 5 - 2 * 4 * 4 * 5, 6)
  })

  it('refuses a cut with no target part at the kernel', () => {
    for (const target of ['', '   ']) {
      const doc = {
        version: 9, kind: 'part',
        features: [
          rectSketch('sk1', 4, 4),
          extrude('ex1', 'sk1', 10),
          rectSketch('skPlate', 80, 40, 20, 0),
          extrude('exPlate', 'skPlate', 5),
          pointSketch('skPts', [[30, 10]]),
          pointSketch('skRef', [[0, 0]]),
          {
            id: 'ip1', kind: 'instance_pattern',
            instance_pattern: {
              subject: 'body', source_body: '@body_ex1', operation: 'cut', target_body: target,
              targets: ['@skPts'], reference: 'entity:skRef:p0', orientation: 'fixed',
            },
          },
        ],
      }
      const result = h.res(h.run(doc), 'ip1')
      expect(result.status, JSON.stringify(target)).toBe('needs_pick')
      expect(String(result.solver_warning)).toContain('target part')
    }
  })

  it('is a quiet no-op when the skip list covers every copy', () => {
    const r = h.run(twoTargetsDoc({ skip: [1, 2] }))
    const result = h.res(r, 'ip1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(result.body_id).toBe('body_exPlate')
    expect(result.body_ids).toEqual(['body_exPlate'])
    expect(result.operation).toBe('cut')
    expect(result.solver_warning).toBeUndefined()
    expect(Object.keys(store(r, 'ip1')).sort()).toEqual(['body_ex1', 'body_exPlate'])
    expect(volumeOfPart(r, 'ip1', 'body_exPlate')).toBeCloseTo(80 * 40 * 5, 6)
  })

  it('deletes the target with the explicit warning when the cut consumes all its material', () => {
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 10, 10),
        extrude('ex1', 'sk1', 10),
        rectSketch('skPlate', 4, 4, 20, 0),
        extrude('exPlate', 'skPlate', 4),
        pointSketch('skPts', [[20, 0]]),
        pointSketch('skRef', [[0, 0]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'cut', target_body: '@body_exPlate',
            targets: ['@skPts'], reference: 'entity:skRef:p0', orientation: 'fixed',
          },
        },
      ],
    })
    const result = h.res(r, 'ip1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(result.operation).toBe('cut')
    expect(result.body_id).toBe('body_exPlate')
    expect(result.body_ids).toEqual([])
    expect(result.solver_warning).toBe(
      "instance_pattern: the cut removed all of part 'body_exPlate'; the part was deleted",
    )
    expect(Object.keys(store(r, 'ip1'))).toEqual(['body_ex1'])
  })

  it('does not carry the source tapped-bore thread marks onto the target', () => {
    const doc = (extra: Dict = {}): Record<string, unknown> => ({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 10, 10),
        extrude('ex1', 'sk1', 5),
        planeAt('plTop', 5),
        pointSketch('skHole', [[5, 5]], '@plTop'),
        {
          id: 'h1', kind: 'hole',
          hole: {
            sketch: '@skHole', diameter: 3, depth_mode: 'through_all', direction: 'reverse',
            target: '@body_ex1', thread: { nominal: 4, pitch: 0.7 },
          },
        },
        rectSketch('skPlate', 80, 20, 20, 0),
        extrude('exPlate', 'skPlate', 10),
        pointSketch('skPts', [[30, 5], [60, 5]]),
        pointSketch('skRef', [[0, 0]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'cut', target_body: '@body_exPlate',
            targets: ['@skPts'], reference: 'entity:skRef:p0', orientation: 'fixed', ...extra,
          },
        },
      ],
    })
    const r = h.run(doc())
    const result = h.res(r, 'ip1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(result.thread).toBeUndefined()
    expect(result.body_ids).toEqual(['body_exPlate'])
    expect(Object.keys(store(r, 'ip1')).sort()).toEqual(['body_ex1', 'body_exPlate'])
    const sourceThread = h.res(r, 'h1').thread as ThreadDisplayData
    expect(sourceThread.sites).toHaveLength(1)
    const sourceWalls = sourceThread.sites.flatMap((site) => site.wall_uuids)
    expect(sourceWalls.length).toBeGreaterThan(0)
    const targetWalls = faceUuids(r, 'ip1', 'body_exPlate')
    for (const wall of sourceWalls) expect(targetWalls).not.toContain(wall)
    // Two copies of the tapped 10 x 10 x 5 block cut only the plate's lower
    // half, so the remaining upper half keeps the plate one solid.
    const sourceVolume = volumeOfPart(r, 'ip1', 'body_ex1')
    expect(sourceVolume).toBeCloseTo(10 * 10 * 5 - Math.PI * 1.5 * 1.5 * 5, 6)
    expect(volumeOfPart(r, 'ip1', 'body_exPlate')).toBeCloseTo(80 * 20 * 10 - 2 * sourceVolume, 6)
  })

  it('splits the target into sibling bodies through resplitPart and keeps the target id', () => {
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 10, 12, 0, -1),
        extrude('ex1', 'sk1', 5),
        rectSketch('skPlate', 60, 10, 20, 0),
        extrude('exPlate', 'skPlate', 5),
        pointSketch('skPts', [[45, 0]]),
        pointSketch('skRef', [[0, 0]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'cut', target_body: '@body_exPlate',
            targets: ['@skPts'], reference: 'entity:skRef:p0', orientation: 'fixed',
          },
        },
      ],
    })
    const result = h.res(r, 'ip1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(result.operation).toBe('cut')
    expect(result.body_id).toBe('body_exPlate')
    const ids = result.body_ids as string[]
    expect(ids).toHaveLength(2)
    expect(ids).toContain('body_exPlate')
    const sibling = ids.find((id) => id !== 'body_exPlate')!
    expect(sibling).toBeDefined()
    expect(Object.keys(store(r, 'ip1')).sort()).toEqual(['body_ex1', 'body_exPlate', sibling].sort())
    expect(volumeOfPart(r, 'ip1', 'body_exPlate')).toBeCloseTo(25 * 10 * 5, 6)
    expect(volumeOfPart(r, 'ip1', sibling)).toBeCloseTo(25 * 10 * 5, 6)
    const boxes = [boxOf(r, 'ip1', 'body_exPlate'), boxOf(r, 'ip1', sibling)]
      .sort((a, b) => a[0] - b[0])
    expect(boxes).toEqual([[20, 0, 0, 45, 10, 5], [55, 0, 0, 80, 10, 5]])
  }, 240_000)

  it('stops chunked cuts once a chunk consumes the target', () => {
    // 33 targets (> INSTANCE_FUSE_CHUNK twice over): the first 16 copies miss
    // the small target plate, the 17th in the second chunk consumes it, and a
    // third chunk would otherwise cut the now-empty fused shape again.
    const points: [number, number][] = []
    for (let i = 0; i < 16; i++) points.push([10 + i, 0])
    points.push([100, 0])
    for (let i = 0; i < 16; i++) points.push([40 + i, 0])
    const r = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 2, 2),
        extrude('ex1', 'sk1', 3),
        planeAt('plT', 0.5),
        rectSketch('skPlate', 1, 1, 100.5, 0.5, '@plT'),
        extrude('exPlate', 'skPlate', 1),
        pointSketch('skPts', points),
        pointSketch('skRef', [[0, 0]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'cut', target_body: '@body_exPlate',
            targets: ['@skPts'], reference: 'entity:skRef:p0', orientation: 'fixed',
          },
        },
      ],
    })
    const result = h.res(r, 'ip1')
    expect(result.status, String(result.exception)).toBe('ok')
    expect(result.body_ids).toEqual([])
    expect(result.solver_warning).toBe(
      "instance_pattern: the cut removed all of part 'body_exPlate'; the part was deleted",
    )
    expect(Object.keys(store(r, 'ip1'))).toEqual(['body_ex1'])
  }, 240_000)

  it('refuses cut on the other pattern kinds at the kernel', () => {
    const linear = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 5),
        {
          id: 'pt1', kind: 'linear_pattern',
          linear_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'cut', target_body: '@body_ex1',
            count: 2, pitch: 20, direction: [1, 0, 0],
          },
        },
      ],
    })
    expect(String(h.res(linear, 'pt1').exception)).toContain('instance pattern')

    const circular = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4, 20, 0),
        extrude('ex1', 'sk1', 5),
        {
          id: 'cp1', kind: 'circular_pattern',
          circular_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'cut', target_body: '@body_ex1',
            count: 2, angle: 180, equal_spacing: true,
            axis_origin: [0, 0, 0], axis_direction: [0, 0, 1],
          },
        },
      ],
    })
    expect(String(h.res(circular, 'cp1').exception)).toContain('instance pattern')

    const curve = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 5),
        linePath('skL', 0, 0, 30, 0),
        {
          id: 'cu1', kind: 'curve_pattern',
          curve_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'cut', target_body: '@body_ex1',
            count: 2, path: ['@skL'],
          },
        },
      ],
    })
    expect(String(h.res(curve, 'cu1').exception)).toContain('instance pattern')
  }, 240_000)
})
