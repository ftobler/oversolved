// The two viewports draw one part from one look. Only the vertex colours, the
// base colour and the drawn side may differ between their materials.
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { partSurfaceLook } from '@/components/Geometry3D/constants'
import { assemblyPartMaterialProps, partMaterialProps } from '@/components/Geometry3D/partMaterial'
import type { PartLook } from '@/types/cad'

const LOOKS: Record<string, PartLook> = {
  plain: {},
  metal: { color: '#808080', metalness: 1, roughness: 0.2 },
  transparent: { transparency: 0.5 },
  glass: { transmission: 0.9, roughness: 0.05 },
  both: { transparency: 0.3, transmission: 0.4, finish: { kind: 'textured' } },
}

describe('part material parity', () => {
  it.each(Object.entries(LOOKS))('gives both viewports the same %s material', (_name, look) => {
    const surface = partSurfaceLook(look)
    const { color: partColor, vertexColors, side: partSide, ...part } = partMaterialProps(surface)
    const { color, side, ...assembly } = assemblyPartMaterialProps(surface)
    expect(assembly).toEqual(part)
    // The part editor's colour rides on its vertices, for the highlight.
    expect([partColor, vertexColors, partSide]).toEqual(['white', true, THREE.DoubleSide])
    expect([color, side]).toEqual([surface.color, THREE.FrontSide])
  })

  it('keeps an opaque assembly part out of the blended and transmissive passes', () => {
    const material = new THREE.MeshPhysicalMaterial(assemblyPartMaterialProps(partSurfaceLook({ metalness: 1 })))
    expect(material).toMatchObject({
      transparent: false, depthWrite: true, opacity: 1, transmission: 0, blending: THREE.NormalBlending,
    })
  })

  it('blends a transparent and a glass part and lets what is behind them draw', () => {
    for (const look of [LOOKS.transparent, LOOKS.glass]) {
      expect(assemblyPartMaterialProps(partSurfaceLook(look))).toMatchObject({
        transparent: true, depthWrite: false, blending: THREE.CustomBlending,
        blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      })
    }
  })
})
