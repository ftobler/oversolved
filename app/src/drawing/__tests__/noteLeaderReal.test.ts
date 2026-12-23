// @vitest-environment node
//
// The reported note over the real kernel: a flange with a round boss seen from
// the front, the boss side clicked partway up. The side is the silhouette of a
// round face, not an edge, and the tip belongs where it was clicked.

import { beforeAll, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { stringify as stringifyYaml } from 'yaml'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '@/drawing/engine'
import { newDrawingSession } from '@/drawing/session'
import { createProjectionHost, type ProjectionJob } from '@/drawing/projectionHost'
import { OCC_PIN_TAG } from '@/drawing/occPin'
import { resetProjectionCacheConnection } from '@/drawing/projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import { circleSketch, extrude, installProjectionKernel, oc, solveBytes } from '@/kernel/drawing/__tests__/projectTestUtils'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

const FLANGE = {
  features: [
    circleSketch('plate', 0, 0, 80),
    extrude('plate', 'flange', 10),
    circleSketch('round', 0, 0, 40),
    extrude('round', 'boss', 50, 'add'),
  ],
}

class MemoryWorkspace {
  text: string
  entry: EntryMeta

  constructor(text: string) {
    this.text = text
    this.entry = {
      id: 'part-1',
      path: 'documents/Flange.yaml',
      kind: 'document',
      name: 'Flange',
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

interface OutlineLine { pick: string; a: [number, number]; b: [number, number] }

/** The drawn silhouette lines of the view, in sheet millimetres. */
function outlineLines(svg: string): OutlineLine[] {
  const lines: OutlineLine[] = []
  for (const [tag] of svg.matchAll(/<line\b[^>]*>/g)) {
    const attribute = (name: string) => tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? ''
    const pick = attribute('data-pick')
    if (!pick.startsWith('o:v1:')) continue
    lines.push({
      pick,
      a: [Number(attribute('x1')), Number(attribute('y1'))],
      b: [Number(attribute('x2')), Number(attribute('y2'))],
    })
  }
  return lines
}

describeReal('note leader on a boss side (real OCC + doc-wasm)', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('puts the tip where the side was clicked, on both sides', async () => {
    const workspace = new MemoryWorkspace(stringifyYaml({ kind: 'part', ...FLANGE }))
    const opened = newDrawingSession({ seed: 7 })
    if (!opened.ok) throw new Error(opened.message)
    const session = opened.session
    const placed = session.execute({
      type: 'add_base_view', id: 'v1', sheet: '@s1',
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named: 'front' }, at: [160, 180],
    })
    if (!placed.ok) throw new Error(placed.message)
    const projector = async (job: ProjectionJob) => {
      const reply = await projectViews(job.spec, undefined, job.frames, job.anchors, job.unitScale)
      return reply === null ? null : {
        projections: reply.projections,
        resolutions: reply.resolutions,
        notes: reply.notes,
      }
    }
    const host = createProjectionHost({ engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG })
    await host.refresh()
    expect([...host.state().errors]).toEqual([])

    const svg = session.handle.render('interactive').map(group => group.svg).join('')
    // The boss sides stand 40 mm apart and at least 40 mm tall; the flange rim
    // is wider and lower.
    const sides = outlineLines(svg).filter(line => Math.abs(line.b[1] - line.a[1]) > 20)
    expect(sides).toHaveLength(2)
    expect(Math.abs(sides[0]!.a[0] - sides[1]!.a[0])).toBeCloseTo(40, 6)

    for (const { pick, a, b } of sides) {
      const click: [number, number] = [a[0] + 0.4 * (b[0] - a[0]), a[1] + 0.4 * (b[1] - a[1])]
      const answer = session.handle.leaderAt(pick, click[0], click[1])
      if (answer === null) throw new Error('the boss side takes no leader')
      expect(answer.tip[0]).toBeCloseTo(click[0], 6)
      expect(answer.tip[1]).toBeCloseTo(click[1], 6)

      const origin = answer.origin ?? [0, 0]
      const added = session.execute({
        type: 'add_note', attach: { view: '@v1' }, at: [60, 60], text: 'BOSS',
        leader: { anchor: answer.anchor, at: [click[0] - origin[0], click[1] - origin[1]] },
      })
      if (!added.ok) throw new Error(added.message)
      const id = added.createdIds[0]!
      expect(session.handle.notes().find(note => note.id === id)?.status).toBe('ok')
      const drawn = session.handle.render('interactive').map(group => group.svg).join('')
      const disc = [...drawn.matchAll(/<circle\b[^>]*>/g)].map(([tag]) => tag)
        .find(tag => tag.includes(`data-pick="n:${id}:tip"`)) ?? ''
      expect(Number(disc.match(/ cx="([^"]*)"/)?.[1])).toBeCloseTo(click[0], 3)
      expect(Number(disc.match(/ cy="([^"]*)"/)?.[1])).toBeCloseTo(click[1], 3)
    }
    host.dispose()
    session.dispose()
  }, 180_000)
})
