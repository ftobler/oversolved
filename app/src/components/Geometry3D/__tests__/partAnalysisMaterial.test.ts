// @vitest-environment jsdom
//
// The audit of the zebra program without a GPU: the patch is a pure function of
// the shader source plus a uniforms record, and the hook is the only thing that
// decides what is compile-time (the mode) and what is a uniform (every slider).
import { describe, it, expect, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import * as THREE from 'three'
import type { WebGLProgramParametersWithUniforms } from 'three'
import {
  AO_GLSL,
  CURVATURE_GLSL,
  CURVATURE_HIGHLIGHT_GLSL,
  ZEBRA_GLSL,
  ZEBRA_HIGHLIGHT_GLSL,
  THREAD_GLSL,
  ThreadProgram,
  FinishProgram,
  analysisMaterialName,
  makeZebraPatch,
  selectPartPatch,
  usePartAnalysisMaterial,
  type PartAnalysisMode,
  type PartAnalysisParams,
  type PartAnalysisPatch,
} from '@/components/Geometry3D/partAnalysisMaterial'
import { AO_STRENGTH, aoUniforms } from '@/components/Viewport/ambientOcclusion'
import {
  FINISH_FDM_GLSL,
  FINISH_TEXTURED_GLSL,
  FINISH_TEXTURED_PARS_GLSL,
} from '@/components/Geometry3D/surfaceFinish'

function applyPatch(patch: ReturnType<typeof makeZebraPatch>) {
  const shader = {
    vertexShader: THREE.ShaderLib.physical.vertexShader,
    fragmentShader: THREE.ShaderLib.physical.fragmentShader,
    uniforms: {} as Record<string, { value: unknown }>,
  }
  patch.onBeforeCompile(shader as unknown as WebGLProgramParametersWithUniforms)
  return shader
}

// For the tests whose subject is the material, not the frame it asks for.
const noFrame = () => {}

const zebraParams: PartAnalysisParams = {
  mode: 'zebra',
  mixVertexColor: true,
  baseColor: '#112233',
  zebraStripes: 12,
  curvatureKind: 'mean',
  curvatureRange: [-1, 1],
}

// The plain body: no analysis mode, no threads. Every AO test starts here and
// adds the one flag under test, so a cache key can only move because of it.
const plainParams: PartAnalysisParams = {
  mode: 'none',
  mixVertexColor: true,
  baseColor: '#112233',
  zebraStripes: 12,
  curvatureKind: 'mean',
  curvatureRange: [-1, 1],
}

describe('zebra material patch', () => {
  it('injects the stripe program after the view-space normal exists', () => {
    const patch = makeZebraPatch({ stripes: 12, baseColor: '#112233', mixVertexColor: true })
    const shader = applyPatch(patch)

    expect(shader.fragmentShader).toContain(ZEBRA_GLSL)
    expect(shader.fragmentShader).toContain('#include <normal_fragment_begin>\n')
    // The stripe maths needs `normal` and `vViewPosition`; both are in scope
    // only at this point in the physical fragment shader.
    expect(shader.fragmentShader.indexOf(ZEBRA_GLSL)).toBeGreaterThan(
      shader.fragmentShader.indexOf('#include <normal_fragment_begin>'),
    )
    expect(patch.customProgramCacheKey()).toBe('zebra-vc')
  })

  it('mixes the vertex-colour highlight instead of overwriting it', () => {
    const shader = applyPatch(makeZebraPatch({ stripes: 12, baseColor: '#112233', mixVertexColor: true }))
    expect(shader.fragmentShader).toContain(ZEBRA_HIGHLIGHT_GLSL)
    expect(ZEBRA_HIGHLIGHT_GLSL).toContain('vColor')
    expect(ZEBRA_HIGHLIGHT_GLSL).toContain('uBaseColor')
    expect(shader.uniforms.uBaseColor.value).toBeInstanceOf(THREE.Color)
  })

  it('leaves the vertex colour out for the assembly, which has none', () => {
    const patch = makeZebraPatch({ stripes: 12, baseColor: '#112233', mixVertexColor: false })
    const shader = applyPatch(patch)
    expect(shader.fragmentShader).not.toContain('uBaseColor')
    expect(shader.fragmentShader).not.toContain(ZEBRA_HIGHLIGHT_GLSL)
    expect(shader.uniforms.uBaseColor).toBeUndefined()
    expect(patch.customProgramCacheKey()).toBe('zebra-plain')
  })

  it('names the material by mode', () => {
    expect(analysisMaterialName('zebra')).toBe('zebra-material')
    expect(analysisMaterialName('curvature')).toBe('curvature-material')
    expect(analysisMaterialName('none')).toBe('body-material')
  })
})

const curvatureParams: PartAnalysisParams = {
  mode: 'curvature',
  mixVertexColor: true,
  baseColor: '#112233',
  zebraStripes: 12,
  curvatureKind: 'mean',
  curvatureRange: [-2, 2],
}

function applyCurvature(params: PartAnalysisParams) {
  const material = new THREE.MeshPhysicalMaterial()
  const ref = { current: material as THREE.Material | null }
  let patch: ReturnType<typeof usePartAnalysisMaterial> = null
  renderHook(({ p }) => { patch = usePartAnalysisMaterial(ref, p, noFrame); return patch }, { initialProps: { p: params } })
  const shader = {
    vertexShader: THREE.ShaderLib.physical.vertexShader,
    fragmentShader: THREE.ShaderLib.physical.fragmentShader,
    uniforms: {} as Record<string, { value: unknown }>,
  }
  material.onBeforeCompile(shader as unknown as WebGLProgramParametersWithUniforms, {} as never)
  return { material, shader, patch: patch! }
}

describe('curvature material patch', () => {
  it('reads the two scalars from a vertex attribute, not from a texture', () => {
    const { shader, patch } = applyCurvature(curvatureParams)
    expect(shader.vertexShader).toContain('attribute vec2 aCurvature;')
    expect(shader.vertexShader).toContain('vCurvature = aCurvature;')
    expect(shader.fragmentShader).toContain('varying vec2 vCurvature;')
    expect(shader.fragmentShader).toContain(CURVATURE_GLSL)
    expect(shader.fragmentShader).toContain(CURVATURE_HIGHLIGHT_GLSL)
    expect(patch.customProgramCacheKey()).toBe('curvature-vc')
  })

  it('keeps the kind and range as uniforms', () => {
    const { material, shader, patch } = applyCurvature(curvatureParams)
    expect((shader.uniforms.uCurvatureRange.value as THREE.Vector2).toArray()).toEqual([-2, 2])
    expect(shader.uniforms.uCurvatureKind.value).toBe(0)

    const version = material.version
    patch.setCurvature?.('gaussian', [-0.5, 0.5])
    expect(material.version).toBe(version)
    expect((shader.uniforms.uCurvatureRange.value as THREE.Vector2).toArray()).toEqual([-0.5, 0.5])
    expect(shader.uniforms.uCurvatureKind.value).toBe(1)
  })

  it('leaves the vertex-colour highlight out of the assembly variant', () => {
    const material = new THREE.MeshStandardMaterial()
    const ref = { current: material as THREE.Material | null }
    renderHook(() => usePartAnalysisMaterial(ref, { ...curvatureParams, mixVertexColor: false }, noFrame))
    const shader = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {} as Record<string, { value: unknown }>,
    }
    material.onBeforeCompile(shader as unknown as WebGLProgramParametersWithUniforms, {} as never)
    expect(shader.fragmentShader).toContain(CURVATURE_GLSL)
    expect(shader.fragmentShader).not.toContain('uBaseColor')
    expect(shader.uniforms.uBaseColor).toBeUndefined()
  })

  it('switches program identity between zebra and curvature', () => {
    const material = new THREE.MeshPhysicalMaterial()
    const ref = { current: material as THREE.Material | null }
    const { rerender } = renderHook(
      ({ p }) => usePartAnalysisMaterial(ref, p, noFrame),
      { initialProps: { p: zebraParams } },
    )
    expect(material.customProgramCacheKey()).toBe('zebra-vc')
    rerender({ p: curvatureParams })
    expect(material.customProgramCacheKey()).toBe('curvature-vc')
  })
})

describe('vertex-colour highlight shader types', () => {
  // Three declares `varying vec4 vColor` for vertex colours while the base
  // colour uniform is a vec3, and neither `distance` nor `mix` has a vec4/vec3
  // overload. A bare `vColor` fails the whole program, so pin the swizzle in
  // the complete sources the patches hand to the renderer, not just in the
  // exported GLSL fragments.
  function highlightSources(): string[] {
    const zebra = applyPatch(makeZebraPatch({ stripes: 12, baseColor: '#112233', mixVertexColor: true }))
    const curvature = applyCurvature(curvatureParams)
    return [zebra.fragmentShader, curvature.shader.fragmentShader]
  }

  it('compares the vec4 vertex colour through its RGB swizzle', () => {
    for (const source of highlightSources()) {
      expect(source).toContain('distance( vColor.rgb, uBaseColor )')
      expect(source).not.toMatch(/distance\(\s*vColor\s*,/)
    }
  })

  it('mixes the analysis colour with RGB vertex colours', () => {
    const sources = highlightSources()
    expect(sources[0]).toContain('mix( zebraColor, vColor.rgb, zebraHighlight )')
    expect(sources[1]).toContain('mix( curvatureColor, vColor.rgb, curvatureHighlight )')
    for (const source of sources) expect(source).not.toMatch(/mix\(\s*\w+,\s*vColor\s*,/)
  })
})

describe('useBodyAnalysisMaterial', () => {
  it('updates slider values through uniforms without recompiling', () => {
    const material = new THREE.MeshPhysicalMaterial()
    const ref = { current: material as THREE.Material | null }
    const { rerender } = renderHook(
      ({ params }) => usePartAnalysisMaterial(ref, params, noFrame),
      { initialProps: { params: zebraParams } },
    )

    expect(material.customProgramCacheKey()).toBe('zebra-vc')
    const compiled = material.onBeforeCompile
    // `needsUpdate` is a setter that bumps `version`; that integer is the only
    // readable record of a requested recompile.
    const version = material.version

    rerender({ params: { ...zebraParams, zebraStripes: 30 } })
    expect(material.version).toBe(version)
    expect(material.onBeforeCompile).toBe(compiled)
  })

  it('keeps the base colour uniform in step with selection and part colour', () => {
    const material = new THREE.MeshPhysicalMaterial()
    const ref = { current: material as THREE.Material | null }
    let currentUniforms: ReturnType<typeof makeZebraPatch>['uniforms'] | null = null
    const { rerender } = renderHook(({ params }) => {
      const patch = usePartAnalysisMaterial(ref, params, noFrame)
      currentUniforms = patch?.uniforms ?? null
      return patch
    }, { initialProps: { params: zebraParams } })

    expect(currentUniforms!.uBaseColor!.value.getHexString()).toBe('112233')
    rerender({ params: { ...zebraParams, baseColor: '#abcdef' } })
    expect(currentUniforms!.uBaseColor!.value.getHexString()).toBe('abcdef')
  })

  it('restores the default material hooks when the mode turns off', () => {
    const material = new THREE.MeshPhysicalMaterial()
    const ref = { current: material as THREE.Material | null }
    const { rerender } = renderHook(
      ({ params }) => usePartAnalysisMaterial(ref, params, noFrame),
      { initialProps: { params: zebraParams } },
    )
    expect(material.customProgramCacheKey()).toBe('zebra-vc')

    rerender({ params: { ...zebraParams, mode: 'none' } })
    expect(material.customProgramCacheKey()).toBe('')

    const shader = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {},
    }
    material.onBeforeCompile(shader as unknown as WebGLProgramParametersWithUniforms, {} as never)
    expect(shader.fragmentShader).toBe(THREE.ShaderLib.standard.fragmentShader)
  })
})

describe('thread shading patch', () => {
  it('reads the bore frame from vertex attributes and shades after the view-space normal', () => {
    const shader = applyPatch(new ThreadProgram())
    expect(shader.vertexShader).toContain('attribute vec4 aThreadCoord;')
    expect(shader.vertexShader).toContain('attribute vec3 aThreadAxis;')
    expect(shader.fragmentShader.indexOf(THREAD_GLSL)).toBeGreaterThan(
      shader.fragmentShader.indexOf('#include <normal_fragment_begin>'),
    )
    // The angle is taken per fragment, never interpolated across the seam.
    expect(THREAD_GLSL).toContain('atan( vThreadCoord.y, vThreadCoord.x')
    // The axis is a surface direction: model-view, not the normal matrix.
    expect(shader.vertexShader).toContain('vThreadAxis = mat3( modelViewMatrix ) * aThreadAxis;')
  })

  it('stays inside the GLSL ES character set and carries no comments', () => {
    // A strict front end refuses a stray backtick or quote even in a comment,
    // and a refused program silently leaves the plain material.
    expect(THREAD_GLSL).toMatch(/^[A-Za-z0-9_ \t\n.+\-*/%<>[\](){}^|&~=!:;,?]*$/)
    expect(THREAD_GLSL).not.toContain('//')
  })

  it('takes its derivatives outside any branch, masking the plain wall instead', () => {
    // dFdx/dFdy in non-uniform control flow are undefined in GLSL ES 3.0.
    expect(THREAD_GLSL).not.toMatch(/\bif\s*\(/)
    expect(THREAD_GLSL).toContain('dFdx')
    // A back face tilts its flanks the same way as the front.
    expect(THREAD_GLSL).toContain('faceDirection')
  })

  it('compiles as its own program, distinct from plain, zebra and curvature', () => {
    const keys = ['zebra', 'curvature', 'none'].map(mode =>
      selectPartPatch({ ...plainParams, mode: mode as PartAnalysisMode, threaded: true })?.customProgramCacheKey() ?? '')
    expect(keys).toEqual(['zebra-vc', 'curvature-vc', 'thread'])
    expect(selectPartPatch({ ...plainParams })).toBeNull()
  })

  it('gives way to an analysis mode, which must show the true surface, and comes back after it', () => {
    const material = new THREE.MeshPhysicalMaterial()
    const ref = { current: material as THREE.Material | null }
    const plainThreaded: PartAnalysisParams = { ...zebraParams, mode: 'none', threaded: true }
    const { rerender } = renderHook(
      ({ params }) => usePartAnalysisMaterial(ref, params, noFrame),
      { initialProps: { params: plainThreaded } },
    )
    expect(material.customProgramCacheKey()).toBe('thread')
    rerender({ params: { ...plainThreaded, mode: 'zebra' } })
    expect(material.customProgramCacheKey()).toBe('zebra-vc')
    rerender({ params: plainThreaded })
    expect(material.customProgramCacheKey()).toBe('thread')
    rerender({ params: { ...plainThreaded, threaded: false } })
    expect(material.customProgramCacheKey()).toBe('')
  })
})

describe('surface finish patch', () => {
  it('injects after normal_fragment_begin and declares the varying in the vertex shader', () => {
    for (const finish of [{ kind: 'textured' as const }, { kind: 'fdm' as const, up: 'z' as const }]) {
      const shader = applyPatch(new FinishProgram(finish, 1))
      const block = finish.kind === 'textured' ? FINISH_TEXTURED_GLSL : FINISH_FDM_GLSL
      expect(shader.vertexShader).toContain('varying vec3 vFinishPos;')
      expect(shader.vertexShader).toContain('vFinishPos = transformed;')
      expect(shader.fragmentShader).toContain('varying vec3 vFinishPos;')
      expect(shader.fragmentShader).toContain('uniform vec3 uFinishUp;')
      expect(shader.fragmentShader).toContain('uniform float uMmPerUnit;')
      expect(shader.fragmentShader).toContain('#include <normal_fragment_begin>\n')
      expect(shader.fragmentShader.indexOf(block)).toBeGreaterThan(
        shader.fragmentShader.indexOf('#include <normal_fragment_begin>'),
      )
      expect(shader.uniforms.uFinishUp.value).toBeInstanceOf(THREE.Vector3)
      expect(shader.uniforms.uMmPerUnit.value).toBe(1)
    }
  })

  it('stays inside the GLSL ES character set and carries no comments', () => {
    for (const source of [FINISH_TEXTURED_GLSL, FINISH_TEXTURED_PARS_GLSL, FINISH_FDM_GLSL]) {
      expect(source).toMatch(/^[A-Za-z0-9_ \t\n.+\-*/%<>[\](){}^|&~=!:;,?]*$/)
      expect(source).not.toContain('//')
    }
  })

  it('takes its derivatives outside any branch and never uses the fract-sin hash', () => {
    for (const source of [FINISH_TEXTURED_GLSL, FINISH_TEXTURED_PARS_GLSL, FINISH_FDM_GLSL]) {
      expect(source).not.toMatch(/\bif\s*\(/)
      expect(source).not.toContain('fract(sin(')
    }
    expect(FINISH_TEXTURED_GLSL).toContain('fwidth')
    expect(FINISH_FDM_GLSL).toContain('fwidth')
    expect(FINISH_TEXTURED_GLSL).toContain('faceDirection')
    expect(FINISH_FDM_GLSL).toContain('faceDirection')
  })

  it('updates up and mmPerUnit through uniforms without recompiling', () => {
    const material = new THREE.MeshPhysicalMaterial()
    const ref = { current: material as THREE.Material | null }
    let patch: PartAnalysisPatch | null = null
    const params: PartAnalysisParams = {
      ...plainParams,
      finish: { kind: 'fdm', up: 'z' },
      mmPerUnit: 1,
    }
    const { rerender } = renderHook(
      ({ p }) => {
        patch = usePartAnalysisMaterial(ref, p, noFrame)
        return patch
      },
      { initialProps: { p: params } },
    )
    expect(material.customProgramCacheKey()).toBe('finish:fdm')
    const version = material.version
    expect(patch!.uniforms.uFinishUp!.value.toArray()).toEqual([0, 0, 1])

    rerender({ p: { ...params, finish: { kind: 'fdm', up: 'x' } } })
    expect(material.version).toBe(version)
    expect(material.customProgramCacheKey()).toBe('finish:fdm')
    expect(patch!.uniforms.uFinishUp!.value.toArray()).toEqual([1, 0, 0])

    rerender({ p: { ...params, finish: { kind: 'fdm', up: 'x' }, mmPerUnit: 25.4 } })
    expect(material.version).toBe(version)
    expect(patch!.uniforms.uMmPerUnit!.value).toBe(25.4)
  })

  it('gives way to zebra and curvature and comes back after', () => {
    const material = new THREE.MeshPhysicalMaterial()
    const ref = { current: material as THREE.Material | null }
    const finished: PartAnalysisParams = {
      ...plainParams,
      finish: { kind: 'textured' },
      mmPerUnit: 1,
    }
    const { rerender } = renderHook(
      ({ p }) => usePartAnalysisMaterial(ref, p, noFrame),
      { initialProps: { p: finished } },
    )
    expect(material.customProgramCacheKey()).toBe('finish:textured')
    rerender({ p: { ...finished, mode: 'zebra' } })
    expect(material.customProgramCacheKey()).toBe('zebra-vc')
    rerender({ p: { ...finished, mode: 'curvature' } })
    expect(material.customProgramCacheKey()).toBe('curvature-vc')
    rerender({ p: finished })
    expect(material.customProgramCacheKey()).toBe('finish:textured')
  })

  it('composes finish, thread and AO into one key different from each alone', () => {
    const key = (params: Partial<PartAnalysisParams>) =>
      selectPartPatch({ ...plainParams, ...params })?.customProgramCacheKey() ?? ''
    const fdm = { kind: 'fdm' as const, up: 'z' as const }
    const finish = key({ finish: fdm })
    const thread = key({ threaded: true })
    const ao = key({ ao: true })
    const composed = key({ finish: fdm, threaded: true, ao: true })
    expect(composed).toBe('finish:fdm+thread+ao')
    expect(new Set([finish, thread, ao, composed]).size).toBe(4)
    expect(key({ finish: fdm, threaded: true })).toBe('finish:fdm+thread')
  })

  it('emits composite GLSL blocks in finish, thread, AO order', () => {
    const fdm = { kind: 'fdm' as const, up: 'z' as const }
    const patch = selectPartPatch({
      ...plainParams,
      finish: fdm,
      threaded: true,
      ao: true,
    })!
    const shader = applyPatch(patch)
    const includeAt = shader.fragmentShader.indexOf('#include <normal_fragment_begin>')
    const finishAt = shader.fragmentShader.indexOf(FINISH_FDM_GLSL)
    const threadAt = shader.fragmentShader.indexOf(THREAD_GLSL)
    const aoAt = shader.fragmentShader.indexOf(AO_GLSL)
    expect(includeAt).toBeGreaterThanOrEqual(0)
    expect(finishAt).toBeGreaterThan(includeAt)
    expect(threadAt).toBeGreaterThan(finishAt)
    expect(aoAt).toBeGreaterThan(threadAt)
  })

  it('keeps the finish on a transparent body, dropping only AO', () => {
    const key = (params: Partial<PartAnalysisParams>) =>
      selectPartPatch({ ...plainParams, ...params })?.customProgramCacheKey() ?? ''
    expect(key({ finish: { kind: 'textured' }, ao: true, transparent: true })).toBe('finish:textured')
    expect(key({
      finish: { kind: 'fdm', up: 'z' },
      threaded: true,
      ao: true,
      transparent: true,
    })).toBe('finish:fdm+thread')
  })
})

// AO is a patch on the same material, exactly like zebra: the caller resolves
// the flag (isAoActive) and the program only decides how to sample it. Only
// the strength is live, through the shared uniform.
function applyPartParams(params: PartAnalysisParams) {
  const material = new THREE.MeshPhysicalMaterial()
  const ref = { current: material as THREE.Material | null }
  let patch: PartAnalysisPatch | null = null
  renderHook(({ p }) => { patch = usePartAnalysisMaterial(ref, p, noFrame); return patch }, { initialProps: { p: params } })
  const shader = {
    vertexShader: THREE.ShaderLib.physical.vertexShader,
    fragmentShader: THREE.ShaderLib.physical.fragmentShader,
    uniforms: {} as Record<string, { value: unknown }>,
  }
  material.onBeforeCompile(shader as unknown as WebGLProgramParametersWithUniforms, {} as never)
  return { material, shader, patch: patch! }
}

describe('ambient occlusion patch', () => {
  it('multiplies only the indirect terms by the sampled occlusion', () => {
    const { shader } = applyPartParams({ ...plainParams, ao: true })

    expect(shader.fragmentShader).toContain(AO_GLSL)
    expect(shader.fragmentShader).toContain('texture2D( tAO')
    // The patch is inserted before three's own chunk, never instead of it: the
    // material's aoMap and the clearcoat/sheen scaling live in that include.
    const aoAt = shader.fragmentShader.indexOf(AO_GLSL)
    const includeAt = shader.fragmentShader.indexOf('#include <aomap_fragment>')
    expect(aoAt).toBeGreaterThanOrEqual(0)
    expect(includeAt).toBeGreaterThan(aoAt)
    // Direct light and every overlay (selection, hover, edges) are untouched:
    // AO is indirect light only.
    expect(AO_GLSL).not.toContain('reflectedLight.directDiffuse')
    expect(AO_GLSL).not.toContain('reflectedLight.directSpecular')
    expect(shader.uniforms.tAO).toBe(aoUniforms.tAO)
    expect(shader.uniforms.uResolution).toBe(aoUniforms.uResolution)
    expect(shader.uniforms.uAoStrength).toBe(aoUniforms.uAoStrength)
  })

  it('leaves the shader untouched when AO is off', () => {
    const { shader } = applyPartParams({ ...plainParams, ao: false })
    expect(shader.fragmentShader).not.toContain('tAO')
    expect(shader.uniforms.tAO).toBeUndefined()
  })

  it('gives every program its own key, and an analysis mode never gains AO', () => {
    const key = (params: Partial<PartAnalysisParams>) =>
      selectPartPatch({ ...plainParams, ...params })?.customProgramCacheKey() ?? ''

    expect([
      key({}),
      key({ ao: true }),
      key({ threaded: true }),
      key({ threaded: true, ao: true }),
      key({ mode: 'zebra' }),
    ]).toEqual(['', 'ao', 'thread', 'thread+ao', 'zebra-vc'])
    expect(key({ mode: 'zebra', ao: true })).toBe('zebra-vc')
    expect(key({ mode: 'curvature', ao: true })).toBe('curvature-vc')
  })

  it('never samples occlusion on a transparent body', () => {
    expect(selectPartPatch({ ...plainParams, ao: true, transparent: true })).toBeNull()
    const threaded = selectPartPatch({ ...plainParams, ao: true, transparent: true, threaded: true })
    expect(threaded?.customProgramCacheKey()).toBe('thread')
  })

  it('holds the constant strength in the shared uniform when AO turns on', () => {
    const material = new THREE.MeshPhysicalMaterial()
    const ref = { current: material as THREE.Material | null }
    renderHook(({ p }) => usePartAnalysisMaterial(ref, p, noFrame), {
      initialProps: { p: { ...plainParams, ao: true } as PartAnalysisParams },
    })

    // Strength is a module constant now: no per-body setter and no recompile.
    expect(aoUniforms.uAoStrength.value).toBe(AO_STRENGTH)
  })

  it('recompiles the same material instance when AO toggles', () => {
    const material = new THREE.MeshPhysicalMaterial()
    const ref = { current: material as THREE.Material | null }
    const { rerender } = renderHook(({ p }) => usePartAnalysisMaterial(ref, p, noFrame), {
      initialProps: { p: { ...plainParams, ao: true } as PartAnalysisParams },
    })
    expect(material.customProgramCacheKey()).toBe('ao')
    const version = material.version

    rerender({ p: { ...plainParams, ao: false } })

    expect(material.customProgramCacheKey()).toBe('')
    expect(material.version).toBeGreaterThan(version)
    expect(ref.current).toBe(material)
  })

  it('drops the renderer-side program state on every patch change', () => {
    // three skips onBeforeCompile on a program-cache hit and keeps the uniform
    // list of the last *new* compile on the material, so an A -> B -> A round
    // trip leaves the second A's uniforms unregistered: a sampler then reads
    // texture unit 0, the environment map. Disposing forces the fresh-compile
    // branch (the GLSL program itself is still shared and reference-counted).
    const material = new THREE.MeshPhysicalMaterial()
    const dispose = vi.spyOn(material, 'dispose')
    const ref = { current: material as THREE.Material | null }
    const { rerender } = renderHook(({ p }) => usePartAnalysisMaterial(ref, p, noFrame), {
      initialProps: { p: plainParams as PartAnalysisParams },
    })
    expect(dispose).toHaveBeenCalled()

    dispose.mockClear()
    rerender({ p: { ...plainParams, ao: true } as PartAnalysisParams })
    rerender({ p: plainParams as PartAnalysisParams })

    // Once per swap, and the second swap back to the first key is the cache hit
    // that used to skip onBeforeCompile.
    expect(dispose).toHaveBeenCalledTimes(2)
  })
})

// The viewport draws on demand, and the store's own frame is drawn before these
// effects run. So the hook has to ask again, and only after its write: each
// entry below is what the material held at the moment a frame was asked for.
describe('frame requests', () => {
  function mountRecording<T>(initial: PartAnalysisParams, read: (patch: PartAnalysisPatch | null, material: THREE.Material) => T) {
    const material = new THREE.MeshPhysicalMaterial()
    const ref = { current: material as THREE.Material | null }
    const frames: T[] = []
    let patch: PartAnalysisPatch | null = null
    const invalidate = () => { frames.push(read(patch, material)) }
    const { rerender } = renderHook(({ p }) => {
      patch = usePartAnalysisMaterial(ref, p, invalidate)
    }, { initialProps: { p: initial } })
    // Mounting installs the program, which asks for frames of its own.
    frames.length = 0
    return { frames, rerender: (p: PartAnalysisParams) => rerender({ p }) }
  }

  const fdmParams: PartAnalysisParams = { ...plainParams, finish: { kind: 'fdm', up: 'y' }, mmPerUnit: 1 }

  it('asks once the new FDM direction is in the uniform', () => {
    const { frames, rerender } = mountRecording(fdmParams, patch => patch!.uniforms.uFinishUp!.value.toArray())
    rerender({ ...fdmParams, finish: { kind: 'fdm', up: 'x' } })
    expect(frames).toEqual([[1, 0, 0]])
  })

  it('reaches the finish inside a composed program', () => {
    const composed = { ...fdmParams, threaded: true, ao: true }
    const { frames, rerender } = mountRecording(composed, patch => patch!.uniforms.uFinishUp!.value.toArray())
    rerender({ ...composed, finish: { kind: 'fdm', up: 'x' } })
    expect(frames).toEqual([[1, 0, 0]])
  })

  it('asks once the new millimetre scale is in the uniform', () => {
    const { frames, rerender } = mountRecording(fdmParams, patch => patch!.uniforms.uMmPerUnit!.value)
    rerender({ ...fdmParams, mmPerUnit: 25.4 })
    expect(frames).toEqual([25.4])
  })

  it('asks once the new stripe count is in the uniform', () => {
    const { frames, rerender } = mountRecording(zebraParams, patch => patch!.uniforms.uStripeFrequency!.value)
    rerender({ ...zebraParams, zebraStripes: 30 })
    expect(frames).toEqual([30])
  })

  it('asks once the new base colour is in the uniform', () => {
    for (const params of [zebraParams, curvatureParams]) {
      const { frames, rerender } = mountRecording(params, patch => patch!.uniforms.uBaseColor!.value.getHexString())
      rerender({ ...params, baseColor: '#abcdef' })
      expect(frames).toEqual(['abcdef'])
    }
  })

  it('asks once the new curvature range and kind are in the uniforms', () => {
    const { frames, rerender } = mountRecording(curvatureParams, patch => [
      patch!.uniforms.uCurvatureKind!.value,
      ...patch!.uniforms.uCurvatureRange!.value.toArray(),
    ])
    rerender({ ...curvatureParams, curvatureRange: [-5, 5] })
    rerender({ ...curvatureParams, curvatureRange: [-5, 5], curvatureKind: 'gaussian' })
    expect(frames).toEqual([[0, -5, 5], [1, -5, 5]])
  })

  it('asks once a swapped program is installed, back to the plain body too', () => {
    const { frames, rerender } = mountRecording(plainParams, (_, material) => material.customProgramCacheKey())
    rerender(zebraParams)
    expect(frames.at(-1)).toBe('zebra-vc')
    rerender(plainParams)
    expect(frames.at(-1)).toBe('')
  })

  it('asks for nothing when the values are equal, whatever their identity', () => {
    for (const params of [fdmParams, zebraParams, curvatureParams]) {
      const { frames, rerender } = mountRecording(params, () => 'frame')
      rerender({
        ...params,
        curvatureRange: [...params.curvatureRange],
        finish: params.finish ? { ...params.finish } : params.finish,
      })
      expect(frames).toEqual([])
    }
  })

  it('asks for nothing when the running program does not read the value', () => {
    const { frames, rerender } = mountRecording(fdmParams, () => 'frame')
    rerender({ ...fdmParams, baseColor: '#abcdef', zebraStripes: 30, curvatureRange: [-5, 5] })
    expect(frames).toEqual([])
  })
})
