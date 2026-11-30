// @vitest-environment node
//
// The plan's authoring route: the L and the holed flange as real part documents
// from fully constrained sketches, extruded. Their facts carry the kernel's own
// construction UUIDs and face_ancestry, not the synthetic fixture names, so the
// identity path phase 2 reads is exercised here.

import { describe, expect, it } from 'vitest'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { setSheetCodesBytes, setSheetRecognizeBytes } from '@/kernel/sheet/sheetCore'
import { loadSheetCodes, loadSheetRecognize } from '@/wasm-kernel/loadSheet'
import { fixedFaceOf } from '@/kernel/sheet/__fixtures__/profiles'
import { buildDocPart, seedForDoc, stripPartDoc, withRightPlaneHole } from '@/kernel/sheet/__fixtures__/partDocs'
import { recognizeBody } from '@/kernel/sheet/recognizeBody'

const installed = occInstalled()
const oc = installed ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
setSheetRecognizeBytes(loadSheetRecognize())
setSheetCodesBytes(loadSheetCodes())
const ready = oc !== null && solveBytes !== null

const L_AREA = 76.5238934211693 * 40

describe.skipIf(!ready)('the L and the holed flange as part documents', () => {
  it('the L is two panels and one bend with real construction UUIDs', async () => {
    const doc = stripPartDoc([[0, 0], [49, 0], [49, 29]], [0, 3, 0], 2, 40)
    const built = await buildDocPart(doc)
    expect(built).not.toBeNull()
    expect(built!.part.face_uuids?.length).toBeGreaterThan(6)
    for (const u of built!.part.face_uuids ?? []) {
      if (u !== null) expect(u.startsWith('u_fixture')).toBe(false)
    }
    expect(Object.keys(built!.part.face_ancestry ?? {}).length).toBeGreaterThan(0)
    const scope = new DisposeScope()
    const fixed = fixedFaceOf(oc!, scope, built!.shape, 'plane')
    const picked = fixed >= 0 ? fixed : 0
    const { seed } = seedForDoc(built!, picked)
    const result = recognizeBody(oc!, scope, { solid: built!.part, shape: built!.shape }, seed)
    scope.dispose()
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(JSON.stringify(result.refusal))
    expect(result.model.panels).toHaveLength(2)
    expect(result.model.bends).toHaveLength(1)
    expect(Math.abs(result.flat.area - L_AREA) / L_AREA).toBeLessThan(1e-6)
    expect(result.model.panels[0].a_faces[0]).toBe(seed.fixed_face)
  }, 240_000)

  it('the holed flange keeps a real circle and real UUIDs', async () => {
    const base = stripPartDoc([[0, 0], [49, 0], [49, 29]], [0, 3, 0], 2, 40)
    const doc = withRightPlaneHole(base, 16, 20, 3, 100)
    const built = await buildDocPart(doc)
    expect(built).not.toBeNull()
    const scope = new DisposeScope()
    const fixed = fixedFaceOf(oc!, scope, built!.shape, 'plane')
    const { seed } = seedForDoc(built!, fixed >= 0 ? fixed : 0)
    const result = recognizeBody(oc!, scope, { solid: built!.part, shape: built!.shape }, seed)
    scope.dispose()
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(JSON.stringify(result.refusal))
    expect(result.model.panels).toHaveLength(2)
    expect(result.flat.holes).toHaveLength(1)
    expect(result.flat.holes[0]).toHaveLength(1)
    const curve = result.flat.holes[0][0]
    expect(curve.kind).toBe('arc')
    expect(Math.abs(result.flat.area - (L_AREA - Math.PI * 9)) / L_AREA).toBeLessThan(1e-5)
  }, 240_000)
})
