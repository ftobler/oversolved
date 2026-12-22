import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act } from '@testing-library/react'
import { useSketchEditorStore, setSketchCallback, useSketchUiStore } from '@/stores/sketchEditorStore'
import { dimensionEditorIcon } from '@/stores/dimensionEditor'
import type { DragState } from '@/stores/sketchEditorStore'

/**
 * AngleDimension wraps the pure computeAngleDimension geometry in JSX: which
 * arc endpoints the tangent arrowheads hang off, when the radial witness lines
 * are needed, how a supplement-quadrant label shows (and encodes) 180 - theta,
 * and how a live drag re-anchors around the vertex. Assertions pin the
 * coordinates and the label text, not just the component tree.
 */

const spies = vi.hoisted(() => ({
  Line: vi.fn(),
  Arrowhead: vi.fn(),
  ExtensionLine: vi.fn(),
  Label: vi.fn(),
  // The dispatched handlers are where a click now arrives: the label text is
  // pointer-events: none and the ID ring routes through useDimDispatchRegistration.
  dispatch: [] as Array<Record<string, (...args: unknown[]) => void>>,
}))

vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: { isOrthographicCamera: true, zoom: 1 } }),
  useFrame: vi.fn(),
}))
vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => { spies.Line(props); return null },
}))
vi.mock('../primitives', () => ({
  Arrowhead: (props: Record<string, unknown>) => { spies.Arrowhead(props); return null },
  ExtensionLine: (props: Record<string, unknown>) => { spies.ExtensionLine(props); return null },
}))
vi.mock('../DimensionLabel', () => ({
  DimensionLabel: (props: Record<string, unknown>) => { spies.Label(props); return null },
}))
vi.mock('@/picking/useDimensionLabelIdRegistration', () => ({
  useDimensionLabelIdRegistration: vi.fn(),
}))
vi.mock('../useDimDispatchRegistration', () => ({
  useDimDispatchRegistration: (_cid: string, target: Record<string, (...args: unknown[]) => void>) => {
    spies.dispatch.push(target)
  },
}))

import { AngleDimension } from '../Angle'
import { useEditorState } from '@/hooks/useEditorState'
import { RENDER_ORDER_EDITING } from '@/utils/core/partColors'

type Dim = React.ComponentProps<typeof AngleDimension>['dim']
type Interaction = NonNullable<React.ComponentProps<typeof AngleDimension>['interaction']>

const INTERACTION: Interaction = {
  featureId: 'S1', entityId: 'L1', constraintId: 'c1', promptLabel: 'angle',
}

// Two perpendicular rays from the origin: line A along +X, line B along +Y.
const RIGHT_ANGLE: Dim = {
  kind: 'dim_angle', p1: [0, 0], p2: [10, 0], p3: [0, 0], p4: [0, 10], value: 90,
}

function lastLabel() {
  return spies.Label.mock.calls.at(-1)![0] as { x: number; y: number; label: string }
}

// The handlers the ID ring dispatches for the most recently rendered label.
function lastDispatch() {
  return spies.dispatch.at(-1)! as {
    onDoubleClick: (e: { stopPropagation: () => void; clientX: number; clientY: number }) => void
  }
}

beforeEach(() => {
  for (const s of [spies.Line, spies.Arrowhead, spies.ExtensionLine, spies.Label]) s.mockClear()
  spies.dispatch.length = 0
  useEditorState.setState({
    drag: null,
    dragPending: null,
    dragStartClient: null,
    isPointerDown: false,
    normalSelection: new Set(),
    hoveredConstraintEntityIds: new Set(),
  })
  useSketchUiStore.setState({
    pendingDialog: null,
  })
  setSketchCallback('onMutation', null)
})

describe('AngleDimension arc and arrows', () => {
  it('draws the arc at the default radius with tangent arrows pointing into the span ends', () => {
    render(<AngleDimension cid="c1" dim={RIGHT_ANGLE} />)

    // Two halves, both carrying the whole arc until the frame pass cuts the
    // label gap; either half shows the same arc at the default radius.
    const halves = spies.Line.mock.calls.map(call => call[0].points as number[][])
    expect(halves).toHaveLength(2)
    for (const arc of halves) {
      // Vertex (0,0), default arc radius 5, spanning 0 to 90 degrees.
      expect(arc[0][0]).toBeCloseTo(5, 6)
      expect(arc[0][1]).toBeCloseTo(0, 6)
      const end = arc[arc.length - 1]
      expect(end[0]).toBeCloseTo(0, 6)
      expect(end[1]).toBeCloseTo(5, 6)
    }

    // Start arrow: tip at (5,0), tangent points +Y into the span.
    const first = spies.Arrowhead.mock.calls[0][0]
    expect(first.tip[0]).toBeCloseTo(5, 6)
    expect(first.tip[1]).toBeCloseTo(0, 6)
    expect(first.from[0]).toBeCloseTo(5, 6)
    expect(first.from[1]).toBeCloseTo(1, 6)
    expect(lastLabel()).toMatchObject({ label: '90°' })
  })

  it('draws no radial witness lines when the arc already sits on the measured segments', () => {
    render(<AngleDimension cid="c1" dim={RIGHT_ANGLE} />)

    expect(spies.ExtensionLine).not.toHaveBeenCalled()
  })

  it('formats a fractional angle to one decimal place', () => {
    render(<AngleDimension cid="c1" dim={{ ...RIGHT_ANGLE, value: 90.5 }} />)

    expect(lastLabel()).toMatchObject({ label: '90.5°' })
  })

  it('adds radial witness lines when the arc radius falls short of the measured segments', () => {
    render(<AngleDimension cid="c1" dim={{
      kind: 'dim_angle', p1: [5, 0], p2: [15, 0], p3: [0, 5], p4: [0, 15], value: 90, pos: [3, 0],
    }} />)

    const witnesses = spies.ExtensionLine.mock.calls.map(c => c[0]) as { start: number[]; end: number[] }[]
    expect(witnesses).toHaveLength(2)
    expect(witnesses[0].start[0]).toBeCloseTo(5, 6)
    expect(witnesses[0].start[1]).toBeCloseTo(0, 6)
    expect(witnesses[0].end[0]).toBeCloseTo(3, 6)
    expect(witnesses[0].end[1]).toBeCloseTo(0, 6)
    expect(witnesses[1].start[0]).toBeCloseTo(0, 6)
    expect(witnesses[1].start[1]).toBeCloseTo(5, 6)
    expect(witnesses[1].end[0]).toBeCloseTo(0, 6)
    expect(witnesses[1].end[1]).toBeCloseTo(3, 6)
  })
})

describe('AngleDimension render layer', () => {
  it('puts the arc on the sketch edit layer', () => {
    render(<AngleDimension cid="c1" dim={RIGHT_ANGLE} />)

    expect(spies.Line).toHaveBeenCalled()
    for (const [props] of spies.Line.mock.calls) {
      expect(props.depthTest).toBe(false)
      expect(props.renderOrder).toBe(RENDER_ORDER_EDITING)
    }
  })
})

describe('AngleDimension supplement label', () => {
  // A row flagged into a supplement wedge: the render carries theta 120, so the
  // label shows the 60 the row stores.
  const SUPPLEMENT: Dim = { ...RIGHT_ANGLE, value: 120, pos: [-7, 7], supplement: true }

  it('displays 180 - theta for a row flagged into a supplement wedge', () => {
    render(<AngleDimension cid="c1" dim={SUPPLEMENT} />)

    expect(lastLabel()).toMatchObject({ label: '60°' })
  })

  // Line B at 60 degrees: theta wedges bisect at 30 and 210, supplement wedges
  // at 120 and 300. The pos points at 150 degrees, a supplement wedge.
  const SIXTY: Dim = {
    kind: 'dim_angle', p1: [0, 0], p2: [10, 0], p3: [0, 0],
    p4: [5, 5 * Math.tan(Math.PI / 3)], value: 60,
    pos: [5 * Math.cos(150 * Math.PI / 180), 5 * Math.sin(150 * Math.PI / 180)],
  }

  it('keeps an unflagged label on theta when the lines swing past its pos', () => {
    render(<AngleDimension cid="c1" dim={SIXTY} />)

    const label = lastLabel()
    expect(label.label).toBe('60°')
    // Drawn on the nearer theta wedge's bisector (210), at the stored radius.
    expect(label.x).toBeCloseTo(5 * Math.cos(210 * Math.PI / 180), 6)
    expect(label.y).toBeCloseTo(5 * Math.sin(210 * Math.PI / 180), 6)
  })

  it('lets the placement preview follow the cursor into a supplement wedge', () => {
    // No row exists yet, so the wedge is the one the click will author.
    render(<AngleDimension cid="__dim-preview__" dim={SIXTY} freeWedge />)

    const label = lastLabel()
    expect(label.label).toBe('120°')
    expect(label.x).toBeCloseTo(5 * Math.cos(150 * Math.PI / 180), 6)
  })

  it('draws a flagged label where its pos points when that lies in the flagged pair', () => {
    render(<AngleDimension cid="c1" dim={{ ...SIXTY, supplement: true }} />)

    const label = lastLabel()
    expect(label.label).toBe('120°')
    expect(label.x).toBeCloseTo(5 * Math.cos(150 * Math.PI / 180), 6)
    expect(label.y).toBeCloseTo(5 * Math.sin(150 * Math.PI / 180), 6)
  })

  it('follows a label drag into any wedge, previewing the number the drop stores', () => {
    render(<AngleDimension cid="c1" dim={SIXTY} interaction={INTERACTION} />)

    act(() => {
      const drag: DragState = {
        type: 'dim_label', constraintId: 'c1', featureId: 'S1',
        anchorWorld: [0, 0], startWorld: [0, 0], currentWorld: [0, 8],
      }
      useSketchEditorStore.getState().setDrag(drag)
    })

    const label = lastLabel()
    expect(label.label).toBe('120°')
    expect(label.x).toBeCloseTo(0, 6)
    expect(label.y).toBeCloseTo(8, 6)
  })

  it('sends the edited number the label shows, leaving the theta to the applier', () => {
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    render(<AngleDimension cid="c1" dim={SUPPLEMENT} interaction={INTERACTION} />)

    act(() => lastDispatch().onDoubleClick({ stopPropagation: () => {}, clientX: 0, clientY: 0 }))
    const dialog = useSketchUiStore.getState().pendingDialog
    expect(dialog?.defaultValue).toBe('60')
    // Production passes the kind in the slot that selects the editor glyph: the
    // angle's editor carries dimension-angle, not the dimension tool's icon.
    expect(dialog?.icon).toBe(dimensionEditorIcon('angle'))

    // Accepting the shown number changes nothing: the stored theta stays exact.
    act(() => dialog!.onConfirm('60'))
    expect(onMutation).not.toHaveBeenCalled()

    // An edited label shows 50, so the edit carries 50; the row's flag keeps
    // the wedge and the solve reads theta 130.
    act(() => dialog!.onConfirm('50'))
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_constraint_value', featureId: 'S1', constraintId: 'c1', value: 50,
    })
  })
})

describe('AngleDimension Flip side', () => {
  it('negates the current handedness sign', () => {
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    render(<AngleDimension cid="c1" dim={RIGHT_ANGLE} interaction={INTERACTION} />)

    act(() => lastDispatch().onDoubleClick({ stopPropagation: () => {}, clientX: 0, clientY: 0 }))
    const dialog = useSketchUiStore.getState().pendingDialog
    expect(dialog?.extraAction?.label).toBe('Flip side')

    act(() => dialog!.extraAction!.onClick())
    // dirA x dirB = (10,0) x (0,10) = +100, so flipping stores -1.
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_constraint_sign', featureId: 'S1', constraintId: 'c1', sign: -1,
    })
  })
})

describe('AngleDimension placement override', () => {
  it('re-anchors the drag position around the computed vertex', () => {
    render(<AngleDimension cid="c1" dim={RIGHT_ANGLE} interaction={INTERACTION} />)

    act(() => {
      const drag: DragState = {
        type: 'dim_label', constraintId: 'c1', featureId: 'S1',
        anchorWorld: [0, 0], startWorld: [0, 0], currentWorld: [0, 8],
      }
      useSketchEditorStore.getState().setDrag(drag)
    })

    const label = lastLabel()
    expect(label.x).toBeCloseTo(0, 6)
    expect(label.y).toBeCloseTo(8, 6)
  })
})
