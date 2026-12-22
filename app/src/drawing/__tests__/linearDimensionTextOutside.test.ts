// A linear dimension whose text is moved past an extension line flips to
// the "text outside" form over the real drawing engine (doc-wasm, the
// box-front projection fixture): the arrowheads turn outside the extension
// lines and point in at them, and the dimension line runs on under the text.

import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import type { DrawingHandle } from '../engine'
import { installDrawingWasm, newDrawing } from '../engine'

const wasm = loadDocWasmNode()
const describeWasm = wasm ? describe : describe.skip
const boxFront = readFileSync(resolve(process.cwd(), '../drawing-core/tests/fixtures/box-front.dvp'))

type Segment = [number, number, number, number]

interface Drawn {
  lines: Segment[]
  // Each arrowhead as its tip and the unit direction it points along.
  arrows: { tip: [number, number], dir: [number, number] }[]
}

function openWithBoxFront(): DrawingHandle {
  const result = newDrawing('iso')
  if (!result.ok) throw new Error(result.message)
  const handle = result.handle
  expect(handle.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-demo', kind: 'part' },
    orientation: { named: 'front' }, at: [100, 100],
  }).ok).toBe(true)
  const request = handle.projectionRequests().find(candidate => candidate.view === 'v1')
  if (request === undefined) throw new Error('no projection request for v1')
  expect(handle.setProjection(request.key, 'g1', new Uint8Array(boxFront)).ok).toBe(true)
  const left = handle.selectAnchors('v1', { source: 'edge', orientation: 'vertical', extreme: 'x_min' })
  const right = handle.selectAnchors('v1', { source: 'edge', orientation: 'vertical', extreme: 'x_max' })
  if (!Array.isArray(left) || !Array.isArray(right) || left[0] === undefined || right[0] === undefined) {
    throw new Error('the box-front fixture has no left and right vertical edges')
  }
  expect(handle.setResolutions('part-demo', 'g1', [left[0], right[0]].map(anchor => ({
    query: anchor.ref, status: 'resolved' as const, minted: anchor.ref,
  }))).ok).toBe(true)
  expect(handle.execute({
    type: 'add_dimension', id: 'd1', view: '@v1', kind: 'linear', along: 'view_x',
    a: left[0], b: right[0], text_at: [0, -20],
  }).ok).toBe(true)
  return handle
}

// The dimension's own lines and arrowheads read back from its rendered SVG.
function drawn(handle: DrawingHandle): Drawn {
  const group = handle.render('interactive').find(candidate => candidate.key === 'dimensions:v1')
  if (group === undefined) throw new Error('no dimension render group')
  const elements = group.svg.split('\n').filter(line => line.includes('data-pick="d:d1"'))
  const lines = elements.flatMap(element => {
    const match = /<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/.exec(element)
    return match === null ? [] : [[1, 2, 3, 4].map(index => Number(match[index])) as Segment]
  })
  const arrows = elements.flatMap(element => {
    const match = /<(?:polygon|polyline) points="([^"]+)"/.exec(element)
    if (match === null) return []
    const points = match[1]!.trim().split(/\s+/).map(pair => pair.split(',').map(Number) as [number, number])
    if (points.length !== 3) return []
    const [tip, b, c] = points as [[number, number], [number, number], [number, number]]
    const base = [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2]
    const length = Math.hypot(tip[0] - base[0]!, tip[1] - base[1]!)
    return [{ tip, dir: [(tip[0] - base[0]!) / length, (tip[1] - base[1]!) / length] as [number, number] }]
  })
  return { lines, arrows }
}

// The one horizontal line among the dimension's strokes: the extension
// lines of a view_x dimension are vertical.
function dimensionLine(lines: Segment[]): { from: number, to: number, y: number } {
  const horizontal = lines.filter(line => Math.abs(line[1] - line[3]) < 1e-9)
  expect(horizontal, JSON.stringify(lines)).toHaveLength(1)
  const [x1, y, x2] = horizontal[0]!
  return { from: Math.min(x1, x2), to: Math.max(x1, x2), y }
}

describeWasm('a linear dimension with its text outside (doc-wasm)', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it('flips its arrows and runs its line under the text once the text passes an extension line', () => {
    const handle = openWithBoxFront()
    const origin = handle.viewOrigin('v1')
    if (origin === null) throw new Error('v1 has no view origin')
    // The arrow tips sit on the extension lines in either form: centre the
    // text between them first.
    const tips = drawn(handle).arrows.map(arrow => arrow.tip[0]).sort((a, b) => a - b)
    expect(tips).toHaveLength(2)
    const middle = (tips[0]! + tips[1]!) / 2
    expect(handle.execute({
      type: 'move_dimension_text', target: '@d1', to: [middle - origin[0], -20],
    }).ok).toBe(true)
    const inside = drawn(handle)
    const span = dimensionLine(inside.lines)
    expect(inside.arrows, JSON.stringify(inside)).toHaveLength(2)
    // Inside: the line ends at the extension lines and each arrow points
    // away from the other, out at its own extension line.
    const [low, high] = [...inside.arrows].sort((a, b) => a.tip[0] - b.tip[0])
    expect(low!.tip[0]).toBeCloseTo(span.from, 9)
    expect(high!.tip[0]).toBeCloseTo(span.to, 9)
    expect(low!.dir[0]).toBeLessThan(-0.99)
    expect(high!.dir[0]).toBeGreaterThan(0.99)

    // Text dragged well past the right extension line.
    const width = span.to - span.from
    const textX = span.to + 25
    expect(handle.execute({
      type: 'move_dimension_text', target: '@d1', to: [textX - origin[0], -20],
    }).ok).toBe(true)
    const outside = drawn(handle)
    const line = dimensionLine(outside.lines)
    expect(outside.arrows).toHaveLength(2)
    const [left, right] = [...outside.arrows].sort((a, b) => a.tip[0] - b.tip[0])
    // The tips stay on the extension lines; the arrows now point inward.
    expect(left!.tip[0]).toBeCloseTo(span.from, 9)
    expect(right!.tip[0]).toBeCloseTo(span.to, 9)
    expect(left!.dir[0]).toBeGreaterThan(0.99)
    expect(right!.dir[0]).toBeLessThan(-0.99)
    // One continuous line from a tail behind the left arrow to past the text.
    expect(line.from).toBeLessThan(span.from - 3)
    expect(line.to).toBeGreaterThan(textX)
    expect(line.to - line.from).toBeGreaterThan(width + 25)
    handle.dispose()
  })
})
