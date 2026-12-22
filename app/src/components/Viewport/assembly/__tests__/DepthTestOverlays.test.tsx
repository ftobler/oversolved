// The second half of the render-order invariant: any overlay drawn with
// `depthTest: false` must also state a render order above the bodies. Skipping
// the depth test does not lift a layer -- three still sorts it by renderOrder
// and then by material.id, so a body remounted after the overlay (Hide/Show, a
// shading toggle, a section, an analysis mode) ties by creation order and can
// paint over it. The scene scan mounts the overlays that render under jsdom and
// reads the layer each drawn object actually carries.
import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import * as THREE from 'three'
import type { ReactNode } from 'react'
import { RENDER_ORDER_DEFAULT, RENDER_ORDER_GIZMO, RENDER_ORDER_GIZMO_EMPHASIS } from '@/utils/core/partColors'

// drei's <Line> is a Line2 primitive and <Text> pulls in troika; neither
// survives jsdom. The recorded props are the layer those primitives carry.
const lineProps: Record<string, unknown>[] = []
const textProps: Record<string, unknown>[] = []

vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => { lineProps.push(props); return null },
  Billboard: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Text: (props: Record<string, unknown>) => { textProps.push(props); return null },
}))

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

vi.mock('@/components/Viewport/labelFont', () => ({
  LABEL_FONT: '/fonts/stub.woff',
  LABEL_CHARACTERS: undefined,
}))

import TriadGizmo from '@/components/Viewport/assembly/TriadGizmo'
import AnchorGizmos from '@/components/Viewport/assembly/AnchorGizmos'
import FlipAxisGizmo from '@/components/Viewport/assembly/FlipAxisGizmo'
import RollGuideGizmo from '@/components/Viewport/assembly/RollGuideGizmo'
import ScreenArrow from '@/components/Viewport/ScreenArrow'
import SectionOutline from '@/components/Viewport/SectionOutline'
import { GIZMO_AXES } from '@/utils/gizmoPickGeometry'

function reset() {
  lineProps.length = 0
  textProps.length = 0
}

/** Every drawn object in the tree states a band above the bodies. */
function expectOverlaysBanded(container: HTMLElement) {
  // React drops a bare `depthTest={false}` on an unknown element, so the scan
  // cannot see the depth flag itself; it holds the stronger rule instead:
  // every drawn object of an overlay names its band, which covers the
  // depth-test-free ones by construction.
  const drawn = [...container.querySelectorAll('mesh, linesegments, points, lineloop, instancedmesh')]
  for (const element of drawn) {
    const order = element.getAttribute('renderorder')
    expect(order, `${element.tagName} draws without a render order`).not.toBeNull()
    expect(Number(order)).toBeGreaterThan(RENDER_ORDER_DEFAULT)
  }
  for (const props of lineProps) {
    expect(props.renderOrder, 'a drei line overlay needs a band').toEqual(expect.any(Number))
    expect(props.renderOrder as number).toBeGreaterThan(RENDER_ORDER_DEFAULT)
  }
  for (const props of textProps) {
    expect(props.renderOrder as number).toBeGreaterThan(RENDER_ORDER_DEFAULT)
  }
  return drawn.length + lineProps.length
}

describe('depth-test-free overlays state their band', () => {
  it('the idle triad', () => {
    reset()
    const { container } = render(
      <TriadGizmo origin={[0, 0, 0]} orientation={[0, 0, 0, 1]} hovered={null} drag={null} />,
    )
    expect(expectOverlaysBanded(container)).toBeGreaterThan(0)
    for (const props of lineProps) expect(props.renderOrder).toBe(RENDER_ORDER_GIZMO)
  })

  it('the triad while a plane handle is held (halo above its siblings)', () => {
    reset()
    const { container } = render(
      <TriadGizmo
        origin={[0, 0, 0]}
        orientation={[0, 0, 0, 1]}
        hovered={null}
        drag={{ kind: 'plane', axis: GIZMO_AXES[0].name } as never}
      />,
    )
    expect(expectOverlaysBanded(container)).toBeGreaterThan(0)
    const halo = lineProps.find(props => props.transparent === true)
    expect(halo?.renderOrder).toBe(RENDER_ORDER_GIZMO_EMPHASIS)
  })

  it('the angle dial while a ring is held', () => {
    reset()
    const { container } = render(
      <TriadGizmo
        origin={[0, 0, 0]}
        orientation={[0, 0, 0, 1]}
        hovered={null}
        drag={{
          kind: 'ring', axis: GIZMO_AXES[0].name, datum: 0, swing: Math.PI / 4, snapped: false, snapArmed: true,
        }}
      />,
    )
    expect(expectOverlaysBanded(container)).toBeGreaterThan(0)
  })

  it('the anchor gizmos', () => {
    reset()
    const { container } = render(
      <AnchorGizmos gizmos={[{
        key: 'a1',
        ref: {} as never,
        point: [0, 0, 0],
        axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
        aimed: false,
      }]} />,
    )
    expect(expectOverlaysBanded(container)).toBeGreaterThan(0)
  })

  it('the roll guide', () => {
    reset()
    const { container } = render(
      <RollGuideGizmo spec={{ point: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0], angleDeg: 30 }} />,
    )
    expect(expectOverlaysBanded(container)).toBeGreaterThan(0)
  })

  it('the flip axis', () => {
    reset()
    const { container } = render(
      <FlipAxisGizmo axis={{ point: [0, 0, 0], direction: [1, 0, 0], normal: [0, 0, 1] }} lit={false} />,
    )
    expect(expectOverlaysBanded(container)).toBeGreaterThan(0)
  })

  it('the part editor arrow and section outline', () => {
    reset()
    const arrow = render(<ScreenArrow color="#ffffff" />)
    expect(expectOverlaysBanded(arrow.container)).toBeGreaterThan(0)

    reset()
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      -1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0,
    ]), 3))
    const outline = render(
      <SectionOutline geometry={geometry} center={[0, 0, 0]} quaternion={new THREE.Quaternion()} color="#7fa6c9" />,
    )
    expect(expectOverlaysBanded(outline.container)).toBeGreaterThan(0)
  })
})
