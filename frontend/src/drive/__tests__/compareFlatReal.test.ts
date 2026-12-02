// @vitest-environment node
//
// `compare` against a reference that states flat measures (phase 5): the L's own
// flat passes, a 1 mm off flat_bbox fails naming that measure, and a document
// with no sheet says so instead of crashing.

import { describe, it, expect } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { setOccLoader } from '@/kernel/solveLocally'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { compareHeadless, measureHeadless } from '@/drive/headlessOps'
import type { TranslationReference } from '@/translations/corpus'
import type { PartDoc } from '@/types/cad'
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

function trackedL(face: string): PartDoc {
  return {
    ...L_DOC(),
    features: [
      ...(L_DOC().features as Dict[]),
      {
        id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
        sheet_metal_start: { fixed_face: face, k_factor: 0.44 },
      },
    ],
  } as PartDoc
}

async function referenceFor(doc: PartDoc, face: string): Promise<TranslationReference> {
  const measured = await measureHeadless(doc, { flat: { face } })
  expect(measured?.flat?.ok).toBe(true)
  if (measured?.flat === undefined || !measured.flat.ok) throw new Error('the L must flatten')
  const measures = measured.measures
  return {
    bodies: measures.bodies,
    volume: measures.volume,
    area: measures.area,
    centroid: measures.centroid ?? [0, 0, 0],
    bbox: measures.bbox ?? [0, 0, 0, 0, 0, 0],
    source: { tool: 'hand', version: '1', file: '-' },
    tolerance: { rel: 1e-4, abs: 0.01 },
    topology: 'report',
    flat_area: measured.flat.area,
    flat_bbox: measured.flat.bbox,
    bend_count: measured.flat.bend_table.length,
    bend_angles: measured.flat.bend_table.map(row => row.angle_deg),
    thickness: measured.flat.thickness,
  }
}

describe.skipIf(!ready)('compare flat measures (real OCC)', () => {
  it('passes against the L\'s own flat', async () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const doc = trackedL(face)
    const reference = await referenceFor(doc, face)
    const result = await compareHeadless(doc, reference)
    expect(result.ok).toBe(true)
    expect(result.pass).toBe(true)
    expect(result.rows.map(row => row.measure)).toEqual(
      expect.arrayContaining(['flat_area', 'flat_bbox', 'bend_count', 'bend_angles', 'thickness']),
    )
  }, 240_000)

  it('fails a 1 mm off flat_bbox and names that measure', async () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const doc = trackedL(face)
    const reference = await referenceFor(doc, face)
    const bbox = reference.flat_bbox!
    const off: TranslationReference = {
      ...reference,
      flat_bbox: [[bbox[0][0], bbox[0][1]], [bbox[1][0] + 1, bbox[1][1]]],
    }
    const result = await compareHeadless(doc, off)
    expect(result.ok).toBe(true)
    expect(result.pass).toBe(false)
    const row = result.rows.find(candidate => candidate.measure === 'flat_bbox')
    expect(row).toBeDefined()
    expect(row?.within).toBe(false)
  }, 240_000)

  it('reports a document with no sheet as a failed flat measure, not a crash', async () => {
    const reference: TranslationReference = {
      bodies: 1,
      volume: 1,
      area: 1,
      centroid: [0, 0, 0],
      bbox: [0, 0, 0, 1, 1, 1],
      source: { tool: 'hand', version: '1', file: '-' },
      tolerance: { rel: 1e-4, abs: 0.01 },
      topology: 'report',
      flat_area: 1,
    }
    const result = await compareHeadless(L_DOC() as PartDoc, reference)
    expect(result.ok).toBe(true)
    expect(result.pass).toBe(false)
    expect(result.error).toMatch(/no sheet body/i)
  }, 240_000)
})
