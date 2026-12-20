// @vitest-environment node
//
// Convert end to end through the real build: a plate becomes one panel, an L
// one bend, a wrong entered thickness refuses, a second Convert refuses, and a
// K change re-recognizes without re-seating the body (spine K7: the mesh and the
// body result do not move, the flat does).

import { describe, it, expect } from 'vitest'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { solveSheetMetalStart } from '@/kernel/features/sheetMetalStart'
import { flattenPart } from '@/kernel/sheet/flatReply'
import {
  PLATE_DOC, L_DOC, flatFaceQuery, fixedFaceQuery, lastStore, type Dict,
} from '@/kernel/sheet/__fixtures__/trackedParts'

const installed = occInstalled()
const oc = installed ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc !== null && solveBytes !== null

function startFeature(
  fixedFace: string,
  id = 'sm1',
  extra: Dict = {},
  view?: 'folded' | 'flat',
): Dict {
  return {
    id, kind: 'sheet_metal_start', label: 'Convert',
    ...(view !== undefined && { sheet_view: view }),
    sheet_metal_start: { fixed_face: fixedFace, ...extra },
  }
}

function withStart(doc: Dict, start: Dict): Dict {
  return { ...doc, features: [...(doc.features as unknown[]), start] }
}

describe.skipIf(!ready)('Convert through the real build', () => {
  it('turns a plate into one panel', () => {
    const h = new SharedHarness(oc!)
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const response = h.run(withStart(PLATE_DOC(), startFeature(face)))
    const sheet = response.sheets?.body_ex1
    expect(sheet).toBeDefined()
    expect(sheet!.status).toBe('tracked')
    expect(sheet!.model!.panels).toHaveLength(1)
    expect(sheet!.model!.bends).toHaveLength(0)
    expect(sheet!.model!.thickness).toBeCloseTo(2, 6)
    expect(h.res(response, 'sm1').status).toBe('ok')
  }, 240_000)

  it('turns an L into two panels and one bend', () => {
    const h = new SharedHarness(oc!)
    const face = fixedFaceQuery(oc!, L_DOC())
    const response = h.run(withStart(L_DOC(), startFeature(face)))
    const sheet = response.sheets?.body_ex1
    expect(sheet, JSON.stringify(h.res(response, 'sm1'))).toBeDefined()
    expect(sheet!.model!.panels).toHaveLength(2)
    expect(sheet!.model!.bends).toHaveLength(1)
    expect(sheet!.flat!.bend_table).toHaveLength(1)
  }, 240_000)

  it('refuses an entered thickness that disagrees with the solid', () => {
    const h = new SharedHarness(oc!)
    const face = fixedFaceQuery(oc!, L_DOC())
    const response = h.run(withStart(L_DOC(), startFeature(face, 'sm1', { thickness: 3 })))
    const row = h.res(response, 'sm1')
    expect(row.status).toBe('exception')
    expect(String(row.exception)).toContain('not one thickness')
    expect(response.sheets?.body_ex1).toBeUndefined()
  }, 240_000)

  it('refuses a second Convert on the same body', () => {
    const h = new SharedHarness(oc!)
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const doc = withStart(withStart(PLATE_DOC(), startFeature(face)), startFeature(face, 'sm2'))
    const response = h.run(doc)
    const row = h.res(response, 'sm2')
    expect(row.status).toBe('exception')
    expect(String(row.exception)).toContain('already a sheet since Convert')
  }, 240_000)

  it('refuses a rip target that names no edge or bend face', () => {
    const h = new SharedHarness(oc!)
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const response = h.run(withStart(PLATE_DOC(), startFeature(face, 'sm1', {
      rips: { targets: ['@body_ex1/edge/0'], gap: 0.2, relief: 'round' },
    })))
    expect(String(h.res(response, 'sm1').exception)).toContain('names no edge or bend face')
    expect(lastStore(response).body_ex1.sheet).toBeUndefined()
  }, 240_000)

  it('refuses a fixed face with no stable name', () => {
    const h = new SharedHarness(oc!)
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const response = h.run(PLATE_DOC())
    const partRecord = lastStore(response).body_ex1
    // The real body, with every construction name stripped: the query resolves
    // by ancestry but cannot carry identity, which is the refusal Convert must
    // state.
    const unnamed = { ...partRecord, face_uuids: (partRecord.face_uuids ?? []).map(() => null) }
    const scope = new DisposeScope()
    const store = { body_ex1: unnamed }
    expect(() => solveSheetMetalStart(
      oc!, scope, h.table,
      { id: 'sm1', kind: 'sheet_metal_start', sheet_metal_start: { fixed_face: face } },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a repository is unused by the leaf
      {} as any, store, {},
    )).toThrow('this face has no stable name; pick another')
    scope.dispose()
  }, 240_000)

  it('re-recognizes on a K change without re-seating the body', () => {
    const h = new SharedHarness(oc!)
    const face = fixedFaceQuery(oc!, L_DOC())
    const first = h.run(withStart(L_DOC(), startFeature(face)))
    const area50 = first.sheets!.body_ex1.flat!.area
    const mesh50 = (first.bodies.body_ex1 as { mesh?: unknown }).mesh
    expect(first.sheets!.body_ex1.model!.k_factor).toBeCloseTo(0.5, 9)

    const second = h.run(withStart(L_DOC(), startFeature(face, 'sm1', { k_factor: 0.3 })), {
      prevState: first._build_state,
    })
    const area30 = second.sheets!.body_ex1.flat!.area
    expect(area30).not.toBeCloseTo(area50, 6)
    // The body was not re-seated: the render result is the reused mesh object,
    // and the sheet is this build's model rather than a stale one.
    expect((second.bodies.body_ex1 as { mesh?: unknown }).mesh).toBe(mesh50)
    expect(second.sheets!.body_ex1.model!.k_factor).toBeCloseTo(0.3, 9)
    expect(h.lastSolved).toEqual(['sm1'])
  }, 240_000)

  it('returns the tracked model for measure flat, not a second recognition', () => {
    const h = new SharedHarness(oc!)
    const face = fixedFaceQuery(oc!, L_DOC())
    const response = h.run(withStart(L_DOC(), startFeature(face)))
    const scope = new DisposeScope()
    const flat = flattenPart(oc!, scope, h.table, lastStore(response), null, { face, k: 0.44 })
    scope.dispose()
    expect(flat).not.toBeNull()
    expect(flat!.ok).toBe(true)
    if (!flat!.ok) throw new Error('unreachable')
    expect(flat!.k).toBeCloseTo(0.5, 9)
  }, 240_000)

  it('evaluates a thickness expression naming a variable', () => {
    const h = new SharedHarness(oc!)
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const base = PLATE_DOC()
    const doc = withStart({
      ...base,
      features: [
        ...(base.features as Dict[]),
        { id: 'v_wall', kind: 'variable', label: 'wall', variable: { expression: '2' } },
      ],
    }, startFeature(face, 'sm1', { thickness: 'wall' }))
    const response = h.run(doc)
    expect(h.res(response, 'sm1'), JSON.stringify(h.res(response, 'sm1'))).toMatchObject({ status: 'ok' })
    expect(response.sheets?.body_ex1.status).toBe('tracked')
    expect(response.sheets?.body_ex1.model?.thickness).toBeCloseTo(2, 6)
  }, 240_000)

  it('refuses a bad thickness expression with the evaluator message', () => {
    const h = new SharedHarness(oc!)
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const response = h.run(withStart(PLATE_DOC(), startFeature(face, 'sm1', { thickness: '2+*' })))
    const row = h.res(response, 'sm1')
    expect(row.status).not.toBe('ok')
    expect(String(row.exception)).toContain('Cannot evaluate "2+*"')
    expect(String(row.exception)).not.toContain('must be a number')
  }, 240_000)

  it('treats a view toggle as volatile: no feature re-solves', () => {
    const h = new SharedHarness(oc!)
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const first = h.run(withStart(PLATE_DOC(), startFeature(face)))
    // A no-op rebuild establishes the clean-prefix cache this test toggles
    // against (the very first run has nothing to restore).
    h.run(withStart(PLATE_DOC(), startFeature(face)), { prevState: first._build_state })
    const toggled = h.run(withStart(PLATE_DOC(), startFeature(face, 'sm1', {}, 'flat')), {
      prevState: first._build_state,
    })
    expect(h.lastSolved).toEqual([])
    expect(toggled.sheets?.body_ex1.model!.panels).toHaveLength(1)
  }, 240_000)
})
