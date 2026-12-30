// @vitest-environment jsdom
// Dragging a label at a section line's end over the real engine: what it
// stores, and that neither the line nor its ends change.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import type { SectionLineLabels, SectionViewDef } from '@/types/generated/drawing'
import { useSectionLabelDrag } from '../useSectionLabelDrag'

type P = [number, number]

const fixture = new Uint8Array(
  readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-hole-front.dvp')),
)

function setup() {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1', source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [120, 180],
  })
  for (const request of session.handle.projectionRequests()) {
    session.handle.setProjection(request.key, 'g1', fixture)
  }
  session.execute({
    type: 'add_section_view', id: 'v2', parent: '@v1',
    line: { type: 'at', orientation: 'vertical', position: 0 },
    from: 'right', offset: 80,
  })
  session.execute({
    type: 'set_section_field', target: '@v2', field: 'ends',
    value: { ends: { start: -8, end: 9 } },
  })
  const options = { session, closeEdit: vi.fn(), select: vi.fn(), reject: vi.fn() }
  const { result } = renderHook(() => useSectionLabelDrag(options))
  return { session, options, hook: () => result.current }
}

function section(session: DrawingSession): SectionViewDef {
  const feature = session.doc().features.find(row => row.id === 'v2')
  if (feature?.kind !== 'section_view') throw new Error('no section')
  return feature.section_view
}

const at = (session: DrawingSession, pick: string): P => session.handle.pickInfo(pick)!.at!

function frame(session: DrawingSession, end: 'start' | 'end', to: P): SectionLineLabels['start'] {
  const grips = session.handle.sectionGrips('v2')!
  const tip = grips[end === 'start' ? 0 : 1]
  // The section is seen from the right, so the arrows point left and the
  // lower start end's outward along-line direction points down.
  const ahead: P = [-1, 0]
  const out: P = end === 'start' ? [0, -1] : [0, 1]
  const [dx, dy] = [to[0] - tip[0], to[1] - tip[1]]
  return { out: dx * out[0] + dy * out[1], ahead: dx * ahead[0] + dy * ahead[1] }
}

beforeAll(() => { installDrawingWasm(loadDocWasmNode()) })

describe('useSectionLabelDrag', () => {
  it('writes one end and keeps the other, leaving the line and ends alone', () => {
    const { session, options, hook } = setup()
    const before = section(session)
    const start = at(session, 'sl:v2:start')
    const startTo: P = [start[0] + 14, start[1] - 6]
    act(() => hook().onDragStart('v2', 'start'))
    act(() => hook().onDragMove([start[0] + 50, start[1] + 3]))
    act(() => hook().onDragMove(startTo))
    act(() => hook().onDragEnd(true))
    expect(at(session, 'sl:v2:start')).toEqual([
      expect.closeTo(startTo[0], 6),
      expect.closeTo(startTo[1], 6),
    ])
    const after = section(session)
    expect(after).toEqual({
      ...before,
      line_labels: { start: frame(session, 'start', startTo) },
    })

    const end = at(session, 'sl:v2:end')
    const endTo: P = [end[0] - 8, end[1] + 12]
    const steps = session.handle.history().undo.length
    act(() => hook().onDragStart('v2', 'end'))
    act(() => hook().onDragMove(endTo))
    act(() => hook().onDragEnd(true))
    expect(at(session, 'sl:v2:end')).toEqual([
      expect.closeTo(endTo[0], 6),
      expect.closeTo(endTo[1], 6),
    ])
    expect(section(session)).toEqual({
      ...before,
      line_labels: { start: frame(session, 'start', startTo), end: frame(session, 'end', endTo) },
    })
    expect(session.handle.history().undo.slice(steps)).toEqual(['move section label'])
    expect(options.select).toHaveBeenCalledWith('v2')
    expect(options.closeEdit).toHaveBeenCalledWith(true)
    expect(options.reject).not.toHaveBeenCalled()
  })

  it('writes nothing when the drag is cancelled or never moved', () => {
    const { session, hook } = setup()
    const before = section(session)
    const steps = session.handle.history().undo.length
    act(() => hook().onDragStart('v2', 'start'))
    act(() => hook().onDragMove([10, 10]))
    act(() => hook().onDragEnd(false))
    act(() => hook().onDragStart('v2', 'end'))
    act(() => hook().onDragEnd(false))
    expect(section(session)).toEqual(before)
    expect(session.handle.history().undo).toHaveLength(steps)
  })
})
