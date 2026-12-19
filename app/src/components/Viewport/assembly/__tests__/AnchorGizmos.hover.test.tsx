// The orb under the cursor turns white on the hot orange hover accent, goes
// unshaded and draws above its resting neighbours, while an aimed orb keeps
// its selected colour, dark octants and head-light shading over the hover cue.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import * as THREE from 'three'
import {
  COLOR_ANCHOR_DARK, COLOR_ANCHOR_HOVER_ACCENT, COLOR_ANCHOR_LIGHT, COLOR_HOVER,
  COLOR_SELECTED, RENDER_ORDER_ANCHOR_HOVER, RENDER_ORDER_HIGHLIGHT,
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

function meshProps(container: HTMLElement): Record<string, unknown>[] {
  return [...container.querySelectorAll('mesh')].map(mesh => {
    const key = Object.getOwnPropertyNames(mesh).find(k => k.startsWith('__reactProps'))
    return (mesh as unknown as Record<string, Record<string, unknown>>)[key!]
  })
}

function materials(container: HTMLElement): THREE.ShaderMaterial[] {
  return meshProps(container).map(props => props.material as THREE.ShaderMaterial)
}

function renderOrders(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll('mesh')].map(mesh => mesh.getAttribute('renderorder'))
}

describe('AnchorGizmos hover cue', () => {
  it('paints only the hovered orb white on the accent, flat and one band up', () => {
    useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    const { container } = render(
      <AnchorGizmos gizmos={[orb('p1|a1'), orb('p1|a2')]} hoveredKey="p1|a2" />,
    )
    const mats = materials(container)
    expect(mats.map(m => m.uniforms.uLight.value.getHexString())).toEqual([
      COLOR_ANCHOR_LIGHT.slice(1), COLOR_HOVER.slice(1),
    ])
    expect(mats.map(m => m.uniforms.uDark.value.getHexString())).toEqual([
      COLOR_ANCHOR_DARK.slice(1), COLOR_ANCHOR_HOVER_ACCENT.slice(1),
    ])
    expect(mats.map(m => m.uniforms.uFlat.value)).toEqual([0, 1])
    expect(renderOrders(container)).toEqual([
      String(RENDER_ORDER_HIGHLIGHT), String(RENDER_ORDER_ANCHOR_HOVER),
    ])
  })

  it('keeps an aimed orb in its selected colour and shading even when hovered', () => {
    useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
    const { container } = render(
      <AnchorGizmos gizmos={[orb('p1|a1', true), orb('p1|a2')]} hoveredKey="p1|a1" />,
    )
    const mats = materials(container)
    const aimed = mats[0]
    const idle = mats[1]
    expect(aimed.uniforms.uLight.value.getHexString()).toBe(COLOR_SELECTED.slice(1))
    expect(aimed.uniforms.uLight.value.getHexString()).not.toBe(COLOR_HOVER.slice(1))
    expect(aimed.uniforms.uDark.value.getHexString()).toBe(COLOR_ANCHOR_DARK.slice(1))
    expect(aimed.uniforms.uFlat.value).toBe(0)
    expect(idle.uniforms.uLight.value.getHexString()).toBe(COLOR_ANCHOR_LIGHT.slice(1))
    expect(renderOrders(container)).toEqual([
      String(RENDER_ORDER_HIGHLIGHT), String(RENDER_ORDER_HIGHLIGHT),
    ])
  })
})
