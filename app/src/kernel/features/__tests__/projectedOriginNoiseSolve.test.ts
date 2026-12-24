// @vitest-environment node
//
// A point sketch on a face plane whose geometry sits on the projected document
// origin. The face frame carries a few ulp of its own 20 mm coordinates, so the
// projected origin is a ~2e-15 pair instead of exact [0, 0]. That pair used to
// size the solver's sketch scale (1e8 resolutions of it), so machine-noise
// residual read as a conflict and the sketch turned overconstrained. The scale
// now floors at the app's smallest modelled sketch.
import { describe, it, expect, beforeEach } from 'vitest'
import { solveSketch, setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import type { Repository } from '../../query'
import type { PartSolid } from '../../types3d'

type Dict = Record<string, unknown>

const solveBytes = loadSolver()

// The reported face: plane y = 20, centroid on the y axis. Its origin and axes
// carry the frame's own f64 noise, which is why the document origin does not
// project to exact [0, 0].
const FACE_ORIGIN_X = 1.7763568394002505e-15
const FACE_ORIGIN_Z = -8.304468224196171e-16
const FACE = {
  origin: [FACE_ORIGIN_X, 20, FACE_ORIGIN_Z],
  x_axis: [1, 0, 0],
  y_axis: [0, 0, -1],
  normal: [0, 1, 0],
}

// The projected document origin in this frame: the negated origin along x,
// and the z noise read through y = -z.
const ORIGIN_LOCAL_X = -FACE_ORIGIN_X
const ORIGIN_LOCAL_Y = FACE_ORIGIN_Z

function repoOf(entries: Dict): Repository {
  const query = (q: string): unknown => {
    const key = q.startsWith('@') ? q.slice(1) : q
    return key in entries ? entries[key] : null
  }
  return {
    query,
    queryPlane: query,
    elements: new Map<string, unknown>(Object.entries(entries)),
  } as unknown as Repository
}

const REPO = repoOf({ builtin_origin: { external_xy: [0, 0] }, '?face': FACE })

const solve = (feature: Dict) =>
  solveSketch(feature, REPO, {} as Record<string, PartSolid>)

describe.skipIf(!solveBytes)('a sketch on the projected document origin', () => {
  beforeEach(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
  })

  it('solves a collapsed three-point sketch as underconstrained, not overconstrained', () => {
    // The report's sketch 4: a, b and o seeded at [0, 0], o projected from
    // @builtin_origin, and o coincident to a. The solve has two free
    // coordinates (b); the noise pair is the whole seed bounding box.
    const feature: Dict = {
      id: 'sk1', kind: 'sketch', plane: '?face',
      entities: [
        { id: 'a', kind: 'point' },
        { id: 'b', kind: 'point' },
        { id: 'o', kind: 'point' },
      ],
      initial: { a: [0, 0], b: [0, 0], o: [0, 0] },
      constraints: [
        { id: 'proj_o', kind: 'projection', target: '$o', source: '@builtin_origin' },
        { id: 'c_co', kind: 'coincident', a: { entity: 'o', point: 'xy' }, b: { entity: 'a', point: 'xy' } },
      ],
    }
    const out = solve(feature)
    expect(out.projection_errors).toBeUndefined()
    expect(out.status).not.toBe('overconstrained')
    expect(out.status).toBe('underconstrained')
    expect(out.dof).toBe(2)
    // The mechanism: the frame, not a user coordinate, decides the projected
    // origin. Pin the noise itself, exactly: `toBeCloseTo` defaults to two
    // digits, so a fix that snapped originLocal to exact zero would pass it.
    expect(out.originLocal?.[0]).toBe(-1.7763568394002505e-15)
    expect(out.originLocal?.[1]).toBe(-8.304468224196171e-16)
    const o = out.geometry?.o
    expect(o).toBeDefined()
    expect(Math.abs(o![0] - ORIGIN_LOCAL_X)).toBeLessThanOrEqual(1e-12)
    expect(Math.abs(o![1] - ORIGIN_LOCAL_Y)).toBeLessThanOrEqual(1e-12)
  })
})
