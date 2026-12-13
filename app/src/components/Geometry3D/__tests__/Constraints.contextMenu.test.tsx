import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, fireEvent, createEvent } from '@testing-library/react'
import { useSketchUiStore, useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import type { Sketch, Constraints } from '@/types/cad'
import { installPointerEventStub } from '@/testing/pointerEventStub'
import { TILE_SHOW_DELAY_MS } from '@/components/Geometry3D/tileReveal'

installPointerEventStub('touch')

// A constraint tile is a DOM overlay, so the canvas right-click listener never
// sees its event. The tile has to claim the event itself and hand the page the
// picked constraint, or a projection tile has no way to open the freeze menu.

vi.mock('@react-three/fiber', () => ({
  useThree: () => ({}),
}))

vi.mock('@react-three/drei', () => ({
  Html: ({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) => (
    <div data-testid="html-wrapper" style={style}>{children}</div>
  ),
}))

vi.mock('@/utils/geometry/sketchHelpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/geometry/sketchHelpers')>()
  return {
    ...actual,
    getIconUrl: (kind: string) => {
      if (kind.startsWith('symbol_')) return '/icons/' + kind + '.svg'
      return undefined
    },
  }
})

vi.mock('@/components/Geometry3D/dimensions/Linear', () => ({
  LinearDimension: () => <div data-testid="linear-dim" />,
}))

vi.mock('@/components/Geometry3D/dimensions/Radial', () => ({
  RadiusDimension: () => <div data-testid="radius-dim" />,
  DiameterDimension: () => <div data-testid="diameter-dim" />,
}))

vi.mock('@/components/Geometry3D/dimensions/Angle', () => ({
  AngleDimension: () => <div data-testid="angle-dim" />,
}))

vi.mock('@/utils/geometry/drawGeometry', () => ({
  findEntitiesAtPoint: () => ['entity1'],
}))

import { ConstraintOverlays } from '@/components/Geometry3D/Constraints'

const sketch: Sketch = {
  line1: { start: [0, 0], end: [10, 0] } as Sketch[string],
}

const constraints: Constraints = {
  proj_face: { render: { kind: 'symbol_coincident', at: [5, 0] }, residual: 0 } as Constraints[string],
}

// Tiles are revealed by a hover now; every test here rests the pointer on the
// entity the mocked findEntitiesAtPoint names and runs the 500 ms clock.
function revealTiles(): void {
  act(() => { vi.advanceTimersByTime(TILE_SHOW_DELAY_MS) })
}

describe('ConstraintTile right-click', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useEditorState.setState({ normalSelection: new Set(), hoveredSelectionId: 'entity:sketch2:entity1' })
    useSketchUiStore.setState({ showConstraintTiles: true })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('claims the event, selects the tile and hands the page its constraint id', () => {
    const onSelectionContextMenu = vi.fn()
    const { container } = render(
      <ConstraintOverlays
        constraints={constraints}
        sketch={sketch}
        extent={10}
        featureId="sketch2"
        onSelectionContextMenu={onSelectionContextMenu}
      />,
    )
    revealTiles()

    const tile = container.querySelector('.icon')!.parentElement!
    const event = createEvent.contextMenu(tile, { clientX: 42, clientY: 24 })
    fireEvent(tile, event)

    expect(event.defaultPrevented).toBe(true)
    expect(useSketchEditorStore.getState().normalSelection.has('constraint:sketch2:proj_face')).toBe(true)
    expect(onSelectionContextMenu).toHaveBeenCalledWith('constraint:sketch2:proj_face', [42, 24])
  })
})

describe('ConstraintTile touch hold', () => {
  beforeEach(() => {
    useEditorState.setState({ normalSelection: new Set(), hoveredSelectionId: 'entity:sketch2:entity1' })
    useSketchUiStore.setState({ showConstraintTiles: true })
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens the same tile menu on a hold released in place', () => {
    const onSelectionContextMenu = vi.fn()
    const { container } = render(
      <ConstraintOverlays
        constraints={constraints}
        sketch={sketch}
        extent={10}
        featureId="sketch2"
        onSelectionContextMenu={onSelectionContextMenu}
      />,
    )
    revealTiles()

    const tile = container.querySelector('.icon')!.parentElement!
    fireEvent.pointerDown(tile, {
      bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'touch',
      clientX: 40, clientY: 20,
    })
    act(() => { vi.advanceTimersByTime(350) })
    fireEvent.pointerUp(window, { clientX: 42, clientY: 24, pointerId: 1 })

    expect(onSelectionContextMenu).toHaveBeenCalledTimes(1)
    expect(onSelectionContextMenu).toHaveBeenCalledWith('constraint:sketch2:proj_face', [42, 24])
    expect(useSketchEditorStore.getState().normalSelection.has('constraint:sketch2:proj_face')).toBe(true)
  })

  it('swallows the platform context menu during the hold', () => {
    const { container } = render(
      <ConstraintOverlays
        constraints={constraints}
        sketch={sketch}
        extent={10}
        featureId="sketch2"
        onSelectionContextMenu={vi.fn()}
      />,
    )
    revealTiles()

    const tile = container.querySelector('.icon')!.parentElement!
    fireEvent.pointerDown(tile, {
      bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'touch',
    })
    act(() => { vi.advanceTimersByTime(350) })
    expect(fireEvent.contextMenu(tile)).toBe(false)
    fireEvent.pointerUp(window, { pointerId: 1 })
  })
})
