// @vitest-environment node
//
// A dimensioned drawing over the real OCC kernel: the box-hole plate is bound
// as a source, its hole and width are dimensioned, and a hole edit must move
// the diameter value while the stored anchor refs stay put. Suppressing the
// hole turns only that dimension red; unsuppressing it brings it back.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { stringify as stringifyYaml } from 'yaml'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '../engine'
import { newDrawingSession, openDrawingSession } from '../session'
import { saveDrawingYaml } from '../persist'
import { createProjectionHost, type ProjectionJob } from '../projectionHost'
import { OCC_PIN_TAG } from '../occPin'
import { resetProjectionCacheConnection } from '../projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import { installProjectionKernel, oc, plateWithHole, solveBytes } from '@/kernel/drawing/__tests__/projectTestUtils'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type { Anchor } from '@/types/generated/drawing'

const docWasm = loadDocWasmNode()

class MemoryWorkspace {
  text: string
  entry: EntryMeta

  constructor(text: string) {
    this.text = text
    this.entry = {
      id: 'part-1',
      path: 'documents/Bracket.yaml',
      kind: 'document',
      name: 'Bracket',
      docKind: 'part',
      rev: 1,
      contentHash: sha256Hex(text),
    }
  }

  setText(text: string): void {
    this.text = text
    this.entry = { ...this.entry, contentHash: sha256Hex(text) }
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

function partText(diameter: number, suppressed = false): string {
  const spec = plateWithHole(10)
  const features = (spec.features as Array<Record<string, unknown>>).map(feature => {
    if (feature.kind !== 'hole') return feature
    const hole = feature.hole as Record<string, unknown>
    return {
      ...feature,
      ...(suppressed ? { suppressed: true } : {}),
      hole: { ...hole, diameter },
    }
  })
  return stringifyYaml({ kind: 'part', features })
}

function anchorsOf(
  session: { handle: { selectAnchors: (view: string, predicate: object) => Anchor[] | { error: string } | null } },
  view: string,
  predicate: object,
): Anchor[] {
  const selection = session.handle.selectAnchors(view, predicate)
  if (selection === null) throw new Error(`the view "${view}" has no projection`)
  if (!Array.isArray(selection)) throw new Error(selection.error)
  return selection
}

function rectangleSketchAnchor(anchors: Anchor[]): Anchor {
  const anchor = anchors[0]
  if (anchor === undefined) throw new Error('the fixture has no matching anchor')
  return anchor
}

describeReal('a dimension follows its part (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('keeps its anchors and reads the new hole, and only that one goes red on suppress', async () => {
    const workspace = new MemoryWorkspace(partText(6))
    const opened = newDrawingSession({ seed: 7 })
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

    const hole = rectangleSketchAnchor(
      anchorsOf(session, 'v1', { source: 'circle', radius: 3 }),
    )
    const left = rectangleSketchAnchor(
      anchorsOf(session, 'v1', { source: 'edge', orientation: 'vertical', extreme: 'x_min' }),
    )
    const right = rectangleSketchAnchor(
      anchorsOf(session, 'v1', { source: 'edge', orientation: 'vertical', extreme: 'x_max' }),
    )
    host.seedAnchors('v1', [hole.ref, left.ref, right.ref])
    execute({
      type: 'add_dimension', id: 'd1', view: '@v1', kind: 'diameter',
      a: hole, text_at: [50, 20],
    })
    execute({
      type: 'add_dimension', id: 'd2', view: '@v1', kind: 'linear', along: 'view_x',
      a: left, b: right, text_at: [20, -20],
    })
    const rows = () => session.handle.dimensions()
    const values = () => Object.fromEntries(rows().map(row => [row.id, row.value]))
    expect(values()).toEqual({ d1: 6, d2: 40 })
    expect(rows().every(row => row.status === 'ok')).toBe(true)

    const storedRefs = (): string[] => session.doc().features
      .filter(feature => feature.kind === 'dimension')
      .map(feature => feature.kind === 'dimension' ? `${feature.dimension.a.ref}|${feature.dimension.b?.ref ?? ''}` : '')
    const before = storedRefs()

    workspace.setText(partText(8))
    await host.refresh()
    expect(values()).toEqual({ d1: 8, d2: 40 })
    expect(storedRefs()).toEqual(before)

    const drawn = (handle: typeof session.handle, id: string): string => {
      const group = handle.render('interactive').find(candidate => candidate.key === 'dimensions:v1')
      return [...(group?.svg ?? '').matchAll(new RegExp(`<[^>]*data-pick="d:${id}"[^>]*>[^<]*`, 'g'))]
        .map(match => match[0]).join('\n')
    }
    const measured = drawn(session.handle, 'd1')
    expect(measured).toContain('8')
    const hash = session.handle.hash()

    workspace.setText(partText(8, true))
    await host.refresh()
    // The lost diameter stays drawn as it last measured, with the hole gone.
    expect(drawn(session.handle, 'd1')).toBe(measured)
    expect(session.handle.hash()).toBe(hash)
    const lost = rows().find(row => row.id === 'd1')
    expect(lost?.status).toBe('error')
    expect(lost?.message)
      .toBe('Dimension 1 in Base view 1 lost its reference. Drag its lost side to a new place, or delete it.')
    expect(rows().find(row => row.id === 'd2')?.status).toBe('ok')
    expect(values().d2).toBe(40)
    expect(values().d1).toBeUndefined()

    // A saved drawing reopens with the diameter still drawn, though its hole
    // was never there in this session.
    const reopened = openDrawingSession(saveDrawingYaml(session.handle), { seed: 8 })
    if (!reopened.ok) throw new Error(reopened.message)
    const reopenedHost = createProjectionHost({
      engine: reopened.session.handle, workspace, projector, occPinTag: OCC_PIN_TAG,
    })
    await reopenedHost.refresh()
    expect(reopened.session.handle.dimensions().find(row => row.id === 'd1')?.status).toBe('error')
    expect(drawn(reopened.session.handle, 'd1')).toBe(measured)
    reopened.session.dispose()

    workspace.setText(partText(8))
    await host.refresh()
    expect(rows().every(row => row.status === 'ok')).toBe(true)
    expect(values()).toEqual({ d1: 8, d2: 40 })
    session.dispose()
  }, 180_000)

  it('draws a linear_v between offset edge anchors with axis-aligned arrows', async () => {
    const workspace = new MemoryWorkspace(partText(6))
    const opened = newDrawingSession({ seed: 7 })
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

    // Pick opposite horizontal ends: an edge anchor at the bottom left and
    // one at the top right, offset across the vertical dimension axis.
    const edgePicks = new Set<string>()
    for (const group of session.handle.render('interactive')) {
      for (const match of group.svg.matchAll(/data-pick="(e:v1:[^"]+)"/g)) {
        edgePicks.add(match[1]!)
      }
    }
    const horizontal = [...edgePicks].flatMap(pick => {
      const whole = session.handle.anchorAt(pick, 0, 0)
      const span = whole?.span
      if (whole === null || span === undefined) return []
      if (Math.abs(span[0][1] - span[1][1]) > 1e-6) return []
      if (Math.abs(span[0][0] - span[1][0]) < 1) return []
      return [{ pick, span, y: (span[0][1] + span[1][1]) / 2 }]
    })
    horizontal.sort((a, b) => a.y - b.y)
    const bottom = horizontal[0]
    const top = horizontal[horizontal.length - 1]
    if (bottom === undefined || top === undefined || bottom.y >= top.y) {
      throw new Error(`no bottom and top horizontal edges: ${JSON.stringify(horizontal)}`)
    }
    const bottomLow = bottom.span[0][0] <= bottom.span[1][0] ? bottom.span[0] : bottom.span[1]
    const topHigh = top.span[0][0] >= top.span[1][0] ? top.span[0] : top.span[1]
    const bottomEnd = session.handle.anchorAt(bottom.pick, bottomLow[0], bottomLow[1])
    const topEnd = session.handle.anchorAt(top.pick, topHigh[0], topHigh[1])
    if (bottomEnd === null || topEnd === null) throw new Error('the edge ends did not anchor')
    expect(Math.abs((bottomEnd.point?.[0] ?? 0) - (topEnd.point?.[0] ?? 0))).toBeGreaterThan(1)
    host.seedAnchors('v1', [bottomEnd.anchor.ref, topEnd.anchor.ref])
    execute({
      type: 'add_dimension', id: 'd3', view: '@v1', kind: 'linear', along: 'view_y',
      a: bottomEnd.anchor, b: topEnd.anchor, text_at: [-25, 15],
    })
    const row = session.handle.dimensions().find(candidate => candidate.id === 'd3')
    expect(row?.status, JSON.stringify(session.handle.dimensions())).toBe('ok')
    expect(row?.value).toBeCloseTo(30, 6)

    const group = session.handle.render('interactive').find(candidate => candidate.key === 'dimensions:v1')
    if (group === undefined) throw new Error('no dimension render group')
    const polygons = [...group.svg.matchAll(/<polygon points="([^"]+)"[^>]*data-pick="d:d3"/g)]
    expect(polygons).toHaveLength(2)
    for (const match of polygons) {
      const points = (match[1] ?? '').split(' ').map(pair => pair.split(',').map(Number))
      expect(points).toHaveLength(3)
      const tip = points[0]!
      const base = points[1]!
      const third = points[2]!
      const axis: [number, number] = [
        tip[0]! - (base[0]! + third[0]!) / 2,
        tip[1]! - (base[1]! + third[1]!) / 2,
      ]
      expect(Math.abs(axis[0]), `arrow tilts: ${JSON.stringify(axis)}`).toBeLessThan(1e-6)
      expect(Math.abs(axis[1])).toBeGreaterThan(0.5)
    }
    session.dispose()
  }, 180_000)
})
