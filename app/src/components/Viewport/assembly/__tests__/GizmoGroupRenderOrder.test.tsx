// Same defect class as AssemblySelectionHighlight.groupOrder.test.tsx, on the
// other two assembly overlays that carried a group-level renderOrder.
//
// three.js copies a Group's renderOrder into the groupOrder of everything below
// it, and reversePainterSortStable compares groupOrder BEFORE renderOrder. A
// renderOrder on a wrapper therefore beats the collision/ID debug pass
// (IdDebugOverlay: renderOrder 9999, but groupOrder 0) outright, and the gizmo
// paints over a pass that is supposed to sit on top of everything.
//
// The layering that IS wanted has to be stated on the drawn objects themselves,
// so each test checks both halves: no renderOrder on any group, and the drawn
// children still carrying theirs.
import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { RENDER_ORDER_GIZMO, RENDER_ORDER_GIZMO_EMPHASIS } from '@/utils/core/partColors'
import { TRIAD_COLOR } from '@/utils/core/gizmoColors'
import { dialTicks } from '@/utils/angleDialGeometry'
import { GIZMO_AXES } from '@/utils/gizmoPickGeometry'

// drei's <Line> is a Line2 primitive and <Text> pulls in troika; neither
// survives jsdom, and neither is what is under test. Recording the props they
// were called with is enough to assert the render orders moved onto them.
const lineProps: Record<string, unknown>[] = []
const textProps: Record<string, unknown>[] = []

vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => { lineProps.push(props); return null },
  // Recorded so a number coming back on the dial is seen, wrapped or not.
  Billboard: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Text: (props: Record<string, unknown>) => { textProps.push(props); return null },
}))

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

function expectNoGroupRenderOrder(container: HTMLElement) {
  const groups = container.querySelectorAll('group')
  expect(groups.length).toBeGreaterThan(0)
  for (const g of groups) {
    expect(g.hasAttribute('renderorder')).toBe(false)
  }
}

describe('TriadGizmo group render order', () => {
  it('wraps the triad in groups that carry no renderOrder', async () => {
    const { default: TriadGizmo } = await import('@/components/Viewport/assembly/TriadGizmo')
    const { container } = render(
      <TriadGizmo origin={[0, 0, 0]} orientation={[0, 0, 0, 1]} hovered={null} drag={null} />
    )
    expectNoGroupRenderOrder(container)
  })

  it('states the gizmo band on every drawn piece instead', async () => {
    lineProps.length = 0
    const { default: TriadGizmo } = await import('@/components/Viewport/assembly/TriadGizmo')
    const { container } = render(
      <TriadGizmo origin={[0, 0, 0]} orientation={[0, 0, 0, 1]} hovered={null} drag={null} />
    )

    // The drei lines (three shafts, three rings) carry their order as props.
    expect(lineProps.length).toBeGreaterThan(0)
    for (const props of lineProps) {
      expect(props.renderOrder).toBe(RENDER_ORDER_GIZMO)
      expect(props.depthTest).toBe(false)
    }

    // The JSX meshes (three arrowheads, three plane quads) carry it as an
    // attribute, and none is left at the default that a remounted body wins.
    const meshes = [...container.querySelectorAll('mesh')]
    expect(meshes.length).toBeGreaterThan(0)
    for (const mesh of meshes) {
      expect(mesh.getAttribute('renderorder')).toBe(String(RENDER_ORDER_GIZMO))
    }
  })

  it('lifts a held plane handle into the emphasis band, above its siblings', async () => {
    lineProps.length = 0
    const { default: TriadGizmo } = await import('@/components/Viewport/assembly/TriadGizmo')
    render(
      <TriadGizmo
        origin={[0, 0, 0]}
        orientation={[0, 0, 0, 1]}
        hovered={null}
        drag={{ kind: 'plane', axis: GIZMO_AXES[0].name } as never}
      />
    )
    const halo = lineProps.find(props => props.transparent === true)
    expect(halo?.renderOrder).toBe(RENDER_ORDER_GIZMO_EMPHASIS)
  })
})

describe('AngleDial group render order', () => {
  async function renderDial() {
    lineProps.length = 0
    textProps.length = 0
    const { default: AngleDial } = await import('@/components/Viewport/assembly/AngleDial')
    return render(
      <AngleDial def={GIZMO_AXES[0]} ringColor={TRIAD_COLOR} datum={0} swing={Math.PI / 4} snapped={false} />
    )
  }

  it('wraps the dial in a group that carries no renderOrder', async () => {
    const { container } = await renderDial()
    expectNoGroupRenderOrder(container)
  })

  it('keeps the dial render order on the drawn children instead', async () => {
    const { container } = await renderDial()

    // The sweep wedge.
    const mesh = container.querySelector('mesh')
    expect(mesh?.getAttribute('renderorder')).toBe(String(RENDER_ORDER_GIZMO_EMPHASIS))

    // Ticks and both spokes.
    expect(lineProps.length).toBeGreaterThan(0)
    for (const props of lineProps) {
      expect(props.renderOrder).toBe(RENDER_ORDER_GIZMO_EMPHASIS)
    }
  })

  it('shows the swing by its lines and wedge alone, with no number', async () => {
    const { container } = await renderDial()
    expect(textProps).toHaveLength(0)
    expect(container.textContent).toBe('')
    expect(container.querySelectorAll('mesh')).toHaveLength(1)
    // The ticks, the datum line and the live line.
    expect(lineProps).toHaveLength(dialTicks(GIZMO_AXES[0]).length + 2)
  })
})
