// An aimed anchor orb paints reference A in the editing pink and reference B
// in the mate-reference violet-blue, so a committed or hover-aimed B anchor
// reads as the second pick before the click is even made.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

vi.mock('@/components/Viewport/markColor', () => ({
  useMarkColor: (hex: string) => hex,
}))

import AnchorGizmos from '@/components/Viewport/assembly/AnchorGizmos'
import {
  COLOR_HOVER, COLOR_MATE_REF_B, COLOR_SELECTED_EDITING,
} from '@/components/Geometry3D/constants'
import { useAssemblyStore } from '@/stores/assemblyStore'
import type { AnchorGizmo } from '@/utils/anchorGizmos'

function gizmo(overrides: Partial<AnchorGizmo> = {}): AnchorGizmo {
  return {
    key: 'p1|a1',
    ref: { part: 'p1', anchor: 'a1' },
    point: [0, 0, 0],
    axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    aimed: true,
    ...overrides,
  }
}

function dotColor(container: HTMLElement): string | null {
  return container.querySelector('mesh meshbasicmaterial')?.getAttribute('color') ?? null
}

beforeEach(() => {
  useAssemblyStore.setState({ editingSubject: { kind: 'mate', id: 'm1' } })
})

describe('AnchorGizmos reference slot colour', () => {
  it('paints an aimed slot B dot in COLOR_MATE_REF_B', () => {
    const { container } = render(<AnchorGizmos gizmos={[gizmo({ slot: 'b' })]} />)
    expect(dotColor(container)).toBe(COLOR_MATE_REF_B)
  })

  it('paints an aimed slot A dot in the editing pink', () => {
    const { container } = render(<AnchorGizmos gizmos={[gizmo({ slot: 'a' })]} />)
    expect(dotColor(container)).toBe(COLOR_SELECTED_EDITING)
  })

  it('keeps an unaimed hovered candidate in the hover colour regardless of its slot', () => {
    const { container } = render(
      <AnchorGizmos gizmos={[gizmo({ slot: 'b', aimed: false })]} hoveredKey="p1|a1" />,
    )
    expect(dotColor(container)).toBe(COLOR_HOVER)
  })
})
