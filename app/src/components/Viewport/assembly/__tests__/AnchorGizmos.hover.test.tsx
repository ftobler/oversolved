// The orb's light octants show which latched orb a click would take: idle orbs
// rest in the light grey, the hovered orb's light octants turn white, and an
// aimed orb keeps its selected colour over the hover cue.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import * as THREE from 'three'
import {
  COLOR_ANCHOR_LIGHT, COLOR_HOVER, COLOR_SELECTED,
} from '@/components/Geometry3D/constants'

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

function lightColors(container: HTMLElement): string[] {
  return [...container.querySelectorAll('mesh')].map(mesh => {
    const key = Object.getOwnPropertyNames(mesh).find(k => k.startsWith('__reactProps'))
    const props = (mesh as unknown as Record<string, Record<string, unknown>>)[key!]
    const material = props.material as THREE.ShaderMaterial
    return material.uniforms.uLight.value.getHexString()
  })
}

describe('AnchorGizmos hover cue', () => {
  it('paints only the hovered orb in the hover colour', () => {
    useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    const { container } = render(
      <AnchorGizmos gizmos={[orb('p1|a1'), orb('p1|a2')]} hoveredKey="p1|a2" />,
    )
    expect(lightColors(container)).toEqual([
      COLOR_ANCHOR_LIGHT.slice(1), COLOR_HOVER.slice(1),
    ])
  })

  it('keeps an aimed orb in its selected colour even when hovered', () => {
    useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    const { container } = render(
      <AnchorGizmos gizmos={[orb('p1|a1', true), orb('p1|a2')]} hoveredKey="p1|a1" />,
    )
    const [aimed, idle] = lightColors(container)
    expect(aimed).toBe(COLOR_SELECTED.slice(1))
    expect(aimed).not.toBe(COLOR_HOVER.slice(1))
    expect(idle).toBe(COLOR_ANCHOR_LIGHT.slice(1))
  })
})
