import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import * as THREE from 'three'
import type { LineGeometry } from 'three-stdlib'
import { useSketchUiStore } from '@/stores/sketchEditorStore'
import { computeAngleDimension } from '@/utils/geometry/angleDimensionLogic'
import { buildPlaneMatrix } from '@/picking/idRegistrationUtils'
import type { PlaneTransform } from '@/types/cad'

/**
 * An angle dimension keeps its value label level, so the arc breaks around the
 * screen rectangle the browser lays the text out in, the same cut the linear
 * dimension makes along its line. The camera is real and orthographic, framed
 * so one world unit is one CSS pixel in a flat view. The frame callback is
 * captured and driven by hand, so the per-frame pass the viewport runs before
 * every paint is covered too.
 *
 * The Line mock owns a real three-stdlib LineGeometry, and the assertions read
 * every segment back from its instanceStart/instanceEnd attributes: those are
 * a Line2's endpoints, while `attributes.position` is only the endcap template.
 * The expected label box is projected independently of the component, so the
 * test states the screen fact rather than repeating the component's maths.
 */

interface LineProbe { geometry: LineGeometry; visible: boolean }

const seams = vi.hoisted(() => ({
  useThree: vi.fn(),
  frame: null as null | (() => void),
  lines: [] as LineProbe[],
  arrowheads: [] as Array<Record<string, unknown>>,
  camera: null as unknown as THREE.OrthographicCamera,
}))

vi.mock('@react-three/fiber', () => ({
  useThree: (...args: unknown[]) => seams.useThree(...args),
  useFrame: (cb: () => void) => { seams.frame = cb },
}))

vi.mock('@react-three/drei', async () => {
  const React = await import('react')
  const { LineGeometry: RealLineGeometry } = await import('three-stdlib')
  return {
    Line: ({ ref, points }: { ref?: unknown; points?: ReadonlyArray<ReadonlyArray<number>> }) => {
      if (ref && typeof ref === 'object' && 'current' in ref) {
        const geometry = new RealLineGeometry()
        geometry.setPositions((points ?? []).flatMap(p => [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0]))
        const probe: LineProbe = { geometry, visible: true }
        seams.lines.push(probe)
        ;(ref as { current: unknown }).current = probe
      }
      return null
    },
    Html: ({ children, style }: { children?: React.ReactNode; style?: React.CSSProperties }) =>
      React.createElement('div', { 'data-testid': 'html', style }, children),
  }
})

vi.mock('../primitives', () => ({
  Arrowhead: (props: Record<string, unknown>) => { seams.arrowheads.push(props); return null },
  ArrowTail: () => null,
  ExtensionLine: () => null,
}))
vi.mock('@/picking/useDimensionLabelIdRegistration', () => ({
  useDimensionLabelIdRegistration: vi.fn(),
}))
vi.mock('../useDimDispatchRegistration', () => ({
  useDimDispatchRegistration: vi.fn(),
}))

import { AngleDimension } from '../Angle'
import { useEditorState } from '@/hooks/useEditorState'

type Dim = React.ComponentProps<typeof AngleDimension>['dim']

// Frustum centred on the world origin and equal to the 800 x 600 canvas at zoom
// 1, so world units are pixels in a flat view. Deep near/far so a tilted plane's
// world z stays inside it.
function frontCamera(): THREE.OrthographicCamera {
  const camera = new THREE.OrthographicCamera(-400, 400, 300, -300, -1000, 1000)
  camera.position.set(0, 0, 10)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld(true)
  camera.updateProjectionMatrix()
  return camera
}

function textDiv(container: HTMLElement): HTMLElement {
  const wrapper = container.querySelector('[data-testid="html"]') as HTMLElement | null
  expect(wrapper, 'the Html wrapper was never rendered').not.toBeNull()
  return wrapper!.firstElementChild as HTMLElement
}

// jsdom has no layout, so the text block's box has to be supplied. 80 px of
// digits plus the block's own 5 px padding either side is 88; 17 is a 14 px
// line plus padding.
function stubTextSize(div: HTMLElement, width = 88, height = 17) {
  Object.defineProperty(div, 'offsetWidth', { configurable: true, value: width })
  Object.defineProperty(div, 'offsetHeight', { configurable: true, value: height })
}

// What the renderer would draw: every segment of the polyline in the instance
// attributes, plus the object's visibility.
function polyline(probe: LineProbe): Array<{ x: number; y: number }> {
  const start = probe.geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute
  const end = probe.geometry.attributes.instanceEnd as THREE.InterleavedBufferAttribute
  const points: Array<{ x: number; y: number }> = []
  for (let i = 0; i < start.count; i++) points.push({ x: start.getX(i), y: start.getY(i) })
  points.push({ x: end.getX(end.count - 1), y: end.getY(end.count - 1) })
  return points
}

// Independent of the component: move the plane-local point onto the sketch
// plane and project it to CSS pixels (y down).
function projectLocal(planeTransform: PlaneTransform | undefined, x: number, y: number) {
  const matrix = buildPlaneMatrix(planeTransform)
  const ndc = new THREE.Vector3(x, y, 0).applyMatrix4(matrix).project(seams.camera)
  return { x: ((ndc.x + 1) * 800) / 2, y: ((1 - ndc.y) * 600) / 2 }
}

// The padded screen box of the stubbed text block: half the 88 x 17 box plus
// the 4 px breathing room the helper documents.
const HALF_WIDTH_PX = 88 / 2 + 4
const HALF_HEIGHT_PX = 17 / 2 + 4

function boxDistance(point: { x: number; y: number }, centre: { x: number; y: number }) {
  const dx = Math.abs(point.x - centre.x), dy = Math.abs(point.y - centre.y)
  return { dx, dy, edge: Math.min(Math.abs(dx - HALF_WIDTH_PX), Math.abs(dy - HALF_HEIGHT_PX)) }
}

function isStrictlyInside(point: { x: number; y: number }, centre: { x: number; y: number }) {
  const { dx, dy } = boxDistance(point, centre)
  return dx < HALF_WIDTH_PX - 0.01 && dy < HALF_HEIGHT_PX - 0.01
}

// A visible half clears the label box: no vertex under the text, and the cut
// end sits on the padded boundary. The other end runs out to the arc's own end,
// so only one of the two has to be on the boundary.
function expectClearsBox(plane: PlaneTransform | undefined, dim: Dim, view: LineProbe[]) {
  const geo = computeAngleDimension(dim.p1, dim.p2, dim.p3, dim.p4, dim.pos)
  const centre = projectLocal(plane, geo.labelX, geo.labelY)
  for (const probe of view) {
    expect(probe.visible).toBe(true)
    // The geometry holds plane-local points; the box is in screen pixels.
    const points = polyline(probe).map(point => projectLocal(plane, point.x, point.y))
    for (const point of points) expect(isStrictlyInside(point, centre)).toBe(false)
    const ends = [points[0], points[points.length - 1]]
    expect(Math.min(...ends.map(point => boxDistance(point, centre).edge))).toBeLessThanOrEqual(0.5)
  }
}

// A sketch plane tilted about its local X, so local Y climbs into +Z.
function tiltedPlane(deg: number): PlaneTransform {
  const rad = (deg * Math.PI) / 180
  const c = Math.cos(rad), s = Math.sin(rad)
  return { rotation: [1, 0, 0, 0, c, s, 0, -s, c], origin: [0, 0, 0] }
}

function angleOf(point: { x: number; y: number }): number {
  return (Math.atan2(point.y, point.x) * 180) / Math.PI
}

beforeEach(() => {
  seams.lines.length = 0
  seams.arrowheads.length = 0
  seams.frame = null
  seams.camera = frontCamera()
  const state = {
    camera: seams.camera,
    size: { width: 800, height: 600 },
    invalidate: vi.fn(),
  }
  seams.useThree.mockImplementation((selector: (s: typeof state) => unknown) => selector(state))
  useEditorState.setState({
    drag: null,
    dragPending: null,
    dragStartClient: null,
    isPointerDown: false,
    normalSelection: new Set(),
    hoveredConstraintEntityIds: new Set(),
  })
  useSketchUiStore.setState({ pendingDialog: null })
})

// Perpendicular rays from the origin, long enough that the default arc radius
// (the nearer midpoint) is bigger than the label box.
const RIGHT_ANGLE: Dim = {
  kind: 'dim_angle', p1: [0, 0], p2: [100, 0], p3: [0, 0], p4: [0, 100], value: 90,
}

describe('angle label gap', () => {
  it('breaks both sides of the arc around the level label box', () => {
    const { container } = render(<AngleDimension cid="c1" dim={RIGHT_ANGLE} />)
    stubTextSize(textDiv(container))
    seams.frame?.()

    expect(seams.lines).toHaveLength(2)
    expectClearsBox(undefined, RIGHT_ANGLE, seams.lines)

    // Both halves survive: one ends at the cut near a0, the other starts at the
    // cut near a1, and neither spans the label's 45 degree direction.
    const first = polyline(seams.lines[0])
    const second = polyline(seams.lines[1])
    expect(angleOf(first[first.length - 1])).toBeGreaterThan(0)
    expect(angleOf(first[first.length - 1])).toBeLessThan(45)
    expect(angleOf(second[0])).toBeGreaterThan(45)
    expect(angleOf(second[0])).toBeLessThan(90)
  })

  it('keeps the text block level', () => {
    const { container } = render(<AngleDimension cid="c1" dim={RIGHT_ANGLE} />)
    stubTextSize(textDiv(container))
    seams.frame?.()

    expect(textDiv(container).style.transform).toBe('')
  })

  it('halves the gap angle when the camera zooms, same text size', () => {
    // Long rays keep the arc radius large enough that the circular correction
    // between the screen box and the cut angle is negligible.
    const dim: Dim = { ...RIGHT_ANGLE, p2: [2000, 0], p4: [0, 2000] }
    const { container } = render(<AngleDimension cid="c1" dim={dim} />)
    stubTextSize(textDiv(container))
    seams.frame?.()

    const gapAt = (zoom: number): number => {
      seams.camera.zoom = zoom
      seams.camera.updateProjectionMatrix()
      seams.frame?.()
      const first = polyline(seams.lines[0])
      const second = polyline(seams.lines[1])
      return angleOf(second[0]) - angleOf(first[first.length - 1])
    }

    const wide = gapAt(1)
    const zoomed = gapAt(2)
    expect(wide).toBeGreaterThan(1)
    expect(zoomed).toBeCloseTo(wide / 2, 1)
  })

  it('re-cuts when the camera rolls about the view axis, keeping the label level', () => {
    // Long rays keep the box's share of the arc small, so a roll moves the cut
    // angles by more than a rounding step.
    const dim: Dim = { ...RIGHT_ANGLE, p2: [2000, 0], p4: [0, 2000] }
    const { container } = render(<AngleDimension cid="c1" dim={dim} />)
    stubTextSize(textDiv(container))
    seams.frame?.()

    const startCutAt = (): number => {
      const first = polyline(seams.lines[0])
      return angleOf(first[first.length - 1])
    }
    const before = startCutAt()
    // Roll the other way from 45 degrees: the box's long side turns across the
    // arc and the cut moves well past a rounding step.
    seams.camera.rotateZ((-30 * Math.PI) / 180)
    seams.camera.updateMatrixWorld(true)
    seams.frame?.()

    expect(Math.abs(startCutAt() - before)).toBeGreaterThan(0.5)
    expect(textDiv(container).style.transform).toBe('')
  })

  it('clears the projected box on a tilted sketch plane', () => {
    const plane = tiltedPlane(60)
    const { container } = render(<AngleDimension cid="c1" dim={RIGHT_ANGLE} planeTransform={plane} />)
    stubTextSize(textDiv(container))
    seams.frame?.()

    expect(seams.lines.length).toBe(2)
    const visible = seams.lines.filter(probe => probe.visible)
    expect(visible.length).toBeGreaterThan(0)
    expectClearsBox(plane, RIGHT_ANGLE, visible)
  })

  it('hides the half whose arc end the label box covers, keeping the arrows', () => {
    // The label sits on the a0 ray, so the box swallows that end of the arc.
    const dim: Dim = { ...RIGHT_ANGLE, pos: [50, 0] }
    const { container } = render(<AngleDimension cid="c1" dim={dim} />)
    stubTextSize(textDiv(container))
    seams.frame?.()

    const visible = seams.lines.filter(probe => probe.visible)
    const hidden = seams.lines.filter(probe => !probe.visible)
    expect(visible).toHaveLength(1)
    expect(hidden).toHaveLength(1)
    // The surviving half still runs out to the a1 arrow tip at (0, 50).
    const drawn = polyline(visible[0])
    expect(drawn[drawn.length - 1].x).toBeCloseTo(0, 4)
    expect(drawn[drawn.length - 1].y).toBeCloseTo(50, 4)
    expect(seams.arrowheads).toHaveLength(2)
  })

  it('hides both halves for a label wider than the whole projected arc', () => {
    // A 5 long pair of rays puts the arc at radius 2.5: the whole thing sits
    // inside a text block that is tens of pixels wide.
    const dim: Dim = { ...RIGHT_ANGLE, p2: [5, 0], p4: [0, 5] }
    const { container } = render(<AngleDimension cid="c1" dim={dim} />)
    stubTextSize(textDiv(container))
    seams.frame?.()

    expect(seams.lines[0].visible).toBe(false)
    expect(seams.lines[1].visible).toBe(false)
    expect(seams.arrowheads).toHaveLength(2)
  })

  it('draws no arc for a collapsed wedge, keeping both arrowheads', () => {
    // Exactly parallel measured lines: the wedge spans nothing, and sampleArc
    // would read a zero span as a full circle around the vertex.
    const dim: Dim = { kind: 'dim_angle', p1: [0, 0], p2: [100, 0], p3: [0, 10], p4: [100, 10], value: 0 }
    const { container } = render(<AngleDimension cid="c1" dim={dim} />)
    stubTextSize(textDiv(container))
    seams.frame?.()

    expect(seams.lines).toHaveLength(0)
    expect(seams.arrowheads).toHaveLength(2)
  })

  it('keeps both halves whole when the viewport cannot project', () => {
    // A zero-sized canvas has no screen box to cut around.
    const state = { camera: seams.camera, size: { width: 0, height: 0 }, invalidate: vi.fn() }
    seams.useThree.mockImplementation((selector: (s: typeof state) => unknown) => selector(state))
    const { container } = render(<AngleDimension cid="c1" dim={RIGHT_ANGLE} />)
    stubTextSize(textDiv(container))
    seams.frame?.()

    expect(seams.lines).toHaveLength(2)
    for (const probe of seams.lines) {
      expect(probe.visible).toBe(true)
      const points = polyline(probe)
      expect(points[0].x).toBeCloseTo(50, 4)
      expect(points[0].y).toBeCloseTo(0, 4)
      expect(points[points.length - 1].x).toBeCloseTo(0, 4)
      expect(points[points.length - 1].y).toBeCloseTo(50, 4)
    }
  })

  it('draws the whole arc before the text is laid out, then cuts it', () => {
    const { container } = render(<AngleDimension cid="c1" dim={RIGHT_ANGLE} />)
    seams.frame?.()

    // No stub yet: jsdom reports a zero width, so the arc stays whole.
    const whole = polyline(seams.lines[0])
    expect(whole[whole.length - 1].x).toBeCloseTo(0, 4)
    expect(whole[whole.length - 1].y).toBeCloseTo(50, 4)

    stubTextSize(textDiv(container))
    seams.frame?.()

    const cut = polyline(seams.lines[0])
    expect(cut[cut.length - 1].y).toBeLessThan(48)
  })

  it('does not rewrite the halves on an idle frame', () => {
    const { container } = render(<AngleDimension cid="c1" dim={RIGHT_ANGLE} />)
    stubTextSize(textDiv(container))
    seams.frame?.()

    const spies = seams.lines.map(probe => vi.spyOn(probe.geometry, 'setPositions'))
    seams.frame?.()

    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
  })

  it('cuts a supplement-quadrant arc around its label too', () => {
    // The row is flagged supplement and its label at 315 degrees sits in that
    // pair, drawn from 0 down to -90, so the gap has to land on that arc.
    const dim: Dim = { ...RIGHT_ANGLE, value: 120, pos: [50, -50], supplement: true }
    const { container } = render(<AngleDimension cid="c1" dim={dim} />)
    stubTextSize(textDiv(container))
    seams.frame?.()

    expect(textDiv(container).textContent).toBe('60°')
    expect(seams.lines).toHaveLength(2)
    expectClearsBox(undefined, dim, seams.lines)
  })

  // The one stroke left of an arc whose label sits at `deg`, outside the
  // 0..90 wedge: from line A's leg to the near edge of the text.
  const outsideArc = (deg: number) => {
    const rad = (deg * Math.PI) / 180
    const dim: Dim = { ...RIGHT_ANGLE, pos: [200 * Math.cos(rad), 200 * Math.sin(rad)] }
    const { container } = render(<AngleDimension cid="c1" dim={dim} />)
    stubTextSize(textDiv(container))
    seams.frame?.()
    const visible = seams.lines.filter(probe => probe.visible)
    expect(visible).toHaveLength(1)
    expectClearsBox(undefined, dim, visible)
    const drawn = polyline(visible[0])
    return { from: angleOf(drawn[0]), to: angleOf(drawn[drawn.length - 1]) }
  }

  it('cuts only the extension for a label clear of the wedge', () => {
    const { from, to } = outsideArc(130)
    expect(from).toBeCloseTo(0, 4)
    expect(to).toBeGreaterThan(90)
    expect(to).toBeLessThan(130)
  })

  it('cuts into the wedge where a label just outside overlaps it', () => {
    const { from, to } = outsideArc(95)
    expect(from).toBeCloseTo(0, 4)
    expect(to).toBeGreaterThan(45)
    expect(to).toBeLessThan(90)
  })
})
