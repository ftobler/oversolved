// The material props the two viewports draw a part with, lifted out of the two
// JSX trees that used to spell them out. The warm-up manifest builds its
// materials from the same functions, so a warm program cannot drift from the
// one the scene really asks for.
import * as THREE from 'three'
import type { PartSurfaceLook } from '@/components/Geometry3D/constants'

// Per-material reflection strength. Zero today: the light comes from the
// environment map's diffuse contribution, not from each part's specular env
// term. It lives here because the two surface recipes are its only consumers.
export const ENV_MAP_INTENSITY = 0.0

/** Whether a part lets what is behind it show. One look for every translucent
 *  part: a transparency value and a transmission value both take the sorted,
 *  blended pass. */
export function isTranslucent(surface: Pick<PartSurfaceLook, 'transparency' | 'transmission'>): boolean {
  return surface.transparency > 0 || surface.transmission > 0
}

/** What a look does to the material in both viewports. `clippingPlanes` is null
 *  here because only the section decides it; a caller that has the section
 *  applies it. */
function surfaceMaterialProps(surface: PartSurfaceLook): THREE.MeshPhysicalMaterialParameters {
  const blended = isTranslucent(surface)
  return {
    roughness: surface.roughness,
    metalness: surface.metalness,
    transmission: surface.transmission,
    envMapIntensity: ENV_MAP_INTENSITY,
    // Push the surface back so an edge lying exactly on it draws crisp instead
    // of z-fighting.
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    transparent: blended,
    depthWrite: !blended,
    opacity: 1 - surface.transparency,
    blending: blended ? THREE.CustomBlending : THREE.NormalBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    clippingPlanes: null,
  }
}

/** The part editor's surface material. Its colour rides on the vertices, where
 *  the hover and selection highlight is painted. */
export function partMaterialProps(surface: PartSurfaceLook): THREE.MeshPhysicalMaterialParameters {
  return {
    ...surfaceMaterialProps(surface),
    color: 'white',
    vertexColors: true,
    side: THREE.DoubleSide,
  }
}

/** The assembly part's surface material. The assembly has no vertex-colour
 *  highlight, so the part's colour is the material's own. */
export function assemblyPartMaterialProps(surface: PartSurfaceLook): THREE.MeshPhysicalMaterialParameters {
  return {
    ...surfaceMaterialProps(surface),
    color: surface.color,
    side: THREE.FrontSide,
  }
}
