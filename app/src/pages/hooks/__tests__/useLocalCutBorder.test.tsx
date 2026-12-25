// @vitest-environment jsdom
// Reshaping a local cut's border over the real engine, and a drag whose cut goes
// away under the pointer.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { useLocalCutBorder } from '../useLocalCutBorder'

type P = [number, number]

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
  for (const id of ['c1', 'c2']) {
    session.execute({
      type: 'add_local_cut', id, view: '@v1',
      boundary: { rect: [[-5, -5], [5, 5]] }, depth: { type: 'at', depth: 1 },
    })
  }
  for (const request of session.handle.projectionRequests()) session.handle.setProjection(request.key, 'g1', fixture)
  return session
}

/** The hook with a corner of c1 held and moved. */
function dragging(session: DrawingSession) {
  const options = { session, cutId: 'c1' as string | null, revision: 0, reject: vi.fn() }
  const hook = renderHook((props: typeof options) => useLocalCutBorder(props), { initialProps: options })
  const { handles } = session.handle.localCutBorderOf('c1')!
  const corner: P = [handles[2][0], handles[2][1]]
  const before = hook.result.current.overlay
  act(() => hook.result.current.sheetDrag!.onStart(corner, null, SNAP))
  act(() => hook.result.current.sheetDrag!.onMove([corner[0] + 3, corner[1] + 3], SNAP))
  expect(hook.result.current.overlay).not.toEqual(before)
  return { ...hook, options, drag: hook.result.current.sheetDrag! }
}

describe('useLocalCutBorder', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it('stores the dragged border as one change', () => {
    const session = newSession()
    const undo = session.history().undo.length
    const { drag } = dragging(session)
    act(() => drag.onEnd(true))
    expect(session.history().undo).toHaveLength(undo + 1)
    session.dispose()
  })

  it.each([
    ['is deleted', null],
    ['gives way to another', 'c2'],
  ])('leaves no border behind when the cut %s during the drag', (_name, next) => {
    const session = newSession()
    const { result, rerender, options, drag } = dragging(session)
    if (next === null) session.execute({ type: 'delete_feature', target: '@c1' })
    const version = session.version()
    rerender({ ...options, cutId: next, revision: 1 })
    const own = next === null ? undefined : session.handle.localCutBorderOf(next)!.handles
    expect(result.current.overlay?.marks).toEqual(own)
    // The pointer is still down: neither its moves nor its release count.
    act(() => drag.onMove([230, 180], SNAP))
    expect(result.current.overlay?.marks).toEqual(own)
    act(() => drag.onEnd(true))
    expect(session.version()).toBe(version)
    expect(options.reject).not.toHaveBeenCalled()
    session.dispose()
  })
})
