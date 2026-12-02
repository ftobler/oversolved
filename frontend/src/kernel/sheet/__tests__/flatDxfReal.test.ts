// @vitest-environment node
//
// The flat DXF end to end: the L's recognized sheet goes through the SHD1 ->
// DXF path in real WASM, and the project's own DXF importer reads the outline
// back. This closes the loop the shop cares about: what the writer emits is a
// file the same app can import as a profile.

import { describe, it, expect } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { flatDxfBytes, flatDxfFileName } from '@/kernel/sheet/flatDxf'
import type { RecognizedSheetState } from '@/kernel/sheet/sheetState'
import { parseDxfProfile } from '@/utils/dxfImport'
import {
  L_DOC, fixedFaceQuery, lastStore, type Dict,
} from '@/kernel/sheet/__fixtures__/trackedParts'

const installed = occInstalled()
const oc = installed ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc !== null && solveBytes !== null

function startFeature(face: string): Dict {
  return {
    id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
    sheet_metal_start: { fixed_face: face, k_factor: 0.44 },
  }
}

/** The flat curve's own length: a line's chord, an arc's radius times sweep, a
 *  spline's pole polyline (the flat stores a Bezier chain). */
function curveLength(curve: RecognizedSheetState['flat']['outer'][number]): number {
  if (curve.kind === 'line') {
    return Math.hypot(curve.b[0] - curve.a[0], curve.b[1] - curve.a[1])
  }
  if (curve.kind === 'arc') {
    return Math.abs(curve.end_angle - curve.start_angle) * curve.radius
  }
  let total = 0
  for (let i = 1; i < curve.poles.length; i++) {
    total += Math.hypot(
      curve.poles[i][0] - curve.poles[i - 1][0],
      curve.poles[i][1] - curve.poles[i - 1][1],
    )
  }
  return total
}

describe.skipIf(!ready)('the flat DXF (real OCC)', () => {
  it('writes the L flat and the importer reads the same outline back', () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const h = new SharedHarness(oc!)
    const response = h.run({ ...L_DOC(), features: [...(L_DOC().features as Dict[]), startFeature(face)] })
    const sheet = lastStore(response).body_ex1?.sheet
    expect(sheet).toBeDefined()
    expect(sheet?.status).toBe('tracked')
    const state = sheet as RecognizedSheetState
    expect(state.model).not.toBeNull()
    expect(state.flat).not.toBeNull()

    const bytes = flatDxfBytes({
      sheet: state,
      partName: 'L',
      bodyName: 'body_ex1',
      unit: 'mm',
      includeBendTable: true,
    })
    const text = new TextDecoder().decode(bytes)
    expect(text.startsWith('0\nSECTION\n')).toBe(true)
    expect(text).toContain('$ACADVER\n1\nAC1015\n')
    for (const layer of ['OUTLINE', 'HOLES', 'BEND_UP', 'BEND_DOWN', 'BEND_CENTRE', 'FORMS', 'RIPS', 'NOTES']) {
      expect(text).toContain(`2\n${layer}\n`)
    }

    const profile = parseDxfProfile(text, 'mm', {
      layers: state.flat.holes.length > 0 ? ['OUTLINE', 'HOLES'] : ['OUTLINE'],
    })
    const expectedCurves = state.flat.outer.length + state.flat.holes.flat().length
    expect(profile.entities).toHaveLength(expectedCurves)
    expect(profile.layers.OUTLINE).toBe(state.flat.outer.length)
    expect(profile.layers.HOLES ?? 0).toBe(state.flat.holes.length)

    // The outline length the importer sees is the flat's own length, within the
    // DXF's numeric round trip.
    const expectedLength = state.flat.outer.reduce((sum, curve) => sum + curveLength(curve), 0)
    const imported = profile.entities.reduce((sum, entity) => {
      if (entity.kind === 'line') {
        return sum + Math.hypot(entity.params[2] - entity.params[0], entity.params[3] - entity.params[1])
      }
      if (entity.kind === 'arc') {
        const sweep = Math.abs(entity.params[4] - entity.params[3]) * Math.PI / 180
        return sum + entity.params[2] * sweep
      }
      return sum
    }, 0)
    expect(imported).toBeCloseTo(expectedLength, 5)
  }, 240_000)

  it('names the file for the part and body it holds', () => {
    expect(flatDxfFileName('L bracket', 'body_ex1')).toBe('L-bracket-body_ex1-flat.dxf')
    expect(flatDxfFileName('', '')).toBe('sheet-sheet-flat.dxf')
  })
})
