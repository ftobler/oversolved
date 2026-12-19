// Each assembly anchor is one small shaded checker ball, drawn as a single
// sphere mesh oriented by the anchor display frame, with a colour-only aimed
// state and a white-on-accent flat hover state. These tests pin the shape, the
// frame quaternion, the octant alternation rule, the state tones and the size
// relation between the drawn ball and its click radius.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import * as THREE from 'three'

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

import AnchorGizmos, {
  anchorBallQuaternion, octantSign,
} from '@/components/Viewport/assembly/AnchorGizmos'
import {
  COLOR_ANCHOR_DARK, COLOR_ANCHOR_HOVER_ACCENT, COLOR_ANCHOR_LIGHT, COLOR_HOVER,
  COLOR_SELECTED_EDITING, RENDER_ORDER_HIGHLIGHT,
} from '@/components/Geometry3D/constants'
import { useAssemblyStore } from '@/stores/assemblyStore'
import {
  ANCHOR_BALL_PX, ANCHOR_GIZMO_PX, deriveAnchorFrame, type AnchorGizmo,
} from '@/utils/anchorGizmos'
import type { Vec3 } from '@/utils/transform3d'

function gizmo(overrides: Partial<AnchorGizmo> = {}): AnchorGizmo {
  return {
    key: 'p1|a1',
    ref: { part: 'p1', anchor: 'a1' },
    point: [0, 0, 0],
    axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    aimed: false,
    ...overrides,
  }
}

function meshProps(mesh: Element): Record<string, unknown> {
  const key = Object.getOwnPropertyNames(mesh).find(k => k.startsWith('__reactProps'))
  if (!key) throw new Error('mesh carries no React props')
  return (mesh as unknown as Record<string, Record<string, unknown>>)[key]
}

function materialOf(container: HTMLElement): THREE.ShaderMaterial {
  const mesh = container.querySelector('mesh')
  if (!mesh) throw new Error('no anchor ball mesh rendered')
  const material = meshProps(mesh).material
  expect(material).toBeInstanceOf(THREE.ShaderMaterial)
  return material as THREE.ShaderMaterial
}

function colorProp(material: THREE.ShaderMaterial, name: string): THREE.Color {
  const uniform = material.uniforms[name]
  expect(uniform?.value).toBeInstanceOf(THREE.Color)
  return uniform.value as THREE.Color
}

beforeEach(() => {
  useAssemblyStore.setState({ editingSubject: { kind: 'mate', id: 'm1' } })
})

afterEach(() => {
  cleanup()
  useAssemblyStore.setState({ editingSubject: { kind: 'none' } })
})

describe('AnchorGizmos ball shape', () => {
  it('draws one mesh per gizmo and no lineSegments', () => {
    const { container } = render(
      <AnchorGizmos gizmos={[gizmo({ key: 'p1|a1' }), gizmo({ key: 'p1|a2' })]} />,
    )
    const meshes = [...container.querySelectorAll('mesh')]
    expect(meshes).toHaveLength(2)
    expect(container.querySelectorAll('linesegments')).toHaveLength(0)
    const geometry = meshProps(meshes[0]).geometry
    expect(geometry).toBeInstanceOf(THREE.SphereGeometry)
    expect(meshProps(meshes[1]).geometry).toBe(geometry)
  })

  it('uses one material per gizmo with tone mapping, depth and transparency as specified', () => {
    const { container } = render(
      <AnchorGizmos gizmos={[gizmo({ key: 'p1|a1' }), gizmo({ key: 'p1|a2' })]} />,
    )
    const meshes = [...container.querySelectorAll('mesh')]
    const first = meshProps(meshes[0]).material as THREE.ShaderMaterial
    const second = meshProps(meshes[1]).material as THREE.ShaderMaterial
    expect(first).not.toBe(second)
    expect(first.toneMapped).toBe(false)
    expect(first.depthTest).toBe(false)
    expect(first.transparent).toBe(true)
    for (const mesh of meshes) {
      expect(mesh.getAttribute('renderorder')).toBe(String(RENDER_ORDER_HIGHLIGHT))
    }
  })
})

describe('AnchorGizmos orientation', () => {
  it('maps the ball local x axis onto gizmo.axes[0]', () => {
    const axes = deriveAnchorFrame([1, 2, 3])
    const { container } = render(<AnchorGizmos gizmos={[gizmo({ axes })]} />)
    const quaternion = meshProps(container.querySelector('mesh')!).quaternion
    expect(quaternion).toBeInstanceOf(THREE.Quaternion)

    const rotated = new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion as THREE.Quaternion)
    expect(rotated.x).toBeCloseTo(axes[0][0], 9)
    expect(rotated.y).toBeCloseTo(axes[0][1], 9)
    expect(rotated.z).toBeCloseTo(axes[0][2], 9)
    expect(Math.abs(rotated.x - axes[0][0])).toBeLessThan(1e-9)
    expect(Math.abs(rotated.y - axes[0][1])).toBeLessThan(1e-9)
    expect(Math.abs(rotated.z - axes[0][2])).toBeLessThan(1e-9)
  })

  it('builds a quaternion that maps all three local axes onto the basis', () => {
    const axes = deriveAnchorFrame([0.4, -0.7, 0.5])
    const quaternion = anchorBallQuaternion(axes)
    for (let i = 0; i < 3; i++) {
      const local = new THREE.Vector3().setComponent(i, 1)
      const rotated = local.applyQuaternion(quaternion)
      expect(rotated.distanceTo(new THREE.Vector3(...axes[i]))).toBeLessThan(1e-9)
    }
  })
})

describe('AnchorGizmos state colours', () => {
  it('rests in the dark and light anchor tones', () => {
    const { container } = render(<AnchorGizmos gizmos={[gizmo()]} />)
    const material = materialOf(container)
    expect(colorProp(material, 'uDark').equals(new THREE.Color(COLOR_ANCHOR_DARK))).toBe(true)
    expect(colorProp(material, 'uLight').equals(new THREE.Color(COLOR_ANCHOR_LIGHT))).toBe(true)
    expect(material.uniforms.uFlat.value).toBe(0)
  })

  it('turns the light octants to the selection colour when aimed and leaves dark unchanged', () => {
    const { container } = render(<AnchorGizmos gizmos={[gizmo({ aimed: true })]} />)
    const material = materialOf(container)
    expect(colorProp(material, 'uLight').equals(new THREE.Color(COLOR_SELECTED_EDITING))).toBe(true)
    expect(colorProp(material, 'uDark').equals(new THREE.Color(COLOR_ANCHOR_DARK))).toBe(true)
    expect(material.uniforms.uFlat.value).toBe(0)
  })

  it('turns the hovered ball white on the hover accent and flat', () => {
    const { container } = render(
      <AnchorGizmos gizmos={[gizmo()]} hoveredKey="p1|a1" />,
    )
    const material = materialOf(container)
    expect(colorProp(material, 'uLight').equals(new THREE.Color(COLOR_HOVER))).toBe(true)
    expect(colorProp(material, 'uDark').equals(new THREE.Color(COLOR_ANCHOR_HOVER_ACCENT))).toBe(true)
    expect(material.uniforms.uFlat.value).toBe(1)
  })

  it('lets aimed win over hovered while keeping its dark tone and shading', () => {
    const { container } = render(
      <AnchorGizmos gizmos={[gizmo({ aimed: true })]} hoveredKey="p1|a1" />,
    )
    const material = materialOf(container)
    const light = colorProp(material, 'uLight')
    expect(light.equals(new THREE.Color(COLOR_SELECTED_EDITING))).toBe(true)
    expect(light.equals(new THREE.Color(COLOR_HOVER))).toBe(false)
    expect(colorProp(material, 'uDark').equals(new THREE.Color(COLOR_ANCHOR_DARK))).toBe(true)
    expect(material.uniforms.uFlat.value).toBe(0)
  })
})

describe('octantSign', () => {
  it('alternates dark and light across the eight octant centres', () => {
    const cases: [Vec3, 1 | -1][] = [
      [[1, 1, 1], 1],
      [[-1, 1, 1], -1],
      [[1, -1, 1], -1],
      [[1, 1, -1], -1],
      [[-1, -1, 1], 1],
      [[-1, 1, -1], 1],
      [[1, -1, -1], 1],
      [[-1, -1, -1], -1],
    ]
    for (const [point, expected] of cases) {
      expect(octantSign(point), `at ${point.join(',')}`).toBe(expected)
    }
  })
})

describe('anchor sizes', () => {
  it('keeps the click radius greater than the drawn ball radius', () => {
    expect(ANCHOR_GIZMO_PX).toBeGreaterThan(ANCHOR_BALL_PX)
  })
})
