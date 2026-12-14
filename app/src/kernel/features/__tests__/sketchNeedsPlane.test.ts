// @vitest-environment node
//
// A sketch with no plane pick is unplaced: the solve is skipped before the
// solver runs, nothing is placed, and the verdict is the warning state rather
// than an unresolved-pick exception. The Front plane still solves normally when
// it is named explicitly.
import { describe, it, expect, beforeEach } from 'vitest'
import { solveSketch, setSketchSolver, resetSketchSolver } from '../sketch'
import { postRegister } from '../postRegister'
import { initGlobalRepo } from '../../query'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import type { PartSolid } from '../../types3d'

type Dict = Record<string, unknown>

const solveBytes = loadSolver()

function sketch(plane?: string): Dict {
  return {
    id: 'sk1',
    kind: 'sketch',
    ...(plane === undefined ? {} : { plane }),
    entities: [{ id: 'l1', kind: 'line' }],
    initial: { l1: [0, 0, 10, 0] },
    constraints: [],
  }
}

describe.skipIf(!solveBytes)('a sketch without a plane is unplaced', () => {
  beforeEach(() => {
    resetSketchSolver()
    if (solveBytes) setSketchSolver(solveBytes)
  })

  it.each([
    ['absent', undefined],
    ['empty', ''],
    ['whitespace-only', '   '],
  ])('is skipped before the solver when the plane is %s', (_label, plane) => {
    const repo = initGlobalRepo()
    // A full rebuild can carry the previous checkpoint's frame and topology
    // forward before this feature runs; the unplaced solve must clear both.
    repo.elements.set('_pt_sk1', { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] })
    repo.elements.set('_topo_sk1', { surfaces: [{ query: '?1;@sk1/f1:surface:0' }], edges: [] })
    const out = solveSketch(sketch(plane), repo, {} as Record<string, PartSolid>)
    expect(out.status).toBe('needs_plane')
    expect(out.solver_warning).toBe('Unplaced: the sketch has no plane; pick a plane to place it.')
    expect(out.geometry).toBeUndefined()
    expect(out.topology).toBeUndefined()
    expect(out.plane_transform).toBeUndefined()
    expect(out.originLocal).toBeUndefined()
    postRegister(repo, 'sk1', sketch(plane), out)
    expect(repo.elements.get('_pt_sk1')).toBeUndefined()
    expect(repo.elements.get('_topo_sk1')).toBeUndefined()
  })

  it('solves as before when Front is named explicitly', () => {
    const repo = initGlobalRepo()
    const out = solveSketch(sketch('@builtin_plane_front'), repo, {} as Record<string, PartSolid>)
    expect(out.status).not.toBe('needs_plane')
    expect(out.geometry?.l1).toBeDefined()
    expect(out.plane_transform).toBeDefined()
    postRegister(repo, 'sk1', sketch('@builtin_plane_front'), out)
    expect(repo.elements.get('_pt_sk1')).toBeDefined()
  })
})
