// The material and shaders for the assembly anchor ball. Kept out of the
// component so the shader warm-up manifest can build the live material
// directly: anchor balls draw as soon as a mate chip is armed or an open mate
// editor has committed refs, so their program compiles with the assembly load
// stage instead of stalling the first aim.
import * as THREE from 'three'
import { COLOR_ANCHOR_DARK, COLOR_ANCHOR_LIGHT } from '@/components/Geometry3D/constants'

export const ANCHOR_BALL_VERTEX_SHADER = `
  varying vec3 vLocalPosition;
  varying vec3 vViewNormal;
  void main() {
    vLocalPosition = position;
    vViewNormal = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

export const ANCHOR_BALL_FRAGMENT_SHADER = `
  uniform vec3 uDark;
  uniform vec3 uLight;
  uniform float uFlat;
  varying vec3 vLocalPosition;
  varying vec3 vViewNormal;
  void main() {
    // The sign of x*y*z in object space picks the octant; octantSign() in TS
    // mirrors this rule so the alternation is testable.
    vec3 base = (vLocalPosition.x * vLocalPosition.y * vLocalPosition.z < 0.0) ? uDark : uLight;
    // A fixed head-light from the view-space normal, slightly up and left of
    // the view direction, so the ball shades the same under any scene light.
    // uFlat lifts the hovered orb to full brightness with no dark side.
    vec3 lightDir = normalize(vec3(-0.4, 0.5, 1.0));
    float lit = 0.55 + 0.45 * max(dot(normalize(vViewNormal), lightDir), 0.0);
    float shade = mix(lit, 1.0, uFlat);
    gl_FragColor = vec4(base * shade, 1.0);
    #include <colorspace_fragment>
  }
`

/** The live anchor-ball material. `toneMapped` is off so the octant tokens go
 *  straight through the output colour encode instead of ACES shifting them;
 *  `depthTest` is off so the ball draws over the part it marks. */
export function buildAnchorBallMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uDark: { value: new THREE.Color(COLOR_ANCHOR_DARK) },
      uLight: { value: new THREE.Color(COLOR_ANCHOR_LIGHT) },
      uFlat: { value: 0 },
    },
    vertexShader: ANCHOR_BALL_VERTEX_SHADER,
    fragmentShader: ANCHOR_BALL_FRAGMENT_SHADER,
    toneMapped: false,
    depthTest: false,
    transparent: true,
  })
}

/** Writes one orb's tones and shading state into its cloned material. */
export function setAnchorBallState(
  material: THREE.ShaderMaterial,
  state: { light: string; dark: string; flat: boolean },
): void {
  material.uniforms.uLight.value.set(state.light)
  material.uniforms.uDark.value.set(state.dark)
  material.uniforms.uFlat.value = state.flat ? 1 : 0
}
