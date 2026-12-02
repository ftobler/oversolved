// @vitest-environment node
//
// Phase 0 of `doc-core-part`: one `move_vertex` drag frame through the real
// command path on the main thread. The path is the production one: DragTool's
// pointer-up handler builds the mutation with `computeDragMutation` (reading
// the last drag-frame solve from its registry), and the mutation lands through
// `DocSession.execute` (clone, handler, no-op check, history push, solve
// request). The solve itself is a Worker step and is not on the main thread.
//
// It is opt-in for the same reason as the crossing bench:
//
//   cd frontend && DOC_BENCH=1 npx vitest run src/session/__tests__/dragFrameBench.test.ts
//
// The document is the regression case with the most sketch entities (ties by
// JSON size): the corpus document that best represents a drag.
import { afterAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { listRegressionCases } from '@/regressions/corpus'
import { createDocSession, type EditorFacts } from '@/session/DocSession'
import { createFakeSolveScheduler } from '@/session/__tests__/fakeSolveScheduler'
import { createDragTool, type DragToolContext } from '@/tools/DragTool'
import { setLastDragSolve } from '@/utils/geometry/dragSolveRegistry'
import { partSpecFromText } from '@/utils/partExport'
import { medianMs, percentileMs } from '@/wasm-kernel/docCrossingMeasure'
import type { PartDoc, Mutation, SketchData } from '@/types/cad'

const enabled = process.env.DOC_BENCH === '1'
const describeBench = enabled ? describe : describe.skip

const HERE = dirname(fileURLToPath(import.meta.url))
const WASM_KERNEL = resolve(HERE, '../../wasm-kernel')
const FRAME_ROUNDS = 50
const BUDGET_MS = 16

afterAll(() => setLastDragSolve(null))

interface BaselineEntry {
  label: string
  spec?: unknown
}

interface DragSketch {
  id: string
  entities: Array<{ id: string; kind?: string }>
  initial?: Record<string, number[]>
}

interface DragCase {
  label: string
  spec: PartDoc
  featureId: string
  entityId: string
  vertexKey: string
  geometry: Record<string, number[]>
}

interface Candidate {
  label: string
  spec: PartDoc
  sketch: DragSketch
  entityId: string
  bytes: number
}

function candidateFor(label: string, spec: PartDoc): Candidate | null {
  const sketch = (spec.features ?? []).find(feature =>
    feature.kind === 'sketch'
    && Array.isArray(feature.entities)
    && feature.entities.length > 0
    && typeof feature.initial === 'object'
    && feature.initial !== null) as DragSketch | undefined
  if (sketch === undefined) return null
  const entity = sketch.entities.find(candidate => candidate.kind === 'line')
  if (entity === undefined) return null
  return {
    label,
    spec,
    sketch,
    entityId: entity.id,
    bytes: new TextEncoder().encode(JSON.stringify(spec)).byteLength,
  }
}

/** Every regression case with a sketch line; the most sketch entities wins, ties by document size. */
function selectDragCase(): DragCase {
  const manifest = JSON.parse(
    readFileSync(resolve(WASM_KERNEL, 'corpus-manifest.json'), 'utf8'),
  ) as { cases: Record<string, unknown> }
  const baseline = JSON.parse(
    readFileSync(resolve(WASM_KERNEL, 'regression-baseline.json'), 'utf8'),
  ) as BaselineEntry[]
  const byLabel = new Map(baseline.map(entry => [entry.label, entry]))

  const candidates: Candidate[] = []
  for (const label of Object.keys(manifest.cases)) {
    const entry = byLabel.get(label)
    if (entry === undefined || entry.spec === null || typeof entry.spec !== 'object') {
      throw new Error(`${label}: the baseline has no document spec to drag`)
    }
    const candidate = candidateFor(`corpus/${label}`, entry.spec as PartDoc)
    if (candidate !== null) candidates.push(candidate)
  }
  for (const regressionCase of listRegressionCases()) {
    const candidate = candidateFor(
      `regressions/${regressionCase.name}`,
      partSpecFromText(regressionCase.recipe) as PartDoc,
    )
    if (candidate !== null) candidates.push(candidate)
  }

  let best: Candidate | null = null
  for (const candidate of candidates) {
    const score = candidate.sketch.entities.length
    const bestScore = best === null ? -1 : best.sketch.entities.length
    if (best === null || score > bestScore || (score === bestScore && candidate.bytes > best.bytes)) {
      best = candidate
    }
  }
  if (best === null) {
    throw new Error('the regression corpus has no case with a sketch line to drag')
  }
  // A plausible last drag frame: the authored geometry with the dragged line's
  // start at the drop point, which is what the rAF loop publishes for a real
  // move_vertex. The reducer writes the same fields either way; the shape only
  // keeps the measured document realistic.
  const geometry = { ...(best.sketch.initial ?? {}) }
  const dragged = geometry[best.entityId]
  if (dragged !== undefined && dragged.length >= 4) {
    geometry[best.entityId] = [1, 1, ...dragged.slice(2)]
  }
  return {
    label: best.label,
    spec: best.spec,
    featureId: best.sketch.id,
    entityId: best.entityId,
    vertexKey: 'start',
    geometry,
  }
}

function dragContext(dragCase: DragCase, onMutation: (mutation: Mutation) => void): DragToolContext {
  const startWorld: [number, number] = [0, 0]
  const currentWorld: [number, number] = [1, 1]
  const base = {
    type: 'vertex' as const,
    vertexId: `vertex:${dragCase.featureId}:${dragCase.entityId}:${dragCase.vertexKey}`,
    featureId: dragCase.featureId,
    entityId: dragCase.entityId,
    vertexKey: dragCase.vertexKey,
  }
  return {
    normalSelection: new Set<string>(),
    hoveredSelectionId: null,
    isPointerDown: false,
    activeFeatureId: dragCase.featureId,
    hoveredVertexId: base.vertexId,
    hoveredVertexPosition: startWorld,
    hoveredSnapKind: null,
    onMutation,
    drag: { ...base, startWorld, currentWorld, startClient: [100, 100] },
    dragPending: { ...base, startWorld },
    dragSnap: null,
    setDrag: () => {},
    setDragPending: () => {},
    setDragSnap: () => {},
    startClient: [100, 100],
    pushMode: () => {},
    popMode: () => {},
  }
}

describeBench('drag frame bench', () => {
  it(`lands one move_vertex frame within the ${BUDGET_MS} ms budget`, () => {
    const dragCase = selectDragCase()
    const cell: { current: PartDoc | null } = { current: structuredClone(dragCase.spec) }
    const solve = createFakeSolveScheduler<PartDoc>()
    const facts: EditorFacts = { editingFeatureId: null, rollbackPosition: null }
    const solveResults: { current: Record<string, SketchData> } = { current: {} }
    const session = createDocSession({
      cloneDoc: source => structuredClone(source),
      doc: { get: () => cell.current, set: next => { cell.current = next } },
      solve,
      solveResults: { get: () => solveResults.current, set: next => { solveResults.current = next } },
      editorFacts: () => facts,
      dirtyFacts: () => ({ dirty: false, saves: 0, savedHash: null }),
    })
    const tool = createDragTool()

    // The real pointer-up path reads this registry; the rAF drag loop publishes
    // it in the app, and the last solved frame is what the commit seeds from.
    setLastDragSolve({ featureId: dragCase.featureId, geometry: dragCase.geometry })

    let lastMutation: Mutation | null = null
    const context = dragContext(dragCase, (mutation) => {
      lastMutation = mutation
      const result = session.execute(mutation)
      if (!result.ok) throw new Error(`the drag frame failed: ${result.code} ${result.message}`)
      if (result.noOp === true) throw new Error('the drag frame left the document unchanged')
    })

    const frame = (): void => {
      lastMutation = null
      tool.handlers.onPointerUp!({ clientX: 200, clientY: 200 }, [1, 1], null, context)
      if (lastMutation === null) throw new Error('the drag gesture produced no mutation')
    }

    for (let index = 0; index < 5; index++) frame()
    const samples: number[] = []
    for (let index = 0; index < FRAME_ROUNDS; index++) {
      const start = performance.now()
      frame()
      samples.push(performance.now() - start)
    }

    const median = medianMs(samples)
    const p95 = percentileMs(samples, 0.95)
    console.log(
      `[drag-bench] doc=${dragCase.label} feature=${dragCase.featureId} `
      + `entity=${dragCase.entityId} vertex=${dragCase.vertexKey} frames=${samples.length} `
      + `median=${median.toFixed(3)}ms p95=${p95.toFixed(3)}ms budget=${BUDGET_MS}ms`,
    )
    expect(median).toBeLessThan(BUDGET_MS)
    expect(p95).toBeLessThan(BUDGET_MS)
    expect(session.inspect().history.undo.length).toBeGreaterThan(0)
  }, 60_000)
})
