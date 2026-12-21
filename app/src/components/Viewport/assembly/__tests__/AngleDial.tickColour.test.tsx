// The dial is the protractor that grows out of a held rotation ring, so its
// ticks must read as part of that ring rather than as a second, dimmer scale.
// Every tick, major or minor, snapped or not, draws in the exact colour the
// ring itself is drawn in.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { TRIAD_COLOR, TRIAD_COLOR_DIM, TRIAD_COLOR_HOVER } from '@/utils/core/gizmoColors'
import { GIZMO_AXES, gizmoHandleKey } from '@/utils/gizmoPickGeometry'
import { dialTicks } from '@/utils/angleDialGeometry'

const lineProps: Record<string, unknown>[] = []

vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => { lineProps.push(props); return null },
  Billboard: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Text: () => null,
}))

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

vi.mock('@/components/Viewport/labelFont', () => ({
  LABEL_FONT: '/fonts/stub.woff',
  LABEL_CHARACTERS: undefined,
}))

import AngleDial from '@/components/Viewport/assembly/AngleDial'
import TriadGizmo from '@/components/Viewport/assembly/TriadGizmo'

const DEF = GIZMO_AXES[0]

beforeEach(() => { lineProps.length = 0 })

describe('AngleDial tick colour', () => {
  it.each([false, true])('draws every tick in the ring colour at full opacity (snapped=%s)', (snapped) => {
    const ringColor = '#123456'
    render(
      <AngleDial
        def={DEF}
        ringColor={ringColor}
        datum={0}
        swing={Math.PI / 5}
        snapped={snapped}
      />,
    )
    const tickCount = dialTicks(DEF).length
    const ticks = lineProps.slice(0, tickCount)
    expect(ticks).toHaveLength(tickCount)
    for (const tick of ticks) {
      expect(tick.color).toBe(ringColor)
      expect(tick.opacity ?? 1).toBe(1)
    }
    expect(new Set(ticks.map(tick => tick.lineWidth))).toEqual(new Set([1, 2]))
    // The datum and live spokes still carry their own roles.
    expect(lineProps[tickCount].color).toBe(TRIAD_COLOR_DIM)
    expect(lineProps[tickCount + 1].color).toBe(snapped ? TRIAD_COLOR_HOVER : TRIAD_COLOR)
  })
})

describe('TriadGizmo dial ring colour', () => {
  const rotateKey = gizmoHandleKey('rotate', DEF.name)

  it.each([null, rotateKey])('passes the ring colour to the dial (hovered=%s)', (hovered) => {
    render(
      <TriadGizmo
        origin={[0, 0, 0]}
        orientation={[0, 0, 0, 1]}
        hovered={hovered}
        drag={{
          kind: 'ring', axis: DEF.name, datum: 0, swing: Math.PI / 4, snapped: false, snapArmed: true,
        }}
      />,
    )
    const ring = lineProps[0]
    const tickCount = dialTicks(DEF).length
    const ticks = lineProps.slice(1, 1 + tickCount)
    expect(ticks).toHaveLength(tickCount)
    for (const tick of ticks) expect(tick.color).toBe(ring.color)
    expect(ring.color).toBe(hovered === rotateKey ? TRIAD_COLOR_HOVER : TRIAD_COLOR)
  })
})
