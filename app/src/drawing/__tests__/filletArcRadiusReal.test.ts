// @vitest-environment node
//
// The reported fillet case over the real kernel: a filleted box seen from the
// front, the fillet arc picked through the dimension tool's path. The arc arms
// a radius (not a diameter) and the derive writes R3 for the r3 fillet.

import { beforeAll, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { stringify as stringifyYaml } from 'yaml'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { createProjectionHost, type ProjectionJob } from '@/drawing/projectionHost'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import { fixtureSpecs, installProjectionKernel, oc, solveBytes } from '@/kernel/drawing/__tests__/projectTestUtils'
import { dimensionPickOf, inferDrawingDimension } from '@/drawing/dimensionPlacement'
import type { DrawingAnchorResult } from '@/drawing/engine'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

class MemoryWorkspace {
  text: string
  entry: EntryMeta

  constructor(text: string) {
    this.text = text
    this.entry = {
      id: 'part-1',
      path: 'documents/FilletBlock.yaml',
      kind: 'document',
      name: 'Fillet block',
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

function arcPick(session: DrawingSession): DrawingAnchorResult {
  for (const group of session.handle.render('interactive')) {
    for (const part of group.svg.split('data-pick="').slice(1)) {
      const pick = part.split('"')[0] ?? ''
      if (!pick.startsWith('e:v1:')) continue
      const answer = session.handle.anchorAt(pick, 0, 0)
      if (answer?.shape === 'arc') return answer
    }
  }
  throw new Error('no fillet arc pick was rendered')
}

describeReal('fillet arc radius through the dimension tool (real OCC + doc-wasm)', () => {
  let spec: Record<string, unknown>

  beforeAll(async () => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
    spec = (await fixtureSpecs())['fillet-block'].spec
  })

  it('dimensions the fillet arc as a radius and derives R3', async () => {
    const workspace = new MemoryWorkspace(stringifyYaml({ kind: 'part', features: spec.features }))
    const opened = newDrawingSession('iso', { seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    const session = opened.session
    const execute = (mutation: unknown): void => {
      const result = session.execute(mutation)
      if (!result.ok) throw new Error(result.message)
    }
    execute({
      type: 'add_base_view', id: 'v1', sheet: '@s1',
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' }, at: [160, 180],
    })
    const projector = async (job: ProjectionJob) => {
      const files = job.files ? new Map<string, Uint8Array>(Object.entries(job.files)) : undefined
      const reply = await projectViews(job.spec, files, job.frames, job.anchors, job.unitScale)
      return reply === null ? null : {
        projections: reply.projections,
        resolutions: reply.resolutions,
        notes: reply.notes,
      }
    }
    const host = createProjectionHost({ engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG })
    await host.refresh()
    expect(host.state().errors.size).toBe(0)

    const answer = arcPick(session)
    expect(answer.shape).toBe('arc')
    const pick = dimensionPickOf(answer)
    if (pick === null) throw new Error('the arc is not a dimension pick')
    const inferred = inferDrawingDimension([pick], [40, 20], { axonometric: false })
    expect(inferred).toEqual({ status: 'hang', kind: { kind: 'radius' }, a: answer.anchor })
    if (inferred.status !== 'hang') return

    // The tool's exact calls after the first pick and the text placement.
    host.seedAnchors('v1', [answer.anchor.ref])
    const started = session.beginPreview()
    if (!started.ok || started.id === undefined) throw new Error('no preview')
    const added = session.preview({
      type: 'add_dimension', view: '@v1', kind: inferred.kind.kind,
      a: answer.anchor, text_at: [40, 20],
    })
    expect(added.ok, JSON.stringify(added)).toBe(true)
    expect(session.commitPreview(started.id, 'add dimension').ok).toBe(true)

    const rows = session.handle.dimensions()
    expect(rows, JSON.stringify(rows)).toHaveLength(1)
    expect(rows[0]?.status, JSON.stringify(rows)).toBe('ok')
    expect(rows[0]?.value).toBeCloseTo(3, 6)
    expect(rows[0]?.text).toBe('R3')

    // The rendered leader keeps off its text: ISO reads the text along the
    // leader and stands its baseline half a text height above it.
    const id = rows[0]!.id
    const first = dimensionStrokes(session, id)
    expect(first.lines, JSON.stringify(first)).toHaveLength(1)
    expect(first.texts).toHaveLength(1)
    const leader = first.lines[0]!
    const text = first.texts[0]!
    const along = unit([leader[2] - leader[0], leader[3] - leader[1]])
    const textDir: [number, number] = [Math.cos(text.angle), Math.sin(text.angle)]
    expect(Math.abs(along[0] * textDir[1] - along[1] * textDir[0])).toBeLessThan(1e-6)
    const offset = Math.abs(along[0] * (text.at[1] - leader[1]) - along[1] * (text.at[0] - leader[0]))
    expect(offset).toBeGreaterThanOrEqual(TEXT_HEIGHT_MM * 0.5 - 1e-6)

    // Dragged around the fillet, the leader stays one straight line from the
    // centre: past the quarter arc's ends an extension arc overreaches it,
    // inside its sweep none is drawn.
    if (answer.point === undefined || answer.origin === undefined || answer.radius === undefined) {
      throw new Error('the arc pick carries no centre')
    }
    const centre: [number, number] = [answer.point[0] - answer.origin[0], answer.point[1] - answer.origin[1]]
    let extended = 0
    let plain = 0
    for (let step = 0; step < 8; step += 1) {
      const angle = (step * Math.PI) / 4 + 0.2
      const to: [number, number] = [
        centre[0] + Math.cos(angle) * (answer.radius + 15),
        centre[1] + Math.sin(angle) * (answer.radius + 15),
      ]
      execute({ type: 'move_dimension_text', target: `@${id}`, to })
      const drawn = dimensionStrokes(session, id)
      expect(drawn.lines, `step ${step}: ${JSON.stringify(drawn)}`).toHaveLength(1)
      const line = drawn.lines[0]!
      expect(Math.hypot(line[0] - answer.point[0], line[1] - answer.point[1])).toBeLessThan(1e-6)
      const direction = unit([line[2] - line[0], line[3] - line[1]])
      expect(Math.abs(direction[0] - Math.cos(angle)), `step ${step}`).toBeLessThan(1e-6)
      expect(Math.abs(direction[1] - Math.sin(angle)), `step ${step}`).toBeLessThan(1e-6)
      expect(drawn.paths, `step ${step}`).toBeLessThanOrEqual(1)
      if (drawn.paths === 1) extended += 1
      else plain += 1
    }
    expect(extended).toBeGreaterThan(0)
    expect(plain).toBeGreaterThan(0)
    session.dispose()
  }, 180_000)
})

const TEXT_HEIGHT_MM = 3.5

function unit(vector: [number, number]): [number, number] {
  const length = Math.hypot(vector[0], vector[1])
  return [vector[0] / length, vector[1] / length]
}

interface DimensionStrokes {
  lines: [number, number, number, number][]
  paths: number
  texts: { at: [number, number], angle: number }[]
}

// The dimension's own lines, arcs and text read back from its rendered SVG.
function dimensionStrokes(session: DrawingSession, id: string): DimensionStrokes {
  const group = session.handle.render('interactive').find(candidate => candidate.key === 'dimensions:v1')
  if (group === undefined) throw new Error('no dimension render group')
  const pick = `data-pick="d:${id}"`
  const elements = group.svg.split('\n').filter(line => line.includes(pick))
  const lines = elements.flatMap(element => {
    const match = /<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/.exec(element)
    return match === null ? [] : [[Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])] as [number, number, number, number]]
  })
  const paths = elements.filter(element => element.startsWith('<path')).length
  const texts = elements.flatMap(element => {
    const match = /<text [^>]*transform="translate\(([^ ]+) ([^)]+)\)(?: rotate\(([^)]+)\))?/.exec(element)
    if (match === null) return []
    return [{ at: [Number(match[1]), Number(match[2])] as [number, number], angle: (Number(match[3] ?? 0) * Math.PI) / 180 }]
  })
  return { lines, paths, texts }
}
