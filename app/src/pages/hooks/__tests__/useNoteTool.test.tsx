// @vitest-environment jsdom
// The Note tool's gesture: an element click arms a leader preview that follows
// the cursor and commits once; an empty-paper first click adds a plain label
// in the view under the cursor or on the sheet; Escape cancels without a
// committed change.

import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { Anchor } from '@/types/generated/drawing'
import type { DrawingAnchorResult, DrawingViewAt } from '@/drawing/engine'
import type { DrawingSession } from '@/drawing/session'
import { okResult } from '@/session/result'
import { NOTE_PLACING_PROMPT, NOTE_TOOL_PROMPT, useNoteTool } from '../useNoteTool'

const ANCHOR: Anchor = { ref: 'q1', role: 'whole' }

function fakeSession(options: {
  anchor?: DrawingAnchorResult | null
  viewAt?: (sheet: string, x: number, y: number) => DrawingViewAt | null
} = {}) {
  const execute = vi.fn((_mutation: unknown) => okResult(['n-exec']))
  const preview = vi.fn((_mutation: unknown) => okResult(['n-preview']))
  const beginPreview = vi.fn(() => ({ ...okResult(), id: 'txn1' }))
  const commitPreview = vi.fn((_id: string, _label?: string) => okResult())
  const cancelPreview = vi.fn((_id: string) => okResult())
  const anchorAt = vi.fn((_pick: string, _x: number, _y: number) => options.anchor ?? null)
  const viewAt = vi.fn((sheet: string, x: number, y: number) => options.viewAt?.(sheet, x, y) ?? null)
  const viewOrigin = vi.fn(() => [100, 100] as [number, number])
  const session = {
    handle: { anchorAt, viewAt, viewOrigin },
    execute,
    preview,
    beginPreview,
    commitPreview,
    cancelPreview,
  } as unknown as DrawingSession
  return { session, execute, preview, beginPreview, commitPreview, cancelPreview, anchorAt, viewAt }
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
    const anchor: DrawingAnchorResult = {
      anchor: ANCHOR,
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      origin: [100, 100],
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
      height: 3.5,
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
    expect(result.current.active).toBe(false)
    expect(options.beginEdit).toHaveBeenCalledWith('n-preview', { selectText: true })
    const addNotes = fake.preview.mock.calls
      .map(call => call[0] as { type?: string })
      .filter(mutation => mutation.type === 'add_note')
    expect(addNotes).toHaveLength(1)
  })

  it('adds a plain label inside the view under the cursor, not attached to it as a leader', () => {
    const fake = fakeSession({ viewAt: () => ({ view: 'v1', origin: [100, 100] }) })
    const options = toolOptions(fake.session)
    const { result } = renderHook(() => useNoteTool(options))
    act(() => result.current.start())
    act(() => result.current.onAnchorPick(null, [130, 140]))
    expect(fake.viewAt).toHaveBeenCalledWith('s1', 130, 140)
    expect(fake.execute).toHaveBeenCalledWith({
      type: 'add_note',
      attach: { view: '@v1' },
      at: [30, 40],
      text: 'NOTE',
      height: 3.5,
    })
    expect(options.beginEdit).toHaveBeenCalledWith('n-exec', { selectText: true })
  })

  it('refuses a non-anchorable pick instead of placing a plain label', () => {
    const fake = fakeSession({ anchor: null, viewAt: () => ({ view: 'v1', origin: [100, 100] }) })
    const options = toolOptions(fake.session)
    const { result } = renderHook(() => useNoteTool(options))
    act(() => result.current.start())
    act(() => result.current.onAnchorPick('t:s1:title', [130, 140]))
    expect(options.reject).toHaveBeenCalledWith('That element cannot be a note leader target.')
    expect(fake.execute).not.toHaveBeenCalled()
    expect(options.beginEdit).not.toHaveBeenCalled()
    expect(fake.viewAt).not.toHaveBeenCalled()
    expect(result.current.armed).toBe(true)
  })

  it('adds a sheet note when the click is outside every view', () => {
    const fake = fakeSession({ viewAt: () => null })
    const options = toolOptions(fake.session)
    const { result } = renderHook(() => useNoteTool(options))
    act(() => result.current.start())
    act(() => result.current.onAnchorPick(null, [130, 140]))
    expect(fake.viewAt).toHaveBeenCalledWith('s1', 130, 140)
    expect(fake.execute).toHaveBeenCalledWith({
      type: 'add_note',
      attach: { sheet: '@s1' },
      at: [130, 140],
      text: 'NOTE',
      height: 3.5,
    })
    expect(options.beginEdit).toHaveBeenCalledWith('n-exec', { selectText: true })
  })

  it('drops an open preview without committing when cancel runs', () => {
    const anchor: DrawingAnchorResult = {
      anchor: ANCHOR,
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      origin: [100, 100],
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
    expect(result.current.active).toBe(false)
  })

  it('resolves the leader anchor on hover and clears it on a miss or leaving the armed mode', () => {
    const anchor: DrawingAnchorResult = {
      anchor: ANCHOR,
      view: 'v1',
      source: 'part-1',
      generation: 'g1',
      origin: [100, 100],
    }
    const fake = fakeSession({ anchor })
    const options = toolOptions(fake.session)
    const { result } = renderHook(() => useNoteTool(options))
    act(() => result.current.start())
    act(() => result.current.onAnchorHover('e:v1:q1', [110, 120]))
    expect(result.current.anchorHover?.pick).toBe('e:v1:q1')
    expect(result.current.anchorHover?.result.anchor).toEqual(ANCHOR)

    fake.anchorAt.mockReturnValueOnce(null)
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
