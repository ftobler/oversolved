// @vitest-environment node
//
// The view toggle is a volatile document field: a build still runs, finds the
// whole document clean and re-solves no leaf. That is the measured choice this
// phase pinned (the alternative, filtering volatile-only changes out of the
// solve trigger, would assert "no build requested"). The undo half proves the
// doc and the render selection revert through the ordinary mutation path.

import { describe, expect, it } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { L_DOC, fixedFaceQuery, type Dict } from '@/kernel/sheet/__fixtures__/trackedParts'
import { sheetViewOf } from '@/utils/sheetView'
import { createDocSession, type EditorFacts } from '@/session/DocSession'
import type { DirtyFacts } from '@/session/dirty'
import { createFakeSolveScheduler } from '@/session/__tests__/fakeSolveScheduler'
import type { PartDoc, SheetView, SketchData } from '@/types/cad'

const oc = occInstalled() ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}

function trackedDoc(face: string, view?: SheetView): Dict {
  return {
    version: 1,
    kind: 'part',
    features: [
      ...(L_DOC().features as Dict[]),
      {
        id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
        ...(view !== undefined && { sheet_view: view }),
        sheet_metal_start: { fixed_face: face, k_factor: 0.44 },
      },
    ],
  }
}

describe.skipIf(!oc || !solveBytes)('the view toggle is volatile (real kernel)', () => {
  it('a view-only change re-solves no leaf', () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const harness = new SharedHarness(oc!)
    try {
      const first = harness.run(trackedDoc(face))
      expect(harness.lastSolved).toContain('sm1')
      const partId = Object.keys(first.sheets ?? {})[0]
      expect(partId).toBeDefined()
      const firstPart = first.bodies[partId] as Record<string, unknown>

      const second = harness.run(trackedDoc(face, 'flat'), { prevState: first._build_state })
      // The measured decision: the build found a clean prefix, so the toggle
      // costs no leaf solve (and mesh reuse keeps the folded mesh too).
      expect(harness.lastSolved).toEqual([])
      expect((second.bodies[partId] as Record<string, unknown>).mesh).toBe(firstPart.mesh)
      expect(second.sheets?.[partId]?.status).toBe('tracked')
    } finally {
      harness.table.disposeAll()
    }
  }, 120_000)
})

describe('the view toggle undo', () => {
  function harness() {
    const doc: PartDoc = {
      version: 1,
      kind: 'part',
      features: [{
        id: 'sm1',
        kind: 'sheet_metal_start',
        label: 'Convert',
        sheet_metal_start: { fixed_face: '', k_factor: 0.44 },
      }],
    } as unknown as PartDoc
    const cell = { current: doc as PartDoc | null }
    const facts: EditorFacts = { editingFeatureId: null, rollbackPosition: null }
    const dirty: DirtyFacts = { dirty: false, saves: 0, savedHash: null }
    const results = { current: {} as Record<string, SketchData> }
    const session = createDocSession({
      cloneDoc: source => structuredClone(source),
      doc: { get: () => cell.current, set: next => { cell.current = next } },
      solve: createFakeSolveScheduler<PartDoc>(),
      solveResults: { get: () => results.current, set: next => { results.current = next } },
      editorFacts: () => facts,
      dirtyFacts: () => dirty,
    })
    return { session, cell }
  }

  const viewOf = (doc: PartDoc | null): SheetView | undefined => {
    const feature = doc?.features?.find(f => f.id === 'sm1')
    return feature !== undefined && feature.kind === 'sheet_metal_start' ? feature.sheet_view : undefined
  }
  const renderView = (doc: PartDoc | null): string => sheetViewOf(
    (doc?.features ?? []).map(f => ({ id: f.id, kind: f.kind, sheet_view: (f as { sheet_view?: string }).sheet_view })),
    { body1: {} },
    { body1: { start: 'sm1', status: 'tracked' } },
  ).body1

  it('undo reverts the document field and the render selection together', () => {
    const { session, cell } = harness()
    expect(renderView(cell.current)).toBe('folded')
    expect(session.execute({ type: 'set_sheet_view', featureId: 'sm1', view: 'flat' }).ok).toBe(true)
    expect(viewOf(cell.current)).toBe('flat')
    expect(renderView(cell.current)).toBe('flat')

    session.undo()
    expect(viewOf(cell.current)).toBeUndefined()
    expect(renderView(cell.current)).toBe('folded')

    session.redo()
    expect(viewOf(cell.current)).toBe('flat')
    expect(renderView(cell.current)).toBe('flat')
  })

  it('a second toggle is its own undo step and returns to folded', () => {
    const { session, cell } = harness()
    session.execute({ type: 'set_sheet_view', featureId: 'sm1', view: 'flat' })
    session.execute({ type: 'set_sheet_view', featureId: 'sm1', view: 'folded' })
    expect(renderView(cell.current)).toBe('folded')
    session.undo()
    expect(renderView(cell.current)).toBe('flat')
    session.undo()
    expect(renderView(cell.current)).toBe('folded')
  })
})
