// @vitest-environment node
//
// Dimensions on drawn outlines over the real kernel, clicked the way the tool
// clicks them. A slot plate seen from the top shows each rounded end as one
// line that is no edge of the part: a half cylinder has a single silhouette.

import { beforeAll, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { stringify as stringifyYaml } from 'yaml'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import type { DrawingAnchorResult, DrawingDimensionRow } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { createProjectionHost, type ProjectionJob } from '@/drawing/projectionHost'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import {
  circleSketch,
  extrude,
  installProjectionKernel,
  oc,
  solveBytes,
} from '@/kernel/drawing/__tests__/projectTestUtils'
import { dimensionPickOf, inferDrawingDimension, type DrawingDimensionPick } from '@/drawing/dimensionPlacement'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

const HALF = 20
const RADIUS = 10
const THICK = 20

/** A plate with round ends of R10 at x = -20 and x = 20, 20 thick along z. */
function slotPlate(): Record<string, unknown>[] {
  return [
    {
      id: 'slot',
      kind: 'sketch',
      label: 'Slot',
      plane: '@builtin_plane_front',
      entities: [
        { id: 'bottom', kind: 'line' },
        { id: 'right', kind: 'arc' },
        { id: 'top', kind: 'line' },
        { id: 'left', kind: 'arc' },
      ],
      initial: {
        bottom: [-HALF, -RADIUS, HALF, -RADIUS],
        right: [HALF, 0, RADIUS, -90, 90],
        top: [HALF, RADIUS, -HALF, RADIUS],
        left: [-HALF, 0, RADIUS, 90, 270],
      },
      constraints: [
        { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
        { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
        { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
        { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
        { id: 'c5', kind: 'fixed', target: { entity: 'bottom' } },
        { id: 'c6', kind: 'fixed', target: { entity: 'top' } },
        { id: 'c7', kind: 'fixed', target: { entity: 'right', point: 'center' } },
        { id: 'c8', kind: 'fixed', target: { entity: 'left', point: 'center' } },
      ],
    },
    extrude('slot', 'plate', THICK),
  ]
}

class MemoryWorkspace {
  text: string
  entry: EntryMeta

  constructor(text: string) {
    this.text = text
    this.entry = {
      id: 'part-1',
      path: 'documents/Part.yaml',
      kind: 'document',
      name: 'Part',
      docKind: 'part',
      rev: 1,
      contentHash: sha256Hex(text),
    }
  }

  async listEntries(): Promise<EntryMeta[]> {
    return [this.entry]
  }

  async readEntry(): Promise<WorkspaceEntry> {
    return { ...this.entry, text: this.text }
  }

  async resolveFile(): Promise<Uint8Array | undefined> {
    return undefined
  }
}

/** A drawing holding one projected view `v1` of a part. */
async function drawingOf(features: Record<string, unknown>[], named: 'front' | 'top') {
  const opened = newDrawingSession({ seed: 7 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  const view = session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named }, at: [160, 180],
  })
  if (!view.ok) throw new Error(view.message)
  const projector = async (job: ProjectionJob) => {
    const files = job.files ? new Map<string, Uint8Array>(Object.entries(job.files)) : undefined
    const reply = await projectViews(job.spec, files, job.frames, job.anchors, job.unitScale)
    return reply === null ? null : {
      projections: reply.projections,
      resolutions: reply.resolutions,
      notes: reply.notes,
    }
  }
  const workspace = new MemoryWorkspace(stringifyYaml({ kind: 'part', features }))
  const host = createProjectionHost({ engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG })
  await host.refresh()
  expect(host.state().errors.size, JSON.stringify([...host.state().errors])).toBe(0)
  return { session, host }
}

/** Every outline element of the view, each drawn piece clicked, sorted from the
 *  left. */
function outlines(session: DrawingSession): DrawingAnchorResult[] {
  const found = new Map<string, DrawingAnchorResult>()
  for (const group of session.handle.render('interactive')) {
    for (const part of group.svg.split('data-pick="').slice(1)) {
      const pick = part.split('"')[0] ?? ''
      if (!pick.startsWith('o:v1:')) continue
      const answer = session.handle.anchorAt(pick, 160, 180)
      if (answer !== null) found.set(JSON.stringify(answer.anchor), answer)
    }
  }
  return [...found.values()].sort((a, b) => (a.point?.[0] ?? 0) - (b.point?.[0] ?? 0))
}

/** The dimension the tool hangs for these picks with the text at `cursor`. */
function dimension(
  session: DrawingSession,
  host: { seedAnchors: (view: string, queries: string[]) => void },
  answers: DrawingAnchorResult[],
  cursor: [number, number],
): DrawingDimensionRow {
  const picks = answers.map(dimensionPickOf).filter((pick): pick is DrawingDimensionPick => pick !== null)
  expect(picks).toHaveLength(answers.length)
  const inferred = inferDrawingDimension(picks, cursor, { axonometric: false })
  if (inferred.status !== 'hang') throw new Error(`nothing hangs: ${JSON.stringify(inferred)}`)
  host.seedAnchors('v1', answers.map(answer => answer.anchor.ref))
  const before = session.handle.dimensions().length
  const added = session.execute({
    type: 'add_dimension', view: '@v1', ...inferred.kind,
    a: inferred.a, ...(inferred.b !== undefined && { b: inferred.b }), text_at: [0, 40],
  })
  expect(added.ok, JSON.stringify(added)).toBe(true)
  const row = session.handle.dimensions()[before]
  if (row === undefined) throw new Error('no dimension row')
  expect(row.status, JSON.stringify(row)).toBe('ok')
  return row
}

describeReal('dimensions on drawn outlines (real OCC + doc-wasm)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('reads a slot plate over its rounded ends and one end along its thickness', async () => {
    const { session, host } = await drawingOf(slotPlate(), 'top')
    const ends = outlines(session)
    expect(ends.map(end => end.anchor.role)).toEqual([
      { outline: { extreme: 'x_min' } },
      { outline: { extreme: 'x_max' } },
    ])
    expect(dimension(session, host, ends, [160, 260]).value).toBeCloseTo(2 * (HALF + RADIUS), 6)
    // Beside the end, the box rule reads along the outline.
    const right = ends[1]!
    expect(dimension(session, host, [right], [right.point![0] + 15, right.point![1]]).value).toBeCloseTo(THICK, 6)
    host.dispose()
    session.dispose()
  }, 180_000)

  it('reads the diameter over the two sides of one cylinder', async () => {
    const { session, host } = await drawingOf([circleSketch('base', 0, 0, 30), extrude('base', 'pin', 50)], 'front')
    const sides = outlines(session)
    expect(sides).toHaveLength(2)
    const row = dimension(session, host, sides, [160, 260])
    expect(row.value).toBeCloseTo(30, 6)
    expect(row.text).toBe('\u00d830')
    host.dispose()
    session.dispose()
  }, 180_000)
})
