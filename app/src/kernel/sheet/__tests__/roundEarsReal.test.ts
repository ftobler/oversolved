// @vitest-environment node
//
// A reported part whose flat came out as one stray disc: two bent ears with
// round ends and two relief slots with round ends, one pair mirrored. The arcs
// have axes to either side of the sheet, so the outline, the solid, the mesh and
// the DXF all depend on the recognizer reading each arc through its axis.

import { describe, expect, it } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { canonicalEdges, canonicalFaces } from '@/kernel/occ/partNames'
import { volumeOfDefault } from '@/kernel/occ/volume'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { clearFlatMeshCacheForTest, flatMeshLocally, setOccLoader, solveLocally } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { recognizeBody } from '@/kernel/sheet/recognizeBody'
import { buildFlatSolid } from '@/kernel/sheet/flatSolid'
import { flatDxfBytes } from '@/kernel/sheet/flatDxf'
import type { RecognizedSheetState } from '@/kernel/sheet/sheetState'
import type { FlatCurve, SheetSeed, Vec2, Vec3 } from '@/kernel/sheet/sheetTypes'
import { buildRoundEars, ROUND_EARS_PART, ROUND_EARS_DOC } from '@/kernel/sheet/__fixtures__/partDocs'
import { parseDxfProfile } from '@/utils/dxfImport'

const oc = occInstalled() ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}

const AREA = 652.7553
const VOLUME = 1305.5107

type BuiltEars = Awaited<ReturnType<typeof buildRoundEars>>

function recognized({ built }: BuiltEars, seed: SheetSeed): RecognizedSheetState {
  const scope = new DisposeScope()
  try {
    const result = recognizeBody(oc!, scope, { solid: built.part, shape: built.shape }, seed)
    if (!result.ok) throw new Error(JSON.stringify(result.refusal))
    return { ...result, start: 'sm1', seed }
  } finally {
    scope.dispose()
  }
}

function boxSize(state: RecognizedSheetState): Vec2 {
  const [min, max] = state.flat.bbox
  return [max[0] - min[0], max[1] - min[1]]
}

/** The centre of the plate's 10 mm hole, the middle of the part. */
function middleOf(state: RecognizedSheetState): Vec2 {
  const hole = state.flat.holes.flat().find((c) => c.kind === 'arc' && Math.abs(c.radius - 5) < 1e-6)
  if (hole?.kind !== 'arc') throw new Error('no 10 mm hole')
  return hole.centre
}

/** Turn an open arc round: the same ends, the rest of its circle. */
function turnedRound(curve: FlatCurve): FlatCurve {
  if (curve.kind !== 'arc' || Math.abs(curve.radius - 5) > 1e-6) return curve
  const span = curve.end_angle - curve.start_angle
  if (Math.abs(span) > 6) return curve
  const rest = span > 0 ? span - 2 * Math.PI : span + 2 * Math.PI
  return { ...curve, end_angle: curve.start_angle + rest, ccw: !curve.ccw }
}

describe.skipIf(!oc || !solveBytes)('a sheet with round ears (real OCC)', () => {
  it('converts without a warning', async () => {
    const { built } = await buildRoundEars()
    const sheet = built.part.sheet!
    expect(sheet.notes).toEqual([])
    expect(sheet.flat.area).toBeCloseTo(AREA, 3)
    expect(Math.max(...boxSize(sheet as RecognizedSheetState))).toBeCloseTo(40.122, 3)
    const convert = built.response!.result[ROUND_EARS_DOC.features!.at(-1)!.id]
    expect(convert).toMatchObject({ status: 'ok' })
    expect(convert).not.toHaveProperty('sheet_note')
  }, 240_000)

  it('is the same flat from the top and from the bottom', async () => {
    const ears = await buildRoundEars()
    const sides = [ears.top, ears.bottom].map((seed) => {
      const state = recognized(ears, seed)
      const scope = new DisposeScope()
      try {
        const solid = buildFlatSolid(oc!, scope, { sheet: state, foldedShape: ears.built.shape })
        expect(state.flat.area).toBeCloseTo(AREA, 3)
        expect(volumeOfDefault(oc!, scope, solid.shape)).toBeCloseTo(VOLUME, 3)
        expect(canonicalFaces(oc!, scope, solid.shape)).toHaveLength(32)
        expect(canonicalEdges(oc!, scope, solid.shape)).toHaveLength(74)
        return { size: boxSize(state).sort((a, b) => a - b), directions: state.model.bends.map((b) => b.direction) }
      } finally {
        scope.dispose()
      }
    })
    expect(sides[0].size[0]).toBeCloseTo(sides[1].size[0], 6)
    expect(sides[0].size[1]).toBeCloseTo(sides[1].size[1], 6)
    expect(new Set(sides[0].directions).size).toBe(1)
    expect(new Set(sides[1].directions).size).toBe(1)
    expect(sides[0].directions[0]).not.toBe(sides[1].directions[0])
  }, 240_000)

  it('exports both ear ends bulging out', async () => {
    const ears = await buildRoundEars()
    const state = recognized(ears, ears.top)
    const bytes = flatDxfBytes({ sheet: state, partName: 'ears', bodyName: 'part 1', unit: 'mm' })
    const profile = parseDxfProfile(new TextDecoder().decode(bytes), 'mm', { layers: ['OUTLINE'] })
    const middle = middleOf(state)
    const ends = profile.entities.filter((e) => e.kind === 'arc' && Math.abs(e.params[2] - 5) < 1e-6)
    expect(ends).toHaveLength(2)
    for (const { params: [x, y, r, from, to] } of ends) {
      const reach = (degrees: number): number => {
        const a = (degrees * Math.PI) / 180
        return Math.hypot(x + r * Math.cos(a) - middle[0], y + r * Math.sin(a) - middle[1])
      }
      const until = to < from ? to + 360 : to
      expect(reach((from + until) / 2)).toBeGreaterThan(Math.max(reach(from), reach(until)))
    }
  }, 240_000)

  it('draws a mesh as large as the flat', async () => {
    const solved = await solveLocally({ ...ROUND_EARS_DOC, id: 'round-ears' })
    try {
      const mesh = await flatMeshLocally(ROUND_EARS_PART)
      const { flat } = solved!.sheets![ROUND_EARS_PART]
      // The fixed frame's first two rows are the flat's own axes in the body.
      const rot = flat.fixed_frame.rot
      for (const axis of [0, 1]) {
        const u = rot.slice(axis * 3, axis * 3 + 3) as Vec3
        let [lo, hi] = [Infinity, -Infinity]
        for (let i = 0; i < mesh.positions.length; i += 3) {
          const at = u[0] * mesh.positions[i] + u[1] * mesh.positions[i + 1] + u[2] * mesh.positions[i + 2]
          lo = Math.min(lo, at)
          hi = Math.max(hi, at)
        }
        // A facet can fall short of the arc's outermost point, never past it.
        const size = flat.bbox[1][axis] - flat.bbox[0][axis]
        expect(hi - lo).toBeLessThan(size + 1e-3)
        expect(hi - lo).toBeGreaterThan(size - 0.1)
      }
    } finally {
      clearFlatMeshCacheForTest()
    }
  }, 240_000)

  it('refuses a flat body whose fuse lost a piece', async () => {
    const ears = await buildRoundEars()
    const state = recognized(ears, ears.top)
    // An ear with its end turned in no longer holds its hole, and the fuse of
    // the crossing pieces silently keeps only a part of them.
    const broken: RecognizedSheetState = {
      ...state,
      model: {
        ...state.model,
        panels: state.model.panels.map((panel) => ({
          ...panel, loops: panel.loops.map((loop) => loop.map(turnedRound)),
        })),
      },
    }
    const scope = new DisposeScope()
    try {
      expect(() => buildFlatSolid(oc!, scope, { sheet: broken, foldedShape: ears.built.shape }))
        .toThrow('the flat could not be built')
    } finally {
      scope.dispose()
    }
  }, 240_000)
})
