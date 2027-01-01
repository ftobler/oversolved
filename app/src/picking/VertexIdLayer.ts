import * as THREE from 'three'
import { IdLayerBase, type LayerZPolicy } from './IdLayer'
import type { IdRegistry } from './IdRegistry'
import { VERTEX_LAYER_NAME } from './layerNames'
import { CUBE_CORNER_SIGNS, CUBE_TRIANGLE_INDICES } from './screenSpaceScale'
import { idToRGBNormalized } from './idEncoding'
import { applySectionClipping } from '@/viewport/sectionClipping'

/**
 * Concrete ID layer for B-rep vertices.
 *
 * Each registered body becomes one drawable with per-vertex ID colors. The
 * ID buffer's windowed resolver (a 5 px reach by default) provides the snap
 * radius, so the drawn footprint only has to mark where the vertex is, not how
 * far the snap reaches.
 *
 * Every mark's position is published to the registry, because a footprint this
 * small cannot share: two vertices at one place write one pixel and the later
 * draw erases the earlier rather than ranking above it. The published position
 * is what lets a resolve recover the ones that lost. Sketch point-group members
 * are all registered here (no suppression), so the recovery returns every member
 * with the group anchor first.
 *
 * Two shapes, chosen by `cubePixels`:
 *
 * - unset (helper reusers: sketch vertices, origin marker, dimension labels):
 *   one THREE.Points of 1-pixel dots with `depthTest = false`. These are
 *   gizmo-style overlays that are meant to win unconditionally.
 * - set (B-rep vertices in the part and assembly viewports): one THREE.Mesh
 *   of view-aligned cubes, each `cubePixels` pixels on a side at any zoom.
 *   The cube's depth extent is what ranks it above the face and edge it sits
 *   on, so this layer needs no depth-test escape hatch: it runs `depthTest =
 *   true` and the depth buffer resolves vertex over edge over face by itself.
 *   The same depth test correctly hides vertices on the far side of a solid,
 *   matching how the edge layer already behaves.
 */
export { VERTEX_LAYER_NAME }
export const VERTEX_CUBE_DEPTH_BIAS = -2e-4

export interface VertexIdLayerConfig {
  name?: string
  priority?: number
  zPolicy?: LayerZPolicy
  /**
   * Draw each vertex as a screen-space cube of this many pixels on a side
   * instead of a 1-pixel depth-less point. See the class doc comment.
   */
  cubePixels?: number
  /**
   * Clip-space depth bias applied to cube vertices. Mirrors the edge layer's
   * `EDGE_DEPTH_BIAS` pattern: a small negative bias moves the vertex cube
   * slightly toward the camera so it reliably wins over coplanar faces and
   * edges at all frustum depths. Only used when cubePixels is set.
   */
  depthBias?: number
}

export interface VertexPartRegistration {
  partKey: string
  vertices: ReadonlyArray<[number, number, number]>
  vertexQueries: ReadonlyArray<string>
  /**
   * When true, allocate the ID by a per-primitive key (`bodyKey#layer#vertexIdx`)
   * rather than by the query string. B-rep vertices set this because their
   * queries can legitimately collide (no minted UUID / shared octant); other
   * reusers with unique keys leave it off. Mirrors FaceIdLayer / EdgeIdLayer.
   */
  perPrimitivePickKeys?: boolean
  /**
   * Vertex indices the viewport must not pick (BodyResult.hidden_vertices: a
   * closed edge's single vertex, a seam's ends, a sphere pole). Skipping the
   * write leaves every other index's pick key at its own position, so the
   * per-primitive key contract is unchanged.
   */
  hiddenIndices?: ReadonlySet<number>
}

const VERT_SHADER = `
  attribute vec3 aColor;
  varying vec3 vColor;
  #include <clipping_planes_pars_vertex>

  void main() {
    vColor = aColor;
    // Written explicitly: gl_PointSize is UNDEFINED in GLSL ES when a POINTS
    // draw leaves it unset. Desktop GL happens to hand back the fixed-function
    // 1.0 this layer has always assumed, but a driver that zero-initialises
    // vertex outputs marks nothing at all -- every sketch vertex, the origin
    // and every dimension label silently unpickable -- and ANGLE's point-sprite
    // emulation expands the point to a quad of that undefined size. One pixel
    // is the right size: the resolver's window supplies the reach.
    gl_PointSize = 1.0;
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

// Mirrors worldUnitsPerPixel() from ./screenSpaceScale. It has to live in the
// shader because under a perspective camera the pixel size depends on each
// vertex's own view depth; projectionMatrix[2][3] is -1 for perspective and 0
// for orthographic, which selects the right clip-space w.
export const CUBE_VERT_SHADER = `
  attribute vec3 aColor;
  attribute vec3 aCorner;
  uniform float uHalfPixels;
  uniform float uViewportHeight;
  uniform float uDepthBias;
  varying vec3 vColor;
  #include <clipping_planes_pars_vertex>

  void main() {
    vColor = aColor;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float clipW = projectionMatrix[2][3] == 0.0 ? 1.0 : -mvPosition.z;
    // Guard the divide like worldUnitsPerPixel() does:
    // a zero or NaN projection Y-scale degrades the corner offset to zero size
    // instead of the Inf/NaN vertex positions that would blow up the draw.
    // GLSL ES 1.0 has no isnan(); NaN fails every ordered compare, so
    // (projY > 0.0 || projY < 0.0) is false for both zero and NaN.
    float projY = projectionMatrix[1][1];
    bool projYValid = projY > 0.0 || projY < 0.0;
    float unitsPerPixel = projYValid
      ? (2.0 * clipW) / (projY * max(uViewportHeight, 1.0))
      : 0.0;
    mvPosition.xyz += aCorner * (uHalfPixels * unitsPerPixel);
    vec4 clip = projectionMatrix * mvPosition;
    clip.z += uDepthBias * clip.w;
    gl_Position = clip;
    #include <clipping_planes_vertex>
  }
`

export function buildVertexIdMaterial(cubePixels?: number, depthBias?: number): THREE.ShaderMaterial {
  if (cubePixels === undefined) {
    return new THREE.ShaderMaterial({
      vertexShader: VERT_SHADER,
      fragmentShader: FRAG_SHADER,
      depthTest: false,
      depthWrite: false,
      clipping: true,
    })
  }
  return new THREE.ShaderMaterial({
    vertexShader: CUBE_VERT_SHADER,
    fragmentShader: FRAG_SHADER,
    uniforms: {
      uHalfPixels: { value: cubePixels / 2 },
      uViewportHeight: { value: 1 },
      uDepthBias: { value: depthBias ?? VERTEX_CUBE_DEPTH_BIAS },
    },
    // DoubleSide so the near cube face marks the pixel regardless of winding;
    // depthWrite stays off (as on edges) so the cubes do not punch 3px holes
    // in the face depth that later layers test against.
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: false,
    clipping: true,
  })
}

function buildPointGeometry(positions: Float32Array, colors: Float32Array): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('aColor',   new THREE.BufferAttribute(colors,    3))
  return geometry
}

/**
 * Expand one point per vertex into 8 cube corners sharing that vertex's
 * position and ID color. The shader displaces each corner along the view axes
 * by `aCorner * halfExtent`, so the cube is built entirely at draw time and
 * stays a constant pixel size without rebuilding this buffer on zoom.
 */
function buildCubeGeometry(positions: Float32Array, colors: Float32Array, count: number): THREE.BufferGeometry {
  const corners = CUBE_CORNER_SIGNS.length
  const cubePositions = new Float32Array(count * corners * 3)
  const cubeColors    = new Float32Array(count * corners * 3)
  const cubeCorners   = new Float32Array(count * corners * 3)
  const indices = new Uint32Array(count * CUBE_TRIANGLE_INDICES.length)

  for (let i = 0; i < count; i++) {
    const src = i * 3
    for (let c = 0; c < corners; c++) {
      const dst = (i * corners + c) * 3
      cubePositions[dst]     = positions[src]
      cubePositions[dst + 1] = positions[src + 1]
      cubePositions[dst + 2] = positions[src + 2]
      cubeColors[dst]        = colors[src]
      cubeColors[dst + 1]    = colors[src + 1]
      cubeColors[dst + 2]    = colors[src + 2]
      const sign = CUBE_CORNER_SIGNS[c]
      cubeCorners[dst]     = sign[0]
      cubeCorners[dst + 1] = sign[1]
      cubeCorners[dst + 2] = sign[2]
    }
    const idxBase = i * CUBE_TRIANGLE_INDICES.length
    const vertBase = i * corners
    for (let k = 0; k < CUBE_TRIANGLE_INDICES.length; k++) {
      indices[idxBase + k] = vertBase + CUBE_TRIANGLE_INDICES[k]
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(cubePositions, 3))
  geometry.setAttribute('aColor',   new THREE.BufferAttribute(cubeColors,    3))
  geometry.setAttribute('aCorner',  new THREE.BufferAttribute(cubeCorners,   3))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  return geometry
}

export class VertexIdLayer extends IdLayerBase<THREE.Points | THREE.Mesh> {
  readonly name: string
  readonly priority: number
  readonly zPolicy: LayerZPolicy
  protected readonly primitiveNounPlural = 'vertices'

  private readonly cubePixels: number | undefined
  private material: THREE.ShaderMaterial

  constructor(registry: IdRegistry, _config?: VertexIdLayerConfig) {
    super(registry)
    this.name = _config?.name ?? VERTEX_LAYER_NAME
    this.priority = _config?.priority ?? 20
    this.zPolicy = _config?.zPolicy ?? 'no-depth'
    this.cubePixels = _config?.cubePixels
    this.material = buildVertexIdMaterial(this.cubePixels, _config?.depthBias)
  }

  // Screen-space cube size in pixels, or undefined when drawing flat points.
  getCubePixels(): number | undefined { return this.cubePixels }

  onBeforeRender(_width: number, height: number, pixelRatio = 1): void {
    const u = this.material.uniforms
    if (!u) return
    if (u.uViewportHeight) u.uViewportHeight.value = height
    // The cube must cover `cubePixels` CSS pixels, but `uViewportHeight` is
    // device pixels, so the shader's units-per-pixel is per DEVICE pixel. Scale
    // the half-extent by the DPR and rebuild an ODD device size from the radius,
    // so the lit centre pixel stays the vertex's own (mirrors scaledWindowSize
    // in IdPipeline). Without this the cube shrinks to `cubePixels / DPR` CSS
    // pixels while the pick window keeps its CSS size.
    if (u.uHalfPixels && this.cubePixels !== undefined) {
      const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1
      const cssRadius = (this.cubePixels - 1) / 2
      const deviceSize = 2 * Math.round(cssRadius * ratio) + 1
      u.uHalfPixels.value = deviceSize / 2
    }
  }

  registerPart(reg: VertexPartRegistration): void {
    this.unregisterPart(reg.partKey)
    this.notifyContentChanged()
    const { vertices, vertexQueries } = reg
    const count = vertices.length
    if (count === 0) return

    const positions = new Float32Array(count * 3)
    const colors    = new Float32Array(count * 3)
    const ids = this.primitiveIds(reg.partKey, reg.perPrimitivePickKeys)

    try {
      let written = 0
      for (let i = 0; i < count; i++) {
        // A hidden vertex ends no visible open edge, so it is neither drawn nor
        // pickable. Its index stays reserved: the next vertex's id is still
        // keyed on its own position.
        if (reg.hiddenIndices?.has(i)) continue
        const query = vertexQueries[i]
        if (query === undefined) continue
        const v = vertices[i]
        // Skip a non-finite vertex before allocating its id, like the face and
        // edge layers filter non-finite coords. `axisCell(NaN)` buckets at the
        // origin and `axisCoincides` reads a NaN pair as coincident, so one NaN
        // B-rep vertex would make clicking the origin offer it as a candidate.
        if (!Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) continue
        // Keyed on the vertex's own index i, not on `written`: the pick key has
        // to match what Part3D recomputes from the registration's vertex list,
        // which includes the vertices this loop skips.
        const id = ids.idFor(i, query)
        const [r, g, b] = idToRGBNormalized(id)
        // Publish where this mark lands. A vertex marks a POINT -- one pixel
        // here, one small cube in the b-rep path -- so a second vertex at the
        // same place does not sit beside it, it overwrites it outright and
        // leaves nothing in the buffer to resolve. Telling the registry where
        // each mark is lets the resolver hand back everything at that position
        // instead of only whichever draw happened to be last. See
        // `IdRegistry.setMarkPosition`.
        this.registry.setMarkPosition(id, v[0], v[1], v[2])
        const base = written * 3
        positions[base]     = v[0]
        positions[base + 1] = v[1]
        positions[base + 2] = v[2]
        colors[base]      = r
        colors[base + 1]  = g
        colors[base + 2]  = b
        written++
      }

      if (written === 0) return

      const finalPositions = written === count ? positions : positions.subarray(0, written * 3)
      const finalColors    = written === count ? colors    : colors.subarray(0, written * 3)

      const geometry = this.cubePixels === undefined
        ? buildPointGeometry(finalPositions, finalColors)
        : buildCubeGeometry(finalPositions, finalColors, written)

      const mesh = this.cubePixels === undefined
        ? new THREE.Points(geometry, this.material)
        : new THREE.Mesh(geometry, this.material)
      mesh.frustumCulled = false
      this.scene.add(mesh)
      this.parts.set(reg.partKey, { mesh, geometry, allocatedIds: ids.allocatedIds })
    } catch (err) {
      // A mid-loop allocation failure (24-bit ID exhaustion) must not leak the
      // ids already taken for this pass, nor their published mark positions
      // (marks ride along via IdRegistry.free). Matches the sibling layers.
      for (const id of ids.allocatedIds) this.registry.free(id)
      throw err
    }
  }

  dispose(): void {
    this.disposeParts()
    this.material.dispose()
  }

  // Attach or clear the section plane on the point/cube material.
  setClipping(active: boolean): void {
    applySectionClipping(this.material, active)
  }

  // Whether this layer currently carries the section plane (test/debug).
  isSectionClipped(): boolean {
    return this.material.clippingPlanes !== null
  }
}
