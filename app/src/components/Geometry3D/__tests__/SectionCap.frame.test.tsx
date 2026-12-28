// The section caps write their colour uniform in an effect. The viewport draws
// on demand, so a colour change has to ask for a frame after the write or the
// cut face keeps the old colour until some other change redraws the scene.
// The viewport hands its frame request in as a prop; a cap without one still
// updates its uniform without crashing.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import * as THREE from 'three'
import SectionCap from '@/components/Geometry3D/SectionCap'
import SectionOverlapCap from '@/components/Geometry3D/SectionOverlapCap'
import { COLOR_ERROR } from '@/components/Geometry3D/constants'
import { markColor } from '@/components/Viewport/markColor'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'

const { capFills, overlapFills } = vi.hoisted(() => ({
  capFills: [] as { uniforms: { uColor: { value: THREE.Color } } }[],
  overlapFills: [] as { uniforms: { uColor: { value: THREE.Color } } }[],
}))

vi.mock('@/components/Geometry3D/sectionCaps', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/Geometry3D/sectionCaps')>()
  return {
    ...actual,
    buildSectionCapFillMaterial: (color: string) => {
      const material = actual.buildSectionCapFillMaterial(color)
      capFills.push(material)
      return material
    },
    buildSectionOverlapFillMaterial: () => {
      const material = actual.buildSectionOverlapFillMaterial()
      overlapFills.push(material)
      return material
    },
  }
})

beforeEach(() => {
  capFills.length = 0
  overlapFills.length = 0
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE, enabled: true, resolved: true })
  useViewOptionsStore.setState({ brightness: 1 })
})

describe('section cap frame requests', () => {
  it('asks for a frame once the body colour is in the cap uniform', () => {
    const geometry = new THREE.BufferGeometry()
    const invalidate = vi.fn()
    const cap = (color: string) => <SectionCap geometry={geometry} color={color} enabled invalidate={invalidate} />
    const { rerender } = render(cap('#00ff00'))
    const fill = capFills.at(-1)!
    const frames: string[] = []
    invalidate.mockImplementation(() => {
      frames.push(fill.uniforms.uColor.value.getHexString())
    })

    rerender(cap('#ff0000'))
    expect(frames).toEqual(['ff0000'])
  })

  it('asks for a frame once the red overlap colour follows a brightness change', () => {
    const invalidate = vi.fn()
    render(<SectionOverlapCap invalidate={invalidate} />)
    const fill = overlapFills.at(-1)!
    const frames: THREE.Color[] = []
    invalidate.mockClear()
    invalidate.mockImplementation(() => {
      frames.push(fill.uniforms.uColor.value.clone())
    })

    act(() => {
      useViewOptionsStore.setState({ brightness: 1.5 })
    })
    expect(frames).toHaveLength(1)
    expect(frames[0].equals(markColor(COLOR_ERROR, 1.5))).toBe(true)
  })

  it('updates both caps without a frame callback and does not crash', () => {
    const geometry = new THREE.BufferGeometry()
    const cap = (color: string) => <SectionCap geometry={geometry} color={color} enabled />
    const { rerender } = render(
      <>
        {cap('#00ff00')}
        <SectionOverlapCap />
      </>,
    )
    const capFill = capFills.at(-1)!
    const overlapFill = overlapFills.at(-1)!

    rerender(
      <>
        {cap('#ff0000')}
        <SectionOverlapCap />
      </>,
    )
    act(() => {
      useViewOptionsStore.setState({ brightness: 1.5 })
    })
    expect(capFill.uniforms.uColor.value.getHexString()).toBe('ff0000')
    expect(overlapFill.uniforms.uColor.value.equals(markColor(COLOR_ERROR, 1.5))).toBe(true)
  })
})
