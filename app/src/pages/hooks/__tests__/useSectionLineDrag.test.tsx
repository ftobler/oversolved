// @vitest-environment jsdom
// The ends of a selected section's cut line: what the overlay holds while the
// section is selected or an end is dragged, and how near an end a press grabs.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { decodeDvp } from '@/kernel/drawing/dvpCodec'
import { GRAB_REACH_PX } from '@/components/drawing/grab'
import { useSectionLineDrag } from '../useSectionLineDrag'

const wasm = loadDocWasmNode()
const fixture = new Uint8Array(readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-hole-front.dvp')))
const SNAP = { alt: false, mmPerPx: 0.1 }

function newSession(): DrawingSession {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [200, 150],
  })
  session.execute({
    type: 'add_section_view', id: 'v3', parent: '@v1',
    line: { type: 'at', orientation: 'vertical', position: 5 },
    from: 'left', offset: 100,
  })
  for (const request of session.handle.projectionRequests()) {
    session.handle.setProjection(request.key, 'g1', fixture)
  }
  return session
}

function hole(session: DrawingSession): [number, number] {
  const circle = decodeDvp(fixture).edges.find(edge => 'radius' in edge.geom)
  if (circle === undefined || !('center' in circle.geom)) throw new Error('the fixture has a hole')
  const [ox, oy] = session.handle.viewOrigin('v1')!
  return [ox + circle.geom.center[0], oy + circle.geom.center[1]]
}

function mount(session: DrawingSession, sectionId: string | null = 'v3') {
  const options = {
    session, sectionId, revision: 0,
    seedAnchors: vi.fn(), closeEdit: vi.fn(), select: vi.fn(), reject: vi.fn(),
  }
  const hook = renderHook((props: typeof options) => useSectionLineDrag(props), { initialProps: options })
  return { ...hook, options }
}

describe('useSectionLineDrag', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it('shows both ends as grips while the section is the only selected item', () => {
    const session = newSession()
    const grips = session.handle.sectionGrips('v3')!
    const { result } = mount(session)
    expect(result.current.overlay).toEqual({ grips, marks: [], tone: 'picked' })
    expect(result.current.sheetDrag).not.toBeNull()
    session.dispose()
  })

  it('shows nothing when the section is not selected', () => {
    const session = newSession()
    const { result } = mount(session, null)
    expect(result.current.overlay).toBeNull()
    expect(result.current.sheetDrag).toBeNull()
    session.dispose()
  })

  it('shows one grip at the dragged end and the snap beside it as a dot', () => {
    const session = newSession()
    const grips = session.handle.sectionGrips('v3')!
    const { result } = mount(session)
    const drag = result.current.sheetDrag!
    const [x, y] = grips[1]!
    const holeAt = hole(session)
    act(() => drag.onStart([x, y], null, SNAP))
    act(() => drag.onMove([x, holeAt[1] + 0.2], { alt: false, mmPerPx: 0.1 }))
    const overlay = result.current.overlay!
    expect(overlay.grips).toHaveLength(1)
    expect(overlay.marks).toHaveLength(1)
    const [grip] = overlay.grips!
    const [snap] = overlay.marks!
    expect(grip[0]).toBeCloseTo(x, 6)
    expect(grip[1]).toBeCloseTo(holeAt[1], 6)
    expect(Math.hypot(snap[0] - grip[0], snap[1] - grip[1])).toBeGreaterThan(1)
    act(() => drag.onMove([x, holeAt[1] + 0.2], { alt: true, mmPerPx: 0.1 }))
    expect(result.current.overlay!.grips).toHaveLength(1)
    expect(result.current.overlay!.marks).toEqual([])
    act(() => result.current.cancel())
    expect(result.current.overlay?.grips).toEqual(grips)
    session.dispose()
  })

  it('reaches 20 pixels from an end but at most a third of a short line', () => {
    const session = newSession()
    const grips = session.handle.sectionGrips('v3')!
    const { result } = mount(session)
    const drag = result.current.sheetDrag!
    const [[x0, y0], [x1, y1]] = grips
    const length = Math.hypot(x1 - x0, y1 - y0)
    const [dx, dy] = [(x1 - x0) / length, (y1 - y0) / length]
    const fromEnd = (distance: number, mmPerPx: number): [number, number] => [
      x1 + dx * distance * mmPerPx,
      y1 + dy * distance * mmPerPx,
    ]
    // A 200 px line: the shared 20 px reach holds, so 15 px from the end takes it.
    const long = length / 200
    expect(GRAB_REACH_PX).toBe(20)
    expect(drag.takes(fromEnd(15, long), { alt: false, mmPerPx: long })).toBe(true)
    expect(drag.takes(fromEnd(25, long), { alt: false, mmPerPx: long })).toBe(false)

    // A 30 px line: the reach is its third, ten pixels, so its middle drags the line.
    const short = length / 30
    const middle: [number, number] = [(x0 + x1) / 2, (y0 + y1) / 2]
    expect(drag.takes(middle, { alt: false, mmPerPx: short })).toBe(false)
    expect(drag.takes(fromEnd(9, short), { alt: false, mmPerPx: short })).toBe(true)
    expect(drag.takes(fromEnd(11, short), { alt: false, mmPerPx: short })).toBe(false)
    session.dispose()
  })
})
