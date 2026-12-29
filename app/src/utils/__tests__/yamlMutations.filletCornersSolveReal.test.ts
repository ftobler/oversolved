// @vitest-environment node
//
// Rounding a corner of a fully constrained centre rectangle must leave every
// untrimmed endpoint where it was. The midpoint row over one diagonal used to
// keep naming the trimmed corner, so the solver re-centred the rectangle and
// shifted it by half the trim. This solves every corner subset of a square,
// wide and tall centre rectangle against the real Rust sketch solver.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FilletCorner, PartDoc, SketchFeature } from '@/types/cad'
import { setSketchSolver, resetSketchSolver, solveSketch } from '@/kernel/features/sketch'
import { initGlobalRepo } from '@/kernel/query'
import { sketchAt } from '@/testing/featureAccess'
import { applyAddCenterRect, applyFilletCorners } from '@/utils/yamlMutations'
import { loadSolver } from '@/wasm-kernel/loadSolver'

const solveBytes = loadSolver()

const RADIUS = 2

type CornerName = 'bl' | 'br' | 'tr' | 'tl'

const CORNERS: Record<CornerName, FilletCorner> = {
  bl: { a: 'b', aVertex: 'start', b: 'l', bVertex: 'end' },
  br: { a: 'b', aVertex: 'end', b: 'r', bVertex: 'start' },
  tr: { a: 'r', aVertex: 'end', b: 't', bVertex: 'start' },
  tl: { a: 't', aVertex: 'end', b: 'l', bVertex: 'start' },
}

const CORNER_TRIMS: Record<CornerName, readonly [string, 'start' | 'end'][]> = {
  bl: [['b', 'start'], ['l', 'end']],
  br: [['b', 'end'], ['r', 'start']],
  tr: [['r', 'end'], ['t', 'start']],
  tl: [['t', 'end'], ['l', 'start']],
}

function centerRectDoc(width: number, height: number): PartDoc {
  const doc: PartDoc = {
    features: [{
      id: 's', kind: 'sketch', plane: '@builtin_plane_front',
      entities: [], initial: {}, constraints: [],
    }],
  }
  applyAddCenterRect(
    doc, 's', [0, 0], [width / 2, height / 2],
    '@builtin_origin', null, ['b', 'r', 't', 'l', 'p'], true,
  )
  return doc
}

function expectedLines(width: number, height: number, selected: readonly CornerName[]) {
  const x0 = -width / 2
  const x1 = width / 2
  const y0 = -height / 2
  const y1 = height / 2
  const initial: Record<string, number[]> = {
    b: [x0, y0, x1, y0],
    r: [x1, y0, x1, y1],
    t: [x1, y1, x0, y1],
    l: [x0, y1, x0, y0],
  }
  const trimmed = new Set<string>()
  for (const corner of selected) {
    for (const [line, key] of CORNER_TRIMS[corner]) trimmed.add(`${line}:${key}`)
  }
  const expected: Record<string, number[]> = {}
  for (const [id, params] of Object.entries(initial)) {
    const [ax, ay, bx, by] = params
    const length = Math.hypot(bx - ax, by - ay)
    const ux = (bx - ax) / length
    const uy = (by - ay) / length
    const [sx, sy] = trimmed.has(`${id}:start`)
      ? [ax + ux * RADIUS, ay + uy * RADIUS]
      : [ax, ay]
    const [ex, ey] = trimmed.has(`${id}:end`)
      ? [bx - ux * RADIUS, by - uy * RADIUS]
      : [bx, by]
    expected[id] = [sx, sy, ex, ey]
  }
  return expected
}

function solveDoc(doc: PartDoc) {
  const feature = sketchAt(doc) as SketchFeature
  return solveSketch(feature as unknown as Record<string, unknown>, initGlobalRepo(), {})
}

describe.skipIf(!solveBytes)('fillet_corners centre rectangle solve (real solver)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
  })

  afterAll(() => {
    resetSketchSolver()
  })

  it('a single trimmed corner keeps every untouched side in place', () => {
    const doc = centerRectDoc(10, 10)
    applyFilletCorners(doc, 's', RADIUS, [CORNERS.bl])
    const result = solveDoc(doc)
    expect(result.status).toBe('fully_constrained')
    expect(result.dof).toBe(0)
    expect(result.solver_warning).toBeUndefined()
    const geometry = result.geometry!
    expect(geometry.b[0]).toBeCloseTo(-3, 5)
    expect(geometry.b[1]).toBeCloseTo(-5, 5)
    expect(geometry.b[2]).toBeCloseTo(5, 5)
    expect(geometry.b[3]).toBeCloseTo(-5, 5)
    expect(geometry.l[0]).toBeCloseTo(-5, 5)
    expect(geometry.l[1]).toBeCloseTo(5, 5)
    expect(geometry.l[2]).toBeCloseTo(-5, 5)
    expect(geometry.l[3]).toBeCloseTo(-3, 5)
  })

  it('solves every corner subset of a square, wide and tall centre rectangle in place', () => {
    const names = Object.keys(CORNERS) as CornerName[]
    for (const [width, height] of [[10, 10], [12, 6], [6, 12]] as const) {
      for (let mask = 1; mask < 16; mask++) {
        const selected = names.filter((_, index) => (mask & (1 << index)) !== 0)
        const doc = centerRectDoc(width, height)
        applyFilletCorners(doc, 's', RADIUS, selected.map(name => CORNERS[name]))
        const result = solveDoc(doc)
        const where = `${selected.join('+')} on ${width}x${height}`
        expect(result.status, where).toBe('fully_constrained')
        expect(result.dof, where).toBe(0)
        expect(result.solver_warning, where).toBeUndefined()
        const expected = expectedLines(width, height, selected)
        const geometry = result.geometry!
        for (const [id, params] of Object.entries(expected)) {
          expect(geometry[id], `${id} for ${where}`).toHaveLength(4)
          for (let index = 0; index < 4; index++) {
            expect(geometry[id][index], `${id}[${index}] for ${where}`)
              .toBeCloseTo(params[index], 4)
          }
        }
        expect(geometry.p[0], `centre x for ${where}`).toBeCloseTo(0, 4)
        expect(geometry.p[1], `centre y for ${where}`).toBeCloseTo(0, 4)
      }
    }
  })
})
