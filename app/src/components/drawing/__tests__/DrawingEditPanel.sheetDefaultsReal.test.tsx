// @vitest-environment jsdom
// The sheet card over the real drawing engine: a new drawing's general
// tolerance and surface finish are stored values the title block prints, and a
// cleared one leaves a blank box, without grey text that reads as a value.

import { useSyncExternalStore } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { DrawingEditPanel } from '../DrawingEditPanel'

const wasm = loadDocWasmNode()
const describeWasm = wasm ? describe : describe.skip

function Card({ session }: { session: DrawingSession }) {
  useSyncExternalStore(session.subscribe, session.version)
  return (
    <DrawingEditPanel
      doc={session.doc()}
      editingId="s1"
      session={session}
      statuses={[]}
      parts={[]}
      nameOf={() => undefined}
      onPickPart={vi.fn()}
      onRename={vi.fn()}
      onCommit={vi.fn()}
      onCancel={vi.fn()}
      reject={vi.fn()}
    />
  )
}

describeWasm('the sheet card of a new drawing', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it.each([
    ['Tolerances', 'ISO 2768-mK'],
    ['Surface finish', 'Ra 3.2'],
  ])('shows %s as a printed value that can be cleared', (label, value) => {
    const opened = newDrawingSession({ seed: 1 })
    if (!opened.ok) throw new Error(opened.message)
    const { session } = opened
    const { unmount } = render(<Card session={session} />)
    const box = screen.getByLabelText(label)
    expect(box).toHaveValue(value)
    expect(box).not.toHaveAttribute('placeholder')
    expect(session.handle.exportSvg('s1')).toContain(value)

    fireEvent.change(box, { target: { value: '' } })
    expect(box).toHaveValue('')
    expect(session.handle.exportSvg('s1')).not.toContain(value)
    unmount()
    session.dispose()
  })
})
