// @vitest-environment jsdom
//
// The group HTML cache belongs to one canvas instance and is pruned to the
// live groups: a remount starts fresh, and changing the groups drops the
// keys that left. Unchanged groups keep their HTML object, so their DOM and
// stamped status titles survive unrelated rerenders.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import { DrawingCanvas } from '@/components/drawing/DrawingCanvas'
import { pruneGroupHtmlCache, stableGroupHtml, type GroupHtmlCache } from '@/components/drawing/groupHtmlCache'
import type { DrawingEngineGroup } from '@/drawing/engine'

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

const GROUP_A: DrawingEngineGroup = {
  key: 'dimensions:v1',
  rev: '1',
  svg: '<g transform="matrix(1 0 0 -1 0 297)"><text data-pick="d:d1">?</text></g>',
}
const GROUP_B: DrawingEngineGroup = {
  key: 'annotations:v1',
  rev: '1',
  svg: '<g transform="matrix(1 0 0 -1 0 297)"><text data-pick="n:n1">N</text></g>',
}

function renderCanvas(groups: readonly DrawingEngineGroup[]) {
  return render(
    <DrawingCanvas
      groups={[...groups]}
      paper={[420, 297]}
      hovered={null}
      selection={[]}
      pickInfo={() => null}
      viewAt={() => null}
      onHover={() => {}}
      onPick={() => {}}
      dimensionTips={new Map([['d1', 'Dimension 1 is broken']])}
      noteTips={new Map([['n1', 'Leader target lost']])}
    />,
  )
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('DrawingCanvas group HTML cache', () => {
  it('reuses the HTML object for an unchanged group and replaces it on a change', () => {
    const cache: GroupHtmlCache = new Map()
    const first = stableGroupHtml(cache, GROUP_A)
    expect(stableGroupHtml(cache, GROUP_A)).toBe(first)
    const changed = stableGroupHtml(cache, { ...GROUP_A, rev: '2', svg: '<g><text data-pick="d:d1">42</text></g>' })
    expect(changed).not.toBe(first)
    expect(stableGroupHtml(cache, { ...GROUP_A, rev: '2', svg: '<g><text data-pick="d:d1">42</text></g>' })).toBe(changed)
  })

  it('prunes entries for groups that left the current groups array', () => {
    const cache: GroupHtmlCache = new Map()
    stableGroupHtml(cache, GROUP_A)
    stableGroupHtml(cache, GROUP_B)
    pruneGroupHtmlCache(cache, [GROUP_A])
    expect([...cache.keys()]).toEqual(['dimensions:v1'])
    pruneGroupHtmlCache(cache, [])
    expect(cache.size).toBe(0)
  })

  it('keeps an unchanged group DOM while a changed group restamps after a groups change', async () => {
    const { container, rerender } = renderCanvas([GROUP_A, GROUP_B])
    await waitFor(() => {
      expect(container.querySelector('.drawing-visible [data-pick="d:d1"]')?.getAttribute('title')).toBe('Dimension 1 is broken')
      expect(container.querySelector('.drawing-visible [data-pick="n:n1"]')?.getAttribute('title')).toBe('Leader target lost')
    })
    const unchangedGroup = container.querySelector('.drawing-visible [data-group-id="annotations:v1"]')!
    const unchangedNode = container.querySelector('.drawing-visible [data-pick="n:n1"]')!
    rerender(
      <DrawingCanvas
        groups={[{ ...GROUP_A, rev: '2', svg: '<g transform="matrix(1 0 0 -1 0 297)"><text data-pick="d:d1">42</text></g>' }, GROUP_B]}
        paper={[420, 297]}
        hovered={null}
        selection={[]}
        pickInfo={() => null}
        viewAt={() => null}
        onHover={() => {}}
        onPick={() => {}}
        dimensionTips={new Map([['d1', 'Dimension 1 is broken']])}
        noteTips={new Map([['n1', 'Leader target lost']])}
      />,
    )
    await waitFor(() => {
      expect(container.querySelector('.drawing-visible [data-pick="d:d1"]')?.textContent).toBe('42')
      expect(container.querySelector('.drawing-visible [data-pick="d:d1"]')?.getAttribute('title')).toBe('Dimension 1 is broken')
    })
    expect(container.querySelector('.drawing-visible [data-group-id="annotations:v1"]')).toBe(unchangedGroup)
    expect(container.querySelector('.drawing-visible [data-pick="n:n1"]')).toBe(unchangedNode)
    expect(unchangedNode.getAttribute('title')).toBe('Leader target lost')
  })

  it('rebuilds from a fresh cache on remount and restamps the titles', async () => {
    const first = renderCanvas([GROUP_A])
    await waitFor(() => {
      expect(first.container.querySelector('.drawing-visible [data-pick="d:d1"]')?.getAttribute('title')).toBe('Dimension 1 is broken')
    })
    first.unmount()
    const second = renderCanvas([GROUP_A])
    await waitFor(() => {
      expect(second.container.querySelector('.drawing-visible [data-pick="d:d1"]')?.getAttribute('title')).toBe('Dimension 1 is broken')
    })
    expect(second.container.querySelector('.drawing-visible [data-pick="d:d1"]')).not.toBe(first.container.querySelector('.drawing-visible [data-pick="d:d1"]'))
  })

  it('drops a removed group and keeps the surviving group DOM on the next render', async () => {
    const { container, rerender } = renderCanvas([GROUP_A, GROUP_B])
    await waitFor(() => {
      expect(container.querySelector('.drawing-visible [data-pick="n:n1"]')?.getAttribute('title')).toBe('Leader target lost')
    })
    const survivingNode = container.querySelector('.drawing-visible [data-pick="n:n1"]')!
    rerender(
      <DrawingCanvas
        groups={[GROUP_B]}
        paper={[420, 297]}
        hovered={null}
        selection={[]}
        pickInfo={() => null}
        viewAt={() => null}
        onHover={() => {}}
        onPick={() => {}}
        dimensionTips={new Map([['d1', 'Dimension 1 is broken']])}
        noteTips={new Map([['n1', 'Leader target lost']])}
      />,
    )
    await waitFor(() => {
      expect(container.querySelector('.drawing-visible [data-pick="d:d1"]')).toBeNull()
    })
    expect(container.querySelector('.drawing-visible [data-pick="n:n1"]')).toBe(survivingNode)
    expect(survivingNode.getAttribute('title')).toBe('Leader target lost')
  })
})
