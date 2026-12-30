// @vitest-environment jsdom
// The Decimals box against the real drawing engine (doc-wasm, the cylinder
// fixture seen face on): typing a count prints it, and emptying the box returns
// the dimension to the engine's automatic decimals.

import { useSyncExternalStore } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { DrawingEditPanel } from '../DrawingEditPanel'

const wasm = loadDocWasmNode()
const describeWasm = wasm ? describe : describe.skip
const cylinderTop = readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/cylinder-top.dvp'))

function sessionWithDiameter(): DrawingSession {
  const opened = newDrawingSession()
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  const { handle } = session
  expect(session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-demo', kind: 'part' },
    orientation: { named: 'top' }, at: [100, 100],
  }).ok).toBe(true)
  const request = handle.projectionRequests().find(candidate => candidate.view === 'v1')
  if (request === undefined) throw new Error('no projection request for v1')
  expect(handle.setProjection(request.key, 'g1', new Uint8Array(cylinderTop)).ok).toBe(true)
  const circles = handle.selectAnchors('v1', { source: 'circle', radius: 5 })
  if (!Array.isArray(circles) || circles[0] === undefined) throw new Error('the fixture has no circle')
  const circle = circles[0]
  expect(handle.setResolutions('part-demo', 'g1', [
    { query: circle.ref, status: 'resolved', minted: circle.ref },
  ]).ok).toBe(true)
  expect(session.execute({
    type: 'add_dimension', id: 'd1', view: '@v1', kind: 'diameter', a: circle, text_at: [20, 20],
  }).ok).toBe(true)
  return session
}

function Card({ session }: { session: DrawingSession }) {
  useSyncExternalStore(session.subscribe, session.version)
  return (
    <DrawingEditPanel
      doc={session.doc()}
      editingId="d1"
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

describeWasm('the Decimals box over the real engine', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it('prints the typed decimals and returns to automatic when emptied', () => {
    const session = sessionWithDiameter()
    const printed = () => session.handle.dimensions().find(row => row.id === 'd1')?.text
    const { unmount } = render(<Card session={session} />)
    const box = screen.getByLabelText('Decimals')
    expect(printed()).toBe('Ø10')
    expect(box).toHaveDisplayValue('')

    fireEvent.input(box, { target: { value: '3' } })
    expect(printed()).toBe('Ø10.000')
    expect(box).toHaveDisplayValue('3')

    fireEvent.input(box, { target: { value: '' } })
    expect(printed()).toBe('Ø10')
    expect(box).toHaveDisplayValue('')
    unmount()
    session.dispose()
  })
})
