// @vitest-environment jsdom
// The Note tool's gesture: an element click arms a leader preview that follows
// the cursor and commits once; a first click on anything else makes a free tip
// in the view under the cursor or on the sheet; the Text tool places in one click;
// Escape cancels without a committed change.

import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { Anchor } from '@/types/generated/drawing'
import type { DrawingLeaderResult, DrawingViewAt } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import { okResult } from '@/session/result'
import { NOTE_PLACING_PROMPT, NOTE_TOOL_PROMPT, TEXT_TOOL_PROMPT, useNoteTool } from '../useNoteTool'

const ANCHOR: Anchor = { ref: 'q1', role: 'whole' }

function fakeSession(options: {
  anchor?: DrawingLeaderResult | null
  viewAt?: (sheet: string, x: number, y: number) => DrawingViewAt | null
} = {}) {
  const execute = vi.fn((_mutation: unknown) => okResult(['n-exec']))
  const preview = vi.fn((_mutation: unknown) => okResult(['n-preview']))
  const beginPreview = vi.fn(() => ({ ...okResult(), id: 'txn1' }))
  const commitPreview = vi.fn((_id: string, _label?: string) => okResult())
  const cancelPreview = vi.fn((_id: string) => okResult())
  const leaderAt = vi.fn((_pick: string, _x: number, _y: number) => options.anchor ?? null)
  const viewAt = vi.fn((sheet: string, x: number, y: number) => options.viewAt?.(sheet, x, y) ?? null)
  const viewOrigin = vi.fn(() => [100, 100] as [number, number])
  const session = {
    handle: { leaderAt, viewAt, viewOrigin },
    execute,
    preview,
    beginPreview,
    commitPreview,
    cancelPreview,
  } as unknown as DrawingSession
  return { session, execute, preview, beginPreview, commitPreview, cancelPreview, leaderAt, viewAt }
}

function toolOptions(session: DrawingSession, overrides: Partial<Parameters<typeof useNoteTool>[0]> = {}) {
  return {
    session,
    sheetId: 's1',
    seedAnchors: vi.fn(),
    beginEdit: vi.fn(),
    reject: vi.fn(),
    ...overrides,
  }
}

describe('useNoteTool', () => {
  it('previews a leader note from an element click and commits one add_note on the second click', () => {
    const anchor: DrawingLeaderResult = {
      anchor: ANCHOR,
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      origin: [100, 100],
      tip: [110, 120],
    }
    const fake = fakeSession({ anchor })
    const options = toolOptions(fake.session)
    const { result } = renderHook(() => useNoteTool(options))

    act(() => result.current.start())
    expect(result.current.armed).toBe(true)
    expect(result.current.prompt).toBe(NOTE_TOOL_PROMPT)

    act(() => result.current.onAnchorPick('e:v1:q1', [110, 120]))
    expect(options.seedAnchors).toHaveBeenCalledWith('v1', ANCHOR)
    expect(result.current.armed).toBe(false)
    expect(result.current.placing).toBe(true)
    expect(result.current.prompt).toBe(NOTE_PLACING_PROMPT)
    expect(fake.execute).not.toHaveBeenCalled()

    act(() => result.current.onTextMove([150, 140]))
    expect(fake.beginPreview).toHaveBeenCalledTimes(1)
    expect(fake.preview).toHaveBeenLastCalledWith({
      type: 'add_note',
      attach: { view: '@v1' },
      at: [50, 40],
      text: 'NOTE',
      leader: { anchor: ANCHOR, at: [10, 20] },
    })

    act(() => result.current.onTextMove([160, 150]))
    expect(fake.beginPreview).toHaveBeenCalledTimes(1)
    expect(fake.preview).toHaveBeenLastCalledWith({
      type: 'set_note_field',
      target: '@n-preview',
      field: 'at',
      value: [60, 50],
    })
    expect(fake.commitPreview).not.toHaveBeenCalled()

    act(() => result.current.onPlace([160, 150]))
    expect(fake.commitPreview).toHaveBeenCalledWith('txn1', 'add note')
    expect(fake.execute).not.toHaveBeenCalled()
    expect(result.current.armed || result.current.placing).toBe(false)
    expect(options.beginEdit).toHaveBeenCalledWith('n-preview', { selectText: true })
    const addNotes = fake.preview.mock.calls
      .map(call => call[0] as { type?: string })
      .filter(mutation => mutation.type === 'add_note')
    expect(addNotes).toHaveLength(1)
  })

  it.each<{ name: string; anchor: Anchor }>([
    { name: 'a thread', anchor: { ref: 'q1', role: { thread: { part: 'major' } } } },
    { name: 'a knurl', anchor: { ref: 'q1', role: 'knurl' } },
  ])('places a mark note with no typed text so the label follows $name', ({ anchor }) => {
    const leader: DrawingLeaderResult = {
      anchor,
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      origin: [100, 100],
      tip: [110, 120],
    }
    const fake = fakeSession({ anchor: leader })
    const options = toolOptions(fake.session)
    const { result } = renderHook(() => useNoteTool(options))
    act(() => result.current.start())
    act(() => result.current.onAnchorPick('h:v1:q1:knurl', [110, 120]))
    act(() => result.current.onPlace([150, 140]))
    const add = fake.preview.mock.calls.map(call => call[0] as { type?: string }).find(m => m.type === 'add_note')
    expect(add).toEqual({
      type: 'add_note',
      attach: { view: '@v1' },
      at: [50, 40],
      leader: { anchor, at: [10, 20] },
    })
    expect(add).not.toHaveProperty('text')
  })

  it.each([
    ['in the view under the cursor', { view: 'v1', origin: [100, 100] as [number, number] }, { view: '@v1' }, [30, 40], [50, 60]],
    ['on the sheet outside every view', null, { sheet: '@s1' }, [130, 140], [150, 160]],
  ])('sets a free tip %s and places the text with the second click', (_name, inside, attach, tip, at) => {
    const fake = fakeSession({ viewAt: () => inside })
    const options = toolOptions(fake.session)
    const { result } = renderHook(() => useNoteTool(options))
    act(() => result.current.start())
    act(() => result.current.onAnchorPick(null, [130, 140]))
    expect(fake.viewAt).toHaveBeenCalledWith('s1', 130, 140)
    expect(result.current.placing).toBe(true)
    expect(fake.execute).not.toHaveBeenCalled()

    act(() => result.current.onPlace([150, 160]))
    expect(fake.preview).toHaveBeenCalledWith({ type: 'add_note', attach, at, text: 'NOTE', leader: { at: tip } })
    expect(fake.commitPreview).toHaveBeenCalledTimes(1)
    expect(options.seedAnchors).not.toHaveBeenCalled()
    expect(options.beginEdit).toHaveBeenCalledWith('n-preview', { selectText: true })
  })

  it.each([
    ['in the view under the cursor', { view: 'v1', origin: [100, 100] as [number, number] }, { view: '@v1' }, [30, 40]],
    ['on the sheet outside every view', null, { sheet: '@s1' }, [130, 140]],
  ])('places a text %s in one click and never lights an element', (_name, inside, attach, at) => {
    const fake = fakeSession({
      viewAt: () => inside,
      anchor: { anchor: ANCHOR, view: 'v1', source: 'part-1', generation: 'g1', tip: [130, 140] },
    })
    const options = toolOptions(fake.session)
    const { result } = renderHook(() => useNoteTool(options))
    act(() => result.current.startText())
    expect(result.current.armed).toBe(true)
    expect(result.current.prompt).toBe(TEXT_TOOL_PROMPT)
    act(() => result.current.onAnchorHover('e:v1:q1', [130, 140]))
    expect(result.current.anchorHover).toBeNull()

    // An element under the click does not matter to a text.
    act(() => result.current.onAnchorPick('e:v1:q1', [130, 140]))
    expect(fake.execute).toHaveBeenCalledTimes(1)
    expect(fake.execute).toHaveBeenCalledWith({ type: 'add_text', attach, at, text: 'TEXT' })
    expect(options.beginEdit).toHaveBeenCalledWith('n-exec', { selectText: true })
    expect(result.current.armed).toBe(false)
  })

  it('sets a free tip at the click on a pick that takes no leader', () => {
    const fake = fakeSession({ anchor: null, viewAt: () => ({ view: 'v1', origin: [100, 100] }) })
    const options = toolOptions(fake.session)
    const { result } = renderHook(() => useNoteTool(options))
    act(() => result.current.start())
    act(() => result.current.onAnchorPick('d:d1', [130, 140]))
    expect(options.reject).not.toHaveBeenCalled()
    expect(options.seedAnchors).not.toHaveBeenCalled()
    expect(result.current.placing).toBe(true)
    act(() => result.current.onPlace([150, 160]))
    expect(fake.preview).toHaveBeenCalledWith({
      type: 'add_note', attach: { view: '@v1' }, at: [50, 60], text: 'NOTE', leader: { at: [30, 40] },
    })
    expect(fake.commitPreview).toHaveBeenCalledTimes(1)
  })

  it('drops an open preview without committing when cancel runs', () => {
    const anchor: DrawingLeaderResult = {
      anchor: ANCHOR,
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      origin: [100, 100],
      tip: [110, 120],
    }
    const fake = fakeSession({ anchor })
    const options = toolOptions(fake.session)
    const { result } = renderHook(() => useNoteTool(options))
    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:q1', [110, 120]))
    act(() => result.current.onTextMove([150, 140]))
    expect(fake.preview).toHaveBeenCalledTimes(1)

    let cancelled = false
    act(() => { cancelled = result.current.cancel() })
    expect(cancelled).toBe(true)
    expect(fake.cancelPreview).toHaveBeenCalledWith('txn1')
    expect(fake.commitPreview).not.toHaveBeenCalled()
    expect(fake.execute).not.toHaveBeenCalled()
    expect(options.beginEdit).not.toHaveBeenCalled()
    expect(result.current.armed || result.current.placing).toBe(false)
  })

  it('drops a half-placed note when another sheet is shown', () => {
    const fake = fakeSession()
    const options = toolOptions(fake.session)
    const { result, rerender } = renderHook(props => useNoteTool(props), { initialProps: options })
    act(() => result.current.start())
    act(() => result.current.onAnchorPick(null, [130, 140]))
    act(() => result.current.onTextMove([150, 160]))
    rerender({ ...options })
    expect(result.current.placing).toBe(true)
    rerender({ ...options, sheetId: 's2' })
    act(() => result.current.onPlace([150, 160]))
    expect(result.current.placing).toBe(false)
    expect(fake.cancelPreview).toHaveBeenCalledWith('txn1')
    expect(fake.commitPreview).not.toHaveBeenCalled()
  })

  it('resolves the leader anchor on hover and clears it on a miss or leaving the armed mode', () => {
    const anchor: DrawingLeaderResult = {
      anchor: ANCHOR,
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      origin: [100, 100],
      tip: [110, 120],
    }
    const fake = fakeSession({ anchor })
    const options = toolOptions(fake.session)
    const { result } = renderHook(() => useNoteTool(options))
    act(() => result.current.start())
    act(() => result.current.onAnchorHover('e:v1:q1', [110, 120]))
    expect(result.current.anchorHover?.pick).toBe('e:v1:q1')
    expect(result.current.anchorHover?.result.anchor).toEqual(ANCHOR)

    fake.leaderAt.mockReturnValueOnce(null)
    act(() => result.current.onAnchorHover('t:s1:title', [110, 120]))
    expect(result.current.anchorHover).toBeNull()

    act(() => result.current.onAnchorHover('e:v1:q1', [110, 120]))
    expect(result.current.anchorHover).not.toBeNull()
    act(() => result.current.onAnchorPick('e:v1:q1', [110, 120]))
    expect(result.current.placing).toBe(true)
    expect(result.current.anchorHover).toBeNull()

    act(() => result.current.start())
    act(() => result.current.onAnchorHover('e:v1:q1', [110, 120]))
    expect(result.current.anchorHover).not.toBeNull()
    act(() => result.current.cancel())
    expect(result.current.anchorHover).toBeNull()
  })
})
