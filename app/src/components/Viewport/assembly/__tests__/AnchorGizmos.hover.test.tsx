// The orb dot shows which latched orb a click would take: idle dots are muted,
// the hovered orb's dot turns white, and an aimed orb keeps its selected colour
// over the hover cue.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { COLOR_HOVER, COLOR_INACTIVE } from '@/components/Geometry3D/constants'

vi.mock('@react-three/drei', () => ({ Line: () => null }))
vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

import AnchorGizmos from '@/components/Viewport/assembly/AnchorGizmos'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import type { AnchorGizmo } from '@/utils/anchorGizmos'

afterEach(cleanup)

function orb(key: string, aimed = false): AnchorGizmo {
  return {
    key,
    ref: { part: 'p1', anchor: key.split('|')[1] },
    point: [0, 0, 0],
    axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    aimed,
  }
}

function dotColors(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll('meshbasicmaterial')].map(el => el.getAttribute('color'))
}

describe('AnchorGizmos hover cue', () => {
  it('paints only the hovered orb dot in the hover colour', () => {
    useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    const { container } = render(
      <AnchorGizmos gizmos={[orb('p1|a1'), orb('p1|a2')]} hoveredKey="p1|a2" />,
    )
    expect(dotColors(container)).toEqual([COLOR_INACTIVE, COLOR_HOVER])
  })

  it('keeps an aimed orb in its selected colour even when hovered', () => {
    useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    const { container } = render(
      <AnchorGizmos gizmos={[orb('p1|a1', true), orb('p1|a2')]} hoveredKey="p1|a1" />,
    )
    const [aimed, idle] = dotColors(container)
    expect(aimed).not.toBe(COLOR_HOVER)
    expect(aimed).not.toBe(COLOR_INACTIVE)
    expect(idle).toBe(COLOR_INACTIVE)
  })
})
