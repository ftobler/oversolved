// @vitest-environment node
//
// The section cut against real OCC: the half-space cut through the plate's hole
// axis leaves two material regions with the hole gap between them, and the
// same cut is the checked-in `box-hole-section` fixture the Rust golden reads.
// The `Through`/`At` associativity of the request is pinned in Rust
// (`render::tests`), where the projection tables are plain data.

import { beforeAll, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { stringify as stringifyYaml } from 'yaml'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession } from '@/drawing/session'
import { createProjectionHost, type ProjectionJob } from '@/drawing/projectionHost'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import { sourceTableForBody, type BodySourcePayload } from '@/kernel/drawing/sourceTables'
import { runEphemeralBuild } from '@/kernel/solveLocally'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import { projectViews } from '../projectViews'
import { decodeDvp, encodeDvp, type DvpProjection, type DvpRegion } from '../dvpCodec'
import { DVP_VERSION, type ViewFrame } from '../types'
import {
  FRAMES,
  installProjectionKernel,
  oc,
  plateWithHole,
  solveBytes,
} from './projectTestUtils'

const docWasm = loadDocWasmNode()

const FIXTURE_DIR = fileURLToPath(new URL('../../../../../drawing-core/tests/fixtures/', import.meta.url))
const UPDATE = process.env.DVP_UPDATE === '1'

// A vertical line through the hole's axis at (20, 15): the viewer stands on
// the right, so the plane is x = 20 and the material at x > 20 is removed.
const SECTION: ViewFrame = {
  ...FRAMES.right,
  section: { origin: [20, 15, 5], normal: [1, 0, 0] },
}

function regionBounds(region: DvpRegion): [number, number] {
  let min = Infinity
  let max = -Infinity
  for (const loop of region.loops) {
    for (const curve of loop.curves) {
      if (curve.curve !== 0) continue
      for (let at = 0; at < curve.params.length; at += 2) {
        min = Math.min(min, curve.params[at + 1])
        max = Math.max(max, curve.params[at + 1])
      }
    }
  }
  return [min, max]
}

function gapCenter(decoded: DvpProjection): number | null {
  const spans = (decoded.regions ?? [])
    .map(regionBounds)
    .sort((a, b) => a[0] - b[0])
  if (spans.length < 2) return null
  return (spans[0][1] + spans[spans.length - 1][0]) / 2
}

/** The hole's cylindrical face query, for a `Through` axis line. */
async function holeAxisQuery(spec: Record<string, unknown>): Promise<string> {
  const result = await runEphemeralBuild(spec, undefined, (built) => {
    const bodyId = Object.keys(built.response.bodies)[0]
    const part = (built.response.bodies as Record<string, BodySourcePayload>)[bodyId]
    const body = built.store[bodyId]
    if (part === undefined || body.shape === null) throw new Error('the plate did not build')
    const solid = built.table.get<never>(body.shape) as never
    const table = sourceTableForBody(built.oc, built.scope, solid, { ...part, id: bodyId }, 0)
    let query = ''
    table.faceByCanon.forEach((render, canon) => {
      const fact = table.faceFacts[canon]
      if (fact?.surfaceType === 'cylinderface' && fact.surfaceFrame?.axis[2] !== undefined
        && Math.abs(fact.surfaceFrame.axis[2]) > 0.99) {
        query = table.faceQueries[render]
      }
    })
    return query
  })
  if (result === null || result === '') throw new Error('no hole axis face')
  return result
}

/** `plateWithHole` with its free point pinned, so the fixture is fully constrained. */
function constrainedPlate(): Record<string, unknown> {
  const spec = plateWithHole(10)
  const features = (spec.features as Array<Record<string, unknown>>).map(feature => {
    if (feature.kind !== 'sketch' || feature.id !== 'skHole') return feature
    return {
      ...feature,
      constraints: [{ id: 'hole-fix', kind: 'fixed', target: { entity: 'hole' } }],
    }
  })
  return { ...spec, features }
}

function plateText(x: number, y: number): string {
  const spec = constrainedPlate()
  const features = (spec.features as Array<Record<string, unknown>>).map(feature => {
    if (feature.kind !== 'sketch' || feature.id !== 'skHole') return feature
    const initial = feature.initial as Record<string, unknown>
    return { ...feature, initial: { ...initial, hole: [x, y] } }
  })
  return stringifyYaml({ kind: 'part', features })
}

class MemoryWorkspace {
  text: string
  entry: EntryMeta

  constructor(text: string) {
    this.text = text
    this.entry = {
      id: 'part-1',
      path: 'documents/Plate.yaml',
      kind: 'document',
      name: 'Plate',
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

describe.skipIf(!oc || !solveBytes)('section view (real OCC)', () => {
  beforeAll(() => {
    if (docWasm) installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('cuts through the hole axis into two hatched regions', async () => {
    const result = await projectViews(constrainedPlate(), undefined, [FRAMES.front, SECTION], [], 1)
    expect(result).not.toBeNull()
    const projections = result!.projections
    expect(projections.length).toBe(2)
    const decoded = decodeDvp(projections[1])
    expect(decoded.regions, 'the version 2 region table').toBeDefined()
    const regions = decoded.regions ?? []
    expect(regions.length, 'the hole splits the cap into two regions').toBe(2)
    for (const region of regions) {
      expect(region.loops.length).toBeGreaterThanOrEqual(1)
      expect(region.loops.filter(loop => loop.outer).length).toBe(1)
      for (const loop of region.loops) {
        for (const curve of loop.curves) {
          expect(curve.face).toBeLessThan(decoded.faces.length)
        }
      }
    }
    const spans = regions.map(regionBounds).sort((a, b) => a[0] - b[0])
    expect(spans[0][0]).toBeLessThan(11.001)
    expect(spans[0][1]).toBeLessThan(11.001 + 1e-6)
    expect(spans[1][0]).toBeGreaterThan(18.999)
    expect(spans[1][1]).toBeGreaterThan(29.999)
    const names = decoded.faces.map((face, index) => `${index}:${face.query}`)
    expect(names.some(name => name.includes('cylinderface')), names.join('\n')).toBe(true)

    // The checked-in fixture is the same real cut, so the Rust golden reads a
    // current buffer with the region table.
    const stem = 'box-hole-section'
    const dvp = `${FIXTURE_DIR}${stem}.dvp`
    const json = `${FIXTURE_DIR}${stem}.json`
    const normalised: DvpProjection = { ...decoded, hlrMs: 0 }
    const bytes = encodeDvp(normalised)
    const twin = `${JSON.stringify({
      version: DVP_VERSION,
      unit_to_mm: normalised.unitToMm,
      frame: normalised.frame,
      strings: normalised.strings ?? [],
      bodies: normalised.bodies.map(body => ({ id: body.id, instance_path: body.instancePath })),
      edges: normalised.edges.map(edge => ({ body: edge.body, query: edge.query, geom: edge.geom })),
      vertices: normalised.vertices.map(vertex => ({ body: vertex.body, query: vertex.query, point: vertex.point })),
      faces: normalised.faces.map(face => ({
        body: face.body, query: face.query, surface: face.surface,
        centroid: face.centroid, normal: face.normal, frame: face.frame,
      })),
      segments: normalised.segments.map(segment => ({
        class: segment.cls, source_kind: segment.sourceKind, source: segment.source,
        curve: segment.curve, params: segment.params,
      })),
      regions: normalised.regions ?? [],
      threads: normalised.threads ?? [],
      hlr_ms: normalised.hlrMs,
    }, null, 2)}\n`
    if (UPDATE) {
      writeFileSync(dvp, bytes)
      writeFileSync(json, twin)
    } else {
      expect(existsSync(dvp), 'run just drawing-fixtures').toBe(true)
      expect(Buffer.from(bytes).equals(readFileSync(dvp)), `${stem}.dvp differs`).toBe(true)
      expect(readFileSync(json, 'utf8'), `${stem}.json differs`).toBe(twin)
    }
  }, 300_000)

  it('a Through line follows the hole and an At line stays', async () => {
    if (!docWasm) return
    const hole = await holeAxisQuery(constrainedPlate())
    const workspace = new MemoryWorkspace(plateText(20, 15))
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
      orientation: { named: 'front' }, at: [140, 180],
    })
    execute({
      type: 'add_section_view', id: 'v2', parent: '@v1',
      line: {
        type: 'through', orientation: 'vertical',
        anchor: { ref: hole, role: 'axis' },
      },
      from: 'right', offset: 90,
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
    expect(host.state().errors.size, JSON.stringify([...host.state().errors])).toBe(0)
    const first = decodeDvp(host.viewProjections().get('v2')!)
    expect(gapCenter(first)).toBeCloseTo(15, 6)

    // Move the hole in y: the plane follows its axis, so the gap moves.
    workspace.setText(plateText(24, 20))
    await host.refresh()
    const moved = decodeDvp(host.viewProjections().get('v2')!)
    expect(gapCenter(moved)).toBeCloseTo(20, 6)

    // An At line stays at the box centre's x, so the hole at x = 24 is no
    // longer cut and the cap is one solid region.
    execute({
      type: 'set_section_field', target: '@v2', field: 'line',
      value: { type: 'at', orientation: 'vertical', position: 0 },
    })
    await host.refresh()
    const fixed = decodeDvp(host.viewProjections().get('v2')!)
    expect(fixed.regions?.length).toBe(1)
    expect(fixed.regions?.[0].loops.length).toBe(1)
    session.dispose()
  }, 300_000)
})
