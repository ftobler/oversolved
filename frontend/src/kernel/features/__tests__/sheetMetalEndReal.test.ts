// @vitest-environment node
//
// End sheet metal end to end (phase 5): a frozen End keeps the flat it had and
// lets later features build; a final End drops it and refuses only when the
// finished body is asked for a flat and is no longer a clean sheet. An End with
// no tracked body, a second End and an End before its start all refuse.

import { beforeEach, describe, it, expect } from 'vitest'
import { DisposeScope } from '@/kernel/occ/disposeScope'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { SharedHarness } from '@/kernel/occ/sharedHarness'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { flattenPart } from '@/kernel/sheet/flatReply'
import { clearFinalFlatNotesForTest } from '@/kernel/sheet/finalFlatNotes'
import {
  PLATE_DOC, flatFaceQuery, lastStore, rectSketch, type Dict,
} from '@/kernel/sheet/__fixtures__/trackedParts'

const installed = occInstalled()
const oc = installed ? await loadOcc() : null
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
const ready = oc !== null && solveBytes !== null

function startFeature(face: string, id = 'sm1'): Dict {
  return {
    id, kind: 'sheet_metal_start', label: 'Convert',
    sheet_metal_start: { fixed_face: face, k_factor: 0.44 },
  }
}

function endFeature(flat: 'frozen' | 'final', id = 'end1', start = '@sm1'): Dict {
  return { id, kind: 'sheet_metal_end', label: 'End', sheet_metal_end: { start, flat } }
}

/** A block grown on the plate's front plane: it merges into the sheet and makes
 *  the finished body 4 mm thick, which the final-body recognizer must refuse. */
const ADD_BLOCK: Dict[] = [
  rectSketch('ska', 10, 10),
  {
    id: 'exa', kind: 'extrude', label: 'Add', sketch: '$ska',
    distance: 4, operation: 'add',
  },
]

/** A 10 x 10 through cut at the plate's corner: the finished body is still a
 *  clean sheet, with a corner removed. */
const CUT_CORNER: Dict[] = [
  rectSketch('skc', 10, 10),
  {
    id: 'exc', kind: 'extrude', label: 'Cut', sketch: '$skc',
    distance: 4, operation: 'cut',
  },
]

function docWith(features: readonly Dict[]): Dict {
  return { features: [...(PLATE_DOC().features as Dict[]), ...features] }
}

function flatten(h: SharedHarness, response: Parameters<typeof lastStore>[0], face: string) {
  const store = lastStore(response)
  const scope = new DisposeScope()
  try {
    return flattenPart(oc!, scope, h.table, store, null, { face })
  } finally {
    scope.dispose()
  }
}

describe.skipIf(!ready)('End sheet metal', () => {
  beforeEach(() => clearFinalFlatNotesForTest())

  it('frozen keeps the flat it had while a later add still builds', () => {
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const h = new SharedHarness(oc!)
    const atEnd = h.run(docWith([startFeature(face), endFeature('frozen')]))
    const frozen = atEnd.sheets?.body_ex1
    expect(frozen?.status).toBe('ended_frozen')
    expect(frozen?.flat).not.toBeNull()

    const after = h.run(docWith([startFeature(face), endFeature('frozen'), ...ADD_BLOCK]))
    expect(h.res(after, 'end1').status).toBe('ok')
    // The add is not a sheet operation any more: tracking ended, so the body
    // builds and the frozen model and flat stay exactly as End left them.
    expect(h.res(after, 'exa').status).toBe('ok')
    const kept = after.sheets?.body_ex1
    expect(kept?.status).toBe('ended_frozen')
    expect(kept?.flat?.area).toBeCloseTo(frozen!.flat!.area, 9)
    expect(kept?.model?.panels).toHaveLength(frozen!.model!.panels.length)
  }, 240_000)

  it('final drops the flat and refuses the request on a body that is no longer a sheet', () => {
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const h = new SharedHarness(oc!)
    const after = h.run(docWith([startFeature(face), endFeature('final'), ...ADD_BLOCK]))
    expect(h.res(after, 'end1').status).toBe('ok')
    expect(h.res(after, 'exa').status).toBe('ok')
    const final = after.sheets?.body_ex1
    expect(final?.status).toBe('ended_final')
    expect(final?.model).toBeNull()
    expect(final?.flat).toBeNull()

    const reply = flatten(h, after, face)
    expect(reply?.ok).toBe(false)
    if (reply === null || reply.ok) throw new Error('the final body must refuse')
    // A recognizer refusal, not the policy sentence: End already removed the
    // sheet from the tracked span.
    expect(reply.refusal.text.length).toBeGreaterThan(0)
    expect(reply.refusal.text).not.toMatch(/not a sheet operation/i)

    // The next build shows the refusal on the End row as the yellow note; the
    // request itself is where it first surfaced.
    const rebuilt = h.run(docWith([startFeature(face), endFeature('final'), ...ADD_BLOCK]))
    const noted = h.res(rebuilt, 'end1') as { sheet_note?: unknown }
    expect(typeof noted.sheet_note).toBe('string')
    expect(String(noted.sheet_note).length).toBeGreaterThan(0)
  }, 240_000)

  it('final on a body that still is a sheet shows a cut made after End', () => {
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const h = new SharedHarness(oc!)
    const atEnd = h.run(docWith([startFeature(face), endFeature('final')]))
    const before = atEnd.sheets?.body_ex1
    expect(before?.status).toBe('ended_final')

    const after = h.run(docWith([startFeature(face), endFeature('final'), ...CUT_CORNER]))
    expect(h.res(after, 'exc').status).toBe('ok')
    const reply = flatten(h, after, face)
    expect(reply?.ok).toBe(true)
    if (reply === null || !reply.ok) throw new Error('the cut plate must still flatten')
    // The request recognized the finished body: the 10 x 10 corner is gone.
    expect(reply.area).toBeLessThan(60 * 40 - 100 + 1)
    expect(reply.panels.length).toBeGreaterThanOrEqual(1)
  }, 240_000)

  it('refuses an End with no tracked sheet, a second End and an End before its start', () => {
    const face = flatFaceQuery(oc!, PLATE_DOC())
    const h = new SharedHarness(oc!)
    const none = h.run(docWith([endFeature('frozen', 'end1', '')]))
    expect(h.res(none, 'end1').status).toBe('exception')
    expect(JSON.stringify(h.res(none, 'end1'))).toMatch(/no sheet is tracked here/i)

    const twice = h.run(docWith([startFeature(face), endFeature('frozen'), endFeature('frozen', 'end2')]))
    expect(h.res(twice, 'end1').status).toBe('ok')
    expect(h.res(twice, 'end2').status).toBe('exception')
    expect(JSON.stringify(h.res(twice, 'end2'))).toMatch(/no sheet from Convert is tracked here/i)

    const before = h.run(docWith([endFeature('frozen'), startFeature(face)]))
    expect(h.res(before, 'end1').status).toBe('exception')
    expect(h.res(before, 'sm1').status).toBe('ok')
  }, 240_000)
})
