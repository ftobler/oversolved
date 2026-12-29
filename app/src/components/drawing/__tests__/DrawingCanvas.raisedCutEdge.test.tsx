// @vitest-environment jsdom
// In a local cut the far edge of a wall lies over the cut edge, so a lit cut edge
// is drawn once more above it. Nothing else is, and the copy takes no clicks.

import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import type { DrawingAnchorResult } from '@/drawing/engine'
import { DrawingCanvas } from '@/components/drawing/DrawingCanvas'

const line = (pick: string, x2: number) =>
  `<line data-pick="${pick}" x1="10" y1="20" x2="${x2}" y2="20" fill="none" stroke="currentColor" stroke-width="0.5" />`

const groups = (rev: string, end: number) => [{
  key: 'view:v1',
  rev,
  svg: `<g data-group="view:v1" transform="matrix(1 0 0 -1 0 297)">${line('s:v1:@a|b', end)}${line('s:v1:other', 5)}${line('e:v1:far', 80)}</g>`,
}]

const RESULT: DrawingAnchorResult = {
  anchor: { ref: '@a|b', role: { section_edge: {} } }, view: 'v1', source: 'p', generation: 'g', shape: 'section_edge',
}

function canvas(props: Partial<Parameters<typeof DrawingCanvas>[0]>) {
  return (
    <DrawingCanvas
      groups={groups('1', 40)}
      paper={[420, 297]}
      hovered={null}
      selection={[]}
      pickInfo={() => null}
      viewAt={() => null}
      onHover={() => {}}
      onPick={() => {}}
      {...props}
    />
  )
}

const raised = (container: HTMLElement) => container.querySelector('.drawing-raised')!
const ends = (container: HTMLElement) => [...raised(container).children].map(copy => copy.getAttribute('x2'))

describe('a lit cut edge', () => {
  it('is raised above the lines of its view while a tool hovers or holds it', () => {
    const hover = { pick: 's:v1:@a|b', result: RESULT }
    const { container, rerender } = render(canvas({ anchorHover: hover }))
    expect(ends(container)).toEqual(['40'])
    const far = container.querySelector('.drawing-visible [data-pick="e:v1:far"]')!
    expect(far.compareDocumentPosition(raised(container)) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
    expect(raised(container).getAttribute('pointer-events')).toBe('none')
    // The one rule that colours a hovered element reaches the copy too.
    expect(raised(container).children[0]!.matches('.drawing-visible [data-pick="s:v1:@a|b"][stroke]')).toBe(true)
    rerender(canvas({ armedPicks: ['s:v1:@a|b', 's:v1:@a|b'] }))
    expect(ends(container)).toEqual(['40'])
    // It follows an edit of the part.
    rerender(canvas({ armedPicks: ['s:v1:@a|b'], groups: groups('2', 30) }))
    expect(ends(container)).toEqual(['30'])
    rerender(canvas({}))
    expect(ends(container)).toEqual([])
  })

  it('is the only thing raised', () => {
    const { container } = render(canvas({ hovered: 'e:v1:far', armedPicks: ['e:v1:far'] }))
    expect(ends(container)).toEqual([])
  })
})
