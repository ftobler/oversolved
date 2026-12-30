// @vitest-environment node
//
// A cut that runs from a panel into a bend. The folded part, the sheet and its
// flat outline have to come out whole; the flat body is not built for such a cut
// yet and has to say so, and nothing else may fail with it.

import { describe, expect, it } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { volumeForMeasure } from '@/kernel/occ/volume'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { flatDxfLocally, flatMeshLocally, setSolveLocalsForTest, solveLocally } from '@/kernel/solveLocally'
import { L_DOC, PLATE_DOC, fixedFaceQuery, flatFaceQuery, rectSketch, type Dict } from '@/kernel/sheet/__fixtures__/trackedParts'
import { buildDocPart, withRightPlaneHole } from '@/kernel/sheet/__fixtures__/partDocs'
import { buildFlatSolid } from '@/kernel/sheet/flatSolid'
import type { RecognizedSheetState } from '@/kernel/sheet/sheetState'
import type { FlatCurve, FlatLoop, Vec2 } from '@/kernel/sheet/sheetTypes'
import { parseDxfProfile } from '@/utils/dxfImport'
import type { PartDoc } from '@/types/cad'

const oc = occInstalled() ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
  setSolveLocalsForTest(async () => oc)
}

const CROSSES = 'a cut crosses a bend'

function features(doc: unknown): Dict[] {
  return (doc as { features: Dict[] }).features
}

/** Cut `x0..x1`, `z0..z1` out of the L from above, through plate and bend. */
function windowCut(x0: number, x1: number, z0: number, z1: number, distance = 18): Dict[] {
  const corners = [[x0, -z0], [x1, -z0], [x1, -z1], [x0, -z1]]
  return [
    {
      id: 'skw', kind: 'sketch', label: 'Window', plane: '@builtin_plane_top',
      entities: corners.map((_, i) => ({ id: `w${i}`, kind: 'line' })),
      initial: Object.fromEntries(corners.map((p, i) => [`w${i}`, [...p, ...corners[(i + 1) % 4]]])),
      constraints: corners.map((_, i) => ({ id: `f${i}`, kind: 'fixed', target: { entity: `w${i}` } })),
    },
    { id: 'cw', kind: 'extrude', extrude: { sketch: '@skw', distance, direction: 'symmetric', operation: 'cut' } },
  ]
}

/** A bore of radius 2 through the standing leg, `before` its bend's end line. */
const bore = (before: number): Dict[] =>
  features(withRightPlaneHole({ features: [] } as unknown as PartDoc, 3 + before, 20, 2))

async function solveCut(cut: Dict[]) {
  const face = fixedFaceQuery(oc!, L_DOC())
  const convert = {
    id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
    sheet_metal_start: { fixed_face: face, k_factor: 0.3 },
  }
  const response = await solveLocally({
    version: 1, kind: 'part', id: 'cut-across-bend', features: [...features(L_DOC()), ...cut, convert],
  })
  return response!
}

/** The area removed from the flat by the bore, integrated over its height: the
 *  part in the bend is wrapped on the A skin and stretched to the neutral one. */
function boreArea(before: number, skin: number): number {
  const [radius, neutral, steps] = [2, 2.6, 20_000]
  let area = 0
  for (let i = 0; i < steps; i++) {
    const angle = Math.PI * ((i + 0.5) / steps - 0.5)
    const height = before + radius * Math.sin(angle)
    const width = 2 * radius * Math.cos(angle)
    const stretch = height >= 0 ? 1 : neutral / Math.sqrt(skin * skin - height * height)
    area += width * stretch * radius * Math.cos(angle) * (Math.PI / steps)
  }
  return area
}

const WHOLE = (46 + 26 + (Math.PI / 2) * 2.6) * 40

describe.skipIf(!oc || !solveBytes)('a cut across a bend (real OCC)', () => {
  for (const before of [1.5, 1.8]) {
    it(`a bore ${before} before the bend keeps the sheet, the outline and the DXF`, async () => {
      const response = await solveCut(bore(before))
      expect(response.result.sm1).toMatchObject({ status: 'ok' })
      const sheet = response.sheets!.body_ex1
      expect(sheet.notes.map((note) => note.code)).toEqual(['hole_straddles_bend'])
      expect(sheet.flat.holes).toHaveLength(1)
      const removed = [2, 4].map((skin) => Math.abs(WHOLE - boreArea(before, skin) - sheet.flat.area))
      expect(Math.min(...removed)).toBeLessThan(1e-4)

      await expect(flatMeshLocally('body_ex1')).rejects.toThrow(CROSSES)

      const bytes = await flatDxfLocally('body_ex1', { partName: 'L', bodyName: 'part 1', unit: 'mm' })
      const text = new TextDecoder().decode(bytes)
      const splines = sheet.flat.holes[0].filter((curve) => curve.kind === 'spline')
      expect(splines.length).toBeGreaterThan(0)
      expect(text.split('\nSPLINE\n')).toHaveLength(splines.length + 1)
    }, 240_000)
  }

  it('a window across the bend fails the flat body alone', async () => {
    const response = await solveCut(windowCut(40, 60, 10, 30))
    expect(response.result.sm1).toMatchObject({ status: 'ok' })
    const { flat } = response.sheets!.body_ex1
    // Six of plate, the bend and eight of leg, twenty wide.
    const removed = (6 + (Math.PI / 2) * 2.6 + 6) * 20
    expect(flat.area).toBeCloseTo(WHOLE - removed, 6)
    await expect(flatMeshLocally('body_ex1')).rejects.toThrow(CROSSES)
    const bytes = await flatDxfLocally('body_ex1', { partName: 'L', bodyName: 'part 1', unit: 'mm' })
    const holes = parseDxfProfile(new TextDecoder().decode(bytes), 'mm', { layers: ['HOLES'] })
    expect(holes.entities).toHaveLength(8)
  }, 240_000)

  it('a notch as wide as the bend is still built', async () => {
    const response = await solveCut(windowCut(40, 60, -5, 15))
    expect(response.result.sm1).toMatchObject({ status: 'ok' })
    expect((await flatMeshLocally('body_ex1')).positions.length).toBeGreaterThan(0)
  }, 240_000)

  it('a notch from the top of the leg down into the plate is still built', async () => {
    const response = await solveCut(windowCut(40, 60, 10, 30, 80))
    expect(response.result.sm1).toMatchObject({ status: 'ok' })
    expect(response.sheets!.body_ex1.flat.area).toBeCloseTo(WHOLE - (6 + (Math.PI / 2) * 2.6 + 26) * 20, 6)
    expect((await flatMeshLocally('body_ex1')).positions.length).toBeGreaterThan(0)
  }, 240_000)
})

/** A 2000 x 1000 x 1 plate with a hole of diameter 5. */
async function largePlate(): Promise<{ state: RecognizedSheetState; shape: Parameters<typeof buildFlatSolid>[2]['foldedShape'] }> {
  const plate: Dict = {
    ...PLATE_DOC(),
    features: [
      rectSketch('sk1', 2000, 1000),
      { id: 'ex1', kind: 'extrude', label: 'Plate', sketch: '$sk1', distance: 1, operation: 'new' },
      {
        id: 'skh', kind: 'sketch', label: 'Hole', plane: '@builtin_plane_front',
        entities: [{ id: 'c', kind: 'circle' }], initial: { c: [900, 400, 2.5] },
        constraints: [{ id: 'fixc', kind: 'fixed', target: { entity: 'c' } }],
      },
      { id: 'cut1', kind: 'extrude', extrude: { sketch: '@skh', distance: 5, direction: 'symmetric', operation: 'cut' } },
    ],
  }
  const face = flatFaceQuery(oc!, plate)
  const built = await buildDocPart({
    version: 1, kind: 'part',
    features: [...features(plate), { id: 'sm1', kind: 'sheet_metal_start', label: 'Convert', sheet_metal_start: { fixed_face: face } }],
  } as unknown as PartDoc)
  return { state: built!.part.sheet as RecognizedSheetState, shape: built!.shape }
}

/** The same state with every loop of the plate mapped. */
function mapLoops(state: RecognizedSheetState, map: (loop: FlatLoop) => FlatLoop | null): RecognizedSheetState {
  const all = (loops: FlatLoop[]): FlatLoop[] => loops.map(map).filter((loop): loop is FlatLoop => loop !== null)
  return {
    ...state,
    model: { ...state.model, panels: state.model.panels.map((panel) => ({ ...panel, loops: all(panel.loops) })) },
    flat: { ...state.flat, outer: map(state.flat.outer)!, holes: all(state.flat.holes) },
  }
}

describe.skipIf(!oc || !solveBytes)('the whole-flat check on a large sheet (real OCC)', () => {
  it('passes a right one and finds one lost small hole', async () => {
    const { state, shape } = await largePlate()
    const scope = new DisposeScope()
    try {
      expect(() => buildFlatSolid(oc!, scope, { sheet: state, foldedShape: shape })).not.toThrow()
      const lost = mapLoops(state, (loop) => (loop.length === 1 ? null : loop))
      expect(() => buildFlatSolid(oc!, scope, { sheet: { ...lost, flat: state.flat }, foldedShape: shape }))
        .toThrow('the flat could not be built')
    } finally {
      scope.dispose()
    }
  }, 240_000)

  it('passes one with a freeform edge', async () => {
    const { state, shape } = await largePlate()
    // One edge replaced by an S curve that leaves the area as it was: two cubic
    // pieces, each the other one turned by half a turn.
    const [replaced] = state.flat.outer
    const bent = (curve: FlatCurve): FlatCurve => {
      if (curve.kind !== 'line' || curve.source_edge !== replaced.source_edge) return curve
      const [dx, dy] = [curve.b[0] - curve.a[0], curve.b[1] - curve.a[1]]
      const at = (t: number, off: number): Vec2 => [curve.a[0] + dx * t - dy * off, curve.a[1] + dy * t + dx * off]
      return {
        kind: 'spline', source_edge: curve.source_edge, knots: [0, 1, 2],
        poles: [at(0, 0), at(1 / 6, 0.05), at(1 / 3, 0.05), at(0.5, 0), at(2 / 3, -0.05), at(5 / 6, -0.05), at(1, 0)],
      }
    }
    const scope = new DisposeScope()
    try {
      const sheet = mapLoops(state, (loop) => loop.map(bent))
      const solid = buildFlatSolid(oc!, scope, { sheet, foldedShape: shape })
      expect(volumeForMeasure(oc!, scope, solid.shape)).toBeCloseTo(2e6 - Math.PI * 6.25, 3)
    } finally {
      scope.dispose()
    }
  }, 240_000)
})
