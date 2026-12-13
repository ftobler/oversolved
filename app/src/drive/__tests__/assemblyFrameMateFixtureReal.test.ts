// @vitest-environment node
//
// The frame-anchor mate the slide_latch practice run stored, as the document
// the app wrote and could not reopen. The fixture is a verbatim copy of the
// run's frozen bug-1.yaml (the run directory stays untouched); the run's final
// document rebuilt the mate on picked cylinder faces as a workaround, so the
// frame-anchor shape lives in that frozen file. Both descriptors carry
// `created_by: ""`, the field the load gate used to refuse.
//
// Opening and measuring the fixture is the whole regression: a document the
// app writes must read back. The measure skips when OCC.js or the Rust solvers
// are absent, like every other kernel case.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { loadOcc } from '@/kernel/occ/loadOcc'
import { setSolveLocalsForTest } from '@/kernel/solveLocally'
import { setSketchSolver, resetSketchSolver } from '@/kernel/features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadPkgNodeExport, PKG_MATE } from '@/wasm-kernel/loadPkgNode'
import type { AssemblyDoc, PartDoc } from '@/types/cad'
import { AssemblySession } from '@/session/assemblySession'
import { loadAssemblyDocText } from '@/persistence/docSchema'
import { setMateSolver } from '../headlessAssembly'
import { measureAssemblyHeadless } from '../headlessOps'

const FIXTURE = readFileSync(
  new URL('./fixtures/slide_latch_frame_mate.yaml', import.meta.url), 'utf8',
)

const oc = await loadOcc()
const solveBytes = loadSolver()
const solveMate = loadPkgNodeExport<(input: Uint8Array) => Uint8Array>('solve_mate_bytes', PKG_MATE)
const describeReal = oc && solveBytes && solveMate ? describe : describe.skip

function fixtureDoc(): AssemblyDoc {
  const loaded = loadAssemblyDocText(FIXTURE)
  if (!loaded.ok) throw new Error(`${loaded.error.field}: ${loaded.error.message}`)
  return loaded.doc
}

/** A square on the Front plane, pinned to `@builtin_origin`. */
function squareSketch(sketchId: string, side: number) {
  return {
    id: sketchId, kind: 'sketch' as const, label: 'Square', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' as const }, { id: 'right', kind: 'line' as const },
      { id: 'top', kind: 'line' as const }, { id: 'left', kind: 'line' as const },
    ],
    initial: {
      bottom: [0, 0, side, 0], right: [side, 0, side, side],
      top: [side, side, 0, side], left: [0, side, 0, 0],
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
      { id: 'c9', kind: 'length' as const, target: { entity: 'bottom' }, value: side },
      { id: 'c10', kind: 'length' as const, target: { entity: 'left' }, value: side },
      { id: 'c11', kind: 'point_distance_x' as const, a: { entity: 'bottom', point: 'start' as const }, b: '@builtin_origin', value: 0, sign: -1 },
      { id: 'c12', kind: 'point_distance_y' as const, a: { entity: 'bottom', point: 'start' as const }, b: '@builtin_origin', value: 0, sign: -1 },
    ],
  }
}

/** The fixture names two part documents the run kept outside the YAML. Any two
 *  solids stand in: the mate's refs are the parts' own frames. */
function cubeDoc(extrudeId: string, side: number): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [
      squareSketch(`sk_${extrudeId}`, side),
      { id: extrudeId, kind: 'extrude', extrude: { sketch: `$sk_${extrudeId}`, distance: side, direction: 'normal', operation: 'new' } },
    ],
  } as PartDoc
}

const PARTS = new Map<string, PartDoc>([
  ['latch', cubeDoc('ex_latch', 70)],
  ['slider', cubeDoc('ex_slider', 25)],
])

describe('the slide_latch frame-anchor fixture', () => {
  it('opens the stored frame mate in a fresh session', () => {
    const doc = fixtureDoc()
    const session = new AssemblySession()
    try {
      const opened = session.open(doc)
      expect(opened.ok, opened.ok ? '' : `${opened.field}: ${opened.message}`).toBe(true)
      const mates = (session.doc()?.features ?? []).filter(feature => feature.kind === 'mate')
      expect(mates).toHaveLength(1)
      expect(mates[0].mate!.ref_a.anchor_descriptor!.created_by).toBe('')
    } finally {
      session.close()
    }
  })
})

describeReal('the slide_latch frame-anchor fixture with the local kernel', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    setSolveLocalsForTest(async () => oc)
    setMateSolver(solveMate)
  })
  afterAll(() => {
    setMateSolver(null)
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  it('measures the reopened document', async () => {
    const measured = await measureAssemblyHeadless(fixtureDoc(), PARTS)
    expect(measured).not.toBeNull()
    expect(measured!.ok).toBe(true)
    expect(measured!.state.mates).toEqual([])
    expect(measured!.measures.bodies).toBe(2)
    expect(measured!.measures.volume).toBeGreaterThan(0)
  }, 240_000)
})
