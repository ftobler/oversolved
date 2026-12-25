// @vitest-environment jsdom
// The Detail View tool over the real engine: middle, size, place.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import type { DetailViewDef } from '@/types/generated/drawing'
import {
  DETAIL_MIDDLE_PROMPT,
  DETAIL_OTHER_SHEET_PROMPT,
  DETAIL_PLACE_PROMPT,
  DETAIL_SIZE_PROMPT,
  DETAIL_WRONG_VIEW,
  storedRadius,
  useDetailTool,
} from '../useDetailTool'
import { SECTION_VIEW_NOT_DRAWN } from '../useSectionTool'

const wasm = loadDocWasmNode()
const fixture = new Uint8Array(readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-hole-front.dvp')))
const PARENT: [number, number] = [120, 150]
const FREE: [number, number] = [300, 100]

function newSession(drawn = true): DrawingSession {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1', scale: [2, 1],
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: PARENT,
  })
  const sheet = session.execute({ type: 'add_sheet', id: 's2', size: 'A3', orientation: 'landscape', scale: [1, 1] })
  if (!sheet.ok) throw new Error(sheet.message)
  if (drawn) {
    const [request] = session.handle.projectionRequests()
    const result = session.handle.setProjection(request.key, 'g1', fixture)
    if (!result.ok) throw new Error(result.message)
  }
  return session
}

function mount(session: DrawingSession) {
  const options = {
    session,
    sheetId: 's1' as string | null,
    viewUnder: (_pick: string | null, at: [number, number]) =>
      session.handle.viewAt('s1', at[0], at[1])?.view ?? null,
    beginEdit: vi.fn(),
    reject: vi.fn(),
  }
  const hook = renderHook((props: typeof options) => useDetailTool(props), { initialProps: options })
  const tool = () => hook.result.current
  return {
    ...hook,
    options,
    tool,
    start: () => act(() => tool().start()),
    hover: (at: [number, number]) => act(() => tool().onAnchorHover(null, at)),
    click: (at: [number, number]) => act(() => tool().onAnchorPick(null, at)),
  }
}

function details(session: DrawingSession): DetailViewDef[] {
  return session.doc().features.flatMap(feature => feature.kind === 'detail_view' ? [feature.detail_view] : [])
}

describe('useDetailTool', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it('makes a detail of three clicks: middle, size and place, as one undo step', () => {
    const session = newSession()
    const requests = session.handle.projectionRequests()
    const undoBefore = session.history().undo.length
    const { tool, options, start, hover, click } = mount(session)
    start()
    expect(tool().prompt).toBe(DETAIL_MIDDLE_PROMPT)
    click([PARENT[0] + 8, PARENT[1] - 6])
    expect(tool().prompt).toBe(DETAIL_SIZE_PROMPT)
    hover([PARENT[0] + 8, PARENT[1] + 4])
    expect(tool().overlay).toEqual({ at: [PARENT[0] + 8, PARENT[1] - 6], radius: 10 })
    expect(details(session)).toHaveLength(0)
    click([PARENT[0] + 8, PARENT[1] + 4])
    expect(tool().prompt).toBe(DETAIL_PLACE_PROMPT)

    // The enlarged picture follows the pointer.
    hover([FREE[0] - 40, FREE[1]])
    hover([FREE[0] - 20, FREE[1]])
    expect(details(session)[0]?.at).toEqual([FREE[0] - 20, FREE[1]])
    expect(tool().overlay).toBeNull()
    click(FREE)

    // The 40 x 30 plate is centred on the parent's place, at 2:1.
    expect(details(session)).toEqual([expect.objectContaining({
      parent: '@v1', center: [expect.closeTo(24), expect.closeTo(12)], radius: expect.closeTo(5),
      scale: [5, 1], sheet: '@s1', at: FREE,
    })])
    expect(session.history().undo).toHaveLength(undoBefore + 1)
    expect(options.beginEdit).toHaveBeenCalledExactlyOnceWith(
      session.doc().features.find(feature => feature.kind === 'detail_view')?.id,
    )
    expect(tool().armed).toBe(false)
    // Its lines are the parent's own, so nothing is asked of the kernel.
    expect(session.handle.projectionRequests()).toEqual(requests)
  })

  it('refuses a detail and a view that is not drawn, and ignores empty paper', () => {
    const session = newSession()
    session.execute({
      type: 'add_detail_view', id: 'd1', parent: '@v1', center: [0, 0], radius: 5,
      scale: [2, 1], sheet: '@s1', at: FREE,
    })
    const { tool, options, start, click } = mount(session)
    start()
    click([5, 5])
    expect(options.reject).not.toHaveBeenCalled()
    click(FREE)
    expect(options.reject).toHaveBeenCalledExactlyOnceWith(DETAIL_WRONG_VIEW)
    expect(tool().prompt).toBe(DETAIL_MIDDLE_PROMPT)

    const undrawn = mount(newSession(false))
    undrawn.rerender({ ...undrawn.options, viewUnder: () => 'v1' })
    undrawn.start()
    undrawn.click(PARENT)
    expect(undrawn.options.reject).toHaveBeenCalledExactlyOnceWith(SECTION_VIEW_NOT_DRAWN)
  })

  it('keeps waiting at a circle under 2 mm on the sheet', () => {
    const { tool, start, click } = mount(newSession())
    start()
    click(PARENT)
    click([PARENT[0] + 1.9, PARENT[1]])
    expect(tool().prompt).toBe(DETAIL_SIZE_PROMPT)
    click([PARENT[0] + 2, PARENT[1]])
    expect(tool().prompt).toBe(DETAIL_PLACE_PROMPT)
  })

  it('drops the second press of a double-click on the size, and places anywhere else', () => {
    const session = newSession()
    const { tool, start, click } = mount(session)
    start()
    click(PARENT)
    click([PARENT[0] + 10, PARENT[1]])
    click([PARENT[0] + 10, PARENT[1]])
    expect(tool().prompt).toBe(DETAIL_PLACE_PROMPT)
    expect(details(session)).toHaveLength(0)
    // Inside the circle is a place too: a detail may lie over its parent.
    click([PARENT[0] + 5, PARENT[1]])
    expect(details(session)).toEqual([expect.objectContaining({ at: [PARENT[0] + 5, PARENT[1]] })])
  })

  it('stores a radius that is short to read, however small the circle is', () => {
    for (const [drawn, stored] of [[8.123456, 4.06], [2.345678, 1.17], [41.98765, 21]]) {
      const session = newSession()
      const { start, click } = mount(session)
      start()
      click(PARENT)
      click([PARENT[0] + drawn, PARENT[1]])
      click(FREE)
      expect(details(session)[0]?.radius).toBe(stored)
    }
    expect(storedRadius(2, 600)).toBe(0.00333)
  })

  it('takes one step back per Escape and leaves nothing behind', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    const { tool, start, hover, click } = mount(session)
    start()
    click(PARENT)
    click([PARENT[0] + 10, PARENT[1]])
    hover(FREE)
    expect(details(session)).toHaveLength(1)
    for (const prompt of [DETAIL_SIZE_PROMPT, DETAIL_MIDDLE_PROMPT, null]) {
      let handled = false
      act(() => { handled = tool().escape() })
      expect([handled, tool().prompt]).toEqual([true, prompt])
      expect(details(session)).toHaveLength(0)
    }
    let handled = true
    act(() => { handled = tool().escape() })
    expect(handled).toBe(false)
    expect(session.history().undo).toHaveLength(undoBefore)
  })

  it('goes on another sheet when that is opened before the last click', () => {
    const session = newSession()
    const { tool, options, rerender, start, hover, click } = mount(session)
    start()
    click(PARENT)
    click([PARENT[0] + 10, PARENT[1]])
    hover(FREE)
    rerender({ ...options, sheetId: 's2' })
    expect(tool().prompt).toBe(DETAIL_PLACE_PROMPT)
    // The parent is not on this sheet, so its place is as free as any other.
    hover([PARENT[0] + 5, PARENT[1]])
    click(PARENT)
    expect(details(session)).toEqual([expect.objectContaining({ sheet: '@s2', at: PARENT, parent: '@v1' })])
  })

  it('does not size the circle from another sheet', () => {
    const { tool, options, rerender, start, hover, click } = mount(newSession())
    start()
    click(PARENT)
    hover([PARENT[0] + 10, PARENT[1]])
    rerender({ ...options, sheetId: 's2' })
    expect(tool().overlay).toBeNull()
    // A click does nothing here, so the prompt says where it would.
    expect(tool().prompt).toBe(DETAIL_OTHER_SHEET_PROMPT)
    click([PARENT[0] + 30, PARENT[1]])
    expect(tool().prompt).toBe(DETAIL_OTHER_SHEET_PROMPT)
    rerender(options)
    expect(tool().prompt).toBe(DETAIL_SIZE_PROMPT)
    expect(tool().overlay?.radius).toBe(10)
  })
})
