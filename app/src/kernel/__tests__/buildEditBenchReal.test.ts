// @vitest-environment node
//
// Where one edit's rebuild goes. Every phase `build()` charges through
// occ/phaseTimer.ts is reported for a cold solve, for touching each feature of
// the document (an incremental re-solve with the previous state as its clean
// prefix), and for a second keystroke on that feature's editor. The reply is
// packed by the real Worker handler, so `wire.pack` is in the table too.
//
// The editor sweep mirrors production's `computePickBoundary`
// (pages/useEditFeature.ts): a sketch or plane feature's editor builds no pick
// world, so its editor rows are the plain edit cost, and the boundary is the
// feature's index among the non-builtin features. The second keystroke appends a
// different label suffix, so it is a distinct edit whose dirty tail still starts
// at k; re-solving the same edited spec instead would be a fully-clean rebuild.
//
// The sketch sweep mirrors the sketch editor's rollback slice instead: enter
// the slice, two keystrokes inside it, then OK on the full document. That is the
// path a projection takes, and the row that shows a heavy document's downstream
// rebuild cost.
//
// Log-only, like stepImportBenchReal.test.ts: a wall-clock threshold would flake
// on a contended box. It runs nothing unless BUILD_BENCH is set (the gate is
// read before loadOcc, so `just app` never compiles OCC for it):
//
//   cd app && BUILD_BENCH=1 npx vitest run src/kernel/__tests__/buildEditBenchReal.test.ts
//
// BUILD_BENCH_DOCS takes a comma-separated list of project-relative part
// documents (YAML) in addition to the regression corpus, for a user's own heavy
// part: copy it under tmp/bench-build/ and pass e.g.
// BUILD_BENCH_DOCS=tmp/bench-build/heavy.yaml. A missing path is logged and
// skipped. Import features have no bytes here, so a document that imports a STEP
// reports that feature as an exception; the phases around it are still timed.
//
// BUILD_BENCH_ONLY skips the corpus and runs only the BUILD_BENCH_DOCS files.
// BUILD_BENCH_SWEEP selects the sweep: `edit` is the per-feature editor sweep
// (the default document sweep), `sketch` is the sketch-editor sweep below, and
// `all` (the default) runs both. The sketch sweep is the one that reproduces the
// projection path: a sketch's editor builds a rollback slice, and only OK
// commits it to the full document.
//
// `apply tris` is the main-thread side the Worker cannot see: the triangles in
// `bodies` plus `pick_bodies` of that reply, which is what Part3D rebuilds.

import { existsSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { beforeAll, afterAll, describe, it, expect } from 'vitest'
import { loadOcc } from '../occ/loadOcc'
import { solveLocally, setSolveLocalsForTest } from '../solveLocally'
import { setSketchSolver, resetSketchSolver } from '../features/sketch'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { startPhaseTiming, stopPhaseTiming, type PhaseTotal } from '../occ/phaseTimer'
import { handleSolveRequest } from '../worker/solverWorker'
import { labelAppendEdit, labelAppendSweepIndices, type BenchFeature } from '../builderTestUtils'
import { listRegressionCases } from '@/regressions/corpus'
import { partExportSpec, partSpecFromText } from '@/utils/partExport'
import { BUILTIN_FEATURE_IDS } from '@/utils/builtins'
import { yieldToEventLoop } from '@/testing/yieldToEventLoop'
import type { SolveRequest, SolveRequestOptions } from '../worker/solverProtocol'

// The gate is read first so collection never compiles OCC for `just app`.
const enabled = !!process.env.BUILD_BENCH
const oc = enabled ? await loadOcc() : null
const solveBytes = enabled ? loadSolver() : null

const REPO_ROOT = resolve(__dirname, '../../../..')

// The corpus is the shipped case set; a user's own document is passed with
// BUILD_BENCH_DOCS. ONLY turns the corpus off so one heavy file can be measured
// without the rest of the corpus's cost.
const ONLY = !!process.env.BUILD_BENCH_ONLY
const SWEEP = process.env.BUILD_BENCH_SWEEP ?? 'all'
const KNOWN_SWEEPS = ['all', 'edit', 'sketch'] as const
if (enabled && !(KNOWN_SWEEPS as readonly string[]).includes(SWEEP)) {
  throw new Error(`BUILD_BENCH_SWEEP=${SWEEP}: expected one of ${KNOWN_SWEEPS.join(', ')}`)
}
const SWEEP_EDIT = SWEEP === 'all' || SWEEP === 'edit'
const SWEEP_SKETCH = SWEEP === 'all' || SWEEP === 'sketch'

interface BenchDoc {
  name: string
  spec: Record<string, unknown>
  // The corpus directory, so a failing run names its case instead of its basename.
  label?: string
}

function corpusDocs(): BenchDoc[] {
  const docs: BenchDoc[] = []
  for (const regressionCase of listRegressionCases()) {
    // Production strips the display-only builtins before the worker sees the
    // document, so the sweep measures the same feature list as the app.
    const spec = partExportSpec(partSpecFromText(regressionCase.recipe))
    // A stable per-document id keeps the engine's cross-solve cache on one doc
    // for a whole sweep and drops it when the next one starts.
    spec.id = `bench-${regressionCase.name}`
    docs.push({ name: regressionCase.name, spec, label: `regressions/${regressionCase.name}` })
  }
  return docs
}

function envDocs(): BenchDoc[] {
  const paths = (process.env.BUILD_BENCH_DOCS ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
  const docs: BenchDoc[] = []
  for (const rel of paths) {
    const path = join(REPO_ROOT, rel)
    if (!existsSync(path)) {
      console.log(`[build bench] BUILD_BENCH_DOCS: ${rel} is missing; skipped`)
      continue
    }
    const spec = partExportSpec(partSpecFromText(readFileSync(path, 'utf8')))
    spec.id = `bench-${basename(rel)}`
    docs.push({ name: basename(rel), spec, label: rel })
  }
  return docs
}

const documents = enabled ? [...(ONLY ? [] : corpusDocs()), ...envDocs()] : []
if (enabled && ONLY && documents.length === 0) {
  console.log('[build bench] BUILD_BENCH_ONLY is set but BUILD_BENCH_DOCS named no readable document')
}

let nextRequestId = 1

interface Run {
  totalMs: number
  phases: Map<string, PhaseTotal>
  partCount: number
  faces: number
  triangles: number
  pickPartCount: number
  pickTriangles: number
  slowFeature: { id: string; kind: string; ms: number } | null
}

/** The slowest feature of the solve, with its kind, from the per-feature solve_ms. */
function slowestFeature(
  spec: Record<string, unknown>,
  result: Record<string, unknown>,
): { id: string; kind: string; ms: number } | null {
  const kinds = new Map<string, string>()
  for (const feature of (spec.features ?? []) as Array<Record<string, unknown>>) {
    kinds.set(String(feature.id ?? ''), String(feature.kind ?? ''))
  }
  let slowest: { id: string; kind: string; ms: number } | null = null
  for (const [id, row] of Object.entries(result)) {
    const ms = (row as { solve_ms?: unknown } | null)?.solve_ms
    if (typeof ms !== 'number') continue
    if (slowest === null || ms > slowest.ms) slowest = { id, kind: kinds.get(id) ?? '', ms }
  }
  return slowest
}

function trianglesOf(mesh: Record<string, unknown>): number {
  const faces = mesh.faces
  if (faces === undefined || faces === null) return 0
  // The Worker packs a tuple mesh to a flat Uint32Array (three indices each)
  // and leaves the tuples alone if it could not pack them.
  const list = faces as ArrayLike<unknown>
  return ArrayBuffer.isView(faces) ? Math.floor(list.length / 3) : list.length
}

function countParts(parts: Record<string, unknown>): { partCount: number; faces: number; triangles: number } {
  let partCount = 0
  let faces = 0
  let triangles = 0
  for (const part of Object.values(parts)) {
    const mesh = (part as { mesh?: Record<string, unknown> }).mesh
    if (!mesh) continue
    const faceData = mesh.face_data
    partCount += 1
    faces += Array.isArray(faceData) ? faceData.length : 0
    triangles += trianglesOf(mesh)
  }
  return { partCount, faces, triangles }
}

/** One solve through the real Worker handler, charged from solve to packed reply. */
async function run(label: string, spec: Record<string, unknown>, options: SolveRequestOptions): Promise<Run> {
  // The kernel is synchronous WASM behind async signatures; hand the event
  // loop a macrotask between builds so the stall watchdog sees live turns.
  await yieldToEventLoop()
  const req: SolveRequest = { id: nextRequestId++, spec, options }
  startPhaseTiming()
  const start = performance.now()
  const reply = await handleSolveRequest(req, solveLocally)
  const totalMs = performance.now() - start
  const phases = stopPhaseTiming()
  if (!reply.ok) throw new Error(`[build bench] ${label}: ${reply.error}`)
  if (!reply.payload) throw new Error(`[build bench] ${label}: OCC.js is unavailable`)
  const partCount = countParts(reply.payload.bodies)
  const pick = countParts(reply.payload.pick_bodies ?? {})
  return {
    totalMs,
    phases,
    ...partCount,
    pickPartCount: pick.partCount,
    pickTriangles: pick.triangles,
    slowFeature: slowestFeature(spec, reply.payload.result),
  }
}

// The report rows, in the order a build runs them: the solve loop, the final
// render, the post-loop checkpoint registration, the pick world, then the
// Worker's pack. The nested render.* and meta.* phases follow after, in
// first-seen order.
const PHASES = [
  'build.restore.repo',
  'build.restore.copy',
  'build.feature',
  'build.register',
  'build.checkpoint',
  'build.render',
  'build.cpRegister',
  'build.pick',
  'wire.pack',
]

function phaseRows(phases: Map<string, PhaseTotal>): Array<[string, PhaseTotal]> {
  const rows: Array<[string, PhaseTotal]> = []
  for (const name of PHASES) {
    const total = phases.get(name)
    if (total) rows.push([name, total])
  }
  for (const [name, total] of phases) {
    if (!PHASES.includes(name)) rows.push([name, total])
  }
  return rows
}

function report(label: string, run: Run): void {
  const slow = run.slowFeature
    ? `  slowest ${run.slowFeature.kind} ${run.slowFeature.id} ${run.slowFeature.ms.toFixed(1)} ms`
    : ''
  const lines = [
    `${label}  total ${run.totalMs.toFixed(0)} ms  bodies ${run.partCount}  faces ${run.faces}  ` +
    `triangles ${run.triangles}  apply tris ${run.triangles + run.pickTriangles}${slow}`,
  ]
  for (const [name, total] of phaseRows(run.phases)) {
    const share = run.totalMs > 0 ? ((100 * total.ms) / run.totalMs).toFixed(1) : '0.0'
    lines.push(
      `  ${name.padEnd(20)} ${total.ms.toFixed(1).padStart(8)} ms  ` +
      `${share.padStart(5)} %  ${String(total.calls).padStart(4)} calls`,
    )
  }
  console.log(lines.join('\n'))
}

/** Feature kinds whose editor has no "before" world (`computePickBoundary`). */
const SKETCH_KINDS = new Set(['sketch', 'plane'])

/**
 * `computePickBoundary` (`app/src/pages/useEditFeature.ts`): a sketch or
 * plane feature's editor has no "before" world, and the boundary is the
 * feature's index among the non-builtin features.
 */
function productionPickBoundary(
  features: ReadonlyArray<Record<string, unknown>>,
  index: number,
): number | null {
  const feature = features[index]
  if (!feature || SKETCH_KINDS.has(String(feature.kind ?? ''))) return null
  const nonBuiltins = features.filter((f) => !BUILTIN_FEATURE_IDS.has(String(f.id ?? '')))
  const boundary = nonBuiltins.indexOf(feature)
  return boundary >= 0 ? boundary : null
}

/**
 * The edit only measures feature k if the build really started there: the clean
 * prefix was restored (k > 0) and `build.feature` ran for exactly the dirty tail
 * (suppressed features checkpoint without solving).
 */
function expectEditStartedAt(
  label: string,
  run: Run,
  k: number,
  expectedDirtyTail: number,
  checkRestore = true,
): void {
  if (checkRestore) {
    const restore = run.phases.get('build.restore.repo')?.calls ?? 0
    expect(restore, `${label}: the clean prefix was not restored`).toBe(k > 0 ? 1 : 0)
  }
  const solved = run.phases.get('build.feature')?.calls ?? 0
  expect(solved, `${label}: build.feature was not the dirty tail`).toBe(expectedDirtyTail)
}

function dirtyTailLength(features: ReadonlyArray<Record<string, unknown>>, k: number): number {
  return features.slice(k).filter((feature) => !feature.suppressed).length
}

async function sweepDocument(doc: BenchDoc): Promise<void> {
  const baseFeatures = (doc.spec.features ?? []) as Array<BenchFeature>
  const count = baseFeatures.length
  const indices = labelAppendSweepIndices(baseFeatures)

  const first = await run(`${doc.name} cold`, doc.spec, { bypassCache: true })
  const steady = await run(`${doc.name} cold repeat`, doc.spec, { bypassCache: true })
  console.log(
    `\n[${doc.name}] ${count} features, ${steady.partCount} bodies, ` +
    `${steady.faces} faces, ${steady.triangles} triangles`,
  )
  report('cold', first)
  report('cold repeat', steady)

  if (SWEEP_EDIT) {
    // Every edit starts from the base the previous pass left. The edit evicted the
    // base's tail, so the un-edit after it restores the clean prefix and rebuilds
    // only that tail from the base spec; a bypass build instead would release the
    // whole state and rebuild every feature, not just the tail.
    for (const k of indices) {
      const fid = String(baseFeatures[k]?.id ?? k)
      const edited = { ...doc.spec, features: labelAppendEdit(baseFeatures, k) }
      const edit = await run(`${doc.name} edit ${k}`, edited, {})
      expectEditStartedAt(`edit ${k}`, edit, k, dirtyTailLength(baseFeatures, k))
      report(`edit ${k} (${fid})`, edit)
      await run(`${doc.name} base after edit ${k}`, doc.spec, {})
    }

    for (const k of indices) {
      const fid = String(baseFeatures[k]?.id ?? k)
      const boundary = productionPickBoundary(baseFeatures, k)
      const firstEdit = { ...doc.spec, features: labelAppendEdit(baseFeatures, k, 'bench one') }
      const secondEdit = { ...doc.spec, features: labelAppendEdit(baseFeatures, k, 'bench two') }
      const firstRun = await run(`${doc.name} editor ${k} first`, firstEdit,
        boundary === null ? {} : { pickBoundary: boundary })
      const secondRun = await run(`${doc.name} editor ${k} second`, secondEdit,
        boundary === null ? {} : { pickBoundary: boundary })
      expectEditStartedAt(`editor ${k} first`, firstRun, k, dirtyTailLength(baseFeatures, k))
      expectEditStartedAt(`editor ${k} second`, secondRun, k, dirtyTailLength(baseFeatures, k))
      if (boundary !== null && boundary > 0) {
        // The first keystroke meshes the pick world; the second serves the mesh
        // the first cached on the boundary checkpoint, when there is one to serve.
        expect(firstRun.phases.get('build.pick')?.calls ?? 0, `editor ${k}: no pick pass`).toBe(1)
        if (firstRun.pickPartCount > 0) {
          expect(secondRun.phases.get('build.pick')?.calls ?? 0,
            `editor ${k}: the second keystroke re-meshed the pick world`).toBe(0)
        }
      }
      report(`editor ${k} (${fid}) first`, firstRun)
      report(`editor ${k} (${fid}) second`, secondRun)
      await run(`${doc.name} base after editor ${k}`, doc.spec, {})
    }
  }

  if (SWEEP_SKETCH) await sweepSketchEditor(doc, baseFeatures)
}

/**
 * The sketch editor's own path (the one the projection report measured): for
 * each sketch, enter its edit (a rollback slice with no pick world), make two
 * distinct keystrokes there, then commit with the full document. The slice rows
 * are the ones that reproduce "a projection is one solve of the slice": the
 * enter restores the clean prefix and meshes once, and each keystroke solves
 * exactly one feature, the sketch.
 *
 * The base-document row after each commit is the sweep's own undo: the commit
 * leaves the edited sketch in the checkpoints, and the next sketch's slice would
 * otherwise start dirty before that sketch. It is a bookkeeping row, not a user
 * gesture.
 */
async function sweepSketchEditor(
  doc: BenchDoc,
  baseFeatures: Array<BenchFeature>,
): Promise<void> {
  const sketchIndices = baseFeatures
    .map((feature, index) => ({ feature, index }))
    .filter(({ feature }) => feature.kind === 'sketch' && feature.suppressed !== true)
    .map(({ index }) => index)
  if (sketchIndices.length === 0) {
    console.log(`[${doc.name}] sketch sweep: no sketch features`)
    return
  }
  console.log(`\n[${doc.name}] sketch sweep: ${sketchIndices.length} sketch edit(s)`)

  for (const k of sketchIndices) {
    const fid = String(baseFeatures[k]?.id ?? k)
    // Production's enter payload (useSolver.reSolve): the authored features up
    // to and including the sketch, builtins dropped, the adjusted rollback and
    // the preview flag. A sketch's editor has no pick world, so no boundary.
    const slice = baseFeatures.slice(0, k + 1).filter((feature) => !BUILTIN_FEATURE_IDS.has(String(feature.id)))
    const sliceLength = slice.length
    const sliceSpec = {
      ...doc.spec,
      features: slice,
      rollback_position: sliceLength,
      is_preview: true,
    }
    const enter = await run(`${doc.name} sketch ${k} enter`, sliceSpec, { rollbackPosition: sliceLength })
    // Entering is a restore plus a render: the slice's clean prefix is reused,
    // so no feature is solved. The one dirty feature appears on a keystroke.
    expect(enter.phases.get('build.feature')?.calls ?? 0,
      `sketch ${k} enter: a feature was solved before any edit`).toBe(0)
    expect(enter.phases.get('build.pick')?.calls ?? 0,
      `sketch ${k} enter: a sketch editor has no pick world`).toBe(0)
    report(`sketch ${k} (${fid}) enter`, enter)

    const firstEdit = { ...sliceSpec, features: labelAppendEdit(slice, sliceLength - 1, 'bench one') }
    const secondEdit = { ...sliceSpec, features: labelAppendEdit(slice, sliceLength - 1, 'bench two') }
    const firstRun = await run(`${doc.name} sketch ${k} keystroke 1`, firstEdit, { rollbackPosition: sliceLength })
    const secondRun = await run(`${doc.name} sketch ${k} keystroke 2`, secondEdit, { rollbackPosition: sliceLength })
    // The edit only measures the sketch if the slice really started there: the
    // clean prefix was restored and the dirty tail is exactly the one sketch.
    expectEditStartedAt(`sketch ${k} keystroke 1`, firstRun, sliceLength - 1, 1)
    expectEditStartedAt(`sketch ${k} keystroke 2`, secondRun, sliceLength - 1, 1)
    report(`sketch ${k} (${fid}) keystroke 1`, firstRun)
    report(`sketch ${k} (${fid}) keystroke 2`, secondRun)

    // OK: commit the second keystroke and rebuild downstream (no rollback, no
    // boundary). The edit sits at the sketch's authored index in the full doc.
    const committed = { ...doc.spec, features: labelAppendEdit(baseFeatures, k, 'bench two') }
    const ok = await run(`${doc.name} sketch ${k} ok`, committed, {})
    // The commit reuses the keystroke's own checkpoint (same spec), so the solve
    // starts one feature after the sketch and rebuilds the rest of the document.
    expectEditStartedAt(`sketch ${k} ok`, ok, k + 1, dirtyTailLength(baseFeatures, k + 1))
    report(`sketch ${k} (${fid}) ok`, ok)

    await run(`${doc.name} base after sketch ${k}`, doc.spec, {})
  }
}

describe.runIf(enabled)('build bench provisioning', () => {
  it('has OCC.js and the node solver build when BUILD_BENCH is set', () => {
    expect(oc, 'BUILD_BENCH=1 but OCC.js is absent - run `npm run occ:install`').toBeTruthy()
    expect(solveBytes, 'BUILD_BENCH=1 but the node solver build is absent - run `just wasm`').toBeTruthy()
  })
})

describe.skipIf(!oc || !solveBytes || !enabled)('build edit bench (real OCC + Rust solver, log-only)', () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes)
    setSolveLocalsForTest(async () => oc)
  })
  afterAll(() => {
    setSolveLocalsForTest(null)
    resetSketchSolver()
  })

  for (const doc of documents) {
    it(doc.label ?? doc.name, async () => {
      await sweepDocument(doc)
    }, 1_800_000)
  }
})
