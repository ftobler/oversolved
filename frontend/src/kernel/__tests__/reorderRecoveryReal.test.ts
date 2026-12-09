// The build side of the reorder report: an extrude moved above its sketch fails
// the build (expected), and moving it back below the sketch rebuilds it. The
// document order the gesture writes is pinned elsewhere; this pins that a
// correct order is enough, so a build that stays red after the move back cannot
// be the kernel holding the old order.
//
// Both authored reference forms are covered: the viewport stores a sketch pick
// as an `@` query, while hand-written and older documents use the `$` name.
// Skips when OCC.js or the Rust solver is absent.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadOcc } from '../occ/loadOcc'
import { solveLocally, setSolveLocalsForTest } from '../solveLocally'
import { setSketchSolver, resetSketchSolver } from '../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'

const oc = await loadOcc()
const solveBytes = loadSolver()

// A fully constrained 10 x 10 rectangle: four coincident corners, two
// horizontals, two verticals, two lengths and a start point pinned to the
// origin.
function rectSketch() {
  return {
    id: 'sk1', kind: 'sketch' as const, label: 'Rectangle', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' as const }, { id: 'right', kind: 'line' as const },
      { id: 'top', kind: 'line' as const }, { id: 'left', kind: 'line' as const },
    ],
    initial: { bottom: [0, 0, 10, 0], right: [10, 0, 10, 10], top: [10, 10, 0, 10], left: [0, 10, 0, 0] },
    constraints: [
      { id: 'c1', kind: 'coincident' as const, a: { entity: 'bottom', point: 'end' as const }, b: { entity: 'right', point: 'start' as const } },
      { id: 'c2', kind: 'coincident' as const, a: { entity: 'right', point: 'end' as const }, b: { entity: 'top', point: 'start' as const } },
      { id: 'c3', kind: 'coincident' as const, a: { entity: 'top', point: 'end' as const }, b: { entity: 'left', point: 'start' as const } },
      { id: 'c4', kind: 'coincident' as const, a: { entity: 'left', point: 'end' as const }, b: { entity: 'bottom', point: 'start' as const } },
      { id: 'c5', kind: 'horizontal' as const, target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal' as const, target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical' as const, target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical' as const, target: { entity: 'left' } },
      { id: 'c9', kind: 'length' as const, target: { entity: 'bottom' }, value: 10 },
      { id: 'c10', kind: 'length' as const, target: { entity: 'left' }, value: 10 },
      { id: 'c11', kind: 'point_distance_x' as const, a: { entity: 'bottom', point: 'start' as const }, b: '@builtin_origin', value: 0, sign: -1 },
      { id: 'c12', kind: 'point_distance_y' as const, a: { entity: 'bottom', point: 'start' as const }, b: '@builtin_origin', value: 0, sign: -1 },
    ],
  }
}

function extrude(ref: string) {
  return { id: 'ex1', kind: 'extrude', sketch: ref, distance: 5, direction: 'normal', operation: 'new' }
}

function statusOf(
  response: Awaited<ReturnType<typeof solveLocally>>,
  featureId: string,
): { status?: string; exception?: string; partId?: string } {
  const row = (response!.result as Record<string, { status?: string; exception?: string; body_id?: string }>)[featureId]
  return { status: row.status, exception: row.exception, partId: row.body_id }
}

describe.skipIf(!oc || !solveBytes)('an extrude moved above its sketch and back builds again', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes)
    setSolveLocalsForTest(async () => oc)
  })
  afterAll(() => {
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  for (const ref of ['@sk1', '$sk1']) {
    it(`recovers with the ${ref} reference form`, async () => {
      const doc = (order: 'below' | 'above') => ({
        id: `docRecovery${ref}`,
        features: order === 'below'
          ? [rectSketch(), extrude(ref)]
          : [extrude(ref), rectSketch()],
      })

      const good = await solveLocally(doc('below'))
      expect(statusOf(good, 'sk1').status).toBe('fully_constrained')
      expect(statusOf(good, 'ex1').status).toBe('ok')
      expect(statusOf(good, 'ex1').partId).toBeDefined()

      // The move the report says fails as expected: the sketch is solved after
      // the feature that reads it.
      const above = await solveLocally(doc('above'))
      expect(statusOf(above, 'ex1').status).toBe('exception')
      expect(statusOf(above, 'ex1').exception).toMatch(/sketch|profile/)

      // And the move back, as the same document the first solve built.
      const back = await solveLocally(doc('below'))
      expect(statusOf(back, 'sk1').status).toBe('fully_constrained')
      expect(statusOf(back, 'ex1').status).toBe('ok')
      expect(statusOf(back, 'ex1').partId).toBeDefined()
      expect(Object.keys(back!.bodies ?? {})).toContain(statusOf(back, 'ex1').partId!)
    })
  }
})
