// The editing arrow is a mark, so at rest it must show the same on-screen
// colour as the preview outline it drives. ScreenArrow takes the hex token and
// resolves it through useMarkColor, exactly as PreviewEdgeOverlay does; a plain
// hex on the material would be tone mapped and land on another hue. The shape
// cases live in ScreenArrow.test.tsx with the hook mocked to identity; here the
// hook is real.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import * as THREE from 'three'
import ScreenArrow from '@/components/Viewport/ScreenArrow'
import PreviewEdgeOverlay from '@/components/Geometry3D/PreviewEdgeOverlay'
import { markColor } from '@/components/Viewport/markColor'
import { handleColor } from '@/components/Geometry3D/featureHandleMath'
import { COLOR_HOVER, COLOR_PREVIEW_EDGE } from '@/utils/core/partColors'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import type { PartRenderItem } from '@/components/Viewport/partUtils'

// An unknown element in jsdom only carries the stringified attribute, so a three
// `Color` reads back as "[object Object]". React keeps the props it handed the
// element, which are exactly what R3F would apply in a real scene.
function materialColor(element: Element | null): THREE.Color {
  if (!element) throw new Error('no material rendered')
  const key = Object.getOwnPropertyNames(element).find(k => k.startsWith('__reactProps'))
  if (!key) throw new Error('material carries no React props')
  const color = (element as unknown as Record<string, Record<string, unknown>>)[key].color
  expect(color).toBeInstanceOf(THREE.Color)
  return color as THREE.Color
}

function arrowColor(container: HTMLElement): THREE.Color {
  return materialColor(container.querySelector('meshbasicmaterial'))
}

const previewItem: PartRenderItem = {
  key: 'b1',
  featureId: 'feat1',
  partId: 'b1',
  mesh: {} as PartRenderItem['mesh'],
  edges: [{ kind: 'line', start: [0, 0, 0], end: [1, 0, 0] }],
  visible: true,
}

beforeEach(() => {
  useViewOptionsStore.setState({ brightness: 1 })
})

afterEach(() => {
  cleanup()
  useViewOptionsStore.setState({ brightness: 1 })
})

describe('ScreenArrow mark colour', () => {
  it('resolves the hex through the mark colour, not the tone-mapped hex', () => {
    const { container } = render(<ScreenArrow color={COLOR_PREVIEW_EDGE} />)
    expect(arrowColor(container).equals(markColor(COLOR_PREVIEW_EDGE))).toBe(true)
    // The bug this pins: the plain hex is a different linear colour, which ACES
    // shifts on screen.
    expect(arrowColor(container).equals(new THREE.Color(COLOR_PREVIEW_EDGE))).toBe(false)
  })

  it('gives the tail, shaft and cone the same resolved colour', () => {
    const { container } = render(<ScreenArrow color={COLOR_HOVER} tailLength={5} />)
    const materials = [...container.querySelectorAll('meshbasicmaterial')]
    expect(materials).toHaveLength(3)
    const expected = markColor(COLOR_HOVER)
    for (const material of materials) expect(materialColor(material).equals(expected)).toBe(true)
  })

  it('follows the Brightness row, so the arrow stays on its token', () => {
    const { container } = render(<ScreenArrow color={COLOR_PREVIEW_EDGE} />)
    const atRest = arrowColor(container)

    act(() => { useViewOptionsStore.setState({ brightness: 1.6 }) })
    const brightened = arrowColor(container)
    expect(brightened.equals(markColor(COLOR_PREVIEW_EDGE, 1.6))).toBe(true)
    expect(brightened.equals(atRest)).toBe(false)
  })

  it('the arrow at rest and the preview outline are the same colour', () => {
    // The regression pin: one token, one on-screen colour. The outline and the
    // arrow must reach the output transform with the very same linear value.
    const arrow = render(<ScreenArrow color={handleColor(false, false)} />)
    const outline = render(<PreviewEdgeOverlay items={[previewItem]} />)
    const outlineColor = materialColor(outline.container.querySelector('linebasicmaterial'))
    expect(arrowColor(arrow.container).equals(outlineColor)).toBe(true)
  })
})
