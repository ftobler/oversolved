// @vitest-environment jsdom
//
// A double-click on a sheet element reports its pick so the page opens that
// feature's card. Empty paper and an active tool report nothing, and the two
// clicks before it never commit a view drag.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import type { DrawingPickInfo } from '@/drawing/engine'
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
  key: 'view',
  rev: '1',
  svg: '<g data-group="view:v1"><rect data-pick="e:v1:q" x="0" y="0" width="20" height="20" /></g>',
}]

const INFO: DrawingPickInfo = { kind: 'edge', view: 'v1' }

function pointer(type: string, init: MouseEventInit): MouseEvent {
  return new MouseEvent(type, { bubbles: true, ...init })
}

function renderCanvas(overrides: Partial<Parameters<typeof DrawingCanvas>[0]> = {}) {
  const onEditPick = vi.fn<(pick: string, info: DrawingPickInfo | null) => void>()
  const onPick = vi.fn<(pick: string, info: DrawingPickInfo | null) => void>()
  const utils = render(
    <DrawingCanvas
      groups={GROUPS}
      paper={[420, 297]}
      hovered={null}
      selection={[]}
      pickInfo={pick => pick === 'e:v1:q' ? INFO : null}
      viewAt={id => id === 'v1' ? [100, 100] : null}
      onHover={() => {}}
      onPick={onPick}
      onEditPick={onEditPick}
      {...overrides}
    />,
  )
  const svg = utils.container.querySelector<SVGSVGElement>('svg')!
  const edge = utils.container.querySelector<SVGElement>('.drawing-hit [data-pick="e:v1:q"]')!
  return { ...utils, svg, edge, onEditPick, onPick }
}

beforeEach(() => {
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => RECT)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('drawing canvas double-click', () => {
  it('gives title block fields no reach over their neighbours', () => {
    const { container } = renderCanvas()
    const css = [...container.querySelectorAll('style')].map(node => node.textContent).join('\n')
    const reach = css.indexOf('stroke-width: 14px')
    const none = css.indexOf('.drawing-hit [data-pick^="t:"] { stroke-width: 0 !important; }')
    expect(reach).toBeGreaterThanOrEqual(0)
    // Equal specificity, so the later rule is the one that holds.
    expect(none).toBeGreaterThan(reach)
  })

  it('reports the element pick', () => {
    const { edge, onEditPick } = renderCanvas()
    fireEvent.doubleClick(edge)
    expect(onEditPick).toHaveBeenCalledTimes(1)
    expect(onEditPick).toHaveBeenCalledWith('e:v1:q', INFO)
  })

  it('reports nothing on empty paper', () => {
    const { svg, onEditPick } = renderCanvas()
    fireEvent.doubleClick(svg)
    expect(onEditPick).not.toHaveBeenCalled()
  })

  it('reports nothing while an anchor tool owns the clicks', () => {
    const { edge, onEditPick } = renderCanvas({ toolActive: true, onAnchorPick: () => {} })
    fireEvent.doubleClick(edge)
    expect(onEditPick).not.toHaveBeenCalled()
  })

  it('reports nothing while a placement ghost owns the clicks', () => {
    const { edge, onEditPick } = renderCanvas({ toolActive: true, ghost: { kind: 'base', size: [40, 25] }, onPlace: () => {} })
    fireEvent.doubleClick(edge)
    expect(onEditPick).not.toHaveBeenCalled()
  })

  it('commits no view drag for the two clicks without travel', () => {
    const onViewDragStart = vi.fn<(viewId: string) => void>()
    const onViewDragEnd = vi.fn<(moved: boolean) => void>()
    const { edge, onEditPick, onPick } = renderCanvas({ onViewDragStart, onViewDragMove: () => {}, onViewDragEnd })
    for (let k = 0; k < 2; k += 1) {
      fireEvent(edge, pointer('pointerdown', { button: 0, buttons: 1, clientX: 50, clientY: 50 }))
      fireEvent(edge, pointer('pointerup', { button: 0, clientX: 50, clientY: 50 }))
    }
    fireEvent.doubleClick(edge)
    expect(onViewDragStart).not.toHaveBeenCalled()
    expect(onViewDragEnd).not.toHaveBeenCalled()
    expect(onPick).toHaveBeenCalledTimes(2)
    expect(onEditPick).toHaveBeenCalledWith('e:v1:q', INFO)
  })
})
