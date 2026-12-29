// @vitest-environment node
//
// A circle tangent to both sides of a shallow triangle at its tip divides the
// triangle into the tip pocket, the disc and the outer region. The whole-sketch
// extrude fills the pocket and the outer region (the disc is the hole), so both
// must survive for any angle, handedness and orientation. A floating-point
// near-tangency used to turn one side into a single crossing and lose the
// pocket without a warning: 56.22 instead of 64.47 at 10 degrees.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect } from 'vitest'
import type { BuildResponse } from '../../builder'
import { DisposeScope } from '../../occ/disposeScope'
import { volumeOf } from '../../occ/booleans'
import type { OccShape } from '../../occ/occTypes'
import { oc, solveBytes, extrudeTestHarness } from '../extrudeRealSupport'

const DEPTH = 1

/**
 * Lines `[x0, y0, x1, y1]` and circles `[cx, cy, r]`, left free so the solve
 * keeps the authored tangency exactly. The underconstrained warning is the
 * fixture's, not the feature's subject.
 */
function freeSpec(lines: number[][], circles: number[][]) {
  const entities: { id: string; kind: string }[] = []
  const initial: Record<string, number[]> = {}
  lines.forEach((l, i) => {
    entities.push({ id: `l${i}`, kind: 'line' })
    initial[`l${i}`] = l
  })
  circles.forEach((c, i) => {
    entities.push({ id: `c${i}`, kind: 'circle' })
    initial[`c${i}`] = c
  })
  return {
    features: [
      {
        id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities, initial,
        constraints: [],
      },
      {
        id: 'ex1', kind: 'extrude', label: 'Extrude',
        extrude: { sketch: '@sk1', distance: DEPTH, direction: 'normal', operation: 'new' },
      },
    ],
  }
}

/** Triangle tip at the origin, sides at +/-`deg`, opening +/-x, and its two-side tangent circle. */
function shallowTangentSpec(deg: number, mirror: boolean, rotDeg: number) {
  const half = deg * Math.PI / 180
  const y = 20 * Math.tan(half)
  const r = 8 * Math.sin(half)
  const a = rotDeg * Math.PI / 180
  const ca = Math.cos(a)
  const sa = Math.sin(a)
  const sx = mirror ? -1 : 1
  const tf = (p: number[]): number[] => {
    const x = p[0] * sx
    return [x * ca - p[1] * sa, x * sa + p[1] * ca]
  }
  const tip = tf([0, 0])
  const top = tf([20, y])
  const bot = tf([20, -y])
  const centre = tf([8, 0])
  return freeSpec(
    [[...tip, ...top], [...top, ...bot], [...bot, ...tip]],
    [[...centre, r]],
  )
}

function triangleMinusDisc(deg: number): number {
  const half = deg * Math.PI / 180
  const y = 20 * Math.tan(half)
  const r = 8 * Math.sin(half)
  return (20 * y - Math.PI * r * r) * DEPTH
}

describe.skipIf(!oc || !solveBytes)('a circle tangent to two sides at a shallow angle (real OCC)', () => {
  const h = extrudeTestHarness()

  function partIds(result: BuildResponse): string[] {
    const store = result._build_state!.checkpoints['ex1'].body_store_snapshot
    return Object.keys(store).filter((id) => id === 'body_ex1' || id.startsWith('body_ex1_'))
  }

  function volume(result: BuildResponse): number {
    const store = result._build_state!.checkpoints['ex1'].body_store_snapshot
    const scope = new DisposeScope()
    try {
      let total = 0
      for (const id of partIds(result)) {
        total += volumeOf(oc!, scope, h.table.get<OccShape>(store[id].shape!))
      }
      return total
    } finally {
      scope.dispose()
    }
  }

  it('keeps the tip pocket at 10 degrees', () => {
    const result = h.run(shallowTangentSpec(10, true, 0))
    const ex = h.res(result, 'ex1')
    expect(ex.status).toBe('ok')
    expect(ex.exception).toBeUndefined()
    expect(volume(result)).toBeCloseTo(triangleMinusDisc(10), 3)
    expect(partIds(result)).toHaveLength(2)
  }, 120_000)

  it('keeps the tip pocket across angles, mirror and rotation', () => {
    for (let deg = 2; deg <= 60; deg++) {
      for (const [mirror, rot] of [[false, 0], [true, 0], [false, 37], [true, 123]] as const) {
        const result = h.run(shallowTangentSpec(deg, mirror, rot))
        const ex = h.res(result, 'ex1')
        expect(ex.status, `${deg} deg mirror=${mirror} rot=${rot}`).toBe('ok')
        expect(ex.exception, `${deg} deg mirror=${mirror} rot=${rot}`).toBeUndefined()
        expect(volume(result), `${deg} deg mirror=${mirror} rot=${rot}`)
          .toBeCloseTo(triangleMinusDisc(deg), 3)
        expect(partIds(result), `${deg} deg mirror=${mirror} rot=${rot}`).toHaveLength(2)
      }
    }
  }, 240_000)
})
