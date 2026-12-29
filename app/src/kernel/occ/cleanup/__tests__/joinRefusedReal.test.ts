// @vitest-environment node
//
// A wall join whose result fails the guard costs only the join: the boolean
// keeps its merged faces instead of falling back to the raw result.

import { describe, it, expect, vi } from 'vitest'
import type { DisposeScope } from '../../disposeScope'
import type { OccModule, OccShape } from '../../occTypes'

const calls = vi.hoisted(() => ({ count: 0 }))

vi.mock('../joinCylinderWalls', () => ({
  // Hands back a body of another size, which the guard has to refuse.
  joinCylinderWalls: (oc: OccModule, scope: DisposeScope) => {
    calls.count++
    const wrong: OccShape = scope.track(new oc.BRepPrimAPI_MakeBox_2(1, 1, 1)).Shape()
    return { shape: wrong, changed: true, rebase: (s: unknown) => s }
  },
}))

const { loadOcc } = await import('../../loadOcc')
const { DisposeScope: Scope } = await import('../../disposeScope')
const { booleanWithDiff } = await import('../../booleans')
const { makeBox, makeBoxAt } = await import('../../primitives')
const { volumeOf } = await import('../../volume')
const { facesOf } = await import('../faceBoundary')

const oc = await loadOcc()

describe.skipIf(!oc)('a refused wall join (real OCC)', () => {
  it('keeps the merged result', () => {
    const scope = new Scope()
    try {
      const left = scope.track(makeBox(oc!, scope, 10, 10, 10))
      const right = scope.track(makeBoxAt(oc!, scope, [10, 0, 0], 10, 10, 10))
      const { shape, faceOrigin } = booleanWithDiff(oc!, scope, left, right, 'fuse')
      scope.track(shape)
      expect(calls.count).toBe(1)
      expect(volumeOf(oc!, scope, shape)).toBeCloseTo(2000, 6)
      // Four pairs of coplanar sides folded; the raw result has ten faces.
      expect(facesOf(oc!, scope, shape)).toHaveLength(6)
      expect(faceOrigin).toHaveLength(6)
    } finally {
      scope.dispose()
    }
  })
})
