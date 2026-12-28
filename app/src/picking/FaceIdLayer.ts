import * as THREE from 'three'
import { IdLayerBase, type LayerZPolicy } from './IdLayer'
import type { IdRegistry } from './IdRegistry'
import { FACE_LAYER_NAME } from './layerNames'
import { applySectionClipping } from '@/viewport/sectionClipping'
import type { Vec3 } from '@/utils/vec3'

/**
 * Concrete ID layer for B-rep faces.
 *
 * Each registered body becomes one Mesh in the layer's scene. Per-vertex
 * `color` carries the packed face ID as normalized RGB; the shader passes
 * it straight through to the fragment output (alpha = 1 so the alpha
 * channel acts as the "occupied" flag).
 *
 * Vertices are expected to be non-indexed (one triangle = 3 unique
 * vertices), matching the layout `Part3D` already builds via
 * `buildBodyGeometry(mesh).toNonIndexed()`. Each triangle's 3 vertex
 * colors are identical -- the face ID.
 */
export { FACE_LAYER_NAME }

export interface FaceIdLayerConfig {
  name?: string
  priority?: number
  zPolicy?: LayerZPolicy
}

export interface FacePartRegistration {
  // Stable key for the registered body (e.g. `${featureId}/${bodyId}`).
  partKey: string
  // Non-indexed triangle positions, length = numTris * 9.
  positions: Float32Array
  // Per-triangle B-rep face index (length = numTris).
  triangleToFace: Uint32Array | number[]
  // Ancestral query per B-rep face (indexed by face index).
  faceQueries: ReadonlyArray<string>
  /**
   * When true, allocate the ID by a per-primitive key (`bodyKey#layer#faceIdx`)
   * rather than by the query string. B-rep faces set this because their queries can
   * legitimately collide (no minted UUID / shared octant); other reusers of this
   * layer (sketch surfaces) have unique keys and leave it off.
   */
  perPrimitivePickKeys?: boolean
  /**
   * World point a screen-sized part sits at. When given, `positions` are CSS
   * pixels around it and the layer scales them with the rendering camera.
   */
  anchor?: Vec3
}

// The clipping chunks are compiled in permanently (with `clipping: true` on the
// material) and the section only swaps the plane list. This is what keeps the
// ID buffer's faces in step with the drawn cut: an unclipped pick pass would
// resolve geometry the user can no longer see.
const VERT_SHADER = `
  varying vec3 vColor;
  #include <clipping_planes_pars_vertex>
  void main() {
    vColor = color;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <clipping_planes_vertex>
  }
`

const FRAG_SHADER = `
  varying vec3 vColor;
  #include <clipping_planes_pars_fragment>
  void main() {
    #include <clipping_planes_fragment>
    gl_FragColor = vec4(vColor, 1.0);
  }
`

export function buildFaceIdMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERT_SHADER,
    fragmentShader: FRAG_SHADER,
    vertexColors: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    clipping: true,
  })
}

/**
 * The depth-only stand-in the pipeline redraws the faces with after a sketch
 * area pass: the same triangles, polygon offset and clipping as the face IDs,
 * but no colour. Areas write depth so overlapping areas order by depth; this
 * puts the face-only depth back before the edges and vertices, so only an area
 * can be seen through, never a face. A factory, not a one-off clone, so the
 * shader warm-up manifest builds the same program.
 */
export function buildFaceIdDepthMaterial(): THREE.ShaderMaterial {
  const material = buildFaceIdMaterial()
  material.colorWrite = false
  return material
}

export class FaceIdLayer extends IdLayerBase<THREE.Mesh> {
  readonly name: string
  readonly priority: number
  readonly zPolicy: LayerZPolicy
  protected readonly primitiveNounPlural = 'faces'

  private material = buildFaceIdMaterial()
  private readonly depthMaterial = buildFaceIdDepthMaterial()

  constructor(registry: IdRegistry, config?: FaceIdLayerConfig) {
    super(registry)
    this.name = config?.name ?? FACE_LAYER_NAME
    this.priority = config?.priority ?? 0
    this.zPolicy = config?.zPolicy ?? 'clear-then-fresh'
  }

  registerPart(reg: FacePartRegistration): void {
    const { positions, triangleToFace, faceQueries, anchor } = reg
    if (positions.length % 9 !== 0) {
      throw new Error(`FaceIdLayer: positions length ${positions.length} is not a multiple of 9`)
    }
    const numTris = positions.length / 9
    // Fail loud BEFORE touching scene or registry: a map shorter than the
    // triangle count used to fall through the `?? 0` default and silently
    // recolor those triangles with face 0's id.
    if (triangleToFace.length < numTris) {
      throw new Error(`FaceIdLayer: triangleToFace length ${triangleToFace.length} is shorter than the ${numTris} registered triangles`)
    }

    // If already registered under this key, replace (geometry may have changed).
    this.unregisterPart(reg.partKey)
    this.notifyContentChanged()
    // A non-finite anchor places every triangle nowhere, like non-finite corners.
    if (anchor && !anchor.every(Number.isFinite)) return

    const ids = this.primitiveIds(reg.partKey, reg.perPrimitivePickKeys)
    try {
      const drawable: number[] = []
      for (let tri = 0; tri < numTris; tri++) {
        const base = tri * 9
        let finite = true
        for (let i = 0; i < 9; i++) {
          if (!Number.isFinite(positions[base + i])) { finite = false; break }
        }
        // A triangle that cannot be named (its face has no stable query) or
        // whose positions are non-finite is EXCLUDED from the drawn geometry:
        // drawn black it would decode to EMPTY_ID while still writing depth,
        // occluding real picks behind it. Collapsed tessellation output is the
        // usual source of both.
        if (finite && faceQueries[triangleToFace[tri]] !== undefined) drawable.push(tri)
      }

      const drawn = drawable.length
      // Every triangle was filtered out (all unnamed or non-finite): add nothing
      // to the scene so the pipeline's empty-layer skip (scene.children.length
      // === 0) holds and this layer's z-policy pass does not run for an empty
      // mesh. The unregister pre-clear above already dropped any prior body.
      if (drawn === 0) return
      // Zero-copy fast path when every triangle draws (the common case).
      const outPositions = drawn === numTris ? positions : new Float32Array(drawn * 9)
      const colors = new Float32Array(drawn * 9)

      for (let d = 0; d < drawn; d++) {
        const tri = drawable[d]
        const faceIdx = triangleToFace[tri]
        const query = faceQueries[faceIdx]

        // Every triangle of a face carries that face's ID, so the allocator is
        // asked per triangle and answers from its memo after the first one.
        const rgb = ids.rgbFor(faceIdx, query)

        const src = tri * 9
        if (outPositions !== positions) outPositions.set(positions.subarray(src, src + 9), d * 9)
        for (let v = 0; v < 3; v++) {
          colors[d * 9 + v * 3]     = rgb[0]
          colors[d * 9 + v * 3 + 1] = rgb[1]
          colors[d * 9 + v * 3 + 2] = rgb[2]
        }
      }

      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(outPositions, 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))

      const mesh = new THREE.Mesh(geometry, this.material)
      mesh.frustumCulled = false
      if (anchor) mesh.position.set(...anchor)
      this.scene.add(mesh)

      this.parts.set(reg.partKey, {
        mesh, geometry, allocatedIds: ids.allocatedIds, screenSized: anchor !== undefined,
      })
    } catch (err) {
      // A mid-loop allocation failure (24-bit ID exhaustion) must not leak the
      // ids already taken for this pass.
      for (const id of ids.allocatedIds) this.registry.free(id)
      throw err
    }
  }

  dispose(): void {
    this.disposeParts()
    this.material.dispose()
    this.depthMaterial.dispose()
  }

  // Attach or clear the section plane on every face this layer draws. The
  // pipeline owns the timing; this only routes the shared plane list. The
  // depth-only stand-in follows the same clip so a restore pass can never
  // re-introduce depth from the cut-away side.
  setClipping(active: boolean): void {
    applySectionClipping(this.material, active)
    applySectionClipping(this.depthMaterial, active)
  }

  // Whether this layer currently carries the section plane (test/debug).
  isSectionClipped(): boolean {
    return this.material.clippingPlanes !== null
  }

  // Draw the registered bodies with a stand-in material, for the section cap's
  // stencil count and cap fill and for the pipeline's face-depth restore after
  // an area pass. The bodies are the same triangles the face IDs are drawn
  // from, so the cap and the restored depth can never disagree with the
  // silhouette the ID pass already has. The real material is restored before
  // returning.
  renderPartsWith(renderer: THREE.WebGLRenderer, camera: THREE.Camera, material: THREE.Material): void {
    if (this.parts.size === 0) return
    const previous: { mesh: THREE.Mesh; material: THREE.Material | THREE.Material[] }[] = []
    for (const rec of this.parts.values()) {
      previous.push({ mesh: rec.mesh, material: rec.mesh.material })
      rec.mesh.material = material
    }
    try {
      renderer.render(this.scene, camera)
    } finally {
      for (const entry of previous) entry.mesh.material = entry.material
    }
  }

  // Redraw the faces' depth with no colour; see buildFaceIdDepthMaterial.
  renderDepthOnly(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    this.renderPartsWith(renderer, camera, this.depthMaterial)
  }
}
