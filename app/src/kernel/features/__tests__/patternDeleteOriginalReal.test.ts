// @vitest-environment node
//
// The instance pattern's delete_original toggle through the real kernel: a
// body-new pattern drops the source part only when the flag is on and copies
// were built. The other pattern kinds, the add path and the feature subject
// ignore a stored flag.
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

const oc = await loadOcc()
const solveBytes = loadSolver()

type Dict = Record<string, unknown>

const FRONT = '@builtin_plane_front'

/** A closed rectangle at (x0, y0) on the front plane, extruded upwards. */
function rectSketch(id: string, w: number, h: number, x0 = 0, y0 = 0): Dict {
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
  return { id, kind: 'sketch', plane: FRONT, entities, initial, constraints }
}

function pointSketch(id: string, points: [number, number][]): Dict {
  const entities = points.map((_, i) => ({ id: `p${i}`, kind: 'point' }))
  return {
    id, kind: 'sketch', plane: FRONT, entities,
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

describe.skipIf(!oc || !solveBytes)('instance pattern delete_original through the real kernel', () => {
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

  function volumeOfStore(r: BuildResponse, featureId: string): number {
    const scope = new DisposeScope()
    try {
      return Object.values(store(r, featureId))
        .map((part) => volumeOf(occ, scope, h.table.get<OccShape>(part.shape!)))
        .reduce((a, b) => a + b, 0)
    } finally {
      scope.dispose()
    }
  }

  /** A body-new instance pattern copying the block at the origin onto two
   *  points, with an explicit reference at the source's own corner. */
  function twoTargetDoc(extra: Dict = {}): Record<string, unknown> {
    return {
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 5),
        pointSketch('skPts', [[20, 0], [40, 0]]),
        pointSketch('skRef', [[0, 0]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'new',
            targets: ['@skPts'], reference: 'entity:skRef:p0', ...extra,
          },
        },
      ],
    }
  }

  it('removes the source when delete_original is true and leaves only the two copies', () => {
    const kept = h.run(twoTargetDoc())
    const deleted = h.run(twoTargetDoc({ delete_original: true }))
    expect(h.res(kept, 'ip1').status).toBe('ok')
    expect(h.res(deleted, 'ip1').status).toBe('ok')

    const result = h.res(deleted, 'ip1')
    expect(result.body_id).toBe('body_ip1')
    expect(result.body_ids).toEqual(['body_ip1', 'body_ip1_1'])
    expect(Object.keys(store(deleted, 'ip1')).sort()).toEqual(['body_ip1', 'body_ip1_1'])
    expect(Object.keys(store(kept, 'ip1')).sort()).toEqual(['body_ex1', 'body_ip1', 'body_ip1_1'])
    expect(volumeOfStore(deleted, 'ip1')).toBeCloseTo(2 * 4 * 4 * 5, 6)

    // The copies are the same geometry and names the default path built.
    for (const partId of ['body_ip1', 'body_ip1_1']) {
      expect(boxOf(deleted, 'ip1', partId)).toEqual(boxOf(kept, 'ip1', partId))
      expect(faceUuids(deleted, 'ip1', partId)).toEqual(faceUuids(kept, 'ip1', partId))
    }
    expect(boxOf(deleted, 'ip1', 'body_ip1')).toEqual([20, 0, 0, 24, 4, 5])
    expect(boxOf(deleted, 'ip1', 'body_ip1_1')).toEqual([40, 0, 0, 44, 4, 5])
  })

  it('keeps the source when delete_original is absent or false', () => {
    for (const extra of [{}, { delete_original: false }]) {
      const r = h.run(twoTargetDoc(extra))
      expect(h.res(r, 'ip1').status).toBe('ok')
      expect(Object.keys(store(r, 'ip1')).sort()).toEqual(['body_ex1', 'body_ip1', 'body_ip1_1'])
    }
  })

  it('keeps the source with the zero-copy no-op result when skip covers every target', () => {
    const r = h.run(twoTargetDoc({ delete_original: true, skip: [1, 2] }))
    const result = h.res(r, 'ip1')
    expect(result.status).toBe('ok')
    expect(result.body_id).toBe('body_ex1')
    expect(result.body_ids).toEqual([])
    expect(result.operation).toBe('new')
    expect(result.solver_warning).toBeUndefined()
    expect(Object.keys(store(r, 'ip1'))).toEqual(['body_ex1'])
  })

  it('ignores delete_original on the body-add path', () => {
    const base = (extra: Dict): Record<string, unknown> => ({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 5),
        pointSketch('skPts', [[20, 0]]),
        pointSketch('skRef', [[0, 0]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'add',
            targets: ['@skPts'], reference: 'entity:skRef:p0', ...extra,
          },
        },
      ],
    })
    const plain = h.run(base({}))
    const flagged = h.run(base({ delete_original: true }))
    expect(h.res(plain, 'ip1').status).toBe('ok')
    expect(h.res(flagged, 'ip1').status).toBe('ok')
    expect(Object.keys(store(flagged, 'ip1')).sort()).toEqual(Object.keys(store(plain, 'ip1')).sort())
    expect(Object.keys(store(flagged, 'ip1'))).toContain('body_ex1')
  })

  it('ignores delete_original on a feature-subject pattern', () => {
    const base = (extra: Dict): Record<string, unknown> => ({
      version: 9, kind: 'part',
      features: [
        rectSketch('skPlate', 80, 40),
        extrude('exPlate', 'skPlate', 5),
        rectSketch('skCut', 4, 4, 30, 0),
        {
          id: 'exCut', kind: 'extrude',
          extrude: { sketch: '@skCut', distance: 5, direction: 'normal', operation: 'cut', termination: 'through_all' },
        },
        pointSketch('skRef', [[32, 2]]),
        pointSketch('skPts', [[52, 2]]),
        {
          id: 'ip1', kind: 'instance_pattern',
          instance_pattern: {
            subject: 'feature', source_features: ['@exCut'],
            targets: ['@skPts'], reference: 'entity:skRef:p0', orientation: 'fixed', ...extra,
          },
        },
      ],
    })
    const plain = h.run(base({}))
    const flagged = h.run(base({ delete_original: true }))
    expect(h.res(plain, 'ip1').status).toBe('ok')
    expect(h.res(flagged, 'ip1').status).toBe('ok')
    expect(Object.keys(store(flagged, 'ip1')).sort()).toEqual(Object.keys(store(plain, 'ip1')).sort())
    expect(Object.keys(store(flagged, 'ip1'))).toContain('body_exPlate')
    expect(volumeOfStore(flagged, 'ip1')).toBeCloseTo(volumeOfStore(plain, 'ip1'), 6)
    expect(volumeOfStore(flagged, 'ip1')).toBeCloseTo(80 * 40 * 5 - 2 * 4 * 4 * 5, 6)
  })

  it('ignores delete_original on linear, circular and curve patterns', () => {
    const linear = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 5),
        {
          id: 'pt1', kind: 'linear_pattern',
          linear_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'new',
            count: 2, pitch: 20, direction: [1, 0, 0], delete_original: true,
          },
        },
      ],
    })
    expect(h.res(linear, 'pt1').status).toBe('ok')
    expect(Object.keys(store(linear, 'pt1'))).toContain('body_ex1')
    expect(Object.keys(store(linear, 'pt1')).length).toBeGreaterThan(1)

    const circular = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4, 20, 0),
        extrude('ex1', 'sk1', 5),
        {
          id: 'cp1', kind: 'circular_pattern',
          circular_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'new',
            count: 2, angle: 180, equal_spacing: true,
            axis_origin: [0, 0, 0], axis_direction: [0, 0, 1], delete_original: true,
          },
        },
      ],
    })
    expect(h.res(circular, 'cp1').status).toBe('ok')
    expect(Object.keys(store(circular, 'cp1'))).toContain('body_ex1')
    expect(Object.keys(store(circular, 'cp1')).length).toBeGreaterThan(1)

    const curve = h.run({
      version: 9, kind: 'part',
      features: [
        rectSketch('sk1', 4, 4),
        extrude('ex1', 'sk1', 5),
        linePath('skL', 0, 0, 30, 0),
        {
          id: 'cu1', kind: 'curve_pattern',
          curve_pattern: {
            subject: 'body', source_body: '@body_ex1', operation: 'new',
            count: 2, path: ['@skL'], delete_original: true,
          },
        },
      ],
    })
    expect(h.res(curve, 'cu1').status).toBe('ok')
    expect(Object.keys(store(curve, 'cu1'))).toContain('body_ex1')
    expect(Object.keys(store(curve, 'cu1')).length).toBeGreaterThan(1)
  })
})
