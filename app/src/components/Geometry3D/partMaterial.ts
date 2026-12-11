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

/** The part editor's surface material. `clippingPlanes` is null here because
 *  only the section decides it; a caller that has the section applies it. */
export function partMaterialProps(surface: PartSurfaceLook): THREE.MeshPhysicalMaterialParameters {
  // One look for every translucent part: a transparency value and a
  // transmission value both take the sorted, premultiplied pass.
  const blended = surface.transparency > 0 || surface.transmission > 0
  return {
    color: 'white',
    roughness: surface.roughness,
    metalness: surface.metalness,
    transmission: surface.transmission,
    envMapIntensity: ENV_MAP_INTENSITY,
    side: THREE.DoubleSide,
    vertexColors: true,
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

/** The assembly part's surface material. The assembly has no vertex-colour
 *  highlight, so it keeps the plain opaque recipe and only the part's colour
 *  travels. */
export function assemblyPartMaterialProps(surface: PartSurfaceLook): THREE.MeshStandardMaterialParameters {
  return {
    color: surface.color,
    roughness: surface.roughness,
    metalness: surface.metalness,
    envMapIntensity: ENV_MAP_INTENSITY,
    side: THREE.FrontSide,
    // Push the surface back so an edge lying exactly on it draws crisp
    // instead of z-fighting, as the part editor's surface does.
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    clippingPlanes: null,
  }
}
