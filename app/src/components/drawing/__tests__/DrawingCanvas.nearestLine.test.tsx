// @vitest-environment jsdom
//
// Every drawn line takes the pointer 14 px wide, so at 1:1 a thread's major line
// covers the bore line half a millimetre beside it. The canvas picks the nearer
// of the two and not the one that happens to be drawn last.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { DrawingCanvas } from '@/components/drawing/DrawingCanvas'

const PAPER: [number, number] = [420, 297]
const RECT = {
  left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
} as DOMRect

const line = (pick: string, x: number) =>
  `<line data-pick="${pick}" x1="${x}" y1="100" x2="${x}" y2="108" fill="none" stroke="currentColor" stroke-width="0.25" />`

const GROUPS = [{
  key: 'view:v1',
  rev: '1',
  svg: [
    '<g data-group="view:v1" transform="matrix(1 0 0 -1 0 297)">',
    line('e:v1:entry', 102.5),
    line('o:v1:bore:0', 102.5),
    line('h:v1:bore:major_b', 103),
    line('d:d1', 104),
    '</g>',
  ].join(''),
}]

function clientForSheet(svg: Element, x: number, y: number): [number, number] {
  const [vx, vy, vw, vh] = (svg.getAttribute('viewBox') ?? '').trim().split(/\s+/).map(Number)
  return [((x - vx!) / vw!) * RECT.width, ((PAPER[1] - y - vy!) / vh!) * RECT.height]
}

/** The canvas with a stand-in for the browser's hit test: every hit line lies
 *  under the pointer, the last drawn on top. */
function canvas(props: Partial<Parameters<typeof DrawingCanvas>[0]>) {
  const { container } = render(
    <DrawingCanvas
      groups={GROUPS}
      paper={PAPER}
      hovered={null}
      selection={[]}
      pickInfo={() => null}
      viewAt={() => null}
      onHover={() => {}}
      onPick={() => {}}
      {...props}
    />,
  )
  const svg = container.querySelector('svg')!
  const hits = [...svg.querySelectorAll('.drawing-hit line')]
  for (const hit of hits) {
    const at = (name: string) => Number(hit.getAttribute(name))
    Object.assign(hit, {
      getTotalLength: () => at('y2') - at('y1'),
      getPointAtLength: (s: number) => ({ x: at('x1'), y: at('y1') + s }),
    })
  }
  const under = (...picks: string[]) => {
    const found = hits.filter(hit => picks.includes(hit.getAttribute('data-pick')!)).reverse()
    document.elementsFromPoint = () => [...found, svg]
    return found[0]!
  }
  const press = (type: string, target: Element, x: number, y: number) => {
    const [clientX, clientY] = clientForSheet(svg, x, y)
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY }))
  }
  return { under, press }
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(document, 'elementsFromPoint')
})

describe('the nearer of two overlapping lines takes the pointer', () => {
  it('hovers the bore on its side and the thread on the other', () => {
    const onHover = vi.fn()
    const { under, press } = canvas({ onHover, onAnchorPick: () => {} })
    const top = under('o:v1:bore:0', 'h:v1:bore:major_b')
    press('pointermove', top, 102.6, 104)
    press('pointermove', top, 102.9, 104)
    expect(onHover.mock.calls.map(call => call[0])).toEqual(['o:v1:bore:0', 'h:v1:bore:major_b'])
  })

  it('clicks what it hovers', () => {
    const onAnchorPick = vi.fn()
    const { under, press } = canvas({ onAnchorPick })
    press('pointerdown', under('o:v1:bore:0', 'h:v1:bore:major_b'), 102.6, 104)
    expect(onAnchorPick.mock.calls[0]![0]).toBe('o:v1:bore:0')
  })

  it('keeps the upper of two lines on one place', () => {
    const onHover = vi.fn()
    const { under, press } = canvas({ onHover, onAnchorPick: () => {} })
    press('pointermove', under('e:v1:entry', 'o:v1:bore:0'), 102.6, 104)
    expect(onHover.mock.calls[0]![0]).toBe('o:v1:bore:0')
  })

  it('leaves an annotation over the view on top', () => {
    const onHover = vi.fn()
    const { under, press } = canvas({ onHover, onAnchorPick: () => {} })
    press('pointermove', under('h:v1:bore:major_b', 'd:d1'), 103, 104)
    expect(onHover.mock.calls[0]![0]).toBe('d:d1')
  })
})
