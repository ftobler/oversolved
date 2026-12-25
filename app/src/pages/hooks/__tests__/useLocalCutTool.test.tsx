// @vitest-environment jsdom
// The Local Cut tool over the real engine: a border closed by a click, by Enter
// or as a rectangle, then the click that says how deep to cut.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, renderHook } from '@testing-library/react'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { decodeDvp } from '@/kernel/drawing/dvpCodec'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import type { LocalCutDef } from '@/types/generated/drawing'
import { SECTION_VIEW_NOT_DRAWN, SECTION_WRONG_VIEW } from '../useSectionTool'
import {
  LOCAL_CUT_BORDER_PROMPT,
  LOCAL_CUT_CLOSE_PROMPT,
  LOCAL_CUT_DEPTH_PROMPT,
  LOCAL_CUT_DEPTH_REJECT,
  LOCAL_CUT_NOTHING_DRAWN,
  LOCAL_CUT_NO_VIEW_REJECT,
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
    editingId: null as string | null,
    viewUnder: (_pick: string | null, at: P) => session.handle.viewAt('s1', at[0], at[1])?.view ?? null,
    seedAnchors: vi.fn(),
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

/** A pick of the view the depth step takes, and a sheet point on it. */
function depthPick(session: DrawingSession): { pick: string; at: P } {
  const circle = decodeDvp(fixture).edges.find(edge => 'radius' in edge.geom)
  if (circle === undefined || !('center' in circle.geom)) throw new Error('the fixture has a hole')
  const { centre, radius } = {
    centre: circle.geom.center as unknown as P,
    radius: (circle.geom as { radius: number }).radius,
  }
  const [ox, oy] = session.handle.viewOrigin('v1')!
  const at: P = [ox + centre[0] + radius, oy + centre[1]]
  const svg = session.handle.render('interactive').map(group => group.svg).join('')
  for (const [, pick] of svg.matchAll(/data-pick="(e:[^"]+)"/g)) {
    const depth = session.handle.localCutDepth('v1', pick, at[0], at[1])
    if (depth?.type === 'through' && depth.anchor.role === 'center') return { pick, at }
  }
  throw new Error('the hole cannot be picked')
}

describe('useLocalCutTool', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it.each(['the first point', 'Enter'])('closes the border by %s and cuts to the clicked hole', how => {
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
    expect(result.current.prompt).toBe(LOCAL_CUT_DEPTH_PROMPT)
    expect(result.current.revealed).toBe('v1')
    // Nothing is stored or asked of the kernel before the depth is clicked.
    expect(session.version()).toBe(version)

    const { pick, at } = depthPick(session)
    act(() => result.current.onAnchorHover(pick, at, SNAP))
    expect(result.current.hovered).toBe(pick)
    click(at, pick)
    const [cut] = cuts(session)
    expect(cut).toMatchObject({ view: '@v1', depth: { type: 'through', anchor: { role: 'center' } } })
    expect('points' in cut.boundary && cut.boundary.points).toHaveLength(4)
    expect(options.seedAnchors).toHaveBeenCalledTimes(1)
    expect(options.beginEdit).toHaveBeenCalledTimes(1)
    expect(result.current.armed).toBe(false)
    expect(result.current.revealed).toBeNull()

    expect(session.history().undo.length).toBe(undoBefore + 1)
    session.undo()
    expect(cuts(session)).toEqual([])
    session.dispose()
  })

  it('takes a drag from corner to corner as a rectangle, also from beside the view', () => {
    const session = newSession()
    const { result, click, start } = mount(session)
    start()
    const from: P = [PARENT[0] - 80, PARENT[1] + 60]
    act(() => result.current.sheetDrag!.onStart(from, null, SNAP))
    act(() => result.current.sheetDrag!.onMove([PARENT[0], PARENT[1]], SNAP))
    expect(result.current.overlay?.lineSvg).toBeDefined()
    act(() => result.current.sheetDrag!.onEnd(true))
    expect(result.current.prompt).toBe(LOCAL_CUT_DEPTH_PROMPT)
    const { pick, at } = depthPick(session)
    click(at, pick)
    expect(cuts(session)[0].boundary).toHaveProperty('rect')
    session.dispose()
  })

  it.each<[string, P, P]>([
    ['down the middle of the view', [-60, 60], [0, -60]],
    ['around the whole view', [-60, 60], [60, -60]],
  ])('takes a rectangle with both corners beside the view, %s', (_name, a, b) => {
    const session = newSession()
    const { result, options, start } = mount(session)
    start()
    act(() => result.current.sheetDrag!.onStart([PARENT[0] + a[0], PARENT[1] + a[1]], null, SNAP))
    act(() => result.current.sheetDrag!.onMove([PARENT[0] + b[0], PARENT[1] + b[1]], SNAP))
    expect(result.current.overlay?.lineSvg).toBeDefined()
    act(() => result.current.sheetDrag!.onEnd(true))
    expect(result.current.prompt).toBe(LOCAL_CUT_DEPTH_PROMPT)
    expect(result.current.revealed).toBe('v1')
    expect(options.reject).not.toHaveBeenCalled()
    session.dispose()
  })

  it('says why a rectangle over no view draws nothing', () => {
    const session = newSession()
    const { result, options, start } = mount(session)
    start()
    act(() => result.current.sheetDrag!.onStart([20, 20], null, SNAP))
    act(() => result.current.sheetDrag!.onMove([40, 40], SNAP))
    expect(result.current.overlay).toBeNull()
    act(() => result.current.sheetDrag!.onEnd(true))
    expect(options.reject).toHaveBeenCalledWith(LOCAL_CUT_NO_VIEW_REJECT)
    expect(result.current.prompt).toBe(LOCAL_CUT_BORDER_PROMPT)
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
    expect(result.current.revealed).toBe('v1')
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

  it('names the reason when the clicked line has no single depth', () => {
    const session = newSession()
    const { result, options, click, start } = mount(session)
    start()
    AROUND.forEach(at => click(at))
    fireEvent.keyDown(window, { key: 'Enter' })
    const problem = 'This line has no single depth.'
    const depth = vi.spyOn(session.handle, 'localCutDepth').mockReturnValue({ type: 'none', problem })
    act(() => result.current.onAnchorHover('e:curve', PARENT, SNAP))
    expect(result.current.hovered).toBeNull()
    click(PARENT, 'e:curve')
    expect(options.reject).toHaveBeenCalledWith(problem)
    expect(result.current.prompt).toBe(LOCAL_CUT_DEPTH_PROMPT)
    expect(cuts(session)).toEqual([])
    depth.mockRestore()
    session.dispose()
  })

  it('drops a rectangle that Escape or a second finger ends, and waits for the next', () => {
    const session = newSession()
    const { result, start } = mount(session)
    start()
    const { sheetDrag } = result.current
    act(() => sheetDrag!.onStart([190, 140], null, SNAP))
    act(() => sheetDrag!.onMove([205, 155], SNAP))
    act(() => { expect(result.current.escape()).toBe(true) })
    expect(result.current.overlay).toBeNull()
    act(() => sheetDrag!.onMove([206, 156], SNAP))
    act(() => sheetDrag!.onEnd(true))
    expect(result.current.prompt).toBe(LOCAL_CUT_BORDER_PROMPT)
    act(() => sheetDrag!.onStart([190, 140], null, SNAP))
    act(() => sheetDrag!.onMove([205, 155], SNAP))
    act(() => sheetDrag!.onEnd(false))
    expect(result.current.prompt).toBe(LOCAL_CUT_BORDER_PROMPT)
    expect(result.current.sheetDrag).not.toBeNull()
    session.dispose()
  })

  it('goes back one step on each Escape', () => {
    const session = newSession()
    const { result, click, start } = mount(session)
    const escape = () => act(() => { expect(result.current.escape()).toBe(true) })
    start()
    AROUND.slice(0, 3).forEach(at => click(at))
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(result.current.prompt).toBe(LOCAL_CUT_DEPTH_PROMPT)
    escape()
    expect(result.current.prompt).toBe(LOCAL_CUT_CLOSE_PROMPT)
    expect(result.current.overlay?.marks).toHaveLength(3)
    escape()
    expect(result.current.overlay?.marks).toHaveLength(2)
    escape()
    escape()
    expect(result.current.overlay).toBeNull()
    expect(result.current.sheetDrag).not.toBeNull()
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

  it('keeps asking when the depth click names nothing', () => {
    const session = newSession()
    const { result, options, click, start } = mount(session)
    start()
    AROUND.forEach(at => click(at))
    fireEvent.keyDown(window, { key: 'Enter' })
    click(PARENT)
    expect(options.reject).not.toHaveBeenCalled()
    click(PARENT, 'v:v1')
    expect(options.reject).toHaveBeenCalledWith(LOCAL_CUT_DEPTH_REJECT)
    expect(result.current.prompt).toBe(LOCAL_CUT_DEPTH_PROMPT)
    session.dispose()
  })

  it('sets a new depth from the card, and ends with it', () => {
    const session = newSession()
    session.execute({
      type: 'add_local_cut', id: 'c1', view: '@v1',
      boundary: { rect: [[-5, -5], [5, 5]] }, depth: { type: 'at', depth: 1 },
    })
    // The cut view is asked for anew; the same picture answers for it.
    for (const request of session.handle.projectionRequests()) session.handle.setProjection(request.key, 'g1', fixture)
    const { result, options, click, rerender } = mount(session)
    rerender({ ...options, editingId: 'c1' })
    act(() => result.current.toggleDepth('c1'))
    expect(result.current.depthOf).toBe('c1')
    act(() => result.current.toggleDepth('c1'))
    expect(result.current.armed).toBe(false)

    act(() => result.current.toggleDepth('c1'))
    const { pick, at } = depthPick(session)
    click(at, pick)
    expect(cuts(session)[0].depth.type).toBe('through')
    expect(options.beginEdit).not.toHaveBeenCalled()
    expect(result.current.armed).toBe(false)

    act(() => result.current.toggleDepth('c1'))
    rerender({ ...options, editingId: null })
    expect(result.current.armed).toBe(false)
    session.dispose()
  })
})
