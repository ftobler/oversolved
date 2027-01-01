// Compile the WebGL programs a viewport will need before the user's first
// interaction needs them, so the first hover, sketch entry, section or AO
// toggle does not stall while the driver compiles a program on the main
// thread.
//
// Two facts shape this module:
//
// - The program cache key depends on renderer state, not just the material.
//   With a render target bound three takes NoToneMapping and a linear output
//   space; both viewports draw their scene through MsaaPresenter, which binds
//   a target first, so both compile their scene programs with one bound. The
//   ID layers always draw into the pick target, and the presenter's output
//   pass is the one quad that draws to the canvas.
// - `compile()` never sets the shared clipping state, so it cannot warm a
//   clipped (section) variant. That stage draws into a throwaway 1x1 target
//   with `localClippingEnabled` on instead.
//
// Every material comes from the factory the live scene uses (see
// WARMUP_SOURCE_MODULES and the coverage ratchet), and the returned handle
// keeps them alive until the Canvas unmounts. A warm material that is disposed
// releases its program at zero users, which would compile it again on first
// use.
import * as THREE from 'three'
import { LineMaterial, LineSegments2, LineSegmentsGeometry } from 'three-stdlib'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { PREMULTIPLIED_OUTPUT_FRAGMENT } from '@/components/Viewport/msaaPresenter'
import { AoPass } from '@/components/Viewport/aoPass'
import { buildEdgeMaterial } from '@/components/Geometry3D/edgeLineMaterial'
import { buildAnchorBallMaterial } from '@/components/Viewport/assembly/anchorBallMaterial'
import { selectPartPatch, type PartAnalysisParams } from '@/components/Geometry3D/partAnalysisMaterial'
import { partMaterialProps, assemblyPartMaterialProps } from '@/components/Geometry3D/partMaterial'
import {
  buildSectionCapFillMaterial,
  buildSectionCapStencilMaterial,
  buildSectionOverlapFillMaterial,
} from '@/components/Geometry3D/sectionCaps'
import { buildFaceIdDepthMaterial, buildFaceIdMaterial } from '@/picking/FaceIdLayer'
import { buildEdgeIdMaterial } from '@/picking/EdgeIdLayer'
import { buildVertexIdMaterial } from '@/picking/VertexIdLayer'
import {
  buildIdCapBackMaterial,
  buildIdCapFillMaterial,
  buildIdCapFrontMaterial,
  VERTEX_PICK_CUBE_PIXELS,
} from '@/picking/IdPipeline'
import {
  COLOR_PART_EDGE,
  COLOR_SELECTED,
  overlayLineMaterialProps,
  partSurfaceLook,
  type PartSurfaceLook,
} from '@/components/Geometry3D/constants'
import { getSectionClipPlaneList } from '@/viewport/sectionClipping'
import { subscribeWarmupStages, type WarmupIntentStage } from '@/components/Viewport/warmupIntent'

export type WarmupKind = 'part' | 'assembly'
export type WarmupStage = 'load' | 'hover' | 'sketch' | 'section' | 'analysis' | 'ao'
export type WarmupTarget = 'presenter' | 'canvas'

/** How long a stage may wait for the scene's environment map before warming
 *  without it. The env map is part of the program key, but it arrives with a
 *  1.47 MB HDR: a missing HDR must not block the warm-up forever. */
export const WARMUP_ENV_POLL_MS = 100
export const WARMUP_ENV_TIMEOUT_MS = 4000

/** The section draw and the AO pass build block on compiling, so they run when
 *  the browser is idle. */
const STAGE_IDLE_TIMEOUT_MS = 4000

// The modules whose custom programs the manifest draws from. The source-scan
// ratchet test requires every module that builds a custom program to appear
// here or in WARMUP_EXEMPT.
export const WARMUP_SOURCE_MODULES: readonly string[] = [
  'components/Geometry3D/edgeLineMaterial.ts',
  'components/Geometry3D/partAnalysisMaterial.ts',
  'components/Geometry3D/sectionCaps.ts',
  'components/Viewport/aoPass.ts',
  'components/Viewport/assembly/anchorBallMaterial.ts',
  'picking/EdgeIdLayer.ts',
  'picking/FaceIdLayer.ts',
  'picking/idCapMaterials.ts',
  'picking/VertexIdLayer.ts',
]

/** Custom programs deliberately left out of the warm-up. */
export const WARMUP_EXEMPT: Readonly<Record<string, string>> = {
  'components/Viewport/IdDebugOverlayMaterial.ts':
    'Debug-only overlay: it exists while the collision render view is on, and warming it would spend programs on a diagnostic.',
  'components/Viewport/shaderWarmup.ts':
    'The manifest itself: it installs the patch keys on its warm materials so they match the live ones, but builds no shader source of its own.',
}

/** A pass whose program the warm scene cannot reach: the output quad and the
 *  AO stage's full-screen quads. */
export interface WarmupPass {
  scene: THREE.Scene
  camera: THREE.Camera
  // AO quads draw into their own targets; the output pass draws to the canvas.
  bound: boolean
  // Refresh a pass-owned material state (the output pass reads the renderer's
  // tone mapping and colour space into its defines while it renders).
  prepare?: (gl: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget) => void
}

export interface WarmupSet {
  scene: THREE.Scene
  materials: THREE.Material[]
  passes?: WarmupPass[]
  // The ID layers always draw into the pick target, whichever viewport warms
  // them, so their programs are target-bound regardless of the presenter's
  // own scene target.
  targetBound?: boolean
  dispose?: () => void
}

export interface WarmupOptions {
  stage: WarmupStage
  target: WarmupTarget
}

export interface WarmupHandle {
  // Resolves when the stage compiled, failed or was cancelled.
  readonly done: Promise<void>
  dispose(): void
}

const BASE_ANALYSIS_PARAMS: PartAnalysisParams = {
  mode: 'none',
  mixVertexColor: true,
  baseColor: '#ffffff',
  zebraStripes: 12,
  curvatureKind: 'mean',
  curvatureRange: [-1, 1],
}

/** One part program the load stage warms, with the surface and patch that
 *  produced it. Exported so the key test can compare against the live factory. */
export interface WarmupPartVariant {
  id: string
  surface: PartSurfaceLook
  params: PartAnalysisParams
}

export const WARMUP_PART_VARIANTS: readonly WarmupPartVariant[] = [
  { id: 'opaque', surface: partSurfaceLook({}), params: BASE_ANALYSIS_PARAMS },
  { id: 'thread', surface: partSurfaceLook({}), params: { ...BASE_ANALYSIS_PARAMS, threaded: true } },
  { id: 'transparent', surface: partSurfaceLook({ transparency: 0.4 }), params: BASE_ANALYSIS_PARAMS },
  { id: 'transmission', surface: partSurfaceLook({ transmission: 0.6 }), params: BASE_ANALYSIS_PARAMS },
  {
    id: 'textured',
    surface: partSurfaceLook({ finish: { kind: 'textured' } }),
    params: { ...BASE_ANALYSIS_PARAMS, finish: { kind: 'textured' }, mmPerUnit: 1 },
  },
  {
    id: 'fdm',
    surface: partSurfaceLook({ finish: { kind: 'fdm', up: 'z' } }),
    params: { ...BASE_ANALYSIS_PARAMS, finish: { kind: 'fdm', up: 'z' }, mmPerUnit: 1 },
  },
]

// A small triangle placed at the origin. Every warm object is frustumCulled
// false so a section draw issues every draw call, and the geometry carries
// every attribute a patched part program can read.
const WARM_POSITIONS = [-0.04, -0.04, 0, 0.04, -0.04, 0, 0, 0.04, 0]
const WARM_NORMALS = [0, 0, 1, 0, 0, 1, 0, 0, 1]
const WARM_COLORS = [1, 1, 1, 1, 1, 1, 1, 1, 1]
const WARM_CORNERS = [1, 1, 1, -1, -1, 1, 1, -1, 1]
const WARM_CURVATURE = [0, 0, 0, 0, 0, 0]
const WARM_THREAD_COORDS = [1, 0, 0, 1, 0.5, 0.5, 0, 1, 0, 1, 0, 1]
const WARM_THREAD_AXES = [0, 0, 1, 0, 0, 1, 0, 0, 1]
const WARM_MARK = [0, 0, 0, 0, 0, 0]

function buildWarmGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(WARM_POSITIONS, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(WARM_NORMALS, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(WARM_COLORS, 3))
  geometry.setAttribute('aColor', new THREE.Float32BufferAttribute(WARM_COLORS, 3))
  geometry.setAttribute('aCorner', new THREE.Float32BufferAttribute(WARM_CORNERS, 3))
  geometry.setAttribute('aCurvature', new THREE.Float32BufferAttribute(WARM_CURVATURE, 2))
  geometry.setAttribute('aThreadCoord', new THREE.Float32BufferAttribute(WARM_THREAD_COORDS, 4))
  geometry.setAttribute('aThreadAxis', new THREE.Float32BufferAttribute(WARM_THREAD_AXES, 3))
  geometry.setAttribute('aMark', new THREE.Float32BufferAttribute(WARM_MARK, 2))
  return geometry
}

// The live path (usePartAnalysisMaterial) restores three's defaults with these
// two, so an unpatched warm material must answer the same cache key: the bare
// Material default folds onBeforeCompile's own source into the key.
const NO_PATCH = () => {}
const NO_KEY = () => ''

function installPatch(material: THREE.Material, params: PartAnalysisParams): void {
  const patch = selectPartPatch(params)
  material.onBeforeCompile = patch?.onBeforeCompile ?? (NO_PATCH as THREE.Material['onBeforeCompile'])
  material.customProgramCacheKey = patch?.customProgramCacheKey ?? NO_KEY
}

function partSurfaceMaterial(surface: PartSurfaceLook, params: PartAnalysisParams, clipped: boolean): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    ...partMaterialProps(surface),
    // The assembly has no vertex-colour highlight; the plain analysis keys are
    // only reachable with the attribute switched off.
    vertexColors: params.mixVertexColor,
    clippingPlanes: clipped ? getSectionClipPlaneList() : null,
  })
  installPatch(material, params)
  return material
}

function assemblySurfaceMaterial(surface: PartSurfaceLook, params: PartAnalysisParams, clipped: boolean): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    ...assemblyPartMaterialProps(surface),
    // A sectioned assembly draws both faces so the grab still works through
    // the cut (AssemblyPartMesh's own section rule).
    side: clipped ? THREE.DoubleSide : THREE.FrontSide,
    clippingPlanes: clipped ? getSectionClipPlaneList() : null,
  })
  installPatch(material, params)
  return material
}

function withClipping<T extends THREE.Material>(material: T, clipped: boolean): T {
  material.clippingPlanes = clipped ? getSectionClipPlaneList() : null
  return material
}

/** Collects one stage's warm scene, its materials and everything the handle
 *  must release. */
class WarmupBuilder {
  private readonly scene = new THREE.Scene()
  private readonly materials: THREE.Material[] = []
  private readonly geometries: THREE.BufferGeometry[] = []
  private readonly passes: WarmupPass[] = []
  private readonly cleanups: (() => void)[] = []
  private shared: THREE.BufferGeometry | null = null

  private sharedGeometry(): THREE.BufferGeometry {
    if (!this.shared) {
      this.shared = buildWarmGeometry()
      this.geometries.push(this.shared)
    }
    return this.shared
  }

  hold<T extends THREE.Material>(material: T): T {
    this.materials.push(material)
    return material
  }

  mesh(material: THREE.Material): THREE.Mesh {
    return this.add(new THREE.Mesh(this.sharedGeometry(), material))
  }

  lineSegments(material: THREE.Material): THREE.LineSegments {
    return this.add(new THREE.LineSegments(this.sharedGeometry(), material))
  }

  points(material: THREE.Material): THREE.Points {
    return this.add(new THREE.Points(this.sharedGeometry(), material))
  }

  instanced(material: THREE.Material): THREE.InstancedMesh {
    return this.add(new THREE.InstancedMesh(this.sharedGeometry(), material, 1))
  }

  // drei's <Line> draws a Line2, whose material only compiles against a line
  // geometry. The real LineSegmentsGeometry is that geometry.
  line(material: LineMaterial): LineSegments2 {
    const geometry = new LineSegmentsGeometry()
    geometry.setPositions([0, 0, 0, 0.1, 0, 0])
    this.geometries.push(geometry)
    const line = new LineSegments2(geometry, material)
    line.computeLineDistances()
    return this.add(line)
  }

  pass(pass: WarmupPass): void {
    this.passes.push(pass)
  }

  cleanup(fn: () => void): void {
    this.cleanups.push(fn)
  }

  build(targetBound = false): WarmupSet {
    return {
      scene: this.scene,
      materials: this.materials,
      passes: this.passes,
      targetBound,
      dispose: () => {
        for (const material of this.materials) material.dispose()
        for (const geometry of this.geometries) geometry.dispose()
        for (const cleanup of this.cleanups) cleanup()
      },
    }
  }

  private add<T extends THREE.Object3D>(object: T): T {
    object.frustumCulled = false
    this.scene.add(object)
    return object
  }
}

function addVertexDot(b: WarmupBuilder, clipped: boolean): void {
  // Part3D's hover/selection vertex dot: an InstancedMesh, which is a program
  // variant of its own.
  const material = withClipping(new THREE.MeshBasicMaterial({
    color: 'white',
    depthTest: false,
    depthWrite: false,
  }), clipped)
  b.instanced(b.hold(material))
}

function addOverlay(b: WarmupBuilder, clipped: boolean): void {
  const material = withClipping(new THREE.LineBasicMaterial(overlayLineMaterialProps(COLOR_SELECTED)), clipped)
  b.lineSegments(b.hold(material))
}

function addIdMaterials(b: WarmupBuilder, clipped: boolean): void {
  b.mesh(b.hold(withClipping(buildFaceIdMaterial(), clipped)))
  // The face-depth restore after a sketch area pass draws the same triangles
  // with a colourless variant; without it the first area hover compiles.
  b.mesh(b.hold(withClipping(buildFaceIdDepthMaterial(), clipped)))
  b.lineSegments(b.hold(withClipping(buildEdgeIdMaterial(), clipped)))
  b.mesh(b.hold(withClipping(buildVertexIdMaterial(VERTEX_PICK_CUBE_PIXELS), clipped)))
  // The sketch, origin and dimension-label pick layers draw 1-pixel points,
  // which is a different vertex shader from the B-rep cube. Without this the
  // first hover over a sketch vertex still compiles.
  b.points(b.hold(withClipping(buildVertexIdMaterial(), clipped)))
}

function addSectionCaps(b: WarmupBuilder): void {
  b.mesh(b.hold(buildSectionCapStencilMaterial(THREE.BackSide)))
  b.mesh(b.hold(buildSectionCapStencilMaterial(THREE.FrontSide)))
  b.mesh(b.hold(buildSectionCapFillMaterial(COLOR_SELECTED)))
  // The overlap's clear mesh shares this program, so one material covers both.
  b.mesh(b.hold(buildSectionOverlapFillMaterial()))
}

function addIdCap(b: WarmupBuilder): void {
  b.mesh(b.hold(buildIdCapBackMaterial()))
  b.mesh(b.hold(buildIdCapFrontMaterial()))
  b.mesh(b.hold(buildIdCapFillMaterial()))
}

function addOutputPass(b: WarmupBuilder): void {
  const output = new OutputPass()
  output.material.fragmentShader = PREMULTIPLIED_OUTPUT_FRAGMENT
  output.material.needsUpdate = true
  const quadGeometry = new THREE.PlaneGeometry(2, 2)
  const quad = new THREE.Mesh(quadGeometry, output.material)
  quad.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(quad)
  // A separate read target: drawing the pass into the target it samples would
  // be a framebuffer feedback loop, and its pixels are irrelevant here.
  const readTarget = new THREE.WebGLRenderTarget(1, 1)
  // The pass scene holds the material alive, and OutputPass.dispose releases
  // it; holding it here too would dispose it twice on unmount.
  b.cleanup(() => {
    output.dispose()
    readTarget.dispose()
    quadGeometry.dispose()
  })
  b.pass({
    scene,
    camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    // The presenter's output pass draws to the canvas, where three applies the
    // renderer's tone mapping and colour space.
    bound: false,
    // OutputPass folds the renderer's tone mapping and output colour space
    // into its defines inside render(); a draw against the throwaway target
    // refreshes them without touching the visible frame.
    prepare: (gl, target) => { output.render(gl, target, readTarget, 0, false) },
  })
}

function addSketchMaterials(b: WarmupBuilder): void {
  // A sketch line is always in the transparent pass (entityRenderLayer), which
  // is part of the key, and dragging one is the dashed variant's define.
  const solid = new LineMaterial({ transparent: true })
  solid.linewidth = 1
  b.line(solid)
  b.hold(solid)
  const dashed = new LineMaterial({ transparent: true })
  dashed.linewidth = 1
  dashed.dashed = true
  b.line(dashed)
  b.hold(dashed)
  // The area fill and a dimension arrowhead: the two meshBasic recipes a
  // sketch entry adds that the B-rep scene never draws.
  b.mesh(b.hold(new THREE.MeshBasicMaterial({
    color: 'white',
    transparent: true,
    opacity: 0.03,
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: false,
  })))
  b.mesh(b.hold(new THREE.MeshBasicMaterial({
    color: 'white',
    side: THREE.DoubleSide,
    depthTest: false,
  })))
}

function addPartLoad(b: WarmupBuilder): void {
  for (const variant of WARMUP_PART_VARIANTS) {
    b.mesh(b.hold(partSurfaceMaterial(variant.surface, variant.params, false)))
  }
  b.lineSegments(b.hold(buildEdgeMaterial()))
  addVertexDot(b, false)
  addOverlay(b, false)
  addOutputPass(b)
}

function addAssemblyLoad(b: WarmupBuilder): void {
  // An instance can wear any look its part document gives it, so the assembly
  // warms the part editor's variants through its own material.
  for (const variant of WARMUP_PART_VARIANTS) {
    b.mesh(b.hold(assemblySurfaceMaterial(variant.surface, variant.params, false)))
  }
  b.lineSegments(b.hold(new THREE.LineBasicMaterial({ color: COLOR_PART_EDGE })))
  // Anchor balls render as soon as a mate chip is armed or an open mate editor
  // has committed refs, so warm their live material with the assembly load.
  b.mesh(b.hold(buildAnchorBallMaterial()))
  // The shared presenter ends every frame with its output pass.
  addOutputPass(b)
}

function addAnalysisMaterials(b: WarmupBuilder, kind: WarmupKind): void {
  // The part editor always has the vertex-colour highlight and the assembly
  // never does, so each kind has exactly one zebra and one curvature program.
  // Warming the other mix would compile a key the scene cannot reach.
  const mixVertexColor = kind === 'part'
  for (const mode of ['zebra', 'curvature'] as const) {
    const params = { ...BASE_ANALYSIS_PARAMS, mode, mixVertexColor }
    const material = kind === 'part'
      ? partSurfaceMaterial(partSurfaceLook({}), params, false)
      : assemblySurfaceMaterial(partSurfaceLook({}), params, false)
    b.mesh(b.hold(material))
  }
  if (kind === 'part') {
    // AO composes with the thread patch, and the plain AO key exists on a body
    // without tapped bores.
    b.mesh(b.hold(partSurfaceMaterial(partSurfaceLook({}), { ...BASE_ANALYSIS_PARAMS, ao: true }, false)))
    b.mesh(b.hold(partSurfaceMaterial(partSurfaceLook({}), { ...BASE_ANALYSIS_PARAMS, ao: true, threaded: true }, false)))
    // The composite a finished, threaded body really draws with AO on.
    const fdm = { kind: 'fdm' as const, up: 'z' as const }
    b.mesh(b.hold(partSurfaceMaterial(
      partSurfaceLook({ finish: fdm }),
      { ...BASE_ANALYSIS_PARAMS, ao: true, threaded: true, finish: fdm, mmPerUnit: 1 },
      false,
    )))
  }
}

function addAoPass(b: WarmupBuilder): void {
  // The AO stage owns its own full-screen passes, so the main scene cannot
  // reach their programs. Build the pass (the same factory the presenter uses)
  // and compile its quad materials with a target bound, as the live passes do.
  const ao = new AoPass()
  b.mesh(b.hold(ao.normalMaterial))
  const quadGeometry = new THREE.PlaneGeometry(2, 2)
  const quadScene = new THREE.Scene()
  for (const material of [ao.gtaoMaterial, ao.pdMaterial]) {
    const quad = new THREE.Mesh(quadGeometry, material)
    quad.frustumCulled = false
    quadScene.add(quad)
    b.hold(material)
  }
  b.cleanup(() => {
    ao.dispose()
    quadGeometry.dispose()
  })
  b.pass({ scene: quadScene, camera: ao.camera, bound: true })
}

export function buildWarmupSet(kind: WarmupKind, stage: WarmupStage): WarmupSet {
  const b = new WarmupBuilder()
  switch (stage) {
    case 'load':
      if (kind === 'part') addPartLoad(b)
      else addAssemblyLoad(b)
      break
    case 'hover':
      // The x-ray edge material is a clone whose only difference is depthTest,
      // which is not part of the program key, so the normal edge program
      // below covers it too.
      addIdMaterials(b, false)
      break
    case 'sketch':
      if (kind === 'part') addSketchMaterials(b)
      break
    case 'section':
      // Deliberately not warmed here: the clipped translucent body variants (a
      // sectioned glass part compiles one) and the clipped x-ray edge clone.
      // The clone differs only in depthTest, which is not part of the key, so
      // it shares the clipped edge program this stage already warms.
      if (kind === 'part') {
        b.mesh(b.hold(partSurfaceMaterial(partSurfaceLook({}), BASE_ANALYSIS_PARAMS, true)))
        b.mesh(b.hold(partSurfaceMaterial(partSurfaceLook({}), { ...BASE_ANALYSIS_PARAMS, threaded: true }, true)))
        b.lineSegments(b.hold(withClipping(buildEdgeMaterial(), true)))
        addVertexDot(b, true)
        addOverlay(b, true)
      } else {
        b.mesh(b.hold(assemblySurfaceMaterial(partSurfaceLook({}), BASE_ANALYSIS_PARAMS, true)))
        b.lineSegments(b.hold(withClipping(new THREE.LineBasicMaterial({ color: COLOR_PART_EDGE }), true)))
      }
      addSectionCaps(b)
      addIdCap(b)
      addIdMaterials(b, true)
      break
    case 'analysis':
      addAnalysisMaterials(b, kind)
      break
    case 'ao':
      if (kind === 'part') addAoPass(b)
      break
  }
  // The hover stage's ID layers always draw into the pick target, even in the
  // assembly, whose beauty pass now compiles against the presenter target too.
  return b.build(stage === 'hover')
}

const WARMED_STAGES = new WeakMap<THREE.WebGLRenderer, Set<WarmupStage>>()

function stagesFor(gl: THREE.WebGLRenderer): Set<WarmupStage> {
  let stages = WARMED_STAGES.get(gl)
  if (!stages) {
    stages = new Set<WarmupStage>()
    WARMED_STAGES.set(gl, stages)
  }
  return stages
}

function makeWarmTarget(stencil: boolean): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(1, 1, { depthBuffer: true, stencilBuffer: stencil })
}

function scheduleIdle(fn: () => void): () => void {
  const scope = globalThis as {
    requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number
    cancelIdleCallback?: (id: number) => void
  }
  if (typeof scope.requestIdleCallback === 'function') {
    const id = scope.requestIdleCallback(fn, { timeout: STAGE_IDLE_TIMEOUT_MS })
    return () => scope.cancelIdleCallback?.(id)
  }
  const timer = setTimeout(fn, 0)
  return () => clearTimeout(timer)
}

const INERT_HANDLE: WarmupHandle = { done: Promise.resolve(), dispose() {} }

let warnedMissingCompile = false

/** A stage's manifest is built lazily: a request for a stage that is already
 *  warmed must not spend the interaction it protects on building a set it then
 *  throws away. */
export type WarmupSetBuilder = () => WarmupSet

/**
 * Warm one stage from a builder, so the manifest is built only when the stage
 * actually starts (and, for the section and AO stages, on idle time). The
 * returned handle keeps the warm materials alive (a disposed material releases
 * its program) until the Canvas unmounts.
 *
 * The stage runs at most once per renderer, and a repeat request returns an
 * inert handle before the builder is called. A handle disposed before the
 * environment arrives never compiles; it un-registers the stage so a StrictMode
 * remount can try again. A stage whose set has no materials and no passes is a
 * no-op that un-registers itself rather than marking an empty stage warmed.
 */
export function runWarmup(
  gl: THREE.WebGLRenderer,
  camera: THREE.Camera,
  liveScene: THREE.Scene,
  buildSet: WarmupSetBuilder,
  opts: WarmupOptions,
): WarmupHandle {
  const stages = stagesFor(gl)
  if (stages.has(opts.stage)) return INERT_HANDLE
  stages.add(opts.stage)

  let disposed = false
  let released = false
  let warned = false
  let built = false
  let warmSet: WarmupSet | null = null
  let envTimer: ReturnType<typeof setTimeout> | null = null
  let cancelIdle: (() => void) | null = null
  let settle: () => void = () => {}
  const done = new Promise<void>((resolve) => { settle = resolve })

  const release = (): void => {
    if (released) return
    released = true
    stages.delete(opts.stage)
    warmSet?.dispose?.()
    warmSet = null
  }

  // The one place the builder runs. An empty stage releases its (empty) set and
  // drops the registration, so it neither compiles nor blocks a later request.
  const resolveSet = (): WarmupSet | null => {
    if (built) return warmSet
    built = true
    let set: WarmupSet
    try {
      set = buildSet()
    } catch (err) {
      warn('manifest build failed', err)
      stages.delete(opts.stage)
      settle()
      return null
    }
    if (set.materials.length === 0 && (set.passes?.length ?? 0) === 0) {
      set.dispose?.()
      stages.delete(opts.stage)
      settle()
      return null
    }
    warmSet = set
    return set
  }

  const warn = (message: string, err?: unknown): void => {
    if (warned) return
    warned = true
    console.warn(`[shader-warmup] ${opts.stage}: ${message}`, err)
  }

  const compileExtraPasses = async (set: WarmupSet, target: THREE.WebGLRenderTarget): Promise<void> => {
    for (const pass of set.passes ?? []) {
      if (disposed) return
      const restore = gl.getRenderTarget()
      try {
        // The output pass refreshes its defines by drawing; restore before the
        // compile so the extra pass' own target choice is the one consulted.
        pass.prepare?.(gl, target)
      } catch (err) {
        warn('extra pass prepare failed', err)
        continue
      } finally {
        gl.setRenderTarget(restore)
      }
      try {
        gl.setRenderTarget(pass.bound ? target : null)
        const pending = gl.compileAsync(pass.scene, pass.camera, liveScene)
        gl.setRenderTarget(restore)
        await pending
      } finally {
        gl.setRenderTarget(restore)
      }
    }
  }

  const compileSet = (set: WarmupSet): void => {
    if (disposed) return
    if (typeof gl.compileAsync !== 'function') {
      if (!warnedMissingCompile) {
        warnedMissingCompile = true
        console.warn('[shader-warmup] renderer has no compileAsync; shader warm-up skipped')
      }
      settle()
      return
    }
    const bindTarget = opts.target === 'presenter' || set.targetBound === true
    const target = makeWarmTarget(false)
    const previous = gl.getRenderTarget()
    let pending: Promise<unknown> | undefined
    try {
      if (bindTarget) gl.setRenderTarget(target)
      try {
        pending = gl.compileAsync(set.scene, camera, liveScene)
      } finally {
        // compile() is synchronous inside compileAsync(): only its readiness
        // poll is async, so the target can go back now rather than later.
        gl.setRenderTarget(previous)
      }
    } catch (err) {
      target.dispose()
      warn('compile failed', err)
      settle()
      return
    }
    Promise.resolve(pending)
      .then(() => (disposed ? undefined : compileExtraPasses(set, target)))
      .catch((err: unknown) => warn('compile failed', err))
      .finally(() => {
        target.dispose()
        settle()
      })
  }

  const drawSection = (set: WarmupSet): void => {
    if (disposed) {
      settle()
      return
    }
    const target = makeWarmTarget(true)
    const previous = gl.getRenderTarget()
    const previousAutoClear = gl.autoClear
    const previousClipping = gl.localClippingEnabled
    try {
      gl.setRenderTarget(target)
      gl.autoClear = true
      gl.localClippingEnabled = true
      gl.render(set.scene, camera)
    } catch (err) {
      warn('section draw failed', err)
    } finally {
      gl.autoClear = previousAutoClear
      gl.localClippingEnabled = previousClipping
      // A live presenter target must be the one left bound, not this throwaway.
      gl.setRenderTarget(previous)
      target.dispose()
      settle()
    }
  }

  const runStage = (): void => {
    if (disposed) return
    const set = resolveSet()
    if (!set) return
    if (opts.stage === 'section') drawSection(set)
    else compileSet(set)
  }

  const begin = (): void => {
    if (disposed) return
    // The section draws (it cannot compile a clipped variant) and the AO stage
    // allocates its pass and targets: both run on idle time rather than in the
    // request that opened the card.
    if (opts.stage === 'section' || opts.stage === 'ao') {
      cancelIdle = scheduleIdle(() => {
        cancelIdle = null
        runStage()
      })
      return
    }
    runStage()
  }

  const start = (): void => {
    if (disposed) return
    if (liveScene.environment) {
      begin()
      return
    }
    let waited = 0
    const poll = (): void => {
      envTimer = null
      if (disposed) {
        settle()
        return
      }
      if (liveScene.environment) {
        begin()
        return
      }
      waited += WARMUP_ENV_POLL_MS
      if (waited >= WARMUP_ENV_TIMEOUT_MS) {
        warn(`scene environment did not arrive within ${WARMUP_ENV_TIMEOUT_MS}ms; warming without it`)
        begin()
        return
      }
      envTimer = setTimeout(poll, WARMUP_ENV_POLL_MS)
    }
    envTimer = setTimeout(poll, WARMUP_ENV_POLL_MS)
  }

  start()

  return {
    done,
    dispose: () => {
      if (disposed) return
      disposed = true
      if (envTimer !== null) clearTimeout(envTimer)
      envTimer = null
      if (cancelIdle) cancelIdle()
      cancelIdle = null
      release()
      settle()
    },
  }
}

export { subscribeWarmupStages }
export type { WarmupIntentStage }
