// The live scene probe: module state published by the viewport, read by the
// future dev bridge. React-free and three-free so it can be driven and unit
// tested headlessly; the only browser dependency is the DOM handle scan, which
// is skipped when there is no document.

import {
  buildSceneProbe, hitTest, probeAimPoint, probeCamerasEqual,
  type ProbeCamera, type ProbeCanvas, type ProbeHit, type ProbeHitOptions,
  type ProbePickableSource, type ProbePlane, type SceneProbe,
} from './sceneProbe'
import {
  pickAtCssPoint, type PickCanvasSize, type ProbePickHit, type ProbeResolveAll,
} from './probePickAt'
import { scanDomHandles } from './domHandles'

interface ProbeStoreState {
  revision: number
  camera: ProbeCamera | null
  canvas: ProbeCanvas
  sketchPlane: ProbePlane | null
  // One slot per publisher (a sketch, one dimension label, ...); replacing a
  // slot keeps its insertion position, so pickable order is stable across
  // re-registrations.
  sources: Map<string, ReadonlyArray<ProbePickableSource>>
}

function freshState(): ProbeStoreState {
  return {
    revision: 0,
    camera: null,
    canvas: { x: 0, y: 0, width: 0, height: 0 },
    sketchPlane: null,
    sources: new Map(),
  }
}

let state = freshState()

/** Source key builders, so publishers and removers cannot disagree. */
export const probeSourceKeys = {
  sketch: (featureId: string) => `sketch:${featureId}`,
  surface: (featureId: string) => `surface:${featureId}`,
  origin: (selectionId: string) => `origin:${selectionId}`,
  dimensionLabel: (entityKey: string) => `label:${entityKey}`,
  featureHandle: (entityKey: string) => `handle:${entityKey}`,
  // One slot per body per B-rep class: the ID layers register one part per
  // body, so a body's faces replace as one set rather than one slot per face.
  face: (partKey: string) => `face:${partKey}`,
  edge: (partKey: string) => `edge:${partKey}`,
  // A reference curve (the helix) registers beside its body's edges on a layer
  // the section does not clip, and its partKey can coincide with a body's, so
  // it owns a slot of its own.
  referenceEdge: (partKey: string) => `edge:reference:${partKey}`,
  vertex: (partKey: string) => `vertex:${partKey}`,
  plane: (selectionId: string) => `plane:${selectionId}`,
}

function arraysEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function planesEqual(a: ProbePlane | null, b: ProbePlane | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return arraysEqual(a.rotation, b.rotation) && arraysEqual(a.origin, b.origin)
}

/**
 * Publish the camera pose. Equal publishes are no-ops, so a driver polling
 * every frame records only actual changes.
 */
export function publishProbeCamera(camera: ProbeCamera | null): void {
  if (probeCamerasEqual(state.camera, camera)) return
  state.camera = camera
  state.revision++
}

/**
 * Publish the main canvas in CSS pixels: its size and the client coordinates of
 * its top-left corner. `x`/`y` default to the page origin so a caller that only
 * knows a size (a test fixture, an embedded canvas at 0,0) still publishes.
 * Equal publishes are no-ops.
 */
export function publishProbeCanvas(width: number, height: number, x = 0, y = 0): void {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  const canvas = state.canvas
  if (canvas.width === width && canvas.height === height && canvas.x === x && canvas.y === y) return
  state.canvas = { x, y, width, height }
  state.revision++
}

/** Publish which sketch plane the active sketch edits in; equal is a no-op. */
export function publishProbeSketchPlane(plane: ProbePlane | null): void {
  if (planesEqual(state.sketchPlane, plane)) return
  state.sketchPlane = plane
  state.revision++
}

/** Replace one publisher's pickables (a sketch, one label, one handle). */
export function replaceProbeSource(
  sourceKey: string, pickables: ReadonlyArray<ProbePickableSource>,
): void {
  state.sources.set(sourceKey, pickables)
  state.revision++
}

/** Drop one publisher's pickables; a clear of an empty slot is a no-op. */
export function clearProbeSource(sourceKey: string): void {
  if (state.sources.delete(sourceKey)) state.revision++
}

function collectPickables(): ProbePickableSource[] {
  const out: ProbePickableSource[] = []
  for (const pickables of state.sources.values()) out.push(...pickables)
  return out
}

/** The JSON-safe probe snapshot, projected through the current camera. */
export function getSceneProbe(): SceneProbe {
  return buildSceneProbe({
    revision: state.revision,
    camera: state.camera,
    canvas: state.canvas,
    sketchPlane: state.sketchPlane,
    pickables: collectPickables(),
  })
}

/** `hitTest` against the live probe, for the dev bridge and tests. */
export function probeHitTest(x: number, y: number, opts?: ProbeHitOptions): ProbeHit[] {
  return hitTest(getSceneProbe(), x, y, opts)
}

export function getSceneProbeRevision(): number {
  return state.revision
}

/**
 * The viewport's answer to "what would a click at this point resolve": the real
 * resolver, bound to the live ID target, measuring the canvas it is asking
 * about. Registered by the viewport driver (the probe store itself holds no GL
 * and no renderer), read through `probePickAt`.
 */
export interface ProbePickResolver {
  measure: () => PickCanvasSize
  resolveAll: ProbeResolveAll
}

let pickResolver: ProbePickResolver | null = null

/**
 * Install (or clear) the pick resolver. Returns an uninstall that only clears
 * the slot while it still holds this resolver, so a stale unmount cannot delete
 * its successor's.
 */
export function setProbePickResolver(resolver: ProbePickResolver | null): () => void {
  pickResolver = resolver
  return () => {
    if (pickResolver === resolver) pickResolver = null
  }
}

/**
 * The ordered hits a click at this canvas-relative CSS point would resolve, or
 * null when there is no live pick pipeline to ask.
 */
export function probePickAt(x: number, y: number): ProbePickHit[] | null {
  const resolver = pickResolver
  if (!resolver) return null
  return pickAtCssPoint({ x, y }, resolver.measure(), resolver.resolveAll)
}

export interface ProbeHandle {
  kind: 'gl' | 'dom'
  // GL: the per-primitive pickKey. DOM: the data-oversolved-handle value.
  handle: string
  entityKey?: string
  layer?: string
  screenPoints?: [number, number][]
  // DOM only: client rect [x, y, width, height] in CSS pixels.
  rect?: [number, number, number, number]
  // Where to press to hit this handle, in canvas-relative CSS pixels: a GL
  // mark's aim (point, polyline midpoint, polygon centroid) or a DOM rect's
  // centre. Absent when the handle projected nothing.
  aim?: [number, number]
}

/**
 * Every named hit target: the GL pickables from the probe plus the DOM
 * controls the attribute scan finds. `prefix` filters both by handle id.
 */
export function getSceneHandles(prefix?: string): ProbeHandle[] {
  const matches = (handle: string) => prefix === undefined || handle.startsWith(prefix)
  const out: ProbeHandle[] = []
  for (const pickable of getSceneProbe().pickables) {
    if (!matches(pickable.pickKey)) continue
    const aim = probeAimPoint(pickable.kind, pickable.screenPoints)
    out.push({
      kind: 'gl',
      handle: pickable.pickKey,
      entityKey: pickable.entityKey,
      layer: pickable.layer,
      screenPoints: pickable.screenPoints,
      ...(aim ? { aim } : {}),
    })
  }
  if (typeof document !== 'undefined') {
    for (const dom of scanDomHandles(document)) {
      if (!matches(dom.handle)) continue
      const [x, y, width, height] = dom.rect
      out.push({
        kind: 'dom',
        handle: dom.handle,
        rect: dom.rect,
        aim: [x + width / 2, y + height / 2],
      })
    }
  }
  return out
}

/** Test seam: forget everything published so far. */
export function resetSceneProbeStore(): void {
  state = freshState()
  pickResolver = null
}
