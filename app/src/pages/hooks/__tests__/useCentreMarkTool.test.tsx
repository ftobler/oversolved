// @vitest-environment jsdom
// The Centre mark tool's gesture: one click on a circle or a cylinder edge
// commits one authored mark and stays armed; a click on anything else toasts
// and commits nothing; Escape disarms.

import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { Anchor } from '@/types/generated/drawing'
import type { DrawingAnchorResult } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import { okResult } from '@/session/result'
import {
  CENTRE_MARK_REJECT,
  CENTRE_MARK_TOOL_PROMPT,
  useCentreMarkTool,
} from '../useCentreMarkTool'

function fakeSession(anchor: DrawingAnchorResult | null) {
  const execute = vi.fn((_mutation: unknown) => okResult(['m1']))
  const anchorAt = vi.fn((_pick: string, _x: number, _y: number) => anchor)
  const session = {
    handle: { anchorAt },
    execute,
  } as unknown as DrawingSession
  return { session, execute, anchorAt }
}

function toolOptions(session: DrawingSession, overrides: Partial<Parameters<typeof useCentreMarkTool>[0]> = {}) {
  return {
    session,
    seedAnchors: vi.fn(),
    editingIdRef: { current: null },
    closeEdit: vi.fn(),
    beginEdit: vi.fn(),
    reject: vi.fn(),
    ...overrides,
  }
}

describe('useCentreMarkTool', () => {
  it('adds one centre mark from a circle pick and stays armed', () => {
    const result: DrawingAnchorResult = {
      anchor: { ref: 'q1', role: 'whole' },
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      shape: 'circle',
      origin: [100, 100],
    }
    const fake = fakeSession(result)
    const options = toolOptions(fake.session)
    const { result: tool } = renderHook(() => useCentreMarkTool(options))

    act(() => tool.current.start())
    expect(tool.current.armed).toBe(true)
    expect(tool.current.prompt).toBe(CENTRE_MARK_TOOL_PROMPT)

    act(() => tool.current.onAnchorPick('e:v1:q1', [110, 120]))
    const anchor: Anchor = { ref: 'q1', role: 'center' }
    expect(options.seedAnchors).toHaveBeenCalledWith('v1', anchor)
    expect(fake.execute).toHaveBeenCalledTimes(1)
    expect(fake.execute).toHaveBeenCalledWith({
      type: 'add_centre_mark',
      view: '@v1',
      anchor,
    })
    expect(tool.current.armed).toBe(true)

    // The card opens on the new mark, and the previous card commits before the
    // add so the mark is not folded into that edit's undo entry.
    expect(options.beginEdit).toHaveBeenCalledExactlyOnceWith('m1')
    expect(options.closeEdit).toHaveBeenCalledExactlyOnceWith(true)
    expect(vi.mocked(options.closeEdit).mock.invocationCallOrder[0]!)
      .toBeLessThan(fake.execute.mock.invocationCallOrder[0]!)

    // The second press of a double-click is not another mark.
    act(() => tool.current.onAnchorPick('e:v1:q1', [110, 120]))
    expect(fake.execute).toHaveBeenCalledTimes(1)

    act(() => tool.current.onAnchorPick('e:v1:q1', [150, 120]))
    expect(fake.execute).toHaveBeenCalledTimes(2)
    expect(tool.current.armed).toBe(true)
  })

  it('falls back to the arc shape for a centre mark anchor', () => {
    const result: DrawingAnchorResult = {
      anchor: { ref: 'q2', role: 'whole' },
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      shape: 'arc',
      origin: [100, 100],
    }
    const fake = fakeSession(result)
    const options = toolOptions(fake.session)
    const { result: tool } = renderHook(() => useCentreMarkTool(options))
    act(() => tool.current.start())
    act(() => tool.current.onAnchorPick('e:v1:q2', [110, 120]))
    expect(fake.execute).toHaveBeenCalledWith({
      type: 'add_centre_mark',
      view: '@v1',
      anchor: { ref: 'q2', role: 'center' },
    })
  })

  it('marks the bore a thread sits on, and nothing where the engine names none', () => {
    const thread: DrawingAnchorResult = {
      anchor: { ref: 'q-bore', role: { thread: { part: 'major' } } },
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      shape: 'circle',
      origin: [100, 100],
    }
    const bore: Anchor = { ref: 'q-circle', role: 'center' }
    const click = (result: DrawingAnchorResult) => {
      const fake = fakeSession(result)
      const options = toolOptions(fake.session)
      const { result: tool } = renderHook(() => useCentreMarkTool(options))
      act(() => tool.current.start())
      act(() => tool.current.onAnchorPick('h:v1:q-bore:major', [110, 120]))
      return { fake, options }
    }
    expect(click({ ...thread, centre_mark: bore }).fake.execute)
      .toHaveBeenCalledWith({ type: 'add_centre_mark', view: '@v1', anchor: bore })
    // The bore's face is no circle, so the thread's own ref cannot be marked.
    const none = click(thread)
    expect(none.fake.execute).not.toHaveBeenCalled()
    expect(none.options.reject).toHaveBeenCalledWith(CENTRE_MARK_REJECT)
  })

  it('adds a centre line from the engine-classified axial anchor', () => {
    const anchor: Anchor = { ref: 'q-face', role: 'axis' }
    const result: DrawingAnchorResult = {
      anchor: { ref: 'q-face', role: { outline: { extreme: 'x_min' } } },
      centre_mark: anchor,
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      shape: 'outline',
    }
    const fake = fakeSession(result)
    const options = toolOptions(fake.session)
    const { result: tool } = renderHook(() => useCentreMarkTool(options))
    act(() => tool.current.start())
    act(() => tool.current.onAnchorPick('o:v1:q-face:0', [200, 150]))
    expect(fake.execute).toHaveBeenCalledWith({
      type: 'add_centre_mark',
      view: '@v1',
      anchor,
    })
    expect(tool.current.armed).toBe(true)
  })

  it('toasts and executes nothing on a line pick', () => {
    const result: DrawingAnchorResult = {
      anchor: { ref: 'q1', role: 'mid' },
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      shape: 'line',
    }
    const fake = fakeSession(result)
    const options = toolOptions(fake.session)
    const { result: tool } = renderHook(() => useCentreMarkTool(options))
    act(() => tool.current.start())
    act(() => tool.current.onAnchorPick('e:v1:q1', [100, 100]))
    expect(options.reject).toHaveBeenCalledWith(CENTRE_MARK_REJECT)
    expect(options.reject).toHaveBeenCalledWith('Click a circle or a cylinder edge.')
    expect(fake.execute).not.toHaveBeenCalled()
    expect(options.seedAnchors).not.toHaveBeenCalled()
    // A refused click starts nothing, so an open card stays as it is.
    expect(options.closeEdit).not.toHaveBeenCalled()
    expect(tool.current.armed).toBe(true)
  })

  it('refuses a mark that is already there', () => {
    // The dimension tool measures to a mark, so the engine answers its pick.
    const place = { view: 'v1', source: 'part-1', generation: 'g1', origin: [100, 100] as [number, number] }
    const answers: DrawingAnchorResult[] = [
      { ...place, anchor: { ref: 'q1', role: 'center' }, shape: 'point', point: [100, 100] },
      { ...place, anchor: { ref: 'f1', role: 'axis' }, shape: 'axis', span: [[100, 90], [100, 110]] },
    ]
    for (const answer of answers) {
      const fake = fakeSession(answer)
      const options = toolOptions(fake.session)
      const { result: tool } = renderHook(() => useCentreMarkTool(options))
      act(() => tool.current.start())
      act(() => tool.current.onAnchorHover('m:m1', [100, 100]))
      expect(tool.current.anchorHover).toBeNull()
      act(() => tool.current.onAnchorPick('m:m1', [100, 100]))
      expect(options.reject).toHaveBeenCalledWith(CENTRE_MARK_REJECT)
      expect(fake.execute).not.toHaveBeenCalled()
    }
  })

  it('does nothing on an empty click and cancel disarms', () => {
    const fake = fakeSession(null)
    const options = toolOptions(fake.session)
    const { result: tool } = renderHook(() => useCentreMarkTool(options))
    act(() => tool.current.start())
    act(() => tool.current.onAnchorPick(null, [10, 10]))
    expect(fake.anchorAt).not.toHaveBeenCalled()
    expect(fake.execute).not.toHaveBeenCalled()
    expect(options.reject).not.toHaveBeenCalled()
    expect(tool.current.armed).toBe(true)

    let cancelled = false
    act(() => { cancelled = tool.current.cancel() })
    expect(cancelled).toBe(true)
    expect(tool.current.armed).toBe(false)
    expect(tool.current.active).toBe(false)
    expect(tool.current.prompt).toBeNull()
  })

  it('resolves the circle anchor on hover, refuses a line and clears on cancel', () => {
    const circle: DrawingAnchorResult = {
      anchor: { ref: 'q1', role: 'whole' },
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      shape: 'circle',
      centre_mark: { ref: 'q1', role: 'center' },
      origin: [100, 100],
    }
    const fake = fakeSession(circle)
    const options = toolOptions(fake.session)
    const { result: tool } = renderHook(() => useCentreMarkTool(options))

    act(() => tool.current.onAnchorHover('e:v1:q1', [110, 120]))
    expect(fake.anchorAt).not.toHaveBeenCalled()
    expect(tool.current.anchorHover).toBeNull()

    act(() => tool.current.start())
    act(() => tool.current.onAnchorHover('e:v1:q1', [110, 120]))
    expect(tool.current.anchorHover?.pick).toBe('e:v1:q1')
    expect(tool.current.anchorHover?.result.centre_mark).toEqual({ ref: 'q1', role: 'center' })

    fake.anchorAt.mockReturnValueOnce({
      anchor: { ref: 'e1', role: 'mid' },
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      shape: 'line',
    })
    act(() => tool.current.onAnchorHover('e:v1:e1', [150, 150]))
    expect(tool.current.anchorHover).toBeNull()

    act(() => tool.current.onAnchorHover('e:v1:q1', [110, 120]))
    expect(tool.current.anchorHover).not.toBeNull()
    act(() => { tool.current.cancel() })
    expect(tool.current.anchorHover).toBeNull()
  })
})
