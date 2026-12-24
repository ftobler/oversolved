// @vitest-environment jsdom
// The Dimension tool's insertion flow, as in the part sketcher: element A
// hangs its dimension at the cursor at once, a second element in the same
// view re-infers the pair, an empty click places, and Escape steps back
// before it ends the tool.

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import type { DrawingAnchorResult } from '@/drawing/engine'
import { installDrawingWasm } from '@/drawing/engine'
import { COINCIDENT_REJECT, CONCENTRIC_REJECT, SAME_AXIS_REJECT } from '@/drawing/dimensionPlacement'
import type { DrawingSession } from '@/drawing/session'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import {
  DIMENSION_HANGING_PROMPT,
  DIMENSION_PICK_PROMPT,
  DIMENSION_PICK_SECOND_PROMPT,
  DIMENSION_PLACING_PROMPT,
  LOST_MARK_REJECT,
} from '../useDimensionTool'
import { circleResult, lineResult, mount, newSession, wholeLine } from './dimensionToolFixtures'

const wasm = loadDocWasmNode()

function answers(session: DrawingSession, table: Record<string, DrawingAnchorResult>) {
  session.handle.anchorAt = pick => table[pick] ?? null
}

function dimensions(session: DrawingSession) {
  return session.doc().features.flatMap(feature => feature.kind === 'dimension' ? [feature.dimension] : [])
}

describe('useDimensionTool insertion flow', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it('re-infers a hanging length as an angle for a crossing second edge and places over geometry', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    answers(session, {
      'e:v1:bottom': wholeLine('v1', 'bottom', [100, 100], [200, 100]),
      'e:v1:side': wholeLine('v1', 'side', [100, 100], [100, 50]),
    })
    const preview = vi.spyOn(session, 'preview')
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:bottom', [150, 100]))
    expect(result.current.prompt).toBe(DIMENSION_HANGING_PROMPT)
    act(() => result.current.onTextMove([150, 120]))
    expect(dimensions(session)).toEqual([expect.objectContaining({ kind: 'linear' })])
    expect(dimensions(session)[0]?.b).toBeUndefined()

    act(() => result.current.onAnchorPick('e:v1:side', [100, 70]))
    expect(result.current.mode).toBe(false)
    expect(result.current.prompt).toBe(DIMENSION_PLACING_PROMPT)
    expect(result.current.armedPicks).toEqual(['e:v1:bottom', 'e:v1:side'])
    expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'add_dimension', kind: 'angle',
      a: { ref: 'bottom', role: 'whole' }, b: { ref: 'side', role: 'whole' },
    }))
    expect(dimensions(session)).toHaveLength(1)

    // Moving into each sector around the vertex keeps the one angle preview
    // (the engine picks the sector from the text point); the commit stores the
    // last point shown.
    const begin = vi.spyOn(session, 'beginPreview')
    for (const at of [[130, 70], [70, 70], [70, 130], [130, 130]] as const) {
      act(() => result.current.onTextMove([at[0], at[1]]))
      expect(dimensions(session)[0]?.text_at).toEqual([at[0] - 100, at[1] - 100])
    }
    expect(begin).not.toHaveBeenCalled()
    // With A and B in, the next click places wherever it lands.
    act(() => result.current.onPlace([130, 130]))
    const [placed] = dimensions(session)
    expect(placed?.kind).toBe('angle')
    expect(placed?.text_at).toEqual([30, 30])
    expect(session.history().undo).toHaveLength(undoBefore + 1)
    expect(result.current.placing).toBe(false)
    expect(result.current.prompt).toBe(DIMENSION_PICK_PROMPT)
  })

  it('measures two parallel edges as their aligned distance', () => {
    const session = newSession()
    answers(session, {
      'e:v1:bottom': wholeLine('v1', 'bottom', [100, 100], [200, 100]),
      'e:v1:top': wholeLine('v1', 'top', [100, 150], [200, 150]),
    })
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:bottom', [150, 100]))
    act(() => result.current.onAnchorPick('e:v1:top', [150, 150]))
    act(() => result.current.onTextMove([230, 125]))
    act(() => result.current.onPlace([230, 125]))
    expect(dimensions(session)).toEqual([expect.objectContaining({
      kind: 'aligned', a: { ref: 'bottom', role: 'whole' }, b: { ref: 'top', role: 'whole' },
    })])
  })

  it('waits after a point, then hangs the point pair by region and places it', () => {
    const session = newSession()
    const vertex = (ref: string, at: [number, number]) =>
      lineResult('v1', ref, at, [100, 100], { anchor: { ref, role: 'vertex' }, shape: 'point' })
    answers(session, { 'v:v1:p': vertex('p', [100, 100]), 'v:v1:q': vertex('q', [200, 160]) })
    const begin = vi.spyOn(session, 'beginPreview')
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('v:v1:p', [100, 100]))
    expect(result.current.placing).toBe(false)
    expect(result.current.prompt).toBe(DIMENSION_PICK_SECOND_PROMPT)
    act(() => result.current.onTextMove([150, 200]))
    // An empty click with nothing hanging is ignored and keeps the point.
    act(() => result.current.onAnchorPick(null, [150, 200]))
    expect(begin).not.toHaveBeenCalled()
    expect(result.current.mode).toBe(true)
    expect(result.current.armedPicks).toEqual(['v:v1:p'])

    act(() => result.current.onAnchorPick('v:v1:q', [200, 160]))
    act(() => result.current.onTextMove([150, 200]))
    expect(dimensions(session)[0]).toEqual(expect.objectContaining({ kind: 'linear', along: [1, 0, 0] }))
    act(() => result.current.onTextMove([240, 130]))
    expect(dimensions(session)[0]).toEqual(expect.objectContaining({ kind: 'linear', along: [0, 1, 0] }))
    act(() => result.current.onTextMove([240, 220]))
    expect(dimensions(session)[0]).toEqual(expect.objectContaining({ kind: 'aligned' }))
    act(() => result.current.onPlace([240, 220]))
    expect(dimensions(session)).toEqual([expect.objectContaining({
      kind: 'aligned', a: { ref: 'p', role: 'vertex' }, b: { ref: 'q', role: 'vertex' },
    })])
  })

  it('reads the same element picked twice as that element alone', () => {
    const session = newSession()
    answers(session, { 'e:v1:bottom': wholeLine('v1', 'bottom', [100, 100], [200, 100]) })
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:bottom', [150, 100]))
    act(() => result.current.onAnchorPick('e:v1:bottom', [160, 100]))
    act(() => result.current.onTextMove([150, 80]))
    act(() => result.current.onPlace([150, 80]))
    const [placed] = dimensions(session)
    expect(placed).toEqual(expect.objectContaining({ kind: 'linear', a: { ref: 'bottom', role: 'whole' } }))
    expect(placed?.b).toBeUndefined()
  })

  it('takes a face-on circle radial over it, linear along x above it and along y beside it', () => {
    const session = newSession()
    answers(session, { 'e:v1:hole': circleResult('v1', 'hole', [150, 150], 10) })
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:hole', [160, 150]))
    expect(dimensions(session)[0]).toEqual(expect.objectContaining({ kind: 'diameter' }))
    expect(dimensions(session)[0]?.along).toBeUndefined()
    act(() => result.current.onTextMove([152, 175]))
    expect(dimensions(session)[0]).toEqual(expect.objectContaining({ kind: 'diameter', along: [1, 0, 0] }))
    act(() => result.current.onTextMove([175, 152]))
    expect(dimensions(session)[0]).toEqual(expect.objectContaining({ kind: 'diameter', along: [0, 1, 0] }))
    act(() => result.current.onTextMove([175, 175]))
    expect(dimensions(session)[0]?.along).toBeUndefined()
    act(() => result.current.onTextMove([140, 120]))
    // The click commits exactly what the last preview showed.
    act(() => result.current.onAnchorPick(null, [140, 120]))
    expect(dimensions(session)).toEqual([expect.objectContaining({ kind: 'diameter', along: [1, 0, 0] })])
  })

  it('refuses a concentric second circle and a pick in another view, keeping A hanging', () => {
    const session = newSession()
    answers(session, {
      'e:v1:hole': circleResult('v1', 'hole', [150, 150], 10),
      'e:v1:bore': circleResult('v1', 'bore', [150, 150], 4),
      'e:v2:edge': wholeLine('v2', 'edge', [300, 100], [360, 100]),
    })
    const { result, reject } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:hole', [160, 150]))
    act(() => result.current.onAnchorPick('e:v1:bore', [154, 150]))
    expect(reject).toHaveBeenLastCalledWith(CONCENTRIC_REJECT)
    act(() => result.current.onAnchorPick('e:v2:edge', [330, 100]))
    expect(reject).toHaveBeenLastCalledWith('A dimension stays in one view: pick in Base view 1.')
    expect(result.current.armedPicks).toEqual(['e:v1:hole'])
    expect(result.current.placing).toBe(true)
    expect(dimensions(session)).toEqual([expect.objectContaining({ kind: 'diameter' })])
    expect(dimensions(session)[0]?.b).toBeUndefined()
  })

  it('places a hanging dimension on a click over something no dimension anchors to', () => {
    const session = newSession()
    answers(session, { 'e:v1:bottom': wholeLine('v1', 'bottom', [100, 100], [200, 100]) })
    const { result, reject } = mount(session)

    act(() => result.current.start())
    // With nothing picked the same click is refused.
    act(() => result.current.onAnchorPick('t:s1:title', [150, 80]))
    expect(reject).toHaveBeenCalledWith('That element cannot be dimensioned.')
    act(() => result.current.onAnchorPick('e:v1:bottom', [150, 100]))
    act(() => result.current.onAnchorPick('t:s1:title', [150, 80]))
    expect(session.history().undo.at(-1)).toBe('add dimension')
    expect(dimensions(session)).toEqual([expect.objectContaining({ kind: 'linear', text_at: [50, -20] })])
  })

  it('drops the picks and the preview on the first Escape and ends the tool on the next', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    answers(session, { 'e:v1:bottom': wholeLine('v1', 'bottom', [100, 100], [200, 100]) })
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:bottom', [150, 100]))
    expect(dimensions(session)).toHaveLength(1)
    let stepped = false
    act(() => { stepped = result.current.escape() })
    expect(stepped).toBe(true)
    expect(dimensions(session)).toHaveLength(0)
    expect(result.current.armedPicks).toEqual([])
    expect(result.current.placing).toBe(false)
    expect(result.current.mode).toBe(true)
    expect(result.current.prompt).toBe(DIMENSION_PICK_PROMPT)

    // Nothing left to drop: the page's cancel ends the tool.
    act(() => { stepped = result.current.escape() })
    expect(stepped).toBe(false)
    act(() => { result.current.cancel() })
    expect(result.current.active).toBe(false)
    expect(session.history().undo).toHaveLength(undoBefore)
  })

  it('names the hanging preview as the pick clicks go through, and only while it hangs', () => {
    const session = newSession()
    answers(session, { 'e:v1:bottom': wholeLine('v1', 'bottom', [100, 100], [200, 100]) })
    const { result } = mount(session)

    act(() => result.current.start())
    expect(result.current.previewPick).toBeNull()
    act(() => result.current.onAnchorPick('e:v1:bottom', [150, 100]))
    const [hanging] = session.doc().features.filter(feature => feature.kind === 'dimension')
    expect(result.current.previewPick).toBe(`d:${hanging?.id}`)
    act(() => { result.current.escape() })
    expect(result.current.previewPick).toBeNull()
  })

  it('keeps A hanging when the engine refuses the dimension a second pick names', () => {
    const session = newSession()
    answers(session, {
      'e:v1:bottom': wholeLine('v1', 'bottom', [100, 100], [200, 100]),
      'e:v1:side': wholeLine('v1', 'side', [100, 100], [100, 50]),
    })
    const { result, reject } = mount(session)
    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:bottom', [150, 100]))
    const real = session.preview.bind(session)
    vi.spyOn(session, 'preview').mockImplementation(mutation => {
      const { type, b } = mutation as { type?: string; b?: unknown }
      return type === 'add_dimension' && b !== undefined
        ? { ok: false, code: 'refused', message: 'refused by the engine' }
        : real(mutation)
    })

    act(() => result.current.onAnchorPick('e:v1:side', [100, 70]))
    expect(reject).toHaveBeenCalledWith('refused by the engine')
    expect(result.current.armedPicks).toEqual(['e:v1:bottom'])
    expect(result.current.prompt).toBe(DIMENSION_HANGING_PROMPT)
    // A's length comes back on the next move.
    act(() => result.current.onTextMove([150, 120]))
    expect(dimensions(session)).toEqual([expect.objectContaining({ kind: 'linear' })])
  })

  // Centre marks the canvas offers as `m:<id>`, each with its status.
  function marks(session: DrawingSession, status: Record<string, 'ok' | 'pending' | 'error'>) {
    session.handle.pickInfo = pick => pick.startsWith('m:')
      ? { kind: 'centre_mark', feature: pick.slice(2), view: 'v1' }
      : null
    session.handle.centreMarks = () => Object.entries(status).map(([id, state]) => ({ id, view: 'v1', status: state }))
  }

  it('takes a centre mark as the second element instead of placing on it', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    marks(session, { m1: 'ok' })
    answers(session, {
      'e:v1:bottom': wholeLine('v1', 'bottom', [100, 100], [200, 100]),
      'm:m1': lineResult('v1', '?older', [150, 130], [100, 100], {
        anchor: { ref: '?older', role: 'center' }, shape: 'point',
      }),
    })
    const { result, seedAnchors } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorHover('m:m1', [150, 130]))
    expect(result.current.anchorHover?.pick).toBe('m:m1')
    act(() => result.current.onAnchorPick('e:v1:bottom', [150, 100]))
    act(() => result.current.onAnchorPick('m:m1', [150, 130]))
    expect(result.current.prompt).toBe(DIMENSION_PLACING_PROMPT)
    expect(result.current.armedPicks).toEqual(['e:v1:bottom', 'm:m1'])
    expect(session.history().undo).toHaveLength(undoBefore)
    // The mark's reference keeps the answer it has; only the fresh edge pick
    // is seeded.
    expect(seedAnchors.mock.calls).toEqual([['v1', { ref: 'bottom', role: 'whole' }]])

    act(() => result.current.onPlace([170, 115]))
    expect(dimensions(session)).toEqual([expect.objectContaining({
      kind: 'aligned', a: { ref: 'bottom', role: 'whole' }, b: { ref: '?older', role: 'center' },
    })])
    expect(session.history().undo).toHaveLength(undoBefore + 1)
  })

  // The cross covers much of a small hole, so its arms are where a diameter's
  // text goes.
  for (const [shape, kind] of [['circle', 'diameter'], ['arc', 'radius']] as const) {
    it(`places a hanging ${kind} on a click on the mark of its own ${shape}`, () => {
      const session = newSession()
      const undoBefore = session.history().undo.length
      marks(session, { m1: 'ok' })
      answers(session, {
        'e:v1:rim': { ...circleResult('v1', 'rim', [150, 150], 10), shape },
        'm:m1': lineResult('v1', 'rim', [150, 150], [100, 100], {
          anchor: { ref: 'rim', role: 'center' }, shape: 'point',
        }),
      })
      const { result, reject } = mount(session)

      act(() => result.current.start())
      act(() => result.current.onAnchorPick('e:v1:rim', [160, 150]))
      act(() => result.current.onAnchorPick('m:m1', [154, 150]))
      expect(reject).not.toHaveBeenCalled()
      const [placed] = dimensions(session)
      expect(placed).toEqual(expect.objectContaining({ kind, a: { ref: 'rim', role: 'whole' }, text_at: [54, 50] }))
      expect(placed?.b).toBeUndefined()
      expect(session.history().undo).toHaveLength(undoBefore + 1)
      expect(result.current.prompt).toBe(DIMENSION_PICK_PROMPT)
    })
  }

  it('still refuses a mark on the point it was picked with', () => {
    const session = newSession()
    marks(session, { m1: 'ok' })
    const centre = lineResult('v1', 'rim', [150, 150], [100, 100], {
      anchor: { ref: 'rim', role: 'center' }, shape: 'point',
    })
    answers(session, { 'e:v1:rim': centre, 'm:m1': centre })
    const { result, reject } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:rim', [150, 150]))
    act(() => result.current.onAnchorPick('m:m1', [154, 150]))
    expect(reject).toHaveBeenCalledWith(COINCIDENT_REJECT)
    expect(dimensions(session)).toEqual([])
    expect(result.current.armedPicks).toEqual(['e:v1:rim'])
  })

  it('waits after a centre line and measures to a second one', () => {
    const session = newSession()
    marks(session, { m1: 'ok', m2: 'ok' })
    const centreLine = (ref: string, x: number): DrawingAnchorResult => ({
      anchor: { ref, role: 'axis' }, view: 'v1', source: 'part-1', generation: 'g1',
      shape: 'axis', span: [[x, 100], [x, 150]], origin: [100, 100],
    })
    answers(session, { 'm:m1': centreLine('left', 100), 'm:m2': centreLine('right', 140) })
    const { result, reject } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('m:m1', [100, 120]))
    expect(result.current.prompt).toBe(DIMENSION_PICK_SECOND_PROMPT)
    act(() => result.current.onAnchorPick('m:m1', [100, 140]))
    expect(reject).toHaveBeenCalledWith(SAME_AXIS_REJECT)
    expect(result.current.armedPicks).toEqual(['m:m1'])
    act(() => result.current.onAnchorPick('m:m2', [140, 120]))
    act(() => result.current.onPlace([120, 170]))
    expect(dimensions(session)).toEqual([expect.objectContaining({
      kind: 'aligned', a: { ref: 'left', role: 'axis' }, b: { ref: 'right', role: 'axis' },
    })])
  })

  it('says that a centre mark is lost, first or second, and places nothing', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    marks(session, { lost: 'error', waiting: 'pending' })
    answers(session, { 'e:v1:bottom': wholeLine('v1', 'bottom', [100, 100], [200, 100]) })
    const { result, reject } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('m:waiting', [150, 130]))
    expect(reject).toHaveBeenLastCalledWith('That element cannot be dimensioned.')
    act(() => result.current.onAnchorPick('m:lost', [150, 130]))
    expect(reject).toHaveBeenLastCalledWith(LOST_MARK_REJECT)
    act(() => result.current.onAnchorPick('e:v1:bottom', [150, 100]))
    act(() => result.current.onAnchorPick('m:lost', [150, 130]))
    expect(reject).toHaveBeenCalledTimes(3)
    expect(result.current.armedPicks).toEqual(['e:v1:bottom'])
    expect(result.current.prompt).toBe(DIMENSION_HANGING_PROMPT)
    expect(session.history().undo).toHaveLength(undoBefore)
  })
})
