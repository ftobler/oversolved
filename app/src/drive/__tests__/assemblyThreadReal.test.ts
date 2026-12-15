// @vitest-environment node
//
// The cosmetic thread through the assembly, end to end: a tapped-hole part
// instanced in an assembly, built by the real kernel through the bundle path and
// solved by the real mate solver, must reach the viewport's `toThreadFaces` as a
// face the payload itself says is a cylinder, posed with the instance. The part
// editor shaded this from the start; the assembly dropped the thread results
// before the bundle, so every unit link passed while the bore stayed plain.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { setSolveLocalsForTest } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology, resetSketchSolver } from '@/kernel/features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { loadPkgNodeExport, PKG_MATE } from '@/wasm-kernel/loadPkgNode'
import type { PartDoc } from '@/types/cad'
import { toThreadFaces } from '@/utils/assemblyBodies'
import { createHeadlessAssembly, emptyDriveAssemblyDoc, setMateSolver } from '../headlessAssembly'
import { runHeadless, seedBuiltins } from '../headlessOps'
import type { ScriptStep } from '../scriptRunner'

const oc = await loadOcc()
const solveBytes = loadSolver()
const solveMate = loadPkgNodeExport<(input: Uint8Array) => Uint8Array>('solve_mate_bytes', PKG_MATE)
const describeReal = oc && solveBytes && solveMate ? describe : describe.skip

const step = (mutation: Record<string, unknown>): ScriptStep => ({ mutation }) as ScriptStep

// The thread pipeline's repro part: a 40 x 40 x 25 plate, M6x1, 5 mm bore blind
// 20, tapped 15, the bore axis down -Z from the top face at (20, 20, 25).
const PART_STEPS: ScriptStep[] = [
  step({ type: 'add_sketch', featureId: 'sk_plate', plane: '@builtin_plane_top' }),
  step({ type: 'add_rect', featureId: 'sk_plate', p0: [0, 0], p1: [40, 40] }),
  step({ type: 'add_extrude', featureId: 'ex_plate', sketchQuery: '$sk_plate', distance: 25, operation: 'new' }),
  step({ type: 'add_sketch', featureId: 'sk_hole', plane: '@builtin_plane_top' }),
  step({ type: 'add_entity', featureId: 'sk_hole', kind: 'point', params: [20, 20] }),
  step({
    type: 'add_hole', featureId: 'ho1', sketch: '@sk_hole', diameter: 5, depth_mode: 'blind', depth: 20,
    direction: 'normal', thread: { designation: 'M6x1', nominal: 6, pitch: 1 }, thread_depth: 15,
  }),
]

describeReal('cosmetic thread through an assembly instance (real OCC and mate solver)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    setSketchTopology(loadTopology())
    setSolveLocalsForTest(async () => oc)
    setMateSolver(solveMate)
  })
  afterAll(() => {
    setMateSolver(null)
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  it('hands the viewport a cylinder face of the instance, posed where the part sits', async () => {
    const built = await runHeadless({ doc: seedBuiltins({ version: 1, kind: 'part', features: [] } as PartDoc), steps: PART_STEPS })
    expect(built.ok, JSON.stringify(built.features)).toBe(true)

    const session = createHeadlessAssembly({ doc: emptyDriveAssemblyDoc(), parts: new Map([['tap', built.doc!]]) })
    try {
      const run = await session.run([{ mutation: { type: 'add_part', handle: 'p1', part: 'tap', position: [100, 0, 0] } }])
      expect(run.ok, JSON.stringify(run)).toBe(true)
      const response = await session.solve()

      const faces = toThreadFaces(response.bodies)
      const entries = Object.entries(faces)
      expect(entries.length, 'a body with a tapped bore').toBe(1)
      const [bodyId, { threads, faceIds }] = entries[0]
      const drawn = response.bodies.p1[Number(bodyId.split('body_')[1])]
      expect(threads).toHaveLength(1)
      // The face index names a cylinder in the payload the viewport draws.
      expect(drawn.faces![threads[0].face].surface_type).toBe('cylinderface')
      expect(faceIds.includes(threads[0].face)).toBe(true)
      expect(threads[0].length).toBeCloseTo(15, 6)
      // Posed with the instance, so the run sits on the drawn cylinder's own
      // axis (the face fact is posed by the same transform) and points along it.
      const frame = drawn.faces![threads[0].face].frame!
      const d = threads[0].center.map((c, i) => c - frame.origin[i])
      const a = frame.axis
      const cross = [d[1] * a[2] - d[2] * a[1], d[2] * a[0] - d[0] * a[2], d[0] * a[1] - d[1] * a[0]]
      expect(Math.hypot(...cross)).toBeCloseTo(0, 3)
      const dot = threads[0].axis[0] * a[0] + threads[0].axis[1] * a[1] + threads[0].axis[2] * a[2]
      expect(Math.abs(dot)).toBeCloseTo(1, 6)
      // The instance sits 100 along +X, and the bore is 20 in from the plate edge.
      expect(threads[0].center[0]).toBeCloseTo(100 + 20, 3)
    } finally {
      session.dispose()
    }
  }, 120_000)
})
