// @vitest-environment node
//
// Bundle builds run on a throwaway handle table (runEphemeralBuild), never the
// open editor's cross-solve cache. These real-kernel tests pin the three
// consequences:
//   - a bundle build for another part leaves the open part's checkpoints alive,
//     so the next edit of the open part is a clean-prefix reuse;
//   - the ephemeral bundle equals the old solveLocally route (anchors, meshes,
//     colours, finishes, sheets, inch scale);
//   - a WASM trap during a bundle build recovers the module and its cache, and
//     the next open-part solve is a full build, never a crash.
//
// Skips when OCC.js or the Rust solver is absent.

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { loadOcc } from '../occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setSketchSolver, setSketchTopology, resetSketchSolver } from '../features/sketch'
import {
  currentGeneration,
  lastBuildStateForTest,
  persistentTableForTest,
  runEphemeralBuild,
  setOccLoader,
  setSolveLocalsForTest,
  solveLocally,
} from '../solveLocally'
import { handleBundleRequest, handleSolveRequest } from '../worker/solverWorker'
import type { BundleRequest } from '../worker/solverProtocol'
import { startPhaseTiming, stopPhaseTiming } from '../occ/phaseTimer'
import {
  scaleBundleToMillimetres,
  toPartBundle,
  type PartBundle,
} from '../partBundle'
import type { OccModule } from '../occ/occTypes'
import type { PartResult, PartStyleEntry, SketchData } from '@/types/cad'
import { lengthUnitOf, partToAssemblyScale } from '@/utils/lengthUnit'
import { L_DOC, fixedFaceQuery } from '../sheet/__fixtures__/trackedParts'

const oc = await loadOcc()
const solveBytes = loadSolver()

function rectSketch(sketchId: string, w: number, h: number) {
  return {
    id: sketchId, kind: 'sketch' as const, label: 'Rectangle', plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' as const }, { id: 'right', kind: 'line' as const },
      { id: 'top', kind: 'line' as const }, { id: 'left', kind: 'line' as const },
    ],
    initial: { bottom: [0, 0, w, 0], right: [w, 0, w, h], top: [w, h, 0, h], left: [0, h, 0, 0] },
    constraints: [
      { id: 'c1', kind: 'coincident' as const, a: { entity: 'bottom', point: 'end' as const }, b: { entity: 'right', point: 'start' as const } },
      { id: 'c2', kind: 'coincident' as const, a: { entity: 'right', point: 'end' as const }, b: { entity: 'top', point: 'start' as const } },
      { id: 'c3', kind: 'coincident' as const, a: { entity: 'top', point: 'end' as const }, b: { entity: 'left', point: 'start' as const } },
      { id: 'c4', kind: 'coincident' as const, a: { entity: 'left', point: 'end' as const }, b: { entity: 'bottom', point: 'start' as const } },
      { id: 'c5', kind: 'horizontal' as const, target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal' as const, target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical' as const, target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical' as const, target: { entity: 'left' } },
      { id: 'c9', kind: 'length' as const, target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length' as const, target: { entity: 'left' }, value: h },
    ],
  }
}

function extrude(id: string, distance: number, operation = 'new'): Record<string, unknown> {
  return { id, kind: 'extrude', sketch: '$sk1', distance, direction: 'normal', operation }
}

/** A four-feature part: the last feature's distance is the edit in the regression. */
function nativePart(id: string, lastDistance: number): Record<string, unknown> {
  return {
    id,
    features: [
      rectSketch('sk1', 20, 20),
      extrude('ex0', 3),
      extrude('ex1', 4, 'add'),
      extrude('ex2', lastDistance, 'add'),
    ],
  }
}

function cubeDoc(id: string, side: number, unit?: 'inch'): Record<string, unknown> {
  return {
    id,
    ...(unit === 'inch' ? { length_unit: 'inch' } : {}),
    features: [rectSketch('sk1', side, side), extrude('ex1', side)],
  }
}

let nextBundleId = 1
function bundleReq(doc_id: string, content_hash: string, spec: Record<string, unknown>): BundleRequest {
  return { id: nextBundleId++, kind: 'buildBundle', spec: { ...spec, id: doc_id }, doc_id, content_hash }
}

/**
 * A module whose one edge builder traps, so the trap fires inside `build()`
 * while the ephemeral scope and handle table are live rather than while the
 * module promise resolves. `then` stays undefined so the async loader can hand
 * the proxy out as a plain module.
 */
function trappingDuringBuild(): OccModule {
  return new Proxy(oc!, {
    get(target, prop) {
      if (prop === 'BRepBuilderAPI_MakeEdge_3') {
        return function trappingEdge(): never {
          throw new WebAssembly.RuntimeError('memory access out of bounds')
        }
      }
      if (prop === 'then') return undefined
      return Reflect.get(target, prop, target)
    },
  }) as OccModule
}

/** The old solveLocally bundle route, verbatim, as the parity oracle. */
async function legacyBundle(
  doc_id: string,
  content_hash: string,
  spec: Record<string, unknown>,
  files?: ReadonlyMap<string, Uint8Array>,
): Promise<PartBundle> {
  const response = await solveLocally(spec, files ? { files } : undefined)
  if (!response) throw new Error('legacy bundle: OCC unavailable')
  return scaleBundleToMillimetres(
    toPartBundle(
      doc_id,
      content_hash,
      response.bodies as Record<string, PartResult>,
      (spec as { part_style?: Record<string, PartStyleEntry> }).part_style,
      response.sheets,
      response.result as Record<string, SketchData>,
      lengthUnitOf((spec as { length_unit?: unknown }).length_unit),
    ),
    partToAssemblyScale(spec),
  )
}

describe.skipIf(!oc || !solveBytes)('ephemeral bundle builds (real OCC + Rust solver)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes)
    setSketchTopology(loadTopology())
    setSolveLocalsForTest(async () => oc)
  })

  afterAll(() => {
    setSolveLocalsForTest(null)
    setSketchTopology(null)
    resetSketchSolver()
  })

  it('keeps the open part\'s checkpoints across a bundle build of another part', async () => {
    // Worker-level: P solves through the solve handler, Q builds through the
    // bundle handler, then P is edited and solved again. If the bundle build
    // went through solveLocally, the doc-id switch would drop P's cache and
    // the second P solve would rebuild all four features.
    setSolveLocalsForTest(async () => oc)
    const checkpoints: Record<string, unknown>[] = []
    const engine: typeof solveLocally = async (spec, options) => {
      const r = await solveLocally(spec, options)
      if (r) checkpoints.push((r._build_state.checkpoints ?? {}) as Record<string, unknown>)
      return r
    }

    const first = await handleSolveRequest({ id: 1, spec: nativePart('doc-p', 5), options: {} }, engine)
    expect(first.ok).toBe(true)

    const bundled = await handleBundleRequest(bundleReq('doc-q', 'h1', nativePart('doc-q', 5)), runEphemeralBuild)
    expect(bundled.ok).toBe(true)
    expect(bundled.ok && bundled.payload.bodies.length).toBeGreaterThan(0)

    startPhaseTiming()
    const second = await handleSolveRequest({ id: 2, spec: nativePart('doc-p', 9), options: {} }, engine)
    const phases = stopPhaseTiming()
    expect(second.ok).toBe(true)
    // Only the edited feature (ex2) rebuilt; the clean prefix sk1/ex0/ex1 was
    // restored. A full build would have charged four build.feature calls.
    expect(phases.get('build.feature')?.calls ?? 0).toBe(1)
    const [before, after] = checkpoints
    expect(after.sk1).toBe(before.sk1)
    expect(after.ex0).toBe(before.ex0)
    expect(after.ex1).toBe(before.ex1)
    expect(after.ex2).not.toBe(before.ex2)
  }, 120_000)

  it('leaves the open solve table, state and generation untouched', async () => {
    setSolveLocalsForTest(async () => oc)
    const solved = await solveLocally(nativePart('doc-open', 5))
    expect(solved).not.toBeNull()
    const table = persistentTableForTest()
    const state = lastBuildStateForTest()
    const generation = currentGeneration()

    const bundled = await handleBundleRequest(bundleReq('doc-other', 'h1', nativePart('doc-other', 5)), runEphemeralBuild)
    expect(bundled.ok).toBe(true)

    expect(persistentTableForTest()).toBe(table)
    expect(lastBuildStateForTest()).toBe(state)
    expect(currentGeneration()).toBe(generation)
  }, 120_000)

  it('matches the solveLocally bundle for anchors, meshes, colours and sheets', async () => {
    const face = fixedFaceQuery(oc!, L_DOC())
    const sheetDoc = {
      ...L_DOC(),
      id: 'sheet-part',
      features: [
        ...((L_DOC().features as Record<string, unknown>[])),
        {
          id: 'sm1', kind: 'sheet_metal_start', label: 'Convert',
          sheet_metal_start: { fixed_face: face, k_factor: 0.44 },
        },
      ],
    }
    const inchDoc = {
      ...cubeDoc('inch-color', 1, 'inch'),
      part_style: {
        body_ex1: {
          name: 'Imperial',
          color: '#336699',
          finish: { kind: 'fdm', up: 'z' },
        } satisfies PartStyleEntry,
      },
    }
    const importBytes = new Uint8Array(readFileSync(new URL('../occ/__fixtures__/color_solid.step', import.meta.url)))
    const importFiles = new Map([['imp1', importBytes]])
    const importDoc = {
      id: 'import-colored',
      features: [{ id: 'imp1', kind: 'import_step', file_id: 'imp1' }],
    }
    const cases: { name: string; doc: Record<string, unknown>; files?: ReadonlyMap<string, Uint8Array> }[] = [
      { name: 'metric cube', doc: cubeDoc('metric-cube', 25.4) },
      { name: 'inch coloured cube', doc: inchDoc },
      { name: 'tracked sheet', doc: sheetDoc },
      { name: 'imported STEP with file bytes', doc: importDoc, files: importFiles },
    ]

    for (const { name, doc, files } of cases) {
      const docId = `${doc.id as string}-parity`
      const spec = { ...doc, id: docId }
      const res = await handleBundleRequest(bundleReq(docId, `hash-${docId}`, spec), runEphemeralBuild, files)
      expect(res.ok, `${name} ephemeral bundle`).toBe(true)
      if (!res.ok) continue
      const ephemeral = res.payload
      const legacy = await legacyBundle(docId, `hash-${docId}`, spec, files)

      expect(ephemeral, `${name} bundle parity`).toEqual(legacy)
      expect(ephemeral.bodies.length, `${name} bodies`).toBeGreaterThan(0)
      expect(Object.keys(ephemeral.anchors).length, `${name} anchors`).toBeGreaterThan(4)
    }

    // The fixtures really exercise the colour, finish and sheet fields.
    const inchRes = await handleBundleRequest(bundleReq('inch-check', 'h2', { ...inchDoc, id: 'inch-check' }), runEphemeralBuild)
    expect(inchRes.ok).toBe(true)
    if (inchRes.ok) {
      expect(inchRes.payload.bodies[0].color).toBe('#336699')
      expect(inchRes.payload.bodies[0].finish).toEqual({ kind: 'fdm', up: 'z' })
    }
    const sheetRes = await handleBundleRequest(bundleReq('sheet-check', 'h3', { ...sheetDoc, id: 'sheet-check' }), runEphemeralBuild)
    expect(sheetRes.ok).toBe(true)
    if (sheetRes.ok) {
      expect(sheetRes.payload.bodies.some(part => part.sheet !== undefined)).toBe(true)
    }
    const importRes = await handleBundleRequest(
      bundleReq('import-check', 'h4', { ...importDoc, id: 'import-check' }),
      runEphemeralBuild,
      importFiles,
    )
    expect(importRes.ok).toBe(true)
    if (importRes.ok) {
      expect(importRes.payload.bodies[0].color).toBe('#808080')
    }
  }, 240_000)

  it('recovers the module after a trap and the next open-part solve is a full build', async () => {
    setSolveLocalsForTest(async () => oc)
    const solved = await solveLocally(nativePart('doc-trap-open', 5))
    expect(solved).not.toBeNull()

    // The bundle build's first feature traps while the ephemeral scope is
    // live; the retry gets the real module, as a solveLocally retry would.
    let calls = 0
    setOccLoader(async () => {
      calls++
      return calls === 1 ? trappingDuringBuild() : oc
    })

    const bundled = await handleBundleRequest(bundleReq('doc-trap-q', 'h1', nativePart('doc-trap-q', 5)), runEphemeralBuild)
    expect(bundled.ok).toBe(true)
    expect(calls).toBe(2)

    startPhaseTiming()
    const again = await solveLocally(nativePart('doc-trap-open', 5))
    const phases = stopPhaseTiming()
    expect(again).not.toBeNull()
    expect((again!.result as Record<string, { status?: string }>).ex2.status).toBe('ok')
    // The trap discarded the old cache with the module; every feature ran.
    expect(phases.get('build.feature')?.calls ?? 0).toBe(4)
  }, 120_000)

  it('returns a kernel-fault error when the ephemeral build traps twice, then solves open', async () => {
    setSolveLocalsForTest(async () => oc)
    const solved = await solveLocally(nativePart('doc-trap2-open', 5))
    expect(solved).not.toBeNull()

    let calls = 0
    setOccLoader(async () => {
      calls++
      return calls <= 2 ? trappingDuringBuild() : oc
    })

    const bundled = await handleBundleRequest(bundleReq('doc-trap2-q', 'h1', nativePart('doc-trap2-q', 5)), runEphemeralBuild)
    expect(bundled.ok).toBe(false)
    if (!bundled.ok) expect(bundled.error).toMatch(/kernel fault: memory access out of bounds/)
    expect(calls).toBe(2)

    startPhaseTiming()
    const again = await solveLocally(nativePart('doc-trap2-open', 5))
    const phases = stopPhaseTiming()
    expect(again).not.toBeNull()
    expect((again!.result as Record<string, { status?: string }>).ex2.status).toBe('ok')
    expect(phases.get('build.feature')?.calls ?? 0).toBe(4)
  }, 120_000)
})
