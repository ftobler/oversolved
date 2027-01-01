// @vitest-environment node
//
// The Section View tool's own engine calls against the real kernel: a flange
// with a stepped bore is cut through the bore's centre, its three widths are
// dimensioned on the cut, and the cut follows the bore when it moves. Then a
// bolted joint whose bolt is left whole while its nut is still cut.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { loadPartDoc } from '@/persistence/docSchema'
import { installDrawingWasm } from '../engine'
import { newDrawingSession, type DrawingSession } from '../session'
import { createProjectionHost, type ProjectionHost, type ProjectionJob } from '../projectionHost'
import { OCC_PIN_TAG } from '../occPin'
import { resetProjectionCacheConnection } from '../projectionCache'
import { sectionPlacement } from '../sectionPlacement'
import { projectViews } from '@/kernel/drawing/projectViews'
import { decodeDvp } from '@/kernel/drawing/dvpCodec'
import {
  circleSketch,
  extrude,
  installProjectionKernel,
  oc,
  rectSketch,
  solveBytes,
} from '@/kernel/drawing/__tests__/projectTestUtils'
import type { CompositeSolvePayload } from '@/kernel/assemblyComposite'
import type { AssemblyDoc, AssemblyFeature } from '@/types/cad'
import type { Anchor, SectionViewDef } from '@/types/generated/drawing'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import { makeTransform } from '@/utils/transform3d'

const docWasm = loadDocWasmNode()

const FRONT = '@builtin_plane_front'
const VIEW_AT: [number, number] = [140, 180]
const SNAP = { alt: false, mmPerPx: 0.1 }

/** A plate in the front plane with coaxial bores: [diameter, depth] each. */
function bored(cx: number, cy: number, depth: number, bores: Array<[number, number]>): Record<string, unknown> {
  return {
    features: [
      rectSketch('sk1', 80, 60, FRONT),
      extrude('sk1', 'ex1', depth),
      ...bores.flatMap(([diameter, length], index) => {
        const sketch = circleSketch(`skB${index}`, cx, cy, diameter, FRONT)
        return [
          {
            ...sketch,
            constraints: [
              ...(sketch.constraints as unknown[]),
              { id: 'at', kind: 'fixed', target: { entity: 'c1', point: 'center' } },
            ],
          },
          extrude(`skB${index}`, `cut${index}`, length, 'cut'),
        ]
      }),
    ],
  }
}

class Workspace {
  private readonly rows = new Map<string, EntryMeta & { text: string }>()

  set(id: string, name: string, docKind: 'part' | 'assembly', doc: unknown): void {
    const text = JSON.stringify(doc)
    this.rows.set(id, {
      id, path: `documents/${name}.json`, kind: 'document', name, docKind, rev: 1,
      contentHash: sha256Hex(text), text,
    })
  }

  setPart(id: string, name: string, spec: Record<string, unknown>): void {
    const loaded = loadPartDoc(spec)
    if (!loaded.ok) throw new Error(loaded.error.message)
    this.set(id, name, 'part', loaded.doc)
  }

  async listEntries(): Promise<EntryMeta[]> {
    return [...this.rows.values()]
  }

  async readEntry(id: string): Promise<WorkspaceEntry> {
    const row = this.rows.get(id)
    if (!row) throw new Error(`no entry ${id}`)
    return row
  }

  async resolveFile(): Promise<Uint8Array | undefined> {
    return undefined
  }
}

const projector = async (job: ProjectionJob) => {
  const reply = await projectViews(job.spec, undefined, job.frames, job.anchors, job.unitScale, job.source)
  return reply === null ? null : {
    projections: reply.projections,
    resolutions: reply.resolutions,
    notes: reply.notes,
  }
}

function openSession(source: { doc_id: string; kind: 'part' | 'assembly' }): DrawingSession {
  const opened = newDrawingSession({ seed: 7 })
  if (!opened.ok) throw new Error(opened.message)
  run(opened.session, {
    type: 'add_base_view', id: 'v1', sheet: '@s1', source, orientation: { named: 'front' }, at: VIEW_AT,
  })
  return opened.session
}

function run(session: DrawingSession, mutation: unknown): string | undefined {
  const result = session.execute(mutation)
  if (!result.ok) throw new Error(result.message)
  return result.createdIds[0]
}

async function refresh(host: ProjectionHost): Promise<void> {
  await host.refresh()
  expect([...host.state().errors.entries()]).toEqual([])
}

/** The tool's two clicks: where to cut, then where the section goes. */
function cutThrough(session: DrawingSession, host: ProjectionHost, at: [number, number], to: [number, number]): string {
  const lines = session.handle.sectionLineAt('v1', at[0], at[1], SNAP)
  if (lines === null) throw new Error('v1 is not drawn')
  const place = sectionPlacement(lines.picture, 'first_angle', to)
  if (place === null) throw new Error('the second click lies in the parent')
  const { line } = lines[place.orientation]
  if (line.type === 'through') host.seedAnchors('v1', [line.anchor.ref])
  const id = run(session, {
    type: 'add_section_view', parent: '@v1', line, from: place.from, offset: place.offset,
  })
  if (id === undefined) throw new Error('no section was made')
  return id
}

/** The anchor a click on a horizontal cut edge at this height would store. */
function cutEdgeAt(session: DrawingSession, view: string, sheet: [number, number]): Anchor {
  const picks = new Set<string>()
  for (const group of session.handle.render('interactive')) {
    if (group.key !== `view:${view}`) continue
    for (const match of group.svg.matchAll(/data-pick="([^"]+)"/g)) picks.add(match[1])
  }
  for (const pick of picks) {
    const answer = session.handle.anchorAt(pick, sheet[0], sheet[1])
    if (answer?.point === undefined) continue
    if (Math.abs(answer.point[1] - sheet[1]) < 1e-6 && Math.abs(answer.point[0] - sheet[0]) < 1e-6) return answer.anchor
  }
  throw new Error(`no cut edge at ${sheet.join(', ')}`)
}

describeReal('the section tool (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('cuts a stepped bore through its centre, dimensions its widths and follows it', async () => {
    // Each bore's diameter and the middle of the depth it alone reaches.
    const bores = [[20, 5, 2.5], [14, 12, 8.5], [8, 20, 16]] as const
    const flange = (cx: number, cy: number) =>
      bored(cx, cy, 20, bores.map(([diameter, depth]) => [diameter, depth]))
    const workspace = new Workspace()
    workspace.setPart('flange', 'Flange', flange(30, 25))
    const session = openSession({ doc_id: 'flange', kind: 'part' })
    const host = createProjectionHost({ engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG })
    await refresh(host)

    const [ox, oy] = session.handle.viewOrigin('v1')!
    const section = cutThrough(session, host, [ox + 30.3, oy + 25.2], [ox + 200, oy + 25])
    const stored = session.doc().features.find(feature => feature.id === section)
    expect(stored).toMatchObject({ section_view: { line: { type: 'through', orientation: 'vertical' }, from: 'left' } })
    await refresh(host)

    const [sx, sy] = session.handle.viewOrigin(section)!
    const dimensions = bores.map(([diameter, , depth]) => {
      const [a, b] = [diameter / 2, -diameter / 2].map(
        offset => cutEdgeAt(session, section, [sx + depth, sy + 25 + offset]),
      )
      return run(session, {
        type: 'add_dimension', view: `@${section}`, kind: 'linear', along: 'view_y', a, b, text_at: [40 + diameter, 0],
      })
    })
    await refresh(host)
    const widths = () => dimensions.map(id => {
      const row = session.handle.dimensions().find(candidate => candidate.id === id)
      expect(row?.status, row?.message).toBe('ok')
      return row!.value!
    })
    widths().forEach((width, index) => expect(width).toBeCloseTo(bores[index][0], 6))

    // The bore moves both ways; a cut that stayed would read shorter chords.
    workspace.setPart('flange', 'Flange', flange(38, 30))
    await refresh(host)
    widths().forEach((width, index) => expect(width).toBeCloseTo(bores[index][0], 6))
    expect(session.handle.pickInfo(`cl:${section}`)?.at?.[0]).toBeCloseTo(session.handle.viewOrigin('v1')![0] + 38, 6)
    session.dispose()
  }, 300_000)

  it('leaves the bolt of a joint whole and still cuts its nut', async () => {
    const instance = (id: string, handle: string, docId: string): AssemblyFeature => ({
      id, kind: 'part_instance',
      instance: { handle, doc_id: docId, doc_rev: 0, transform: makeTransform([0, 0, 0], [0, 0, 0, 1]), fixed: true },
    } as AssemblyFeature)
    const offsets: Record<string, number> = { plate: 0, bolt: 0, nut: 10 }
    const workspace = new Workspace()
    workspace.setPart('p-plate', 'Plate', bored(30, 25, 10, [[9, 10]]))
    workspace.setPart('p-nut', 'Nut', bored(30, 25, 6, [[9, 6]]))
    workspace.setPart('p-bolt', 'Bolt', {
      features: [circleSketch('sk1', 30, 25, 8, FRONT), extrude('sk1', 'ex1', 20)],
    })
    workspace.set('joint', 'Joint', 'assembly', {
      version: 7, kind: 'assembly',
      features: [instance('i1', 'plate', 'p-plate'), instance('i2', 'bolt', 'p-bolt'), instance('i3', 'nut', 'p-nut')],
    } as AssemblyDoc)
    const session = openSession({ doc_id: 'joint', kind: 'assembly' })
    const host = createProjectionHost({
      engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG,
      partRefsOf: async () => undefined,
      assemblySolve: async (_docId, parts) => {
        const placed = parts.map(part => [part, makeTransform([0, 0, offsets[part.handle]], [0, 0, 0, 1])] as const)
        return {
          transforms: Object.fromEntries(placed.map(([part, transform]) => [part.handle, transform])),
          bodies: {}, localAnchors: {},
          leaves: Object.fromEntries(placed.map(([part, transform]) => [
            part.handle, [{ doc_id: part.doc_id, transform, visible: true }],
          ])),
          status: { verdict: 'fully_constrained', residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: {}, parts: {} },
        } as CompositeSolvePayload
      },
    })
    await refresh(host)
    const [ox, oy] = session.handle.viewOrigin('v1')!
    const section = cutThrough(session, host, [ox + 30, oy + 25], [ox + 200, oy + 25])
    await refresh(host)

    const drawn = () => {
      const picture = decodeDvp(host.viewProjections().get(section)!)
      const names = (rows: number[]) => [...new Set(rows.map(row => picture.bodies[row].instancePath))].sort()
      return {
        hatched: names((picture.regions ?? []).map(region => region.body)),
        lines: names(picture.segments.map(segment => (
          (segment.sourceKind === 0 ? picture.edges : picture.faces)[segment.source].body
        ))),
        // How far round each of the bolt's rims goes, in degrees.
        rims: picture.edges.flatMap(({ body, geom }) => (
          picture.bodies[body].instancePath === 'bolt' && 'radius' in geom
            ? [Math.round((Math.abs(geom.angle_end - geom.angle_start) * 180) / Math.PI)]
            : []
        )),
      }
    }
    expect(drawn().hatched).toEqual(['bolt', 'nut', 'plate'])
    // A cut through the axis leaves no full circle of the bolt.
    expect(drawn().rims.length).toBeGreaterThan(0)
    expect(Math.max(...drawn().rims)).toBeLessThan(360)

    const paths = session.handle.sectionParts(section)!
    expect([...paths].sort()).toEqual(['bolt', 'nut', 'plate'])
    expect(host.partName('joint', 'bolt', paths)).toMatch(/^Bolt/)
    expect(host.partName('joint', 'lost', paths)).toBeUndefined()
    run(session, { type: 'set_section_field', target: `@${section}`, field: 'uncut', value: { uncut: ['bolt'] } })
    await refresh(host)
    expect(drawn().hatched).toEqual(['nut', 'plate'])
    expect(drawn().lines).toContain('bolt')
    expect(drawn().rims).toEqual([360, 360])

    const stored = session.doc().features.find(feature => feature.id === section) as { section_view: SectionViewDef }
    expect(stored.section_view.uncut).toEqual(['bolt'])
    session.dispose()
  }, 300_000)
})
