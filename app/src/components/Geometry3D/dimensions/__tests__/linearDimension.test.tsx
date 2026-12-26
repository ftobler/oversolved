import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act } from '@testing-library/react'
import { useSketchEditorStore, setSketchCallback, useSketchUiStore } from '@/stores/sketchEditorStore'
import type { DragState } from '@/stores/sketchEditorStore'
import type { Sketch } from '@/types/cad'
import { computeConstraintRender } from '@/utils/geometry/geometryMapping'

/**
 * LinearDimension's branch decisions: which arrow/leader arrangement is drawn
 * for a label inside vs beyond either end of the dimension line, how a live
 * drag overrides the stored placement, when an extension line is skipped, and
 * the directional Flip side mutation. Assertions are on the concrete coordinates
 * handed to the child primitives, which is what the pure layout helpers feed.
 */

const spies = vi.hoisted(() => ({
  Line: vi.fn(),
  Arrowhead: vi.fn(),
  ArrowTail: vi.fn(),
  ExtensionLine: vi.fn(),
  Label: vi.fn(),
  // The dispatched handlers are where a click now arrives: the label text is
  // pointer-events: none and the ID ring routes through useDimDispatchRegistration.
  dispatch: [] as Array<Record<string, (...args: unknown[]) => void>>,
}))

vi.mock('@react-three/fiber', () => {
  // A camera whose matrices are absent: the layout helpers must read that as
  // "cannot project yet" and skip the screen pass, which is what keeps this
  // suite's coordinate assertions render-time only.
  const state = { camera: { isOrthographicCamera: true, zoom: 1 } }
  return {
    useThree: (selector: (s: typeof state) => unknown) => selector(state),
    useFrame: vi.fn(),
  }
})
vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => { spies.Line(props); return null },
}))
vi.mock('../primitives', () => ({
  Arrowhead: (props: Record<string, unknown>) => { spies.Arrowhead(props); return null },
  ArrowTail: (props: Record<string, unknown>) => { spies.ArrowTail(props); return null },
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

import { LinearDimension } from '../Linear'
import { useEditorState } from '@/hooks/useEditorState'
import { RENDER_ORDER_EDITING } from '@/utils/core/partColors'
import { COLOR_CONSTRAINT, COLOR_CONSTRAINT_DRIVEN } from '@/utils/geometry/sketchHelpers'

type Dim = React.ComponentProps<typeof LinearDimension>['dim']
type Interaction = NonNullable<React.ComponentProps<typeof LinearDimension>['interaction']>

const INTERACTION: Interaction = {
  featureId: 'S1', entityId: 'L1', constraintId: 'c1', promptLabel: 'Length',
}

// Horizontal segment, unit upward normal, so the default offset pushes the dim
// line to y = dimOffset and the label to its midpoint.
const BASE: Dim = { kind: 'dim_linear', p1: [0, 0], p2: [10, 0], normal: [0, 1], value: 10 }

function renderDim(dim: Partial<Dim> = {}, extra: Partial<React.ComponentProps<typeof LinearDimension>> = {}) {
  return render(
    <LinearDimension
      cid="c1"
      dim={{ ...BASE, ...dim }}
      dimOffset={10}
      {...extra}
    />,
  )
}

function points(call: number): unknown {
  return spies.Line.mock.calls[call][0].points
}

// The handlers the ID ring dispatches for the most recently rendered label.
function lastDispatch() {
  return spies.dispatch.at(-1)! as {
    onOver: (e: { stopPropagation: () => void }) => void
    onOut: () => void
    onDoubleClick: (e: { stopPropagation: () => void; clientX: number; clientY: number }) => void
  }
}

// The props the most recent DimensionLabel render received.
function lastLabel(): Record<string, unknown> {
  return spies.Label.mock.calls.at(-1)![0]
}

// -udirY can be -0; normalise it so a component-side signed zero does not
// masquerade as a different direction.
function normDir(dir: number[]): number[] {
  return dir.map(n => n + 0)
}

beforeEach(() => {
  for (const s of [spies.Line, spies.Arrowhead, spies.ArrowTail, spies.ExtensionLine, spies.Label]) s.mockClear()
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

describe('LinearDimension arrow arrangement', () => {
  it('inside: arrows sit at the boundaries pointing outward and no leader is drawn', () => {
    renderDim()

    // The dimension line is two halves so the frame can cut a gap for the
    // value; before any frame runs both carry the whole line.
    expect(spies.Line).toHaveBeenCalledTimes(2)
    expect(points(0)).toEqual([[0, 10, 0], [10, 10, 0]])
    expect(points(1)).toEqual([[0, 10, 0], [10, 10, 0]])
    expect(spies.Arrowhead.mock.calls.map(c => c[0])).toEqual([
      { tip: [0, 10], from: [10, 10], color: expect.any(String) },
      { tip: [10, 10], from: [0, 10], color: expect.any(String) },
    ])
    expect(spies.ArrowTail).not.toHaveBeenCalled()
    expect(spies.Label.mock.calls[0][0]).toMatchObject({ x: 5, y: 10 })
  })

  it('outside near d1: both arrows point inward and the leader runs from d1 to the label', () => {
    renderDim({ pos: [-10, 0] })

    // Two dimension-line halves, then the leader from d1 to the off-end label.
    expect(spies.Line).toHaveBeenCalledTimes(3)
    expect(points(0)).toEqual([[0, 0, 0], [10, 0, 0]])
    expect(points(2)).toEqual([[0, 0, 0], [-5, 0, 0]])
    expect(spies.Arrowhead.mock.calls.map(c => c[0])).toEqual([
      { tip: [0, 0], from: [-1, 0], color: expect.any(String) },
      { tip: [10, 0], from: [11, 0], color: expect.any(String) },
    ])
    expect(spies.ArrowTail.mock.calls.map(c => ({ ...c[0], dir: normDir(c[0].dir as number[]) }))).toEqual([
      { origin: [0, 0], dir: [-1, 0], color: expect.any(String) },
      { origin: [10, 0], dir: [1, 0], color: expect.any(String) },
    ])
    expect(spies.Label.mock.calls[0][0]).toMatchObject({ x: -5, y: 0 })
  })

  it('outside near d2: same inward arrows but the leader starts at d2', () => {
    renderDim({ pos: [10, 0] })

    expect(spies.Line).toHaveBeenCalledTimes(3)
    expect(points(2)).toEqual([[10, 0, 0], [15, 0, 0]])
    expect(spies.Label.mock.calls[0][0]).toMatchObject({ x: 15, y: 0 })
  })
})

describe('LinearDimension placement override', () => {
  it('a live drag position overrides the stored pos and re-picks the inside arrangement', () => {
    // Stored pos would place the label outside near d1; the drag moves it to
    // (5, 2), back inside the dimension line.
    renderDim({ pos: [-10, 0] }, { interaction: INTERACTION })

    act(() => {
      const drag: DragState = {
        type: 'dim_label', constraintId: 'c1', featureId: 'S1',
        anchorWorld: [5, 0], startWorld: [0, 0], currentWorld: [5, 2],
      }
      useSketchEditorStore.getState().setDrag(drag)
    })

    expect(spies.Label.mock.calls.at(-1)![0]).toMatchObject({ x: 5, y: 2 })
    // The last render is the dragged one: the inside-arrangement halves sit at
    // the dragged offset.
    expect(points(spies.Line.mock.calls.length - 1)).toEqual([[0, 2, 0], [10, 2, 0]])
    expect(spies.Arrowhead.mock.calls.slice(-2).map(c => c[0].tip)).toEqual([[0, 2], [10, 2]])
  })
})

describe('LinearDimension degenerate normal', () => {
  it('falls back to a unit scale instead of dividing by a zero normal', () => {
    renderDim({ normal: [0, 0] })

    // unx/uny stay 0, so the dimension line collapses onto the measured line.
    expect(points(0)).toEqual([[0, 0, 0], [10, 0, 0]])
    expect(spies.Label.mock.calls[0][0]).toMatchObject({ x: 5, y: 0 })
  })
})

describe('LinearDimension extension lines', () => {
  it('draws both default witness lines from each measured point to the dim line', () => {
    renderDim()

    expect(spies.ExtensionLine.mock.calls.map(c => c[0])).toEqual([
      { start: [0, 0], end: [0, 10], color: expect.any(String) },
      { start: [10, 0], end: [10, 10], color: expect.any(String) },
    ])
  })

  it('skips a witness line whose dim endpoint already projects onto the entity segment', () => {
    renderDim({
      ext1_line: [0, 0, 0, 20],
      ext2_line: [10, 0, 10, 20],
    })

    expect(spies.ExtensionLine).not.toHaveBeenCalled()
  })

  it('runs a witness line from the nearest segment point when the endpoint projects short of it', () => {
    renderDim({ ext1_line: [0, -5, 0, 5], ext2_line: [10, 0, 10, 20] })

    expect(spies.ExtensionLine.mock.calls.map(c => c[0])).toEqual([
      { start: [0, 5], end: [0, 10], color: expect.any(String) },
    ])
  })
})

describe('LinearDimension from a line to the tip of a diagonal', () => {
  // The reported dimension: the left side of the square to the tip, which is
  // the end of a diagonal running away from it.
  function tipDim(pos: [number, number]): Dim {
    const sketch = {
      LEFT: { start: [-9, -9], end: [-9, 9] },
      DIAG: { start: [-0.5, -5.5], end: [-6, 0] },
    } as Sketch
    return computeConstraintRender(
      { id: 'c1', kind: 'line_distance', a: '$LEFT', b: '$DIAGend', value: 3, pos }, sketch,
    ) as Dim
  }

  it('the witness line runs from the tip, parallel to the measured line', () => {
    renderDim(tipDim([0, -4]))

    // The left arrow touches the side itself, so the tip has the only one.
    expect(spies.ExtensionLine.mock.calls.map(c => c[0])).toEqual([
      { start: [-6, 0], end: [-6, -4], color: expect.any(String) },
    ])
  })

  it('with the label level with the tip nothing leaves the tip', () => {
    renderDim(tipDim([0, 0]))

    for (const [props] of spies.ExtensionLine.mock.calls) {
      expect(props.start).toEqual([-6, 0])
      expect(props.end).toEqual([-6, 0])
    }
  })
})

describe('LinearDimension label text', () => {
  it('a driven label shows its measurement in parentheses in neutral grey', () => {
    renderDim({ value: 10.5 }, { interaction: { ...INTERACTION, driven: true } })
    expect(lastLabel()).toMatchObject({ label: '(10.50)', color: COLOR_CONSTRAINT_DRIVEN })
    // A driver keeps the amber claim and the bare number.
    renderDim({ value: 10.5 }, { interaction: INTERACTION })
    expect(lastLabel()).toMatchObject({ label: '10.50', color: COLOR_CONSTRAINT })
  })

  it('formats integer values without decimals and fractional values to two places', () => {
    renderDim({ value: 10 })
    expect(spies.Label.mock.calls.at(-1)![0].label).toBe('10')

    spies.Label.mockClear()
    renderDim({ value: 10.5 })
    expect(spies.Label.mock.calls[0][0].label).toBe('10.50')
  })

  it('shows a named dimension as name = value and a driven one in parentheses', () => {
    renderDim({ value: 7 }, { interaction: { ...INTERACTION, name: 'slot_len' } })
    expect(lastLabel()).toMatchObject({ label: 'slot_len = 7', title: 'slot_len = 7' })

    spies.Label.mockClear()
    renderDim({ value: 7 }, { interaction: { ...INTERACTION, name: 'slot_len', driven: true } })
    expect(lastLabel()).toMatchObject({ label: '(slot_len = 7)', title: '(slot_len = 7)' })
  })
})

describe('LinearDimension render layer', () => {
  it('puts every dimension line on the sketch edit layer', () => {
    // Cover all three arrangements: inside, outside near d1, outside near d2.
    renderDim()
    renderDim({ pos: [-10, 0] })
    renderDim({ pos: [10, 0] })

    expect(spies.Line).toHaveBeenCalled()
    for (const [props] of spies.Line.mock.calls) {
      expect(props.depthTest).toBe(false)
      expect(props.renderOrder).toBe(RENDER_ORDER_EDITING)
    }
  })
})

describe('LinearDimension Flip side', () => {
  function openFlip() {
    renderDim({ dimKind: 'point_distance_x' }, { interaction: INTERACTION })
    act(() => lastDispatch().onDoubleClick({ stopPropagation: () => {}, clientX: 0, clientY: 0 }))
    return useSketchUiStore.getState().pendingDialog
  }

  it('offers Flip side for a directional dim and negates the current sign', () => {
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    // p2.x > p1.x so the axis-distance sign is +1; flipping stores -1.
    const dialog = openFlip()

    expect(dialog?.extraAction?.label).toBe('Flip side')
    act(() => dialog!.extraAction!.onClick())

    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_constraint_sign', featureId: 'S1', constraintId: 'c1', sign: -1,
    })
  })

  it('uses the perpendicular line-distance sign for a line_distance dim', () => {
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    // normal +X, so the point p2 is on the positive side; lineDistanceSign = +1
    // and flipping stores -1.
    renderDim({ dimKind: 'line_distance', p1: [0, 0], p2: [0, 2], normal: [1, 0] }, { interaction: INTERACTION })
    act(() => lastDispatch().onDoubleClick({ stopPropagation: () => {}, clientX: 0, clientY: 0 }))

    const dialog = useSketchUiStore.getState().pendingDialog!
    act(() => dialog.extraAction!.onClick())

    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_constraint_sign', featureId: 'S1', constraintId: 'c1', sign: -1,
    })
  })

  it('does not offer Flip side for a non-directional dim', () => {
    renderDim({}, { interaction: INTERACTION })
    act(() => lastDispatch().onDoubleClick({ stopPropagation: () => {}, clientX: 0, clientY: 0 }))

    expect(useSketchUiStore.getState().pendingDialog?.extraAction).toBeUndefined()
  })
})

describe('LinearDimension at-extreme verdict', () => {
  const sentence = 'x distance 2 equals the radius of arc 2, so it only repeats the radius and cannot hold the angle; line 3 can still turn. Make the line vertical.'

  it('hands the label its sentence and shows it through the label hover path', () => {
    renderDim({}, { interaction: { ...INTERACTION, atExtreme: true, atExtremeTitle: sentence } })

    // Idle: the sentence is ready but not painted.
    expect(lastLabel()).toMatchObject({ title: sentence, hovered: false })
    act(() => lastDispatch().onOver({ stopPropagation: vi.fn() }))
    expect(lastLabel()).toMatchObject({ title: sentence, hovered: true })
    act(() => lastDispatch().onOut())
    expect(lastLabel()).toMatchObject({ hovered: false })
  })

  it('hands no sentence to a clean dimension', () => {
    renderDim({}, { interaction: INTERACTION })
    act(() => lastDispatch().onOver({ stopPropagation: vi.fn() }))
    expect(lastLabel().title).toBeUndefined()
  })
})

describe('LinearDimension as a circle diameter', () => {
  // A circle at (5, 0), radius 5, drawn as a horizontal linear diameter.
  const DIAMETER: Partial<Dim> = { dimKind: 'diameter', p1: [0, 0], p2: [10, 0], normal: [0, 1], value: 10 }

  it('prefixes the value with the diameter sign', () => {
    renderDim({ ...DIAMETER, value: 10 })
    expect(lastLabel().label).toBe('Ø10')
    renderDim({ ...DIAMETER, value: 10.5 }, { interaction: { ...INTERACTION, driven: true } })
    expect(lastLabel().label).toBe('(Ø10.50)')
  })

  it('a label dragged past an extension line draws the arrows outside', () => {
    renderDim({ ...DIAMETER, pos: [10, 0] })
    expect(spies.Arrowhead.mock.calls.map(c => c[0].from)).toEqual([[-1, 0], [11, 0]])
    expect(points(2)).toEqual([[10, 0, 0], [15, 0, 0]])
  })

  it('a row with no pos keeps the default offset from the circle edge, not across it', async () => {
    const { renderDimension } = await import('../renderDimension')
    render(<>{renderDimension('c1', { ...BASE, ...DIAMETER }, 10)}</>)
    // Radius 5 plus the default offset 10: the dimension line sits at y = 15.
    expect(spies.Arrowhead.mock.calls.map(c => c[0].tip)).toEqual([[0, 15], [10, 15]])
  })

  it('edits through the diameter dialog with no Flip side, and writes only the value', async () => {
    const { renderDimension } = await import('../renderDimension')
    const { dimensionEditorIcon } = await import('@/stores/dimensionEditor')
    const onMutation = vi.fn()
    setSketchCallback('onMutation', onMutation)
    render(<>{renderDimension('c1', { ...BASE, ...DIAMETER }, 10, { featureId: 'S1', entityId: 'C1' })}</>)
    act(() => lastDispatch().onDoubleClick({ stopPropagation: () => {}, clientX: 0, clientY: 0 }))

    const dialog = useSketchUiStore.getState().pendingDialog!
    expect(dialog.label).toBe('diameter')
    expect(dialog.icon).toBe(dimensionEditorIcon('diameter'))
    expect(dialog.extraAction).toBeUndefined()
    act(() => dialog.onConfirm('12'))
    // The row keeps its linear_axis: the edit is a value write alone.
    expect(onMutation).toHaveBeenCalledWith(expect.objectContaining({
      type: 'set_constraint_value', featureId: 'S1', constraintId: 'c1', value: 12,
    }))
    expect(onMutation.mock.calls.every(c => c[0].type === 'set_constraint_value')).toBe(true)
  })
})
