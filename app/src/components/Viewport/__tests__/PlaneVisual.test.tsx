import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import * as THREE from 'three'
import { PlaneSurface, planeSurfaceStyle, type PlaneState } from '@/components/Viewport/PlaneVisual'
import { hexSrgb, linearForOutput, outputSrgb, type Rgb } from '@/components/Viewport/viewportColor'

vi.mock('@react-three/drei', () => ({
  Line: () => null,
  Text: () => null,
}))

const SELECTION_HUE = '#ff5500'
const MID_GREY = 128

function greyHex(grey: number): string {
  const byte = grey.toString(16).padStart(2, '0')
  return `#${byte}${byte}${byte}`
}

// What a flat part face of `grey` sRGB presents as behind a transparent plane
// fill. The face is the linear colour `outputSrgb` carries onto `grey`, the
// material colour goes through three's sRGB to linear colour management, the
// blend happens in linear light and the output pass encodes the result.
function displayedBehindPlane(grey: number, style: { fillColor: string; fillOpacity: number }): number {
  const surface = linearForOutput(hexSrgb(greyHex(grey)))
  const fill = new THREE.Color(style.fillColor)
  const blended: Rgb = [
    surface[0] * (1 - style.fillOpacity) + fill.r * style.fillOpacity,
    surface[1] * (1 - style.fillOpacity) + fill.g * style.fillOpacity,
    surface[2] * (1 - style.fillOpacity) + fill.b * style.fillOpacity,
  ]
  return Math.round(outputSrgb(blended)[0] * 255)
}

function materialProps(container: HTMLElement): Record<string, unknown> {
  const element = container.querySelector('meshbasicmaterial')
  if (!element) throw new Error('no plane fill material rendered')
  const key = Object.getOwnPropertyNames(element).find(name => name.startsWith('__reactProps'))
  if (!key) throw new Error('material carries no React props')
  return (element as unknown as Record<string, Record<string, unknown>>)[key]
}

describe('planeSurfaceStyle', () => {
  it('shades resting planes, keeps hover white, and raises selection to match', () => {
    // Resting is #444444 at 0.25 so a part behind the plane is visibly cut;
    // hover stays the brighter white sheen, and selection takes the caller's
    // hue at a shade that reads on a part rather than the old 0.05.
    expect(planeSurfaceStyle('default', SELECTION_HUE)).toEqual({
      fillColor: '#444444', fillOpacity: 0.25, borderColor: '#666666',
    })
    expect(planeSurfaceStyle('hovered', SELECTION_HUE)).toEqual({
      fillColor: '#ffffff', fillOpacity: 0.08, borderColor: '#ffffff',
    })
    expect(planeSurfaceStyle('selected', SELECTION_HUE)).toEqual({
      fillColor: SELECTION_HUE, fillOpacity: 0.15, borderColor: SELECTION_HUE,
    })
  })

  it('gives the active sketch plane the old faint fill under the sketch areas', () => {
    expect(planeSurfaceStyle('sketch', SELECTION_HUE)).toEqual({
      fillColor: '#444444', fillOpacity: 0.05, borderColor: '#666666',
    })
  })

  it('moves a mid grey part face by a visible number of display steps at rest', () => {
    // At 0.25 the resting fill takes grey 128 down to 114, 14 of 255 steps;
    // the old 0.05 took it down only 3 and nobody could see where the plane
    // cut the part. The floor rejects a return to that faint fill even if the
    // blending path changes.
    const shown = displayedBehindPlane(MID_GREY, planeSurfaceStyle('default', SELECTION_HUE))
    expect(MID_GREY - shown).toBeGreaterThanOrEqual(10)
  })
})

describe('PlaneSurface material', () => {
  const states: PlaneState[] = ['default', 'hovered', 'selected', 'sketch']

  for (const state of states) {
    it(`stays depth-tested and writes no depth in the ${state} state`, () => {
      const { container } = render(<PlaneSurface size={10} state={state} />)
      const props = materialProps(container)
      expect(props.transparent).toBe(true)
      expect(props.depthTest).toBe(true)
      expect(props.depthWrite).toBe(false)
    })
  }
})
