// @vitest-environment jsdom
// The Local Cut tool over the real engine: a straight border closed by the
// first corner again or Enter, the cut made at once with half the thickness,
// and Escape backing out corner by corner.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, renderHook } from '@testing-library/react'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import type { LocalCutDef } from '@/types/generated/drawing'
import { SECTION_VIEW_NOT_DRAWN, SECTION_WRONG_VIEW } from '../useSectionTool'
import {
  LOCAL_CUT_BORDER_PROMPT,
  LOCAL_CUT_CLOSE_PROMPT,
  LOCAL_CUT_NO_THICKNESS,
  LOCAL_CUT_NOTHING_DRAWN,
  halfThickness,
  useLocalCutTool,
} from '../useLocalCutTool'

type P = [number, number]

const wasm = loadDocWasmNode()
const fixture = new Uint8Array(readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-hole-front.dvp')))
const PARENT: P = [200, 150]
const SNAP = { alt: false, mmPerPx: 0.1 }
const AROUND: P[] = [[195, 145], [205, 145], [205, 155], [195, 155]]

function newSession(drawn = true): DrawingSession {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: PARENT,
  })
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
    viewUnder: (_pick: string | null, at: P) => session.handle.viewAt('s1', at[0], at[1])?.view ?? null,
    beginEdit: vi.fn(),
    reject: vi.fn(),
  }
  const hook = renderHook((props: typeof options) => useLocalCutTool(props), { initialProps: options })
  const click = (at: P, pick: string | null = null) => act(() => hook.result.current.onAnchorPick(pick, at, SNAP))
  const start = () => act(() => hook.result.current.start())
  return { ...hook, options, click, start }
}

function cuts(session: DrawingSession): LocalCutDef[] {
  return session.doc().features.flatMap(feature => feature.kind === 'local_cut' ? [feature.local_cut] : [])
}

describe('useLocalCutTool', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it.each(['the first point', 'Enter'])('closes the border by %s and cuts half way at once', how => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    const version = session.version()
    const { result, options, click, start } = mount(session)
    start()
    expect(result.current.prompt).toBe(LOCAL_CUT_BORDER_PROMPT)
    AROUND.forEach(at => click(at))
    expect(result.current.prompt).toBe(LOCAL_CUT_CLOSE_PROMPT)
    expect(result.current.overlay?.marks).toEqual(AROUND)
    act(() => result.current.onAnchorHover(null, [190, 150], SNAP))
    expect(result.current.overlay?.lineSvg).toContain('<poly')
    if (how === 'Enter') fireEvent.keyDown(window, { key: 'Enter' })
    else click([AROUND[0][0] + 0.3, AROUND[0][1]])
    expect(result.current.armed).toBe(false)
    const drawn = session.handle.localCutBorder('v1', AROUND)!.boundary
    expect(cuts(session)).toEqual([{ view: '@v1', boundary: drawn, depth: 5 }])
    const created = session.doc().features.find(feature => feature.kind === 'local_cut')!
    expect(options.beginEdit).toHaveBeenCalledWith(created.id, { focusField: 'depth' })
    expect(session.version()).toBe(version + 1)
    expect(session.history().undo.length).toBe(undoBefore + 1)
    session.undo()
    expect(cuts(session)).toEqual([])
    session.dispose()
  })

  it('rounds half the thickness without distorting thin parts', () => {
    expect(halfThickness(10, 'mm')).toBe(5)
    expect(halfThickness(0.015, 'mm')).toBeCloseTo(0.0075, 12)
    expect(halfThickness(0.003, 'inch')).toBeCloseTo(0.0015, 12)
    expect(halfThickness(10, 'inch')).toBe(5)
    expect(halfThickness(10 / 25.4, 'inch')).toBeCloseTo(0.197, 12)
  })

  it('keeps the border and says so while the view thickness is unknown', () => {
    const session = newSession()
    const { result, options, click, start } = mount(session)
    const thickness = vi.spyOn(session.handle, 'localCutThickness').mockReturnValue(null)
    start()
    AROUND.forEach(at => click(at))
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(options.reject).toHaveBeenCalledWith(LOCAL_CUT_NO_THICKNESS)
    expect(cuts(session)).toEqual([])
    expect(result.current.prompt).toBe(LOCAL_CUT_CLOSE_PROMPT)
    expect(result.current.overlay?.marks).toEqual(AROUND)
    thickness.mockRestore()
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(cuts(session)).toHaveLength(1)
    session.dispose()
  })

  it('starts a border beside the view it goes around', () => {
    const session = newSession()
    const { result, options, click, start } = mount(session)
    start()
    const around: P[] = [[-60, 60], [0, 60], [0, -60], [-60, -60]]
    around.forEach(([x, y]) => click([PARENT[0] + x, PARENT[1] + y]))
    expect(result.current.overlay?.marks).toHaveLength(4)
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(cuts(session)).toHaveLength(1)
    expect(options.reject).not.toHaveBeenCalled()
    session.dispose()
  })

  it('says so when the sheet has no view to cut', () => {
    const session = newSession(false)
    const { result, options, click, start } = mount(session)
    start()
    click([20, 20])
    expect(options.reject).toHaveBeenCalledWith(LOCAL_CUT_NOTHING_DRAWN)
    expect(result.current.overlay).toBeNull()
    session.dispose()
  })

  it('goes back corner by corner on each Escape', () => {
    const session = newSession()
    const { result, click, start } = mount(session)
    const escape = () => act(() => { expect(result.current.escape()).toBe(true) })
    start()
    AROUND.slice(0, 3).forEach(at => click(at))
    expect(result.current.prompt).toBe(LOCAL_CUT_CLOSE_PROMPT)
    escape()
    expect(result.current.overlay?.marks).toHaveLength(2)
    expect(result.current.prompt).toBe(LOCAL_CUT_BORDER_PROMPT)
    escape()
    expect(result.current.overlay?.marks).toHaveLength(1)
    escape()
    expect(result.current.overlay).toBeNull()
    expect(result.current.armed).toBe(true)
    escape()
    expect(result.current.armed).toBe(false)
    expect(result.current.escape()).toBe(false)
    session.dispose()
  })

  it('refuses a border that crosses itself and shows it red', () => {
    const session = newSession()
    const { result, options, click, start } = mount(session)
    start()
    const crossed: P[] = [AROUND[0], AROUND[2], AROUND[1], AROUND[3]]
    crossed.forEach(at => click(at))
    expect(result.current.overlay?.tone).toBe('refused')
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(options.reject).toHaveBeenCalledWith('The border crosses itself.')
    expect(result.current.prompt).toBe(LOCAL_CUT_CLOSE_PROMPT)
    expect(cuts(session)).toEqual([])
    session.dispose()
  })

  it('ignores a repeated click and Enter before three points', () => {
    const session = newSession()
    const { result, options, click, start } = mount(session)
    start()
    click(AROUND[0])
    click(AROUND[0])
    click(AROUND[1])
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(result.current.prompt).toBe(LOCAL_CUT_BORDER_PROMPT)
    expect(result.current.overlay?.marks).toEqual(AROUND.slice(0, 2))
    expect(result.current.overlay?.tone).toBeUndefined()
    expect(options.reject).not.toHaveBeenCalled()
    expect(cuts(session)).toEqual([])
    session.dispose()
  })

  it('leaves Enter to a text field', () => {
    const session = newSession()
    const { result, click, start } = mount(session)
    start()
    AROUND.forEach(at => click(at))
    const input = document.body.appendChild(document.createElement('input'))
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(result.current.prompt).toBe(LOCAL_CUT_CLOSE_PROMPT)
    input.remove()
    session.dispose()
  })

  it('says why a view cannot be cut', () => {
    const undrawn = newSession(false)
    const first = mount(undrawn)
    first.options.viewUnder = () => 'v1'
    first.rerender({ ...first.options })
    first.start()
    first.click(PARENT)
    expect(first.options.reject).toHaveBeenCalledWith(SECTION_VIEW_NOT_DRAWN)
    undrawn.dispose()

    const session = newSession()
    session.execute({
      type: 'add_section_view', id: 'v3', parent: '@v1',
      line: { type: 'at', orientation: 'vertical', position: 0 }, from: 'left', offset: 100,
    })
    const second = mount(session)
    second.options.viewUnder = () => 'v3'
    second.rerender({ ...second.options })
    second.start()
    second.click(PARENT)
    expect(second.options.reject).toHaveBeenCalledWith(SECTION_WRONG_VIEW)
    session.dispose()
  })
})
