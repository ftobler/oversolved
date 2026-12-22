// Being on the Flip row changes the flip axis's colour and nothing else.
import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import * as THREE from 'three'

vi.mock('@react-three/fiber', () => ({ useFrame: vi.fn(), useThree: () => ({ camera: {} }) }))
// The colour each render asks for, before the output transform.
const asked = vi.hoisted(() => [] as string[])
vi.mock('@/components/Viewport/markColor', () => ({
  useMarkColor: (hex: string) => { asked.push(hex); return hex },
}))

import FlipAxisGizmo from '@/components/Viewport/assembly/FlipAxisGizmo'
import { COLOR_SELECTED } from '@/utils/core/partColors'
import type { FlipAxis } from '@/utils/flipAxis'

const AXIS: FlipAxis = { point: [0, 0, 0], direction: [1, 0, 0], normal: [0, 0, 1] }

function lightness(hex: string): number {
  return new THREE.Color(hex).getHSL({ h: 0, s: 0, l: 0 }).l
}

describe('FlipAxisGizmo', () => {
  it('rests in the selection colour and brightens while lit', () => {
    const view = render(<FlipAxisGizmo axis={AXIS} lit={false} />)
    expect(asked.at(-1)).toBe(COLOR_SELECTED)
    view.rerender(<FlipAxisGizmo axis={AXIS} lit />)
    expect(lightness(asked.at(-1)!)).toBeGreaterThan(lightness(COLOR_SELECTED))
  })
})
