// @vitest-environment jsdom
// The Section View tool over the real engine: the first click fixes the point,
// the second one the orientation, the viewer side and the place.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { decodeDvp } from '@/kernel/drawing/dvpCodec'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import type { ProjectionAngle, SectionViewDef } from '@/types/generated/drawing'
import {
  SECTION_CUT_PROMPT,
  SECTION_PLACE_PROMPT,
  SECTION_VIEW_NOT_DRAWN,
  SECTION_WRONG_VIEW,
  useSectionTool,
} from '../useSectionTool'

const wasm = loadDocWasmNode()
const fixture = new Uint8Array(readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-hole-front.dvp')))
const PARENT: [number, number] = [200, 150]
const SNAP = { alt: false, mmPerPx: 0.1 }

function project(session: DrawingSession, view: string) {
  const request = session.handle.projectionRequests().find(row => row.view === view)
  if (request === undefined) throw new Error(`no request for ${view}`)
  const result = session.handle.setProjection(request.key, 'g1', fixture)
  if (!result.ok) throw new Error(result.message)
}

function newSession(angle: ProjectionAngle = 'first_angle', drawn = true): DrawingSession {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  session.execute({ type: 'set_drawing_field', field: 'projection', value: angle })
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: PARENT,
  })
  if (drawn) project(session, 'v1')
  return session
}

function mount(session: DrawingSession) {
  const options = {
    session,
    sheetId: 's1' as string | null,
    viewUnder: (_pick: string | null, at: [number, number]) =>
      session.handle.viewAt('s1', at[0], at[1])?.view ?? null,
    seedAnchors: vi.fn(),
    beginEdit: vi.fn(),
    reject: vi.fn(),
  }
  const hook = renderHook((props: typeof options) => useSectionTool(props), { initialProps: options })
  return { ...hook, options }
}

function sections(session: DrawingSession): SectionViewDef[] {
  return session.doc().features.flatMap(feature => feature.kind === 'section_view' ? [feature.section_view] : [])
}

/** The sheet centre of the fixture's hole, in view v1. */
function holeCentre(session: DrawingSession): [number, number] {
  const circle = decodeDvp(fixture).edges.find(edge => 'radius' in edge.geom)
  if (circle === undefined || !('center' in circle.geom)) throw new Error('the fixture has a hole')
  const [ox, oy] = session.handle.viewOrigin('v1')!
  return [ox + circle.geom.center[0], oy + circle.geom.center[1]]
}

describe('useSectionTool', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it.each([
    // The sheet side of the click, and what first and third angle make of it.
    ['right', [90, 5], 'vertical', 'left', 'right'],
    ['left', [-90, 5], 'vertical', 'right', 'left'],
    ['above', [5, 90], 'horizontal', 'below', 'above'],
    ['below', [5, -90], 'horizontal', 'above', 'below'],
  ] as const)('places a section %s of its parent in both projection angles', (_side, delta, orientation, first, third) => {
    for (const [angle, from] of [['first_angle', first], ['third_angle', third]] as const) {
      const session = newSession(angle)
      const undoBefore = session.history().undo.length
      const { result, options } = mount(session)
      act(() => result.current.start())
      expect(result.current.prompt).toBe(SECTION_CUT_PROMPT)

      const cutAt: [number, number] = [PARENT[0] + 3, PARENT[1] - 4]
      const version = session.version()
      act(() => result.current.onAnchorHover(null, cutAt, SNAP))
      expect(result.current.overlay?.cross).toHaveLength(2)
      act(() => result.current.onAnchorPick(null, cutAt, { alt: true, mmPerPx: 0.1 }))
      expect(result.current.prompt).toBe(SECTION_PLACE_PROMPT)

      const placeAt: [number, number] = [PARENT[0] + delta[0], PARENT[1] + delta[1]]
      act(() => result.current.onAnchorHover(null, placeAt, SNAP))
      expect(result.current.overlay?.lineSvg).toContain('>A<')
      expect(result.current.overlay?.frame).toBeDefined()
      // Nothing is stored or asked of the kernel before the second click.
      expect(session.version()).toBe(version)
      expect(session.handle.projectionRequests().map(row => row.view)).toEqual(['v1'])

      act(() => result.current.onAnchorPick(null, placeAt, SNAP))
      const [section] = sections(session)
      expect(section).toEqual(expect.objectContaining({ parent: '@v1', from }))
      expect(section?.offset).toBeCloseTo(90)
      expect(section?.line).toEqual({
        type: 'at', orientation,
        position: orientation === 'vertical' ? expect.closeTo(3) : expect.closeTo(-4),
      })
      expect(session.history().undo).toHaveLength(undoBefore + 1)
      expect(result.current.armed).toBe(false)
      expect(result.current.overlay).toBeNull()
      expect(options.beginEdit).toHaveBeenCalledExactlyOnceWith(
        session.doc().features.find(feature => feature.kind === 'section_view')?.id,
      )
    }
  })

  it('holds on to a hole and stores its centre, so the section is asked for at once', () => {
    const session = newSession()
    const { result, options } = mount(session)
    const [x, y] = holeCentre(session)
    act(() => result.current.start())
    act(() => result.current.onAnchorHover(null, [x + 0.4, y], SNAP))
    expect(result.current.overlay?.marks?.[0]?.[0]).toBeCloseTo(x)
    act(() => result.current.onAnchorPick(null, [x + 0.4, y], SNAP))
    act(() => result.current.onAnchorPick(null, [PARENT[0] - 90, PARENT[1]], SNAP))
    const line = sections(session)[0]?.line
    expect(line).toEqual(expect.objectContaining({ type: 'through', orientation: 'vertical' }))
    expect(options.seedAnchors).toHaveBeenCalledWith('v1', line?.type === 'through' ? line.anchor : null)
    expect(session.handle.projectionRequests().some(row => row.section !== undefined)).toBe(true)
  })

  it('ignores a second click inside the parent and a first one on empty paper', () => {
    const session = newSession()
    const { result, options } = mount(session)
    act(() => result.current.start())
    act(() => result.current.onAnchorPick(null, [10, 10], SNAP))
    expect(result.current.prompt).toBe(SECTION_CUT_PROMPT)
    act(() => result.current.onAnchorPick(null, PARENT, SNAP))
    act(() => result.current.onAnchorPick(null, [PARENT[0] + 2, PARENT[1] + 2], SNAP))
    expect(result.current.prompt).toBe(SECTION_PLACE_PROMPT)
    expect(sections(session)).toHaveLength(0)
    expect(options.reject).not.toHaveBeenCalled()
  })

  it('refuses a section, a detail and a view that is not drawn', () => {
    const session = newSession()
    session.execute({
      type: 'add_section_view', id: 'c1', parent: '@v1',
      line: { type: 'at', orientation: 'vertical', position: 0 }, from: 'right', offset: 120,
    })
    session.execute({
      type: 'add_detail_view', id: 'c2', parent: '@v1', center: [0, 0], radius: 5,
      scale: [2, 1], sheet: '@s1', at: [330, 230],
    })
    session.execute({ type: 'add_projected_view', id: 'c3', parent: '@v1', from: 'above', offset: 90 })
    for (const [view, message] of [
      ['c1', SECTION_WRONG_VIEW], ['c2', SECTION_WRONG_VIEW], ['c3', SECTION_VIEW_NOT_DRAWN],
    ] as const) {
      const { result, options, rerender } = mount(session)
      rerender({ ...options, viewUnder: () => view })
      act(() => result.current.start())
      act(() => result.current.onAnchorHover(null, PARENT, SNAP))
      expect(result.current.overlay).toBeNull()
      act(() => result.current.onAnchorPick(null, PARENT, SNAP))
      expect(options.reject).toHaveBeenCalledExactlyOnceWith(message)
      expect(result.current.prompt).toBe(SECTION_CUT_PROMPT)
    }
  })

  it('takes one step back per Escape', () => {
    const session = newSession()
    const { result } = mount(session)
    act(() => result.current.start())
    act(() => result.current.onAnchorPick(null, PARENT, SNAP))
    let handled = false
    act(() => { handled = result.current.escape() })
    expect([handled, result.current.prompt]).toEqual([true, SECTION_CUT_PROMPT])
    act(() => { handled = result.current.escape() })
    expect([handled, result.current.armed]).toEqual([true, false])
    act(() => { handled = result.current.escape() })
    expect(handled).toBe(false)
  })

  it('ends when another sheet is shown', () => {
    const session = newSession()
    const { result, options, rerender } = mount(session)
    act(() => result.current.start())
    act(() => result.current.onAnchorPick(null, PARENT, SNAP))
    rerender({ ...options, sheetId: 's2' })
    expect(result.current.armed).toBe(false)
    act(() => result.current.onAnchorPick(null, [PARENT[0] + 90, PARENT[1]], SNAP))
    expect(sections(session)).toHaveLength(0)
  })
})
