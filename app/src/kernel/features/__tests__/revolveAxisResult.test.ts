// The revolve solve result carries the resolved axis it swept about, so the
// viewport can draw the guide while the editor stays open. Each accepted axis
// kind must land the same origin and direction resolveRevolveAxis returns.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Repository, initGlobalRepo } from '../../query'
import { solveRevolve, resolveRevolveAxis } from '../revolve'
import { collectExtrudeLoops } from '../faceProfile'
import type { HandleTable } from '../../occ/handleTable'
import type { OccModule } from '../../occ/occTypes'
import type { PlaneLike } from '../shared/planes'

vi.mock('../faceProfile', () => ({ collectExtrudeLoops: vi.fn() }))

vi.mock('../../occ/prismLineage', async () => {
  const { emptyShapeNames } = await import('../../occ/partNames')
  return {
    revolveFace: vi.fn(),
    sketchLoopsToFace: vi.fn(),
    revolveProfileWithLineage: vi.fn(() => ({
      solid: { delete: () => {} },
      ...emptyShapeNames(),
    })),
  }
})

vi.mock('../partOps', () => ({
  applyPartOperation: vi.fn(() => ({ status: 'ok', body_id: 'body_f1' })),
}))

const oc = null as unknown as OccModule
const table = null as unknown as HandleTable
const scope = {
  track: <T>(obj: T) => obj,
  release: () => {},
} as never

const FRONT: PlaneLike = {
  origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1],
}
const TOP: PlaneLike = {
  origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 0, -1], normal: [0, 1, 0],
}

function squareLoop(): unknown {
  return [[
    { kind: 'line', start: [10, 10], end: [11, 10] },
    { kind: 'line', start: [11, 10], end: [11, 11] },
    { kind: 'line', start: [11, 11], end: [10, 11] },
    { kind: 'line', start: [10, 11], end: [10, 10] },
  ]]
}

function runSolve(repo: Repository, query: string, plane: PlaneLike): ReturnType<typeof solveRevolve> {
  vi.mocked(collectExtrudeLoops).mockReturnValue({
    loops: squareLoop(),
    plane,
    sketchId: 'prof',
    face: null,
  } as unknown as ReturnType<typeof collectExtrudeLoops>)
  return solveRevolve(
    oc, scope, table,
    { id: 'f1', revolve: { sketch: ['$prof'], angle: 360, axis: query, operation: 'new' } },
    repo, {},
  )
}

beforeEach(() => {
  vi.mocked(collectExtrudeLoops).mockReset()
})

describe('solveRevolve result resolved axis', () => {
  const cases: Array<{
    name: string
    setup: () => { repo: Repository; query: string; plane: PlaneLike }
  }> = [
    {
      name: 'sketch line',
      setup: () => {
        const repo = new Repository()
        repo.register('_pt_sk', { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 0, -1], normal: [0, 1, 0] })
        repo.register('sk_line', { kind: 'line', external_params: [0, 0, 0, 1], sketch_id: 'sk' })
        return { repo, query: '@sk_line', plane: FRONT }
      },
    },
    {
      name: 'straight edge',
      setup: () => {
        const repo = new Repository()
        repo.register('edge', { type: 'straightedge', start: [0, 0, 0], end: [0, 0, 2] })
        return { repo, query: '@edge', plane: FRONT }
      },
    },
    {
      name: 'circular edge',
      setup: () => {
        const repo = new Repository()
        repo.register('arc', { type: 'edge', center: [0, 0, 0], axis: [0, 0, 2] })
        return { repo, query: '@arc', plane: FRONT }
      },
    },
    {
      name: 'sketch circle',
      setup: () => {
        const repo = new Repository()
        repo.register('_pt_skc', { origin: [0, 0, 0], x_axis: [1, 0, 0], y_axis: [0, 1, 0], normal: [0, 0, 1] })
        repo.register('sk_circle', { kind: 'circle', external_params: [0, 0, 2], sketch_id: 'skc' })
        return { repo, query: '@sk_circle', plane: FRONT }
      },
    },
    {
      name: 'cylinder face',
      setup: () => {
        const repo = new Repository()
        repo.register('cyl', {
          type: 'cylinderface',
          axis: [1, 0, 0],
          centroid: [9, 9, 0],
          normal: [1, 0, 0],
          surface_frame: { origin: [0, 0, 0], axis: [0, 0, 2], radius: 4 },
        })
        return { repo, query: '@cyl', plane: FRONT }
      },
    },
    {
      name: 'plane',
      setup: () => {
        const repo = initGlobalRepo()
        return { repo, query: '@builtin_plane_top', plane: TOP }
      },
    },
  ]

  for (const { name, setup } of cases) {
    it(`carries the same origin and direction as resolveRevolveAxis for a ${name}`, () => {
      const { repo, query, plane } = setup()
      const [expectedOrigin, expectedDirection] = resolveRevolveAxis({ axis: query }, repo, {})
      const result = runSolve(repo, query, plane)
      expect(result.status).toBe('ok')
      expect(result.resolved_axis_origin).toEqual(expectedOrigin)
      expect(result.resolved_axis_direction).toEqual(expectedDirection)
    })
  }
})
