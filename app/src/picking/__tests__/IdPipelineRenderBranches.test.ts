// The IdPipeline branches the layering and async-ordering suites do not reach:
// resize delegation, the per-layer z-policy depth-clear switch, onBeforeRender
// threading, the inert-layer skip, resolveAllSync guarding on a dirty target,
// the sub-read buffer growth check, and a dispose racing a scheduled async read.
import { describe, it, expect, vi } from 'vitest'
import * as THREE from 'three'
import { IdPipeline, SKETCH_VERTEX_LAYER_NAME } from '../IdPipeline'
import type { FaceIdLayer } from '../FaceIdLayer'
import { IdImage } from './pickCanvasHarness'

function registerFace(layer: FaceIdLayer, key: string): void {
  layer.registerPart({
    partKey: key,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    triangleToFace: new Uint32Array([0]),
    faceQueries: ['face@q'],
  })
}

function countingRenderer(): {
  renderer: THREE.WebGLRenderer
  clearDepthCalls: () => number
  rendered: THREE.Scene[]
} {
  let clearDepthCalls = 0
  const rendered: THREE.Scene[] = []
  const renderer = {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    autoClear: true,
    getClearColor: () => {},
    getClearAlpha: () => 0,
    setClearColor: () => {},
    clear: () => {},
    clearDepth: () => { clearDepthCalls++ },
    render: (scene: THREE.Scene) => { rendered.push(scene) },
  } as unknown as THREE.WebGLRenderer
  return { renderer, clearDepthCalls: () => clearDepthCalls, rendered }
}

interface RenderEvent {
  kind: 'render' | 'clearDepth'
  scene?: THREE.Scene
  material?: THREE.Material | null
}

/** Records the drawn scene (and the material it was drawn with) and every
 *  clearDepth, in call order, so the restore pass can be asserted by position
 *  rather than only by count. */
function recordingRenderer(): { renderer: THREE.WebGLRenderer; events: RenderEvent[] } {
  const events: RenderEvent[] = []
  const renderer = {
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    autoClear: true,
    getClearColor: () => {},
    getClearAlpha: () => 0,
    setClearColor: () => {},
    clear: () => {},
    clearDepth: () => { events.push({ kind: 'clearDepth' }) },
    render: (scene: THREE.Scene) => {
      const first = scene.children[0] as THREE.Mesh | undefined
      events.push({ kind: 'render', scene, material: (first?.material as THREE.Material | undefined) ?? null })
    },
  } as unknown as THREE.WebGLRenderer
  return { renderer, events }
}

function renderLabels(events: RenderEvent[], p: IdPipeline): string[] {
  return events.map(e => {
    if (e.kind === 'clearDepth') return 'clearDepth'
    if (e.scene === p.faceLayer.scene) return 'face'
    if (e.scene === p.sketchSurfaceLayer.scene) return 'surface'
    if (e.scene === p.edgeLayer.scene) return 'edge'
    if (e.scene === p.vertexLayer.scene) return 'vertex'
    return 'other'
  })
}

function registerEdge(p: IdPipeline): void {
  p.edgeLayer.registerPart({
    partKey: 'edge',
    segmentPositions: new Float32Array([0, 0, 0, 1, 0, 0]),
    segmentToEdge: new Uint32Array([0]),
    edgeQueries: ['edge@q'],
  })
}

function registerVertex(p: IdPipeline): void {
  p.vertexLayer.registerPart({ partKey: 'v', vertices: [[0, 0, 0]], vertexQueries: ['vtx@q'] })
}

describe('IdPipeline.resize', () => {
  it('resizes the target and re-marks it dirty so the next pick re-renders', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    p.target.markClean()
    expect(p.isDirty()).toBe(false)

    p.resize(48, 24)

    expect(p.target.getWidth()).toBe(48)
    expect(p.target.getHeight()).toBe(24)
    expect(p.isDirty()).toBe(true)
    p.dispose()
  })
})

describe('IdPipeline.render z-policy', () => {
  it('clears depth for the area restore, a later clear-then-fresh layer and a no-depth layer', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    registerFace(p.faceLayer, 'face')
    p.vertexLayer.registerPart({ partKey: 'v', vertices: [[0, 0, 0]], vertexQueries: ['vtx@q'] })
    registerFace(p.sketchSurfaceLayer, 'surface')
    p.sketchEntityLayer.registerPart({
      partKey: 'e',
      segmentPositions: new Float32Array([0, 0, 0, 1, 0, 0]),
      segmentToEdge: new Uint32Array([0]),
      edgeQueries: ['entity@q'],
    })
    p.originLayer.registerPart({ partKey: 'o', vertices: [[0, 0, 0]], vertexQueries: ['origin@q'] })

    const { renderer, clearDepthCalls, rendered } = countingRenderer()
    p.markDirty()
    p.render(renderer, new THREE.Camera())

    // face is first (its clear-then-fresh needs no explicit clear), the
    // sketchSurface reuses the face depth and writes its own, then the vertex
    // layer triggers the face-depth restore: one clearDepth plus a depth-only
    // face redraw. sketchEntity is a later clear-then-fresh and origin is
    // no-depth, so two more clears. Renders: face, surface, face depth, vertex,
    // sketchEntity, origin.
    expect(clearDepthCalls()).toBe(3)
    expect(rendered).toHaveLength(6)
    expect(p.isDirty()).toBe(false)
    p.dispose()
  })

  it('threads its pixel ratio and target size into each layer onBeforeRender', () => {
    const p = new IdPipeline({ width: 32, height: 32, pixelRatio: 2 })
    p.vertexLayer.registerPart({ partKey: 'v', vertices: [[0, 0, 0]], vertexQueries: ['vtx@q'] })

    const { renderer } = countingRenderer()
    p.markDirty()
    p.render(renderer, new THREE.Camera())

    const mat = (p.vertexLayer.scene.children[0] as THREE.Mesh).material as THREE.ShaderMaterial
    expect(mat.uniforms.uViewportHeight.value).toBe(32)
    // A 3px cube at DPR 2 becomes an odd 5 device px, half extent 2.5.
    expect(mat.uniforms.uHalfPixels.value).toBe(2.5)
    p.dispose()
  })
})

describe('IdPipeline.render face-depth restore', () => {
  it('redraws the face depth between an area pass and the edge pass', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    registerFace(p.faceLayer, 'face')
    registerFace(p.sketchSurfaceLayer, 'surface')
    registerEdge(p)

    const { renderer, events } = recordingRenderer()
    p.markDirty()
    p.render(renderer, new THREE.Camera())

    // The area writes depth so two areas order by depth, then the pipeline puts
    // the face-only depth back before the edge tests against it.
    expect(renderLabels(events, p)).toEqual(['face', 'surface', 'clearDepth', 'face', 'edge'])

    const depthDraw = events[3]
    expect(depthDraw.kind).toBe('render')
    const depthMaterial = depthDraw.material as THREE.ShaderMaterial
    // The face material's polygon offset and clipping, without colour: it must
    // write the same depth the face IDs did, not paint over the area.
    expect(depthMaterial.colorWrite).toBe(false)
    expect(depthMaterial.polygonOffset).toBe(true)
    expect(depthMaterial.polygonOffsetFactor).toBe(1)
    expect(depthMaterial.polygonOffsetUnits).toBe(1)
    expect(depthMaterial.clipping).toBe(true)
    expect(depthMaterial.vertexShader).toContain('vColor = color')

    // The regular face pass wrote colour.
    expect((events[0].material as THREE.ShaderMaterial).colorWrite).toBe(true)
    p.dispose()
  })

  it('runs no restore when no area is registered', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    registerFace(p.faceLayer, 'face')
    registerEdge(p)

    const { renderer, events } = recordingRenderer()
    p.markDirty()
    p.render(renderer, new THREE.Camera())

    // Identical to the pre-area pass list: no clearDepth, no face redraw.
    expect(renderLabels(events, p)).toEqual(['face', 'edge'])
    p.dispose()
  })

  it('runs no restore when an area drew but no depth-testing body follows', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    registerFace(p.faceLayer, 'face')
    registerFace(p.sketchSurfaceLayer, 'surface')

    const { renderer, events } = recordingRenderer()
    p.markDirty()
    p.render(renderer, new THREE.Camera())

    expect(renderLabels(events, p)).toEqual(['face', 'surface'])
    p.dispose()
  })

  it('keeps face occlusion: a face in front still culls the edge and vertex behind it', () => {
    // The B-rep ID materials keep depthTest on. The restore pass is the last
    // depth write before the edge/vertex passes, so a face still culls what
    // lies behind it; only the area is taken out of that depth.
    const p = new IdPipeline({ width: 32, height: 32 })
    registerFace(p.faceLayer, 'face')
    registerFace(p.sketchSurfaceLayer, 'surface')
    registerEdge(p)
    registerVertex(p)

    const { renderer, events } = recordingRenderer()
    p.markDirty()
    p.render(renderer, new THREE.Camera())

    expect(renderLabels(events, p)).toEqual(['face', 'surface', 'clearDepth', 'face', 'edge', 'vertex'])
    // No area render between the last face draw and the edge/vertex passes.
    const lastFace = renderLabels(events, p).lastIndexOf('face')
    const edgeAt = renderLabels(events, p).indexOf('edge')
    expect(edgeAt).toBeGreaterThan(lastFace)
    expect(renderLabels(events, p).slice(lastFace, edgeAt)).toEqual(['face'])

    const edgeMaterial = (p.edgeLayer.scene.children[0] as THREE.LineSegments)
      .material as THREE.ShaderMaterial
    expect(edgeMaterial.depthTest).toBe(true)
    const vertexMaterial = (p.vertexLayer.scene.children[0] as THREE.Mesh)
      .material as THREE.ShaderMaterial
    expect(vertexMaterial.depthTest).toBe(true)
    p.dispose()
  })
})

describe('IdPipeline.resolveAllSync', () => {
  it('returns no candidates for a dirty target without touching the renderer', () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    const renderer = new Proxy({}, {
      get() { throw new Error('renderer must not be read from a dirty target') },
    }) as unknown as THREE.WebGLRenderer
    expect(p.resolveAllSync(renderer, { x: 1, y: 1 })).toEqual([])
    p.dispose()
  })

  it('returns the candidates for a clean target', () => {
    const image = new IdImage(32, 32)
    const p = new IdPipeline({ width: 32, height: 32 })
    p.target.markClean()
    const id = p.registry.allocate(SKETCH_VERTEX_LAYER_NAME, 'v')
    image.mark(16, 16, id)

    const hits = p.resolveAllSync(image.renderer(), { x: 16.5, y: 16.5 })
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ id, layer: SKETCH_VERTEX_LAYER_NAME, entityKey: 'v' })
    p.dispose()
  })
})

describe('IdPipeline.readWindow buffer growth', () => {
  it('grows the sub-read scratch when the configured window exceeds the default cap', () => {
    const SIZE = 200
    const image = new IdImage(SIZE, SIZE)
    const p = new IdPipeline({ width: SIZE, height: SIZE, windowSize: 400 })
    p.target.markClean()
    const id = p.registry.allocate(SKETCH_VERTEX_LAYER_NAME, 'v')
    image.mark(SIZE / 2, SIZE / 2, id)

    const renderer = image.renderer()
    const spy = vi.spyOn(renderer, 'readRenderTargetPixels')
    expect(p.resolveSync(renderer, { x: SIZE / 2 + 0.5, y: SIZE / 2 + 0.5 })).not.toBeNull()

    // The read covers the whole 200x200 target (160000 bytes), past the
    // pre-sized default scratch, so the output view's backing buffer grew.
    const out = spy.mock.calls[0][5] as Uint8Array
    expect(out.buffer.byteLength).toBe(SIZE * SIZE * 4)
    p.dispose()
  })
})

describe('IdPipeline.dispose race', () => {
  it('a read scheduled before dispose does not run after it', async () => {
    const p = new IdPipeline({ width: 32, height: 32 })
    let reads = 0
    p.resolveSync = (() => {
      reads++
      return { id: 1, layer: 'face', entityKey: 'k', distancePx: 0 }
    }) as unknown as typeof p.resolveSync

    const renderer = {} as unknown as THREE.WebGLRenderer
    const promise = p.resolveAsync(renderer, { x: 1, y: 1 })
    // Let the first microtask promote the query and schedule the deferred read.
    await Promise.resolve()
    p.dispose()

    await expect(promise).resolves.toBeNull()
    expect(reads).toBe(0)
  })
})
