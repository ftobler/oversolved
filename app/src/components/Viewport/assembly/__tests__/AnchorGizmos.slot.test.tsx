// An aimed anchor ball paints reference A's light octants in the editing pink
// and reference B's in the mate-reference violet-blue, so a committed or
// hover-aimed B anchor reads as the second pick before the click is even made.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import * as THREE from 'three'

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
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

function lightColor(container: HTMLElement): string | null {
  const mesh = container.querySelector('mesh')
  if (!mesh) return null
  const key = Object.getOwnPropertyNames(mesh).find(k => k.startsWith('__reactProps'))
  const props = (mesh as unknown as Record<string, Record<string, unknown>>)[key!]
  const material = props.material as THREE.ShaderMaterial
  return material.uniforms.uLight.value.getHexString()
}

beforeEach(() => {
  useAssemblyStore.setState({ editingSubject: { kind: 'mate', id: 'm1' } })
})

describe('AnchorGizmos reference slot colour', () => {
  it('paints an aimed slot B ball in COLOR_MATE_REF_B', () => {
    const { container } = render(<AnchorGizmos gizmos={[gizmo({ slot: 'b' })]} />)
    expect(lightColor(container)).toBe(COLOR_MATE_REF_B.slice(1))
  })

  it('paints an aimed slot A ball in the editing pink', () => {
    const { container } = render(<AnchorGizmos gizmos={[gizmo({ slot: 'a' })]} />)
    expect(lightColor(container)).toBe(COLOR_SELECTED_EDITING.slice(1))
  })

  it('keeps an unaimed hovered candidate in the hover colour regardless of its slot', () => {
    const { container } = render(
      <AnchorGizmos gizmos={[gizmo({ slot: 'b', aimed: false })]} hoveredKey="p1|a1" />,
    )
    expect(lightColor(container)).toBe(COLOR_HOVER.slice(1))
  })
})
