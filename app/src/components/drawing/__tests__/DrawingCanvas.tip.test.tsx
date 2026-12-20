// @vitest-environment jsdom
//
// A broken dimension's "?" placeholder carries its status sentence as the tip
// text of its own pick element; a healthy dimension gets no tip.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import { DrawingCanvas } from '@/components/drawing/DrawingCanvas'

const RECT = {
  left: 0,
  top: 0,
  width: 800,
  height: 600,
  right: 800,
  bottom: 600,
  x: 0,
  y: 0,
  toJSON: () => ({}),
} as DOMRect

const GROUPS = [{
  key: 'dimensions:v1',
  rev: '1',
  svg: '<g transform="matrix(1 0 0 -1 0 297)"><text data-pick="d:d1">?</text><text data-pick="d:d2">40</text></g>',
}]

function renderCanvas(dimensionTips: ReadonlyMap<string, string>) {
  return render(
    <DrawingCanvas
      groups={GROUPS}
      paper={[420, 297]}
      hovered={null}
      selection={[]}
      pickInfo={() => null}
      viewAt={() => null}
      onHover={() => {}}
      onPick={() => {}}
      dimensionTips={dimensionTips}
    />,
  )
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('drawing canvas dimension tip', () => {
  it('puts the status sentence on the broken placeholder only', async () => {
    const { container, rerender } = renderCanvas(new Map([
      ['d1', 'Dimension 1 in Base view 1 lost its reference'],
    ]))
    await waitFor(() => {
      expect(container.querySelector('.drawing-visible [data-pick="d:d1"]')?.getAttribute('title'))
        .toBe('Dimension 1 in Base view 1 lost its reference')
    })
    expect(container.querySelector('.drawing-visible [data-pick="d:d2"]')?.getAttribute('title')).toBeNull()

    rerender(
      <DrawingCanvas
        groups={GROUPS}
        paper={[420, 297]}
        hovered={null}
        selection={[]}
        pickInfo={() => null}
        viewAt={() => null}
        onHover={() => {}}
        onPick={() => {}}
        dimensionTips={new Map()}
      />,
    )
    await waitFor(() => {
      expect(container.querySelector('.drawing-visible [data-pick="d:d1"]')?.getAttribute('title')).toBeNull()
    })
  })

  it('does not rewalk the groups when only an unrelated prop changes', async () => {
    const tips = new Map([['d1', 'Dimension 1 is broken']])
    const { container, rerender } = renderCanvas(tips)
    await waitFor(() => {
      expect(container.querySelector('.drawing-visible [data-pick="d:d1"]')?.getAttribute('title'))
        .toBe('Dimension 1 is broken')
    })
    const svg = container.querySelector('svg')!
    const spy = vi.spyOn(svg, 'querySelectorAll')
    rerender(
      <DrawingCanvas
        groups={GROUPS}
        paper={[420, 297]}
        hovered={null}
        selection={['v1']}
        pickInfo={() => null}
        viewAt={() => null}
        onHover={() => {}}
        onPick={() => {}}
        dimensionTips={tips}
      />,
    )
    expect(spy).not.toHaveBeenCalledWith('[data-pick^="d:"], [data-pick^="n:"]')
    expect(container.querySelector('.drawing-visible [data-pick="d:d1"]')?.getAttribute('title'))
      .toBe('Dimension 1 is broken')
  })

  it('puts a lost note leader sentence on every primitive carrying the note pick', async () => {
    const { container } = render(
      <DrawingCanvas
        groups={[{
          key: 'annotations:v1',
          rev: '1',
          svg: '<g transform="matrix(1 0 0 -1 0 297)"><text data-pick="n:n1">N</text><line data-pick="n:n1"/><text data-pick="n:n2">M</text></g>',
        }]}
        paper={[420, 297]}
        hovered={null}
        selection={[]}
        pickInfo={() => null}
        viewAt={() => null}
        onHover={() => {}}
        onPick={() => {}}
        noteTips={new Map([['n1', 'Leader target lost']])}
      />,
    )
    await waitFor(() => {
      const nodes = [...container.querySelectorAll('.drawing-visible [data-pick="n:n1"]')]
      expect(nodes).toHaveLength(2)
      expect(nodes.every(node => node.getAttribute('title') === 'Leader target lost')).toBe(true)
    })
    expect(container.querySelector('.drawing-visible [data-pick="n:n2"]')?.getAttribute('title')).toBeNull()
  })
})
