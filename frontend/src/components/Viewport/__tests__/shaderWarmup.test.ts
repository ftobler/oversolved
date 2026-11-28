// The warm-up manifest, runner and stage triggers, with no WebGL. The runner
// is driven through a stand-in renderer that records what three would have
// been asked to do, because the interesting contract is which target is bound
// and which state is restored, not the pixels.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { join } from 'node:path'
import { collectSourceFiles, liveText, productionFiles } from '@/testing/sourceScan'
import {
  WARMUP_PART_VARIANTS,
  WARMUP_EXEMPT,
  WARMUP_ENV_POLL_MS,
  WARMUP_ENV_TIMEOUT_MS,
  WARMUP_SOURCE_MODULES,
  buildWarmupSet,
  runWarmup,
  type WarmupHandle,
  type WarmupKind,
  type WarmupStage,
} from '@/components/Viewport/shaderWarmup'
import { requestWarmupStage, subscribeWarmupStages } from '@/components/Viewport/warmupIntent'
import { partMaterialProps } from '@/components/Geometry3D/partMaterial'
import { selectPartPatch } from '@/components/Geometry3D/partAnalysisMaterial'

const SRC = join(__dirname, '..', '..', '..')

const CUSTOM_PROGRAM = /new\s+(?:THREE\.)?ShaderMaterial\b|onBeforeCompile|customProgramCacheKey/

function coveredModules(): Set<string> {
  return new Set([...WARMUP_SOURCE_MODULES, ...Object.keys(WARMUP_EXEMPT)])
}

describe('shader warm-up coverage', () => {
  it('covers or exempts every module that builds a custom program', () => {
    const covered = coveredModules()
    const offenders = productionFiles(SRC)
      .filter(file => CUSTOM_PROGRAM.test(liveText(file)))
      .map(file => file.slice(SRC.length + 1))
      .filter(file => !covered.has(file))
    expect(offenders).toEqual([])
  })

  it('does not exempt a module that no longer builds a custom program', () => {
    const built = new Set(
      productionFiles(SRC)
        .filter(file => CUSTOM_PROGRAM.test(liveText(file)))
        .map(file => file.slice(SRC.length + 1)),
    )
    for (const file of Object.keys(WARMUP_EXEMPT)) {
      expect(built.has(file), `${file} is exempt but builds no custom program`).toBe(true)
    }
  })

  it('only lists source modules that exist', () => {
    const onDisk = new Set(
      collectSourceFiles(SRC).map(file => file.slice(SRC.length + 1)),
    )
    for (const file of WARMUP_SOURCE_MODULES) {
      expect(onDisk.has(file), `${file} is listed but missing`).toBe(true)
    }
  })
})

function materialsOf(set: ReturnType<typeof buildWarmupSet>, predicate: (m: THREE.Material) => boolean) {
  return set.materials.filter(predicate)
}

describe('shader warm-up manifest', () => {
  it('builds every part variant from the live factory', () => {
    const set = buildWarmupSet('part', 'load')
    for (const variant of WARMUP_PART_VARIANTS) {
      const expectedProps = partMaterialProps(variant.surface)
      const patch = selectPartPatch(variant.params)
      const expectedKey = patch?.customProgramCacheKey() ?? ''
      const match = materialsOf(set, m => m instanceof THREE.MeshPhysicalMaterial
        && m.customProgramCacheKey() === expectedKey
        && m.transparent === expectedProps.transparent
        && m.transmission === expectedProps.transmission
        && m.opacity === expectedProps.opacity
        && m.blending === expectedProps.blending)
      expect(match.length, `no warm material for part variant ${variant.id}`).toBeGreaterThan(0)
      for (const material of match as THREE.MeshPhysicalMaterial[]) {
        expect(material.side).toBe(expectedProps.side)
        expect(material.vertexColors).toBe(expectedProps.vertexColors)
        expect(material.depthWrite).toBe(expectedProps.depthWrite)
        expect(material.envMapIntensity).toBe(expectedProps.envMapIntensity)
        expect(material.roughness).toBe(expectedProps.roughness)
        expect(material.metalness).toBe(expectedProps.metalness)
      }
    }
  })

  it('puts the first frame, the wireframe and the vertex dot in the load stage', () => {
    const set = buildWarmupSet('part', 'load')
    // Plain and thread bodies, plus both translucent recipes.
    const partKeys = materialsOf(set, m => m instanceof THREE.MeshPhysicalMaterial)
      .map(m => m.customProgramCacheKey())
    expect(partKeys).toContain('')
    expect(partKeys).toContain('thread')
    // The wireframe is the real edge material, recognised by its uniform.
    const edge = materialsOf(set, m => m instanceof THREE.ShaderMaterial && 'uDepthBias' in m.uniforms)
    expect(edge).toHaveLength(1)
    expect(set.scene.children.some(object => (object as THREE.InstancedMesh).isInstancedMesh)).toBe(true)
  })

  it('puts the three ID materials in the hover stage and keeps them target-bound', () => {
    const set = buildWarmupSet('part', 'hover')
    const shaders = materialsOf(set, m => m instanceof THREE.ShaderMaterial) as THREE.ShaderMaterial[]
    expect(shaders).toHaveLength(3)
    // The face and edge shaders write vertex colours; the cube shader scales by
    // a screen-space half extent.
    const sources = shaders.map(m => m.vertexShader)
    expect(sources.some(s => s.includes('vColor = color'))).toBe(true)
    expect(sources.some(s => s.includes('attribute vec3 aColor'))).toBe(true)
    expect(sources.some(s => s.includes('uHalfPixels'))).toBe(true)
    expect(set.targetBound).toBe(true)
    for (const material of shaders) expect(material.clippingPlanes).toBeNull()
  })

  it('clips the section stage and adds both cap recipes', () => {
    const set = buildWarmupSet('part', 'section')
    const clipped = materialsOf(set, m => (m.clippingPlanes?.length ?? 0) === 1)
    expect(clipped.length).toBeGreaterThanOrEqual(5)
    // The stencil count passes ship with the shared plane from their factory;
    // the section cap and the ID cap each own an increment and a decrement.
    expect(materialsOf(set, m => m instanceof THREE.MeshBasicMaterial
      && m.stencilWrite
      && m.stencilZPass === THREE.IncrementWrapStencilOp).length).toBeGreaterThanOrEqual(2)
    expect(materialsOf(set, m => m instanceof THREE.MeshBasicMaterial
      && m.stencilWrite
      && m.stencilZPass === THREE.DecrementWrapStencilOp).length).toBeGreaterThanOrEqual(2)
    // The cap fill and the ID cap fill are the two custom full-screen quads.
    expect(materialsOf(set, m => m instanceof THREE.ShaderMaterial
      && Object.keys(m.uniforms).includes('uColor'))).toHaveLength(1)
  })

  it('keeps the assembly load free of part-only programs', () => {
    const set = buildWarmupSet('assembly', 'load')
    expect(materialsOf(set, m => m instanceof THREE.MeshStandardMaterial)).toHaveLength(1)
    expect(materialsOf(set, m => m instanceof THREE.MeshPhysicalMaterial)).toHaveLength(0)
    expect(materialsOf(set, m => m instanceof THREE.ShaderMaterial)).toHaveLength(0)
  })

  it('draws the analysis stage from the patch selector', () => {
    const set = buildWarmupSet('part', 'analysis')
    const keys = materialsOf(set, m => m instanceof THREE.MeshPhysicalMaterial)
      .map(m => m.customProgramCacheKey())
    expect(keys).toEqual(expect.arrayContaining(['zebra-vc', 'zebra-plain', 'curvature-vc', 'curvature-plain', 'ao', 'thread+ao']))
  })

  it('gives the AO stage its own quad pass', () => {
    const set = buildWarmupSet('part', 'ao')
    expect(set.passes).toHaveLength(1)
    expect(set.passes?.[0].bound).toBe(true)
    const keys = set.materials.map(m => (m as THREE.ShaderMaterial).type)
    expect(keys).toContain('ShaderMaterial')
  })
})

interface CompileCall {
  target: THREE.WebGLRenderTarget | null
}

interface FakeRenderer {
  gl: THREE.WebGLRenderer
  compileCalls: CompileCall[]
  renderCalls: CompileCall[]
  getTarget: () => THREE.WebGLRenderTarget | null
}

function fakeRenderer(options: { compile?: 'resolve' | 'reject' | 'missing' } = {}): FakeRenderer {
  let target: THREE.WebGLRenderTarget | null = null
  const compileCalls: CompileCall[] = []
  const renderCalls: CompileCall[] = []
  const gl = {
    autoClear: true,
    localClippingEnabled: false,
    toneMappingExposure: 1,
    toneMapping: THREE.ACESFilmicToneMapping,
    outputColorSpace: THREE.SRGBColorSpace,
    getRenderTarget: () => target,
    setRenderTarget: (next: THREE.WebGLRenderTarget | null) => { target = next },
    render: (_scene: unknown, _camera: unknown) => { renderCalls.push({ target }) },
    extensions: { has: () => true },
    info: { programs: [] as unknown[] },
    compile: vi.fn(),
  }
  const compileMode = options.compile ?? 'resolve'
  if (compileMode !== 'missing') {
    Object.assign(gl, {
      compileAsync: vi.fn((_scene: unknown, _camera: unknown) => {
        compileCalls.push({ target })
        return compileMode === 'reject' ? Promise.reject(new Error('compile failed')) : Promise.resolve()
      }),
    })
  }
  return {
    gl: gl as unknown as THREE.WebGLRenderer,
    compileCalls,
    renderCalls,
    getTarget: () => target,
  }
}

function warmScene(withEnvironment = true): THREE.Scene {
  const scene = new THREE.Scene()
  if (withEnvironment) scene.environment = new THREE.Texture()
  return scene
}

const CAMERA = new THREE.PerspectiveCamera()

async function run(
  stage: WarmupStage,
  kind: WarmupKind,
  fake: FakeRenderer,
  scene: THREE.Scene,
  target: 'presenter' | 'canvas' = 'presenter',
): Promise<WarmupHandle> {
  const handle = runWarmup(fake.gl, CAMERA, scene, buildWarmupSet(kind, stage), { stage, target })
  await handle.done
  return handle
}

describe('shader warm-up runner', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('binds a target for the part and restores it', async () => {
    const fake = fakeRenderer()
    const previous = new THREE.WebGLRenderTarget(4, 4)
    fake.gl.setRenderTarget(previous)
    const handle = runWarmup(fake.gl, CAMERA, warmScene(), buildWarmupSet('part', 'load'), { stage: 'load', target: 'presenter' })
    // The compile part of compileAsync is synchronous, so the target must be
    // back before the runner even returns.
    expect(fake.compileCalls[0].target).toBeInstanceOf(THREE.WebGLRenderTarget)
    expect(fake.compileCalls[0].target).not.toBe(previous)
    expect(fake.getTarget()).toBe(previous)
    await handle.done
    expect(fake.getTarget()).toBe(previous)
    handle.dispose()
  })

  it('compiles the output pass against the canvas', async () => {
    const fake = fakeRenderer()
    const handle = await run('load', 'part', fake, warmScene())
    // The presenter's output quad draws to the screen, so its program is the
    // null-target variant.
    expect(fake.compileCalls.some(call => call.target === null)).toBe(true)
    expect(fake.getTarget()).toBeNull()
    handle.dispose()
  })

  it('compiles the assembly against the canvas', async () => {
    const fake = fakeRenderer()
    const handle = await run('load', 'assembly', fake, warmScene(), 'canvas')
    expect(fake.compileCalls).toHaveLength(1)
    expect(fake.compileCalls[0].target).toBeNull()
    handle.dispose()
  })

  it('binds a target for the ID layers even in the assembly', async () => {
    const fake = fakeRenderer()
    const handle = await run('hover', 'assembly', fake, warmScene(), 'canvas')
    expect(fake.compileCalls).toHaveLength(1)
    expect(fake.compileCalls[0].target).not.toBeNull()
    handle.dispose()
  })

  it('waits for the scene environment, then compiles once', async () => {
    vi.useFakeTimers()
    const fake = fakeRenderer()
    const scene = warmScene(false)
    const handle = runWarmup(fake.gl, CAMERA, scene, buildWarmupSet('assembly', 'load'), { stage: 'load', target: 'canvas' })
    expect(fake.compileCalls).toHaveLength(0)
    scene.environment = new THREE.Texture()
    vi.advanceTimersByTime(WARMUP_ENV_POLL_MS)
    expect(fake.compileCalls).toHaveLength(1)
    await handle.done
    handle.dispose()
  })

  it('warns once and compiles without a missing environment after the timeout', async () => {
    vi.useFakeTimers()
    const fake = fakeRenderer()
    const handle = runWarmup(fake.gl, CAMERA, warmScene(false), buildWarmupSet('assembly', 'load'), { stage: 'load', target: 'canvas' })
    vi.advanceTimersByTime(WARMUP_ENV_TIMEOUT_MS)
    expect(fake.compileCalls).toHaveLength(1)
    expect(console.warn).toHaveBeenCalledTimes(1)
    await handle.done
    handle.dispose()
  })

  it('keeps every warm material alive until the handle is disposed', async () => {
    const fake = fakeRenderer()
    const set = buildWarmupSet('assembly', 'load')
    const disposers = set.materials.map(material => vi.spyOn(material, 'dispose'))
    const handle = runWarmup(fake.gl, CAMERA, warmScene(), set, { stage: 'load', target: 'canvas' })
    await handle.done
    for (const dispose of disposers) expect(dispose).not.toHaveBeenCalled()
    handle.dispose()
    for (const dispose of disposers) expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('warms a stage at most once per renderer', async () => {
    const fake = fakeRenderer()
    const scene = warmScene()
    const first = await run('load', 'assembly', fake, scene, 'canvas')
    const second = await run('load', 'assembly', fake, scene, 'canvas')
    expect(fake.compileCalls).toHaveLength(1)
    second.dispose()
    // The inert second handle must not release the first set.
    expect(first.done).toBeDefined()
    first.dispose()
  })

  it('resolves without throwing when the renderer has no compileAsync', async () => {
    const fake = fakeRenderer({ compile: 'missing' })
    const handle = await run('load', 'assembly', fake, warmScene(), 'canvas')
    expect(fake.compileCalls).toHaveLength(0)
    expect(() => handle.dispose()).not.toThrow()
  })

  it('resolves without throwing when the compile rejects', async () => {
    const fake = fakeRenderer({ compile: 'reject' })
    const handle = await run('load', 'assembly', fake, warmScene(), 'canvas')
    expect(fake.compileCalls).toHaveLength(1)
    handle.dispose()
  })

  it('cancels a pending environment wait', async () => {
    vi.useFakeTimers()
    const fake = fakeRenderer()
    const handle = runWarmup(fake.gl, CAMERA, warmScene(false), buildWarmupSet('assembly', 'load'), { stage: 'load', target: 'canvas' })
    handle.dispose()
    vi.advanceTimersByTime(WARMUP_ENV_TIMEOUT_MS * 2)
    expect(fake.compileCalls).toHaveLength(0)
  })
})

describe('shader warm-up section draw', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function idleImmediately(): void {
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => {
      callback()
      return 1
    })
    vi.stubGlobal('cancelIdleCallback', () => {})
  }

  it('draws once into a 1x1 target and restores the renderer state', async () => {
    idleImmediately()
    const fake = fakeRenderer()
    fake.gl.autoClear = false
    fake.gl.localClippingEnabled = false
    const handle = await run('section', 'part', fake, warmScene())
    expect(fake.renderCalls).toHaveLength(1)
    const target = fake.renderCalls[0].target
    expect(target).toBeInstanceOf(THREE.WebGLRenderTarget)
    expect(target?.width).toBe(1)
    expect(target?.height).toBe(1)
    expect(fake.gl.localClippingEnabled).toBe(false)
    expect(fake.gl.autoClear).toBe(false)
    expect(fake.getTarget()).toBeNull()
    handle.dispose()
  })

  it('restores the state when the draw throws', async () => {
    idleImmediately()
    const fake = fakeRenderer()
    fake.gl.autoClear = false
    fake.gl.localClippingEnabled = true
    const broken = fake.gl as unknown as { render: () => void }
    broken.render = () => { throw new Error('lost context') }
    const handle = await run('section', 'part', fake, warmScene())
    expect(fake.gl.localClippingEnabled).toBe(true)
    expect(fake.gl.autoClear).toBe(false)
    expect(fake.getTarget()).toBeNull()
    handle.dispose()
  })
})

describe('warm-up intent bus', () => {
  it('delivers a request to every live subscriber and stops after unsubscribe', () => {
    const first = vi.fn()
    const second = vi.fn()
    const off = subscribeWarmupStages(first)
    const offSecond = subscribeWarmupStages(second)
    requestWarmupStage('section')
    expect(first).toHaveBeenCalledWith('section')
    expect(second).toHaveBeenCalledWith('section')
    off()
    requestWarmupStage('ao')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenLastCalledWith('ao')
    offSecond()
  })
})
