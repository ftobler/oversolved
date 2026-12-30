// @vitest-environment node
//
// A drawing base view whose source is a nested assembly: the headless drawing
// session's SourceWorkspace exposes the flat binding's nested assembly entry,
// assemblyPoses walks it, and the projector receives the leaf parts at their
// composed paths.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AssemblyDoc, PartDoc } from '@/types/cad'
import type { DrawingSourceDoc } from '../headlessDrawing'
import type { ProjectionJob } from '@/drawing/projectionHost'
import { installDrawingWasm } from '@/drawing/engine'
import { encodeDvp } from '@/kernel/drawing/dvpCodec'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installProjectionKernel, oc, solveBytes, uninstallProjectionKernel } from '@/kernel/drawing/__tests__/projectTestUtils'
import { emptyDriveAssemblyDoc } from '../headlessAssembly'
import { runDrawing, type HeadlessDrawingRunOptions } from '../headlessOps'
import { boxHolePart } from './drawingFixtures'

const docWasm = loadDocWasmNode()
const describeReal = oc && solveBytes && docWasm ? describe : describe.skip

function instance(handle: string, docId: string) {
  return {
    id: `inst_${handle}`,
    kind: 'part_instance' as const,
    instance: {
      handle, doc_id: docId, doc_rev: 0,
      transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
    },
  }
}

function nestedAssembly(): { doc: AssemblyDoc; parts: Map<string, PartDoc | AssemblyDoc> } {
  const leaf = boxHolePart()
  const child = emptyDriveAssemblyDoc()
  child.features = [...(child.features ?? []), instance('leaf', 'part-1')]
  const parent = emptyDriveAssemblyDoc()
  parent.features = [...(parent.features ?? []), instance('sub', 'sub')]
  return {
    doc: parent,
    parts: new Map<string, PartDoc | AssemblyDoc>([['sub', child], ['part-1', leaf]]),
  }
}

describeReal('headless drawing of a nested assembly source', () => {
  beforeAll(() => {
    installDrawingWasm(docWasm!)
    installProjectionKernel()
  })
  afterAll(() => {
    uninstallProjectionKernel()
  })

  it('projects the leaves of a sub-assembly at their composed paths', async () => {
    const { doc, parts } = nestedAssembly()
    const sources = new Map<string, DrawingSourceDoc>([['asm', { kind: 'assembly', doc, parts }]])
    const jobs: ProjectionJob[] = []
    const projector: HeadlessDrawingRunOptions['projector'] = async (job) => {
      jobs.push(job)
      return {
        projections: job.frames.map(frame => encodeDvp({
          unitToMm: 1,
          frame: { origin: frame.origin, dir: frame.dir, x_dir: frame.x_dir },
          bodies: [], edges: [], vertices: [], faces: [], segments: [], depthNear: 0, depthFar: 0, hlrMs: 0,
        })),
        resolutions: [],
        notes: [],
      }
    }
    const result = await runDrawing({
      doc: null,
      steps: [{
        mutation: {
          type: 'add_base_view', id: 'v1', sheet: '@s1',
          source: { doc_id: 'asm', kind: 'assembly' },
          orientation: { named: 'front' }, at: [160, 180],
        },
      }],
      sources,
      projector,
    })
    expect(result.ok, result.summary).toBe(true)
    expect(jobs).toHaveLength(1)
    expect(jobs[0].source?.kind).toBe('assembly')
    expect(jobs[0].source?.parts.map(part => part.path)).toEqual(['sub/leaf'])
  }, 180_000)
})
