// Hovering a dimension label lights every operand it constrains, as hovering a
// constraint tile does: both lines of a line-to-line distance, both vertices
// of a vertex-to-vertex distance and never the lines that own them. A vertex
// operand that names any member of a coordinate point group lights the one dot
// drawn for that group.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, cleanup } from '@testing-library/react'
import type * as THREE from 'three'
import type { Sketch, SketchFeature, PartConstraint } from '@/types/cad'
import { useSketchEditorStore, useSketchUiStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { COLOR_CONSTRAINT_HOVER } from '@/components/Geometry3D/constants'
import { markColor } from '@/components/Viewport/markColor'
import { getDimCallbacks, resetDimCallbacksForTest } from '@/components/Viewport/idDispatch/dimensionLabelCallbacks'

const MockLine = vi.fn((_props: Record<string, unknown>) => null)
const MockDot = vi.fn((_props: Record<string, unknown>) => null)

vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: {} }),
  useFrame: () => {},
}))

vi.mock('@react-three/drei', () => ({
  Html: ({ children }: { children: React.ReactNode }) => <div data-testid="html-wrapper">{children}</div>,
  Line: (props: Record<string, unknown>) => { MockLine(props); return null },
}))

vi.mock('@/components/Geometry3D/dimensions/primitives', () => ({
  Arrowhead: () => null,
  ArrowTail: () => null,
  ExtensionLine: () => null,
}))

vi.mock('@/components/Geometry3D/DotMesh', () => ({
  Dot: (props: Record<string, unknown>) => { MockDot(props); return null },
}))

// The coincident tiles are not under test; without an icon they are skipped.
vi.mock('@/utils/geometry/sketchHelpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/geometry/sketchHelpers')>()
  return { ...actual, getIconUrl: () => undefined }
})

import { ConstraintOverlays } from '@/components/Geometry3D/Constraints'
import { EntityLines } from '@/components/Geometry3D/EntityLines'
import { SketchVertexDots } from '@/components/Geometry3D/SketchVertexDots'
import { deriveConstraints } from '@/utils/geometry/geometryMapping'
import { sketchPointGroups } from '@/utils/geometry/sketchPointGroups'

const FEATURE = 'sk'

function scene(sketch: Sketch, constraints: PartConstraint[]) {
  const feature: SketchFeature = { id: FEATURE, kind: 'sketch', constraints } as SketchFeature
  return render(
    <>
      <ConstraintOverlays constraints={deriveConstraints(feature, sketch)} sketch={sketch} extent={10} featureId={FEATURE} />
      <EntityLines sketch={sketch} featureId={FEATURE} color="#aaaaaa" isEditing />
      <SketchVertexDots pointGroups={sketchPointGroups(FEATURE, sketch)} color="#aaaaaa" isEditing />
    </>,
  )
}

function hover(cid: string) {
  const cb = getDimCallbacks(cid)
  if (!cb) throw new Error(`no dimension registered for ${cid}`)
  act(() => cb.onOver())
}

function unhover(cid: string) {
  act(() => getDimCallbacks(cid)!.onOut())
}

const hoverPink = () => markColor(COLOR_CONSTRAINT_HOVER)

function isPink(color: unknown): boolean {
  return typeof color === 'object' && color !== null && (color as THREE.Color).equals?.(hoverPink()) === true
}

/** The last colour each sketch line was drawn with, keyed by `x1,y1-x2,y2`. */
function lineColors(): Map<string, unknown> {
  const out = new Map<string, unknown>()
  for (const [props] of MockLine.mock.calls) {
    const pts = props.points as [number, number, number][]
    if (pts.length !== 2) continue
    out.set(`${pts[0][0]},${pts[0][1]}-${pts[1][0]},${pts[1][1]}`, props.color)
  }
  return out
}

/** Every colour a drawn vertex dot at a point was rendered with since the
 *  last mock clear. A point group renders one dot, not one per member. */
function dotColorsAt(x: number, y: number): unknown[] {
  return MockDot.mock.calls
    .filter(([props]) => props.x === x && props.y === y)
    .map(([props]) => props.color)
}

beforeEach(() => {
  MockLine.mockClear()
  MockDot.mockClear()
  resetDimCallbacksForTest()
  useViewOptionsStore.setState({ brightness: 1 })
  useSketchUiStore.setState({ showConstraintTiles: true })
  useEditorState.setState({
    drag: null,
    normalSelection: new Set(),
    hoveredSelectionId: null,
    hoveredVertexId: null,
    hoveredConstraintEntityIds: new Set(),
    editingFeatureId: FEATURE,
    activeSketchFeatureId: FEATURE,
  })
})

afterEach(() => {
  cleanup()
})

describe('dimension label hover lights every operand', () => {
  const twoLines: Sketch = {
    L1: { start: [0, 0], end: [10, 0] },
    L2: { start: [0, 5], end: [10, 5] },
    L3: { start: [20, 0], end: [20, 8] },
  }

  it('a line_distance between two lines lights both lines, and pointer-out clears them', () => {
    scene(twoLines, [{ id: 'd', kind: 'line_distance', a: '$L1', b: '$L2', value: 5 }])
    hover('d')
    expect([...useSketchEditorStore.getState().hoveredConstraintEntityIds].sort()).toEqual(['L1', 'L2'])
    const colors = lineColors()
    expect(isPink(colors.get('0,0-10,0'))).toBe(true)
    expect(isPink(colors.get('0,5-10,5'))).toBe(true)
    expect(isPink(colors.get('20,0-20,8'))).toBe(false)

    unhover('d')
    expect(useSketchEditorStore.getState().hoveredConstraintEntityIds.size).toBe(0)
    expect(isPink(lineColors().get('0,0-10,0'))).toBe(false)
  })

  it('a point_distance between two vertices lights both vertex keys', () => {
    scene(twoLines, [{ id: 'd', kind: 'point_distance', a: '$L1end', b: '$L2end', value: 5 }])
    hover('d')
    expect([...useSketchEditorStore.getState().hoveredConstraintEntityIds].sort()).toEqual(['L1:end', 'L2:end'])
  })

  it('a line_distance from a vertex lights the vertex and the line, not the vertex line', () => {
    scene(twoLines, [{ id: 'd', kind: 'line_distance', a: '$L1', b: '$L3start', value: 0 }])
    hover('d')
    expect([...useSketchEditorStore.getState().hoveredConstraintEntityIds].sort()).toEqual(['L1', 'L3:start'])
    const colors = lineColors()
    expect(isPink(colors.get('0,0-10,0'))).toBe(true)
    expect(isPink(colors.get('20,0-20,8'))).toBe(false)
    expect(dotColorsAt(20, 0).some(isPink)).toBe(true)
  })
})

describe('the vertex-to-vertex distance across shared corners', () => {
  // An inner rectangle whose corners are coordinate point groups. Each corner
  // draws one dot anchored by the first entry in entity order: T:end at the
  // top-right and B:end at the bottom-left. The dimension names T:end and the
  // bottom-left alias Lf:start, which lights the same group dot.
  const rect: Sketch = {
    T: { start: [0, 10], end: [10, 10] },
    R: { start: [10, 10], end: [10, 0] },
    B: { start: [10, 0], end: [0, 0] },
    Lf: { start: [0, 0], end: [0, 10] },
  }
  const bonds: PartConstraint[] = [
    { id: 'c1', kind: 'coincident', a: '$Tend', b: '$Rstart' },
    { id: 'c2', kind: 'coincident', a: '$Rend', b: '$Bstart' },
    { id: 'c3', kind: 'coincident', a: '$Bend', b: '$Lfstart' },
    { id: 'c4', kind: 'coincident', a: '$Lfend', b: '$Tstart' },
  ]

  it('lights the two vertex keys, no line, and the drawn dot at each corner', () => {
    scene(rect, [...bonds, { id: 'd', kind: 'point_distance', a: '$Tend', b: '$Lfstart', value: 18 }])
    MockLine.mockClear()
    MockDot.mockClear()
    hover('d')

    const ids = useSketchEditorStore.getState().hoveredConstraintEntityIds
    expect([...ids].sort()).toEqual(['Lf:start', 'T:end'])
    for (const line of ['T', 'R', 'B', 'Lf']) expect(ids.has(line)).toBe(false)

    // No sketch line turns pink, in this or any earlier pass.
    for (const [props] of MockLine.mock.calls) expect(isPink(props.color)).toBe(false)

    // Each named member lights the one dot drawn for its corner group.
    expect(dotColorsAt(10, 10).some(isPink)).toBe(true)
    expect(dotColorsAt(0, 0).some(isPink)).toBe(true)
    // The other two corners stay idle.
    expect(dotColorsAt(10, 0).some(isPink)).toBe(false)
    expect(dotColorsAt(0, 10).some(isPink)).toBe(false)
  })
})
