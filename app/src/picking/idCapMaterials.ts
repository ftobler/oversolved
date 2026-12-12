import * as THREE from 'three'
import { getSectionClipPlaneList } from '@/viewport/sectionClipping'

/**
 * The ID cap's three stand-in materials. Factories rather than inline field
 * initialisers so the shader warm-up builds the same programs the pipeline
 * draws; the pipeline keeps one of each for its lifetime, as before.
 *
 * The cap reuses the face layer's triangles with these materials, so it can
 * never disagree with the silhouette the face IDs were drawn from. Back and
 * front faces count into the stencil; the fill writes the reserved empty id
 * where the count is non-zero.
 */
export function buildIdCapBackMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    side: THREE.BackSide,
    colorWrite: false,
    depthWrite: false,
    depthTest: false,
    stencilWrite: true,
    stencilRef: 0,
    stencilFunc: THREE.AlwaysStencilFunc,
    stencilFail: THREE.IncrementWrapStencilOp,
    stencilZFail: THREE.IncrementWrapStencilOp,
    stencilZPass: THREE.IncrementWrapStencilOp,
    clippingPlanes: getSectionClipPlaneList(),
  })
}

export function buildIdCapFrontMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    side: THREE.FrontSide,
    colorWrite: false,
    depthWrite: false,
    depthTest: false,
    stencilWrite: true,
    stencilRef: 0,
    stencilFunc: THREE.AlwaysStencilFunc,
    stencilFail: THREE.DecrementWrapStencilOp,
    stencilZFail: THREE.DecrementWrapStencilOp,
    stencilZPass: THREE.DecrementWrapStencilOp,
    clippingPlanes: getSectionClipPlaneList(),
  })
}

export function buildIdCapFillMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: `
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    // Zero in every channel: the cap is an occluder, so its pixels decode to
    // EMPTY_ID and read as "nothing under the cursor".
    fragmentShader: `
      void main() {
        gl_FragColor = vec4(0.0, 0.0, 0.0, 0.0);
      }
    `,
    depthTest: true,
    depthWrite: true,
    // The quad's facing is not meaningful: the stencil count decides where it
    // paints. DoubleSide matters because the kept side can present the quad's
    // back face, and a FrontSide fill would be culled there.
    side: THREE.DoubleSide,
    stencilWrite: true,
    stencilRef: 0,
    stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.ReplaceStencilOp,
    stencilZFail: THREE.ReplaceStencilOp,
    stencilZPass: THREE.ReplaceStencilOp,
    // No color blending: the empty id has to overwrite the interior face id,
    // not blend with it.
    blending: THREE.NoBlending,
  })
}
