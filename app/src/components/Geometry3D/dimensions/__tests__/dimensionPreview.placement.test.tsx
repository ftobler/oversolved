import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import type { DimAngleRender, DimLinearRender, Mutation, PartConstraint, Sketch } from '@/types/cad'

/**
 * The ghost against the dimension the click then adds, through the real
 * resolver and geometry functions: only the leaf renderers are stubbed, to read
 * the render block they are handed. dimensionPreview.test.tsx pins the
 * component's own branches with those functions mocked.
 */

const spies = vi.hoisted(() => ({ linear: vi.fn(), angle: vi.fn() }))
vi.mock('../Linear', () => ({
  LinearDimension: (p: Record<string, unknown>) => { spies.linear(p); return null },
}))
vi.mock('../Angle', () => ({
  AngleDimension: (p: Record<string, unknown>) => { spies.angle(p); return null },
}))

import { DimensionPreview } from '../Preview'
import { setSketchCallback, useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import type { DimensionPick } from '@/registry'
import { parseTarget } from '@/utils/yamlMutations/helpers'
import { computeConstraintRender } from '@/utils/geometry/geometryMapping'
import { lineDistanceSign } from '@/utils/geometry/dimensionNaturalValue'

// The reported sketch: the right side of the square, and the diagonal whose
// start is the picked corner.
const SKETCH = {
  RIGHT: { start: [9, 9], end: [9, -9] },
  DIAG: { start: [6, 5.5], end: [0.5, 0] },
  PT: { x: 6, y: 5.5 },
} as unknown as Sketch
const CURSOR: [number, number] = [7, 12]

const RIGHT: DimensionPick = { isVertex: false, target: 'entity:S1:RIGHT', entityKind: 'line' }
const DIAG: DimensionPick = { isVertex: false, target: 'entity:S1:DIAG', entityKind: 'line' }
const CORNER: DimensionPick = { isVertex: true, target: 'vertex:S1:DIAG:start' }
const FREE_POINT: DimensionPick = { isVertex: true, target: 'vertex:S1:PT:xy' }

type Insert = Extract<Mutation, { type: 'add_constraint' }>

/** The ghost's render block for the picks, then the click's insert and the
 *  render block of the row it stores. */
function ghostAndPlaced(picks: DimensionPick[]) {
  useEditorState.setState({
    activeTool: 'dimension',
    activeFeatureId: 'S1',
    activeOriginLocal: [0, 0],
    dimensionPicks: picks,
    dimensionCursorWorld: CURSOR,
  })
  render(<DimensionPreview featureId="S1" activeFeatureId="S1" sketch={SKETCH} />).unmount()
  const props = (spies.linear.mock.calls.at(-1) ?? spies.angle.mock.calls.at(-1))![0]

  const mutations: Mutation[] = []
  setSketchCallback('onMutation', m => { mutations.push(m) })
  setSketchCallback('getSketch', () => SKETCH)
  useSketchEditorStore.getState().finalizeDimensionPlacement([0, 0])
  const insert = mutations.find((m): m is Insert => m.type === 'add_constraint')!
  const [a, b] = insert.targets.map(t => parseTarget(t, 'S1'))
  const row: PartConstraint = { id: 'placed', kind: insert.kind, a, b, value: insert.value, pos: insert.pos }
  return { ghost: props.dim, insert, placed: computeConstraintRender(row, SKETCH, { originLocal: [0, 0] }) }
}

beforeEach(() => {
  spies.linear.mockClear()
  spies.angle.mockClear()
  useSketchUiStore.setState({ pendingDialog: null })
})

afterEach(() => {
  setSketchCallback('onMutation', null)
  setSketchCallback('getSketch', null)
})

describe('the ghost is the dimension the click adds', () => {
  it.each([
    ['corner, then line', [CORNER, RIGHT]],
    ['line, then corner', [RIGHT, CORNER]],
    ['free point, then line', [FREE_POINT, RIGHT]],
    ['line, then free point', [RIGHT, FREE_POINT]],
  ])('%s: a horizontal 3 on the same side at the same place', (_name, picks) => {
    const { ghost, insert, placed } = ghostAndPlaced(picks)
    const dim = ghost as DimLinearRender

    expect(insert.kind).toBe('line_distance')
    expect(insert.targets[0]).toBe('entity:S1:RIGHT')
    expect(dim).toEqual(placed)
    expect(dim.value).toBe(3)
    expect(dim.p1).toEqual([9, 5.5])
    expect(dim.p2).toEqual([6, 5.5])
    expect(dim.pos).toEqual([CURSOR[0] - 7.5, CURSOR[1] - 5.5])
    expect(lineDistanceSign(dim.p1, dim.p2, dim.normal)).toBe(insert.sign)
  })

  it.each([
    ['diagonal first', [DIAG, RIGHT]],
    ['side first', [RIGHT, DIAG]],
  ])('two lines at an angle keep their pick order: %s', (_name, picks) => {
    const { ghost, insert, placed } = ghostAndPlaced(picks)
    const { value, ...drawn } = ghost as DimAngleRender
    const { value: _stored, ...stored } = placed as DimAngleRender

    expect(insert.kind).toBe('angle')
    expect(insert.targets).toEqual(picks.map(p => p.target))
    expect(drawn).toEqual(stored)
    // The ghost carries the plain angle; its free wedge turns it into the
    // number the insert stores.
    expect([value, 180 - value].map(v => v.toFixed(6))).toContain(Number(insert.value).toFixed(6))
  })
})
