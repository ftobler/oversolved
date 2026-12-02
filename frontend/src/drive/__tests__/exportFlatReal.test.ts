// @vitest-environment node
//
// The MCP flat export paths (phase 5): `dxf_flat` writes bytes the project's own
// importer reads, and `step` with `flat: true` writes the flat solid whose
// volume is the flat area times the thickness. Both run through the same
// headless ops the MCP server calls.

import { describe, it, expect } from 'vitest'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { setOccLoader } from '@/kernel/solveLocally'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { measureHeadless, exportFlatDxfHeadless, exportFlatStepHeadless } from '@/drive/headlessOps'
import { stepBytesToShapeWithIdentity } from '@/kernel/occ/stepIo'
import { measureShape } from '@/kernel/occ/measure'
import { parseDxfProfile } from '@/utils/dxfImport'
import {
  L_DOC, fixedFaceQuery, type Dict,
} from '@/kernel/sheet/__fixtures__/trackedParts'

const installed = occInstalled()
const oc = installed ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc !== null && solveBytes !== null

function trackedL(face: string): Dict {
  return {
    ...L_DOC(),
    features: [
      ...(L_DOC().features as Dict[]),
      {
        id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
        sheet_metal_start: { fixed_face: face, k_factor: 0.44 },
      },
    ],
  }
}

describe.skipIf(!ready)('the MCP flat exports (real OCC)', () => {
  it('writes a DXF for a tracked body that the importer reads back', async () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const doc = trackedL(face) as never
    const exported = await exportFlatDxfHeadless(doc, { bodyId: 'body_ex1', partName: 'L' })
    expect(exported?.bytes).not.toBeNull()
    const profile = parseDxfProfile(new TextDecoder().decode(exported!.bytes!), 'mm', { layers: ['OUTLINE'] })
    expect(profile.entities.length).toBeGreaterThan(3)
    expect(profile.layers.OUTLINE).toBe(profile.entities.length)
  }, 240_000)

  it('recognizes an untracked body from a face for dxf_flat', async () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const exported = await exportFlatDxfHeadless(L_DOC() as never, { face, partName: 'L' })
    expect(exported?.bytes).not.toBeNull()
    const text = new TextDecoder().decode(exported!.bytes!)
    expect(text).toContain('2\nOUTLINE\n')
    expect(text).toContain('$INSUNITS\n70\n4\n')
  }, 240_000)

  it('writes a STEP flat whose volume is the flat area times the thickness', async () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const doc = trackedL(face) as never
    const measured = await measureHeadless(doc, { flat: { face } })
    expect(measured?.flat?.ok).toBe(true)
    if (measured?.flat === undefined || !measured.flat.ok) throw new Error('the L must flatten')
    const exported = await exportFlatStepHeadless(doc, {
      bodyId: 'body_ex1', format: 'step', tessellation: 'normal',
    })
    expect(exported?.bytes).not.toBeNull()
    const scope = new DisposeScope()
    try {
      const { shape } = stepBytesToShapeWithIdentity(oc!, scope, exported!.bytes!)
      const volume = measureShape(oc!, scope, shape).volume
      expect(volume).toBeCloseTo(measured.flat.area * measured.flat.thickness, 3)
    } finally {
      scope.dispose()
    }
  }, 240_000)
})
