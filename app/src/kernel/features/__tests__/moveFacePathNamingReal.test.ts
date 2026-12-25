// @vitest-environment node
//
// The direct move-face naming contract: a neighbour grows and keeps its own
// UUID, so a move adds no face and no name.
//
// Skips when OCC.js or the Rust solver is absent.
import { describe, it, expect, beforeAll } from 'vitest'
import { loadOcc } from '../../occ/loadOcc'
import { SharedHarness } from '../../occ/sharedHarness'
import { setSketchSolver, resetSketchSolver } from '../sketch'
import { parseAncestry } from '../../query'
import { loadSolver } from '@/wasm-kernel/loadSolver'

const oc = await loadOcc()
const solveBytes = loadSolver()

function rectSketch(sketchId: string, w: number, h: number) {
  return {
    id: sketchId, kind: 'sketch' as const, label: 'Rectangle', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' as const }, { id: 'right', kind: 'line' as const },
      { id: 'top', kind: 'line' as const }, { id: 'left', kind: 'line' as const },
    ],
    initial: {
      bottom: [0, 0, w, 0], right: [w, 0, w, h],
      top: [w, h, 0, h], left: [0, h, 0, 0],
    },
    constraints: [
      { id: 'c1', kind: 'coincident' as const, a: { entity: 'bottom', point: 'end' as const }, b: { entity: 'right', point: 'start' as const } },
      { id: 'c2', kind: 'coincident' as const, a: { entity: 'right', point: 'end' as const }, b: { entity: 'top', point: 'start' as const } },
      { id: 'c3', kind: 'coincident' as const, a: { entity: 'top', point: 'end' as const }, b: { entity: 'left', point: 'start' as const } },
      { id: 'c4', kind: 'coincident' as const, a: { entity: 'left', point: 'end' as const }, b: { entity: 'bottom', point: 'start' as const } },
      { id: 'c5', kind: 'horizontal' as const, target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal' as const, target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical' as const, target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical' as const, target: { entity: 'left' } },
      { id: 'c9', kind: 'length' as const, target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length' as const, target: { entity: 'left' }, value: h },
    ],
  }
}

function boxSpec(d = 5): { features: Array<Record<string, unknown>> } {
  return { features: [
    rectSketch('sk1', 10, 10),
    { id: 'ex1', kind: 'extrude', sketch: '$sk1', distance: d, direction: 'normal', operation: 'new' },
  ] }
}

interface PartView {
  mesh?: { face_queries?: string[] }
}

const uuidOf = (q: string): string | null => {
  const tok = parseAncestry(q)[0].find((i) => i.startsWith('@u|'))
  return tok === undefined ? null : tok.slice(3)
}
const faceAt = (parts: Record<string, unknown>, cls: string): string => {
  const queries = ((Object.values(parts)[0] as PartView).mesh?.face_queries) ?? []
  const hit = queries.find((q) => q.includes(cls))
  if (hit === undefined) throw new Error(`no ${cls} face`)
  return hit
}
describe.skipIf(!oc || !solveBytes)('move-face direct naming (real OCC + Rust solver)', () => {
  const h = new SharedHarness(oc!)

  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
  })

  it('adds no face and keeps every UUID', () => {
    const base = h.run(boxSpec())
    const top = faceAt(base.bodies, 'cls_zp')
    const uuids = (parts: Record<string, unknown>): (string | null)[] =>
      ((Object.values(parts)[0] as PartView).mesh?.face_queries ?? []).map(uuidOf).sort()
    expect(uuids(base.bodies)).toHaveLength(6)
    const r = h.run({ features: [
      ...boxSpec().features,
      { id: 'mf1', kind: 'move_face', move_face: { faces: [top], distance: 2 } },
    ] })
    expect(h.res(r, 'mf1').status).toBe('ok')
    expect(uuids(r.bodies)).toEqual(uuids(base.bodies))
  })
})
