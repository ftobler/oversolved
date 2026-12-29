import { describe, expect, it, vi, beforeEach } from 'vitest'
import * as THREE from 'three'
import {
  MsaaPresenter, PRESENT_SAMPLES, PREMULTIPLIED_OUTPUT_FRAGMENT, attachPresenter, detachPresenter, presentFrame,
} from '@/components/Viewport/msaaPresenter'
import {
  VIEWPORT_BACKGROUND_CSS, VIEWPORT_BACKGROUND_LINEAR, VIEWPORT_BACKGROUND_SRGB,
  backgroundLinearForExposure, outputSrgb, presentedEdge, type PremultipliedSample,
} from '@/components/Viewport/viewportColor'
import {
  AO_OCCLUDER_LAYER, aoFallbackTexture, aoUniforms, setAoCapturing,
} from '@/components/Viewport/ambientOcclusion'

// The presenter's contract against a stand-in renderer (jsdom has no WebGL):
// the scene goes into a multisampled target sized to the drawing buffer, and
// the only thing drawn to the canvas is the full-screen output pass reading
// that target. That ordering is the fix: the browser is handed a resolved,
// single-sampled image and has no multisampled canvas to resolve on present.
//
// The fake also records the renderer state each draw sees (bound target, the
// scene's override material and background, clear colour and autoClear), which
// is how the AO stage's save/restore is pinned without a GPU.

interface RenderCall {
  target: THREE.WebGLRenderTarget | null
  object: THREE.Object3D
  camera: THREE.Camera | undefined
  override: THREE.Material | null
  background: THREE.Scene['background']
  // A quad scene is drawn dressed in the material of its only child, and the
  // quad is re-dressed for every AO stage, so record what was on it.
  quadMaterial: THREE.Material | null
  clearColor: number
  clearRgb: [number, number, number]
  clearAlpha: number
  autoClear: boolean
}

function makeFakeGl(opts: { floatColor?: boolean } = {}) {
  const buffer = new THREE.Vector2(1600, 900)
  let current: THREE.WebGLRenderTarget | null = null
  let autoClear = true
  const calls: RenderCall[] = []
  const clearColor = new THREE.Color(0x000000)
  let clearAlpha = 0
  const gl = {
    getDrawingBufferSize: (v: THREE.Vector2) => v.copy(buffer),
    getRenderTarget: () => current,
    setRenderTarget: vi.fn((t: THREE.WebGLRenderTarget | null) => { current = t }),
    get autoClear() { return autoClear },
    set autoClear(value: boolean) { autoClear = value },
    render: vi.fn((object: THREE.Object3D, camera?: THREE.Camera) => {
      const scene = object as THREE.Scene
      const quad = object instanceof THREE.Scene ? object.children[0] as THREE.Mesh | undefined : undefined
      calls.push({
        target: current,
        object,
        camera,
        override: 'overrideMaterial' in scene ? scene.overrideMaterial : null,
        background: 'background' in scene ? scene.background : null,
        quadMaterial: quad ? (quad.material as THREE.Material) : null,
        clearColor: clearColor.getHex(),
        // Raw working-space components: getHex() would round-trip through sRGB
        // and hide whether the clear really is the inverse of the output chain.
        clearRgb: [clearColor.r, clearColor.g, clearColor.b],
        clearAlpha,
        autoClear,
      })
    }),
    getClearColor: (target: THREE.Color) => target.copy(clearColor),
    getClearAlpha: () => clearAlpha,
    setClearColor: vi.fn((color: THREE.ColorRepresentation, alpha?: number) => {
      clearColor.set(color)
      if (alpha !== undefined) clearAlpha = alpha
    }),
    setClearAlpha: vi.fn((alpha: number) => { clearAlpha = alpha }),
    clear: vi.fn(),
    extensions: { has: (name: string) => name === 'EXT_color_buffer_float' && (opts.floatColor ?? true) },
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1,
    outputColorSpace: THREE.SRGBColorSpace,
  } as unknown as THREE.WebGLRenderer
  return {
    gl,
    buffer,
    calls,
    clearColor,
    getClearAlpha: () => clearAlpha,
    setCurrent: (t: THREE.WebGLRenderTarget | null) => { current = t },
  }
}

const scene = new THREE.Scene()
const camera = new THREE.OrthographicCamera()

describe('MsaaPresenter', () => {
  it('renders the scene into a multisampled target, then only the output pass to the canvas', () => {
    const { gl, calls } = makeFakeGl()
    const presenter = new MsaaPresenter()

    presenter.render(gl, scene, camera)

    expect(calls).toHaveLength(2)
    const [sceneCall, outputCall] = calls
    expect(sceneCall.object).toBe(scene)
    expect(sceneCall.target).not.toBeNull()
    expect(sceneCall.target!.samples).toBe(PRESENT_SAMPLES)
    expect([sceneCall.target!.width, sceneCall.target!.height]).toEqual([1600, 900])
    // The canvas only ever receives the full-screen quad, never the scene.
    expect(outputCall.target).toBeNull()
    expect(outputCall.object).not.toBe(scene)
    const material = (outputCall.object as THREE.Mesh).material as THREE.ShaderMaterial
    expect(material.uniforms.tDiffuse.value).toBe(sceneCall.target!.texture)
  })

  it('tone-maps and sRGB-encodes in the output pass, as a direct render to the canvas would', () => {
    const { gl, calls } = makeFakeGl()
    new MsaaPresenter().render(gl, scene, camera)

    const material = (calls[1].object as THREE.Mesh).material as THREE.ShaderMaterial
    expect(material.defines).toHaveProperty('ACES_FILMIC_TONE_MAPPING')
    expect(material.defines).toHaveProperty('SRGB_TRANSFER')
  })

  it('divides the coverage out before tone mapping and multiplies it back after encoding', () => {
    // Still needed for the capture frame, which keeps the transparent clear, so
    // a line's antialiased fringe there holds premultiplied colour and
    // tone-mapping it directly would brighten it. On screen the target is
    // opaque and the divide is a no-op.
    const { gl, calls } = makeFakeGl()
    new MsaaPresenter().render(gl, scene, camera)

    const shader = ((calls[1].object as THREE.Mesh).material as THREE.ShaderMaterial).fragmentShader
    expect(shader).toBe(PREMULTIPLIED_OUTPUT_FRAGMENT)
    const unpremultiply = shader.indexOf('texel.rgb / texel.a')
    const toneMap = shader.indexOf('ACESFilmicToneMapping( color )')
    const encode = shader.indexOf('sRGBTransferOETF')
    const premultiply = shader.indexOf('color * texel.a')
    expect(unpremultiply).toBeGreaterThan(-1)
    expect(unpremultiply).toBeLessThan(toneMap)
    expect(toneMap).toBeLessThan(encode)
    expect(encode).toBeLessThan(premultiply)
  })

  it('clears the beauty pass opaque to the inverse tone-mapped background', () => {
    // A transparent target leaves an edge pixel as a coverage mix; an opaque one
    // is a single layer, so the resolve averages colours and the output shader's
    // divide is a no-op. The clear is the colour that encodes to the CSS the
    // canvas sits on, so the canvas still blends into the page.
    const { gl, calls } = makeFakeGl()
    gl.setClearColor(0xabcdef, 0.5)

    new MsaaPresenter().render(gl, scene, camera)

    const beauty = calls[0]
    expect(beauty.clearAlpha).toBe(1)
    expect(beauty.clearRgb[0]).toBeCloseTo(VIEWPORT_BACKGROUND_LINEAR, 6)
    expect(beauty.clearRgb[1]).toBeCloseTo(VIEWPORT_BACKGROUND_LINEAR, 6)
    expect(beauty.clearRgb[2]).toBeCloseTo(VIEWPORT_BACKGROUND_LINEAR, 6)
    // The caller's own clear is back for the next direct draw (the ID pipeline
    // sets its own, and a frame must not leave the renderer changed).
    expect(gl.getClearColor(new THREE.Color()).getHex()).toBe(0xabcdef)
    expect(gl.getClearAlpha()).toBe(0.5)
  })

  it('restores the clear and the render target when the beauty draw throws', () => {
    // A context-loss throw mid-frame must not latch the opaque clear or the
    // offscreen target on the renderer (the ID pipeline restores the same way).
    const { gl } = makeFakeGl()
    gl.setClearColor(0xabcdef, 0.5)
    vi.spyOn(gl, 'render').mockImplementationOnce(() => { throw new Error('context lost') })

    expect(() => new MsaaPresenter().render(gl, scene, camera)).toThrow('context lost')

    expect(gl.getClearColor(new THREE.Color()).getHex()).toBe(0xabcdef)
    expect(gl.getClearAlpha()).toBe(0.5)
    expect(gl.getRenderTarget()).toBeNull()
  })

  it('follows the renderer exposure so the canvas keeps matching the page', () => {
    // Exposure scales the ACES input, so the inverse divides straight back out.
    // A fixed constant would leave the canvas darker or brighter than the page
    // the moment the Brightness row moves.
    const { gl, calls } = makeFakeGl()
    gl.toneMappingExposure = 2

    new MsaaPresenter().render(gl, scene, camera)

    expect(calls[0].clearRgb[0]).toBeCloseTo(backgroundLinearForExposure(2), 6)
    expect(calls[0].clearRgb[0]).toBeCloseTo(VIEWPORT_BACKGROUND_LINEAR / 2, 6)
  })

  it('keeps the transparent clear for a thumbnail capture', () => {
    // captureThumbnail tells an empty frame from a real one by its alpha, and
    // the workspace tile paints its own background behind the PNG. Clearing
    // opaque here would turn every blank view into a "content" capture.
    const { gl, calls } = makeFakeGl()
    const presenter = new MsaaPresenter()
    presenter.capturing = true
    gl.setClearColor(0x123456, 0.25)

    presenter.render(gl, scene, camera)

    expect(calls[0].clearRgb).toEqual([0, 0, 0])
    expect(calls[0].clearAlpha).toBe(0)
    expect(gl.getClearColor(new THREE.Color()).getHex()).toBe(0x123456)
    expect(gl.getClearAlpha()).toBe(0.25)
  })

  it('keeps the linear HDR range in half float, falling back to 8-bit where float targets do not render', () => {
    const float = makeFakeGl({ floatColor: true })
    new MsaaPresenter().render(float.gl, scene, camera)
    expect(float.calls[0].target!.texture.type).toBe(THREE.HalfFloatType)

    const bytes = makeFakeGl({ floatColor: false })
    new MsaaPresenter().render(bytes.gl, scene, camera)
    expect(bytes.calls[0].target!.texture.type).toBe(THREE.UnsignedByteType)
  })

  it('reuses its target across frames and follows a drawing-buffer resize', () => {
    const { gl, buffer, calls } = makeFakeGl()
    const presenter = new MsaaPresenter()

    presenter.render(gl, scene, camera)
    presenter.render(gl, scene, camera)
    expect(calls[2].target).toBe(calls[0].target)

    // The thumbnail capture shrinks the renderer for one frame: a stale
    // full-size target would resolve into a corner of the small canvas.
    buffer.set(400, 225)
    presenter.render(gl, scene, camera)
    expect(calls[4].target).toBe(calls[0].target)
    expect([calls[4].target!.width, calls[4].target!.height]).toEqual([400, 225])
  })

  it('swaps in a stencil target for the section cap, disposing the old one', () => {
    const { gl, calls } = makeFakeGl()
    const presenter = new MsaaPresenter()
    presenter.render(gl, scene, camera)
    const withoutStencil = calls[0].target!
    expect(withoutStencil.stencilBuffer).toBe(false)
    const disposed = vi.fn()
    withoutStencil.addEventListener('dispose', disposed)

    presenter.setStencil(true)
    expect(presenter.hasStencil()).toBe(true)
    expect(disposed).toHaveBeenCalledOnce()

    presenter.render(gl, scene, camera)
    const withStencil = calls[calls.length - 2].target!
    expect(withStencil).not.toBe(withoutStencil)
    expect(withStencil.stencilBuffer).toBe(true)

    presenter.setStencil(false)
    presenter.render(gl, scene, camera)
    expect(calls[calls.length - 2].target!.stencilBuffer).toBe(false)
  })

  it('restores the render target that was bound before the frame', () => {
    const { gl, setCurrent } = makeFakeGl()
    const outer = new THREE.WebGLRenderTarget(8, 8)
    setCurrent(outer)

    new MsaaPresenter().render(gl, scene, camera)

    expect(gl.getRenderTarget()).toBe(outer)
  })

  it('builds a fresh target after dispose instead of drawing into a freed one', () => {
    const { gl, calls } = makeFakeGl()
    const presenter = new MsaaPresenter()
    presenter.render(gl, scene, camera)
    const first = calls[0].target!
    const disposed = vi.fn()
    first.addEventListener('dispose', disposed)

    presenter.dispose()
    presenter.render(gl, scene, camera)

    expect(disposed).toHaveBeenCalledOnce()
    expect(calls[2].target).not.toBe(first)
  })
})

// The clear is defined by inversion, not by a hand-tuned grey: run it forward
// through the same chain and the canvas paints the colour the page shows.
describe('viewport background', () => {
  it('encodes the clear to the CSS colour on every channel', () => {
    const linear = VIEWPORT_BACKGROUND_LINEAR
    for (const channel of outputSrgb([linear, linear, linear])) {
      expect(Math.abs(channel - VIEWPORT_BACKGROUND_SRGB) * 255).toBeLessThanOrEqual(0.5)
    }
  })

  it('is a grey, so one inverse channel carries the clear', () => {
    const channels = [1, 3, 5].map(i => parseInt(VIEWPORT_BACKGROUND_CSS.slice(i, i + 2), 16))
    expect(new Set(channels).size).toBe(1)
  })

  it('inverts at every exposure the Brightness row can set', () => {
    for (const exposure of [0.25, 1, 4]) {
      const linear = backgroundLinearForExposure(exposure)
      for (const channel of outputSrgb([linear, linear, linear], exposure)) {
        expect(Math.abs(channel - VIEWPORT_BACKGROUND_SRGB) * 255).toBeLessThanOrEqual(0.5)
      }
    }
  })
})

describe('presentedEdge', () => {
  // A white 0.10 translucent fill sample (a blend probe, not the current sketch
  // fill, which is fainter), premultiplied, beside a dark 1px line sample.
  const FILL: PremultipliedSample = { rgb: 0.1, alpha: 0.1 }
  const LINE: PremultipliedSample = { rgb: 0.02, alpha: 1 }
  const OPAQUE: PremultipliedSample = { rgb: VIEWPORT_BACKGROUND_LINEAR, alpha: 1 }
  const TRANSPARENT: PremultipliedSample = { rgb: 0, alpha: 0 }
  // Two of four samples are the line; the other two are the fill under it.
  const MIXED = [LINE, LINE, FILL, FILL]

  it('keeps a line through an opaque fill between the fill and line values', () => {
    const fillOnly = presentedEdge([FILL, FILL, FILL, FILL], OPAQUE)
    const lineOnly = presentedEdge([LINE, LINE, LINE, LINE], OPAQUE)
    const mixed = presentedEdge(MIXED, OPAQUE)

    expect(mixed).toBeGreaterThan(Math.min(fillOnly, lineOnly))
    expect(mixed).toBeLessThan(Math.max(fillOnly, lineOnly))
  })

  it('documents the old overshoot over a transparent clear', () => {
    // This is the halo: the divide-out cannot recover one layer from a mix of a
    // full-coverage line and a 0.10 fill, and the tone map turns the result
    // brighter than both of its neighbours.
    const fillOnly = presentedEdge([FILL, FILL, FILL, FILL], TRANSPARENT)
    const lineOnly = presentedEdge([LINE, LINE, LINE, LINE], TRANSPARENT)
    const mixed = presentedEdge(MIXED, TRANSPARENT)

    expect(mixed).toBeGreaterThan(fillOnly)
    expect(mixed).toBeGreaterThan(lineOnly)
  })

  it('pins the flat fill brightness shift as inherent to the linear composite', () => {
    // Not a fringe: a uniform fill has no edge to resolve. The opaque clear makes
    // opacity blend in linear light, so a 0.10 white sample over the near-black
    // page reads about 93/255 encoded; the old transparent target tone-mapped the
    // fill alone and let the browser composite it in sRGB at about 33/255. This
    // jump is the price of fixing the multi-layer edge; the sketch fill's own
    // 0.03 is the style answer, and this sample stays at 0.10 on purpose.
    const opaque = presentedEdge([FILL, FILL, FILL, FILL], OPAQUE) * 255
    const oldLook = presentedEdge([FILL, FILL, FILL, FILL], TRANSPARENT) * 255

    expect(opaque).toBeCloseTo(93.2, 0)
    expect(oldLook).toBeCloseTo(32.5, 0)
    expect(opaque).toBeGreaterThan(oldLook * 2.5)
  })
})

describe('presentFrame', () => {
  it('draws through the presenter attached to the renderer', () => {
    const { gl, calls } = makeFakeGl()
    const presenter = new MsaaPresenter()
    attachPresenter(gl, presenter)

    presentFrame(gl, scene, camera)

    expect(calls).toHaveLength(2)
    expect(calls[0].target!.samples).toBe(PRESENT_SAMPLES)
    detachPresenter(gl, presenter)
  })

  it('renders directly for a renderer without one (the assembly viewport)', () => {
    const { gl, calls } = makeFakeGl()

    presentFrame(gl, scene, camera)

    expect(calls).toEqual([expect.objectContaining({ target: null, object: scene })])
  })

  it('ignores a stale detach from a presenter that was already replaced', () => {
    // StrictMode's remount attaches the second presenter before the first
    // one's cleanup could ever run late; a late detach must not unhook it.
    const { gl, calls } = makeFakeGl()
    const first = new MsaaPresenter()
    const second = new MsaaPresenter()
    attachPresenter(gl, first)
    attachPresenter(gl, second)
    detachPresenter(gl, first)

    presentFrame(gl, scene, camera)

    expect(calls).toHaveLength(2)
    detachPresenter(gl, second)
  })
})

// The AO stage is three offscreen draws before the beauty pass. The gate is the
// caller's resolved flag (MsaaRender), so the presenter only has to keep the
// order, the scene state and the shared uniforms right.
describe('MsaaPresenter ambient occlusion', () => {
  beforeEach(() => {
    aoUniforms.tAO.value = aoFallbackTexture
    aoUniforms.uResolution.value.set(1, 1)
    setAoCapturing(false)
  })

  function aoPresenter(extent = 25.4): MsaaPresenter {
    const presenter = new MsaaPresenter()
    presenter.aoEnabled = true
    presenter.aoActive = true
    presenter.modelExtent = extent
    return presenter
  }

  it('allocates nothing and keeps the pre-AO call list while the option is off', () => {
    const { gl, calls } = makeFakeGl()
    const presenter = new MsaaPresenter()
    presenter.aoEnabled = false
    presenter.aoActive = false

    presenter.render(gl, scene, camera)

    expect(presenter.aoPass).toBeNull()
    // Never null: the body material samples this texture unconditionally, and a
    // null one binds three's empty texture and shades the body black.
    expect(aoUniforms.tAO.value).toBe(aoFallbackTexture)
    expect(calls).toHaveLength(2)
    expect(calls[0].object).toBe(scene)
    expect(calls[1].target).toBeNull()
  })

  it('draws normals and depth first, then GTAO, then the denoise, then the scene', () => {
    const { gl, calls } = makeFakeGl()
    const presenter = aoPresenter()

    presenter.render(gl, scene, camera)

    const pass = presenter.aoPass!
    expect(calls).toHaveLength(5)

    // The pre-pass is the only draw that sees the scene: opaque faces on the
    // occluder layer, through the normal override, on a blue background.
    const gbuffer = calls[0]
    expect(gbuffer.target).toBe(pass.gbuffer)
    expect(gbuffer.camera).not.toBe(camera)
    // The copy must carry the live frustum: a stale projection silently renders
    // the G-buffer at the wrong scale and GTAO reconstructs garbage from it.
    const prepass = gbuffer.camera as THREE.OrthographicCamera
    expect(prepass.projectionMatrix.equals(camera.projectionMatrix)).toBe(true)
    expect(prepass.projectionMatrixInverse.equals(camera.projectionMatrixInverse)).toBe(true)
    expect([prepass.near, prepass.far]).toEqual([camera.near, camera.far])
    expect(prepass.matrixWorld.equals(camera.matrixWorld)).toBe(true)
    expect(gbuffer.camera!.layers.mask).toBe(1 << AO_OCCLUDER_LAYER)
    expect(gbuffer.override).toBe(pass.normalMaterial)
    expect(gbuffer.background).toBeNull()
    expect(gbuffer.clearColor).toBe(0x7777ff)

    const gtao = calls[1]
    expect(gtao.target).toBe(pass.gtaoTarget)
    expect(gtao.object).toBe(pass.quadScene)
    expect(gtao.quadMaterial).toBe(pass.gtaoMaterial)

    const denoise = calls[2]
    expect(denoise.target).toBe(pass.aoTarget)
    expect(denoise.quadMaterial).toBe(pass.pdMaterial)
    // The denoiser discards background pixels, so the fringe of every body
    // would sample whatever the target held before: white, every frame.
    expect(denoise.clearColor).toBe(0xffffff)
    expect(gl.clear).toHaveBeenCalledTimes(3)

    // The beauty pass runs with the override off again.
    expect(calls[3].object).toBe(scene)
    expect(calls[3].override).toBeNull()
    expect(calls[3].target!.samples).toBe(PRESENT_SAMPLES)

    expect(calls[4].target).toBeNull()
    expect(calls[4].object).not.toBe(scene)
  })

  it('puts the scene, clear colour, clear alpha and autoClear back after the stage', () => {
    const { gl, calls, clearColor, getClearAlpha } = makeFakeGl()
    const ownScene = new THREE.Scene()
    const background = new THREE.Color('#123456')
    ownScene.background = background
    const override = new THREE.MeshBasicMaterial()
    ownScene.overrideMaterial = override
    gl.autoClear = false
    gl.setClearColor(0xabcdef, 0.5)

    aoPresenter().render(gl, ownScene, camera)

    expect(ownScene.overrideMaterial).toBe(override)
    // The override is restored rather than nulled, and the beauty pass draws
    // with whatever state the caller had, exactly as it would without AO.
    expect(calls[3].override).toBe(override)
    expect(ownScene.background).toBe(background)
    expect(calls[3].background).toBe(background)
    expect(gl.getClearColor(new THREE.Color()).getHex()).toBe(0xabcdef)
    expect(getClearAlpha()).toBe(0.5)
    expect(clearColor.getHex()).toBe(0xabcdef)
    expect(gl.autoClear).toBe(false)
  })

  it('hands the body material the denoised texture and the drawing-buffer size', () => {
    const { gl } = makeFakeGl()
    const presenter = aoPresenter()

    presenter.render(gl, scene, camera)

    expect(aoUniforms.tAO.value).toBe(presenter.aoPass!.aoTarget.texture)
    expect(aoUniforms.uResolution.value.toArray()).toEqual([1600, 900])
  })

  it('measures the radius in view units, so mm and inch copies of a part agree', () => {
    const mm = aoPresenter(25.4)
    const inch = aoPresenter(1)
    const mmGl = makeFakeGl()
    const inchGl = makeFakeGl()

    mm.render(mmGl.gl, scene, camera)
    inch.render(inchGl.gl, scene, camera)

    const mmRadius = mm.aoPass!.gtaoMaterial.uniforms.radius.value as number
    const inchRadius = inch.aoPass!.gtaoMaterial.uniforms.radius.value as number
    expect(mmRadius / inchRadius).toBeCloseTo(25.4)
    const mmThickness = mm.aoPass!.gtaoMaterial.uniforms.thickness.value as number
    const inchThickness = inch.aoPass!.gtaoMaterial.uniforms.thickness.value as number
    expect(mmThickness / inchThickness).toBeCloseTo(25.4)
    // The falloff is a dimensionless blend weight, not a view distance: scaling
    // it with the radius drives the per-step weight negative and the horizon
    // accumulator into NaN. It stays at the shader default for every scale.
    expect(mm.aoPass!.gtaoMaterial.uniforms.distanceFallOff.value).toBe(1)
    expect(inch.aoPass!.gtaoMaterial.uniforms.distanceFallOff.value).toBe(1)
  })

  it('reuses one pre-pass camera instead of cloning the camera every frame', () => {
    const { gl, calls } = makeFakeGl()
    const presenter = aoPresenter()

    presenter.render(gl, scene, camera)
    presenter.render(gl, scene, camera)

    expect(calls[0].camera).toBe(calls[5].camera)
  })

  it('frees the AO pass when the option turns off and again on dispose', () => {
    const { gl, calls } = makeFakeGl()
    const presenter = aoPresenter()
    presenter.render(gl, scene, camera)
    const pass = presenter.aoPass!
    const disposed = vi.fn()
    pass.aoTarget.addEventListener('dispose', disposed)

    presenter.aoEnabled = false
    presenter.aoActive = false
    presenter.render(gl, scene, camera)

    expect(disposed).toHaveBeenCalledOnce()
    expect(presenter.aoPass).toBeNull()
    expect(aoUniforms.tAO.value).toBe(aoFallbackTexture)
    expect(calls).toHaveLength(7)

    presenter.aoActive = true
    presenter.aoEnabled = true
    presenter.render(gl, scene, camera)
    const rebuilt = vi.fn()
    presenter.aoPass!.gbuffer.addEventListener('dispose', rebuilt)
    presenter.dispose()
    expect(rebuilt).toHaveBeenCalledOnce()
    expect(presenter.aoPass).toBeNull()
    expect(aoUniforms.tAO.value).toBe(aoFallbackTexture)
  })

  it('keeps the pass allocated while a capture frame only skips the stage', () => {
    // Freeing and rebuilding costs three targets and two shader compiles; a
    // thumbnail save must not pay that, and the body must show no occlusion.
    const { gl, calls } = makeFakeGl()
    const presenter = aoPresenter()
    presenter.render(gl, scene, camera)
    const pass = presenter.aoPass!
    const disposed = vi.fn()
    pass.aoTarget.addEventListener('dispose', disposed)

    setAoCapturing(true)
    presenter.render(gl, scene, camera)

    expect(calls.slice(5)).toHaveLength(2)
    expect(presenter.aoPass).toBe(pass)
    expect(disposed).not.toHaveBeenCalled()
    expect(aoUniforms.tAO.value).toBe(aoFallbackTexture)
  })
})
