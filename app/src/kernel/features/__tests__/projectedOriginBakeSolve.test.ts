// @vitest-environment node
//
// The "after accepting" half of the projected-origin bug. The first solve has a
// real seed (the point at [5, 5]), so it is satisfied. The write-back rounds the
// solved point onto the 1e-6 document grid, which turns the ~2e-15 projected
// origin into exact [0, 0]; the next solve then seeds a collapsed sketch. It
// must not read that collapse as a conflict.
import { describe, it, expect, beforeEach } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { solveSketch, setSketchSolver, resetSketchSolver } from '../sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { applyGeometryToFeature } from '@/utils/yamlMutations/solveResult'
import type { Repository } from '../../query'
import type { PartSolid } from '../../types3d'

type Dict = Record<string, unknown>

const solveBytes = loadSolver()

const FACE = {
  origin: [1.7763568394002505e-15, 20, -8.304468224196171e-16],
  x_axis: [1, 0, 0],
  y_axis: [0, 0, -1],
  normal: [0, 1, 0],
}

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

describe.skipIf(!solveBytes)('the projected-origin write-back settle', () => {
  beforeEach(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
  })

  it('bakes the point onto the grid and still solves the written feature green', () => {
    const feature: Dict = {
      id: 'sk1', kind: 'sketch', plane: '?face',
      entities: [{ id: 'p', kind: 'point' }],
      initial: { p: [5, 5] },
      constraints: [
        { id: 'c_origin', kind: 'coincident', a: { entity: 'p', point: 'xy' }, b: '@builtin_origin' },
      ],
    }
    const first = solve(feature)
    expect(first.projection_errors).toBeUndefined()
    expect(first.status).toBe('fully_constrained')

    // The write-back stores on the 1e-6 grid: the solved ~2e-15 point becomes
    // exact [0, 0], which is the seed the settle re-solves.
    const doc = { version: 7, kind: 'part', features: [feature] } as unknown as PartDoc
    expect(applyGeometryToFeature(doc, 'sk1', first.geometry ?? {})).toBe(true)
    expect((feature.initial as Record<string, number[]>).p).toEqual([0, 0])

    const settled = solve(feature)
    expect(settled.status).not.toBe('overconstrained')
    expect(settled.status).toBe('fully_constrained')
  })
})
