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

  it('keeps an unchanged group DOM and title while a changed group restamps', async () => {
    const annotationSvg = '<g transform="matrix(1 0 0 -1 0 297)"><text data-pick="n:n1">N</text></g>'
    const dimensionSvg = '<g transform="matrix(1 0 0 -1 0 297)"><text data-pick="d:d1">?</text></g>'
    const dimensionTips = new Map([['d1', 'Dimension 1 is broken']])
    const noteTips = new Map([['n1', 'Leader target lost']])
    const initial = [
      { key: 'dimensions:v1', rev: '1', svg: dimensionSvg },
      { key: 'annotations:v1', rev: '1', svg: annotationSvg },
    ]
    const { container, rerender } = render(
      <DrawingCanvas
        groups={initial}
        paper={[420, 297]}
        hovered={null}
        selection={[]}
        pickInfo={() => null}
        viewAt={() => null}
        onHover={() => {}}
        onPick={() => {}}
        dimensionTips={dimensionTips}
        noteTips={noteTips}
      />,
    )
    await waitFor(() => {
      expect(container.querySelector('.drawing-visible [data-pick="d:d1"]')?.getAttribute('title'))
        .toBe('Dimension 1 is broken')
      expect(container.querySelector('.drawing-visible [data-pick="n:n1"]')?.getAttribute('title'))
        .toBe('Leader target lost')
    })
    const unchangedGroup = container.querySelector('.drawing-visible [data-group-id="annotations:v1"]')!
    const unchangedNode = container.querySelector('.drawing-visible [data-pick="n:n1"]')!
    const changedNodeBefore = container.querySelector('.drawing-visible [data-pick="d:d1"]')!
    const spy = vi.spyOn(container.querySelector('svg')!, 'querySelectorAll')
    const changed = [
      { key: 'dimensions:v1', rev: '2', svg: '<g transform="matrix(1 0 0 -1 0 297)"><text data-pick="d:d1">42</text></g>' },
      { key: 'annotations:v1', rev: '1', svg: annotationSvg },
    ]
    rerender(
      <DrawingCanvas
        groups={changed}
        paper={[420, 297]}
        hovered={null}
        selection={[]}
        pickInfo={() => null}
        viewAt={() => null}
        onHover={() => {}}
        onPick={() => {}}
        dimensionTips={dimensionTips}
        noteTips={noteTips}
      />,
    )
    await waitFor(() => {
      const node = container.querySelector('.drawing-visible [data-pick="d:d1"]')
      expect(node?.textContent).toBe('42')
      expect(node?.getAttribute('title')).toBe('Dimension 1 is broken')
    })
    expect(spy).toHaveBeenCalledWith('[data-pick^="d:"], [data-pick^="m:"], [data-pick^="n:"]')
    expect(container.querySelector('.drawing-visible [data-group-id="annotations:v1"]')).toBe(unchangedGroup)
    expect(container.querySelector('.drawing-visible [data-pick="n:n1"]')).toBe(unchangedNode)
    expect(unchangedNode.getAttribute('title')).toBe('Leader target lost')
    expect(container.querySelector('.drawing-visible [data-pick="d:d1"]')).not.toBe(changedNodeBefore)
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
