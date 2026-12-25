// @vitest-environment node
//
// Regression for bugreports/20261214_1207_rebuild_error.md: editing sketch 1's
// 18 mm dimension to 19 mm in the sketch editor and confirming showed sketch 5
// red ("the plane pick, Face of sketch 3, no longer resolves") until a manual
// rebuild. The app solve sequence is a full solve at 18, the rolled-back edit
// solve to sketch 1 at 19 while the editor is open, then the full exit solve.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { loadOcc } from '../occ/loadOcc'
import { solveLocally, setSolveLocalsForTest } from '../solveLocally'
import { setSketchSolver, resetSketchSolver } from '../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { partSpecFromText } from '@/utils/partExport'
import { applySolveToDoc, partSolvePayload } from '@/drive/solveWriteBack'
import { BUILTIN_FEATURE_IDS } from '@/utils/builtins'
import type { PartDoc } from '@/types/cad'
import { yieldToEventLoop } from '@/testing/yieldToEventLoop'

const oc = await loadOcc()
const solveBytes = loadSolver()

const SKETCH_ID = '10EG8FjjLI8pRDRhKB2YVkeM'
const LENGTH_CONSTRAINT_ID = 'c_length_LSzm3jMM'
const DOC_ID = 'kiste-sketch-edit-exit'
const LAST_CHAMFER_ID = 'DnQT5h29HpBIJAwl3iEN8GSg'

function recipe(): string {
  return readFileSync(
    new URL('../../../regressions/kiste-sketch-edit-exit/recipe.yaml', import.meta.url),
    'utf8',
  )
}

/** Set sketch 1's length dimension to `value`, the edit the user made. */
function withLength(doc: PartDoc, value: number): PartDoc {
  const features = (doc.features ?? []).map((feature) => {
    if (feature.id !== SKETCH_ID || feature.kind !== 'sketch') return feature
    return {
      ...feature,
      constraints: (feature.constraints ?? []).map(constraint =>
        constraint.id === LENGTH_CONSTRAINT_ID ? { ...constraint, value } : constraint),
    }
  })
  return { ...doc, features }
}

/** Every feature row the user would see as an error or warning. */
function problems(response: NonNullable<Awaited<ReturnType<typeof solveLocally>>>): string[] {
  const out: string[] = []
  for (const [id, value] of Object.entries(response.result)) {
    if (BUILTIN_FEATURE_IDS.has(id)) continue
    const row = value as { status?: string; exception?: string; solver_warning?: string }
    if (row.status === 'exception' || row.status === 'partial') out.push(`${id}: status ${row.status}`)
    if (typeof row.exception === 'string' && row.exception !== '') out.push(`${id}: ${row.exception}`)
    if (typeof row.solver_warning === 'string' && row.solver_warning !== '') {
      out.push(`${id}: ${row.solver_warning}`)
    }
  }
  return out
}

describe.skipIf(!oc || !solveBytes)('sketch edit exit rebuild (real OCC + Rust solver)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes)
    setSolveLocalsForTest(async () => oc)
  })

  afterAll(() => {
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  it('exits the sketch 1 edit at 19 with one chamfer to repick and a fresh-equivalent result', async () => {
    const loaded = partSpecFromText(recipe()) as unknown as PartDoc
    const initialPayload = partSolvePayload(loaded, DOC_ID)
    const at18 = await solveLocally(initialPayload, { rollbackPosition: initialPayload.rollback_position })
    expect(at18).not.toBeNull()
    expect(problems(at18!)).toEqual([])
    let doc = applySolveToDoc(loaded, at18!).doc
    await yieldToEventLoop()

    // What the editor sends while sketch 1 is open: the feature list sliced to
    // the edited sketch and the rollback pinned at it, with no pick boundary
    // (computePickBoundary returns null for a sketch).
    doc = withLength(doc, 19)
    const editablePayload = partSolvePayload(doc, DOC_ID)
    const editFeatures = (editablePayload.features as Array<Record<string, unknown>>)
      .filter(feature => !BUILTIN_FEATURE_IDS.has(String(feature.id)))
      .slice(0, 1)
    const editPayload = {
      ...editablePayload,
      features: editFeatures,
      rollback_position: 1,
      is_preview: true,
    }
    const edit = await solveLocally(editPayload, { rollbackPosition: 1, pickBoundary: null })
    expect(edit).not.toBeNull()
    expect((edit!.result[SKETCH_ID] as { status?: string }).status).toBe('fully_constrained')
    doc = applySolveToDoc(doc, edit!).doc
    await yieldToEventLoop()

    // OK in the editor: the full exit solve over the whole stack.
    const exitPayload = partSolvePayload(doc, DOC_ID)
    const exit = await solveLocally(exitPayload, { rollbackPosition: exitPayload.rollback_position })
    expect(exit).not.toBeNull()
    // At 19 mm the pattern copy's wall lands exactly on the body's outer wall
    // (21 - 9.5 = 11.5), the two merge under one name, and the wall piece beside
    // them is named anew. The last chamfer picked an edge of that piece, so it goes
    // red: a cut piece answers for its pick only while its surroundings hold.
    expect(problems(exit!)).toEqual([
      `${LAST_CHAMFER_ID}: status exception`,
      `${LAST_CHAMFER_ID}: chamfer: no edges resolved`,
    ])
    await yieldToEventLoop()

    // Ask the settled exit stack for its incremental validation against a fresh
    // build in a second call: the solve is now cached, so this validates the
    // same exit result without one synchronous block outlasting the stall watch.
    const validated = await solveLocally(exitPayload, {
      rollbackPosition: exitPayload.rollback_position,
      validate: true,
    })
    expect(validated).not.toBeNull()
    expect(validated!._validation).toMatchObject({ passed: true, diffs: {} })
  }, 240_000)
})
