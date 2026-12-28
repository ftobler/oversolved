// @vitest-environment jsdom
// Dragging the label beside a detail's circle over the real engine: what it
// stores, and that nothing else of the detail changes.

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import type { DetailViewDef } from '@/types/generated/drawing'
import { useDetailLabelDrag } from '../useDetailLabelDrag'

type P = [number, number]

function setup() {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [120, 180], scale: [2, 1],
  })
  session.execute({
    type: 'add_detail_view', id: 'd1', parent: '@v1', center: [0, 0], radius: 5,
    scale: [5, 1], sheet: '@s1', at: [300, 180],
  })
  const options = { session, closeEdit: vi.fn(), select: vi.fn(), reject: vi.fn() }
  const { result } = renderHook(() => useDetailLabelDrag(options))
  return { session, options, hook: () => result.current }
}

function detail(session: DrawingSession): DetailViewDef {
  const feature = session.doc().features.find(row => row.id === 'd1')
  if (feature?.kind !== 'detail_view') throw new Error('no detail')
  return feature.detail_view
}

const at = (session: DrawingSession, pick: string): P => session.handle.pickInfo(pick)!.at!

beforeAll(() => { installDrawingWasm(loadDocWasmNode()) })

describe('useDetailLabelDrag', () => {
  it.each<[string, P, number, number]>([
    ['above', [0, 25], 90, 15],
    ['lower left', [-30, -40], -126.869897, 40],
    ['inside the circle', [6, 0], 0, -4],
    ['on the middle', [0, 0], 0, -10],
  ])('stores a drop %s as an angle and a gap, in one undo entry', (_name, [dx, dy], angle, gap) => {
    const { session, options, hook } = setup()
    const before = detail(session)
    const steps = session.handle.history().undo.length
    const middle = at(session, 'dc:d1')
    act(() => hook().onDragStart('d1'))
    act(() => hook().onDragMove([middle[0] + 90, middle[1] + 3]))
    act(() => hook().onDragMove([middle[0] + dx, middle[1] + dy]))
    act(() => hook().onDragEnd(true))
    expect(detail(session)).toEqual({
      ...before, circle_label: { angle: expect.closeTo(angle, 5), gap: expect.closeTo(gap, 5) },
    })
    expect(at(session, 'dl:d1')).toEqual([expect.closeTo(middle[0] + dx, 6), expect.closeTo(middle[1] + dy, 6)])
    expect(session.handle.history().undo.slice(steps)).toEqual(['move detail label'])
    expect(options.select).toHaveBeenCalledExactlyOnceWith('d1')
    expect(options.closeEdit).toHaveBeenCalledExactlyOnceWith(true)
    expect(options.reject).not.toHaveBeenCalled()
  })

  it('writes nothing when the drag is cancelled or never moved', () => {
    const { session, hook } = setup()
    const before = detail(session)
    const steps = session.handle.history().undo.length
    act(() => hook().onDragStart('d1'))
    act(() => hook().onDragMove([10, 10]))
    act(() => hook().onDragEnd(false))
    act(() => hook().onDragStart('d1'))
    act(() => hook().onDragEnd(false))
    expect(detail(session)).toEqual(before)
    expect(session.handle.history().undo).toHaveLength(steps)
  })
})
