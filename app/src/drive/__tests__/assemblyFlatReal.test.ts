// @vitest-environment node
//
// Assembly flat measure (phase 5): a tracked sheet instance flattens from its
// own start, and an `add_step_part` instance with no authored part document
// flattens from a picked face, which is recognized on request. Both are display
// and measurement data only.

import { describe, it, expect } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { setOccLoader } from '@/kernel/solveLocally'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { measureAssemblyFlatHeadless, runAssemblyHeadless, exportFlatStepHeadless } from '@/drive/headlessOps'
import { emptyDriveAssemblyDoc, setMateSolver } from '@/drive/headlessAssembly'
import { PKG_MATE, loadPkgNodeExport } from '@/wasm-kernel/loadPkgNode'
import type { AssemblyDoc, PartDoc, Transform3D } from '@/types/cad'
import {
  L_DOC, fixedFaceQuery, flatFaceQuery, rectSketch, type Dict,
} from '@/kernel/sheet/__fixtures__/trackedParts'

const installed = occInstalled()
const oc = installed ? await loadOcc() : null
const solveBytes = loadSolver()
const mateBytes = loadPkgNodeExport<(input: Uint8Array) => Uint8Array>('solve_mate_bytes', PKG_MATE)
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
if (mateBytes) setMateSolver(mateBytes)
const ready = oc !== null && solveBytes !== null

const IDENTITY: Transform3D = { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }

function trackedL(face: string): PartDoc {
  return {
    ...L_DOC(),
    features: [
      ...(L_DOC().features as Dict[]),
      {
        id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
        sheet_metal_start: { fixed_face: face },
      },
    ],
  } as PartDoc
}

function assemblyWith(handle: string, docId: string): AssemblyDoc {
  const doc = emptyDriveAssemblyDoc()
  doc.features = [
    ...(doc.features ?? []),
    {
      id: `inst_${handle}`, kind: 'part_instance',
      instance: { handle, doc_id: docId, doc_rev: 0, transform: IDENTITY },
    },
  ]
  return doc
}

function twoPartTracked(face: string): PartDoc {
  const base = trackedL(face)
  const features = base.features ?? []
  const start = features.findIndex(feature => feature.kind === 'sheet_metal_start')
  return {
    ...base,
    features: [
      ...features.slice(0, start),
      rectSketch('sk2', 10, 10),
      { id: 'ex2', kind: 'extrude', extrude: { sketch: '@sk2', distance: 5, direction: 'normal', operation: 'new' } },
      ...features.slice(start),
    ],
  } as PartDoc
}

function assemblyWithPart(handle: string, docId: string, partId?: string): AssemblyDoc {
  const doc = emptyDriveAssemblyDoc()
  doc.features = [
    ...(doc.features ?? []),
    {
      id: `inst_${handle}`, kind: 'part_instance',
      instance: {
        handle, doc_id: docId, ...(partId !== undefined && { part_id: partId }),
        doc_rev: 0, transform: IDENTITY,
      },
    },
  ]
  return doc
}

describe.skipIf(!ready)('assembly flat measure (real OCC)', () => {
  it('flattens a tracked instance from its own start', async () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const doc = assemblyWith('bracket', 'L')
    const parts = new Map<string, PartDoc>([['L', trackedL(face)]])
    const result = await measureAssemblyFlatHeadless(doc, parts, { instance: 'bracket' })
    expect(result?.ok).toBe(true)
    expect(result?.instance).toBe('bracket')
    if (result === null || !result.flat.ok) throw new Error('the tracked L must flatten')
    expect(result.flat.area).toBeGreaterThan(0)
    expect(result.flat.bend_table.length).toBe(1)
  }, 240_000)

  it('scopes a two-part sheet document to the selected part without folding the sibling', async () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const doc = twoPartTracked(face)
    const parts = new Map<string, PartDoc>([['L', doc]])
    const sheet = await measureAssemblyFlatHeadless(
      assemblyWithPart('bracket', 'L', 'body_ex1'), parts, { instance: 'bracket' },
    )
    expect(sheet?.ok).toBe(true)
    if (sheet === null || !sheet.flat.ok) throw new Error('the tracked L part must flatten')
    expect(sheet.flat.bend_table.length).toBe(1)

    // The plain sibling has no tracked sheet: without a face it refuses rather
    // than borrowing the sheet part's Convert.
    await expect(measureAssemblyFlatHeadless(
      assemblyWithPart('sibling', 'L', 'body_ex2'), parts, { instance: 'sibling' },
    )).rejects.toThrow(/not a tracked sheet/)
    // And with its own face it flattens only its own box, not the L sibling.
    const siblingFace = flatFaceQuery(oc!, doc, 'body_ex2')
    const sibling = await measureAssemblyFlatHeadless(
      assemblyWithPart('sibling', 'L', 'body_ex2'), parts, { instance: 'sibling', face: siblingFace },
    )
    expect(sibling?.ok).toBe(true)
    if (sibling === null || !sibling.flat.ok) throw new Error('the sibling box must flatten from its face')
    expect(sibling.flat.bend_table).toHaveLength(0)
  }, 240_000)

  it('refuses to flatten an instance whose part has ended its sheet', async () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const ended = trackedL(face)
    ended.features = [
      ...(ended.features ?? []),
      { id: 'end1', kind: 'sheet_metal_end', label: 'End', sheet_metal_end: { start: '@sm1', result: 'bent' } },
    ]
    const doc = assemblyWith('bracket', 'L')
    const parts = new Map<string, PartDoc>([['L', ended]])
    await expect(measureAssemblyFlatHeadless(doc, parts, { instance: 'bracket' }))
      .rejects.toThrow(/not a tracked sheet/)
    await expect(measureAssemblyFlatHeadless(doc, parts, { instance: 'bracket', face }))
      .rejects.toThrow(/not a tracked sheet/)
  }, 240_000)

  it('flattens an add_step_part instance from a picked face', async () => {
    // A foreign flat STEP: the L's flat solid written out, then re-imported as
    // an untracked body. It has no sheet state, so the face is the only way in.
    const trackedFace = fixedFaceQuery(oc!, L_DOC())
    const flatStep = await exportFlatStepHeadless(trackedL(trackedFace) as never, {
      bodyId: 'body_ex1', format: 'step', tessellation: 'normal',
    })
    expect(flatStep?.bytes).not.toBeNull()
    const bytes = flatStep!.bytes!
    const run = await runAssemblyHeadless({
      doc: emptyDriveAssemblyDoc(),
      parts: new Map(),
      steps: [{ mutation: { type: 'add_step_part', handle: 'plate', file: 'plate.step' } }],
      files: new Map([['plate.step', bytes]]),
    })
    const bound = run.binding
    const docId = Object.keys(bound).find(id => id.startsWith('step_'))
    expect(docId).toBeDefined()
    const boundPart = bound[docId!] as PartDoc | undefined
    if (boundPart === undefined) throw new Error('the imported part must be bound')
    const partDoc = {
      // The synthesized import gets a random feature id; pin it so the body id
      // (and therefore the face query) is stable across the test's two builds.
      ...boundPart,
      features: (boundPart.features ?? []).map(feature =>
        feature.kind === 'import_step' ? { ...feature, id: 'imp1' } : feature),
    }
    const files = new Map([['plate.step', bytes]])
    const face = flatFaceQuery(oc!, partDoc as Dict, 'body_imp1', files)
    const parts = new Map(Object.entries(bound))
    parts.set(docId!, partDoc)
    // Keep the instance's part reference in step with the pinned feature id.
    const pinnedDoc: AssemblyDoc = {
      ...run.doc,
      features: (run.doc.features ?? []).map(feature => (
        feature.kind === 'part_instance' && feature.instance?.handle === 'plate'
          ? { ...feature, instance: { ...feature.instance, part_id: 'body_imp1' } }
          : feature
      )),
    }
    const result = await measureAssemblyFlatHeadless(pinnedDoc, parts, {
      instance: 'plate',
      face,
    }, { files })
    const flat = result?.flat
    expect(flat === undefined || flat.ok ? '' : flat.refusal.text).toBe('')
    if (result === null || !result.flat.ok) throw new Error('the imported plate must flatten')
    expect(result.flat.area).toBeGreaterThan(0)
  }, 240_000)
})
