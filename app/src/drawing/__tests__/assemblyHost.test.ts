// @vitest-environment node
//
// The assembly arm of the projection host with fake clients: a deep part edit
// moves the recursive closure key and re-runs exactly one assembly job, and a
// failed mate solve is a yellow note on every view of the source.

import { describe, expect, it } from 'vitest'
import { sha256Hex } from '@/kernel/sha256'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'
import type { AssemblyDoc } from '@/types/cad'
import { makeTransform } from '@/utils/transform3d'
import type { CompositeSolvePayload } from '@/kernel/assemblyComposite'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import type {
  DrawingProjectionRequest,
  DrawingResolutionRow,
  DrawingResult,
} from '../engine'
import { createProjectionHost, type ProjectionJob, type ProjectionWorkspace } from '../projectionHost'

const IDENTITY = makeTransform([0, 0, 0], [0, 0, 0, 1])
const OK: AssemblySolveStatus = {
  verdict: 'fully_constrained', residualNorm: 0, rank: 0, dof: 0, iters: 0, mates: {}, parts: {},
}

function partText(label: string): string {
  return `kind: part\nfeatures: []\n# ${label}\n`
}

function assemblyDoc(): AssemblyDoc {
  return {
    version: 7,
    kind: 'assembly',
    features: [{
      id: 'i1', kind: 'part_instance',
      instance: { handle: 'a', doc_id: 'part-a', doc_rev: 0, transform: IDENTITY, fixed: true },
    }],
  }
}

class FakeWorkspace implements ProjectionWorkspace {
  readonly text = new Map<string, string>()
  readonly entries = new Map<string, EntryMeta>()

  constructor() {
    this.setText('part-a', 'Bracket', 'part', partText('one'))
    this.setDoc('machine', 'Machine', 'assembly', assemblyDoc())
  }

  setText(id: string, name: string, docKind: 'part' | 'assembly', text: string): void {
    this.text.set(id, text)
    this.entries.set(id, {
      id, path: `documents/${name}.yaml`, kind: 'document', name, docKind,
      rev: 1, contentHash: sha256Hex(text),
    })
  }

  setDoc(id: string, name: string, docKind: 'part' | 'assembly', doc: unknown): void {
    this.setText(id, name, docKind, JSON.stringify(doc))
  }

  async listEntries(): Promise<EntryMeta[]> {
    return [...this.entries.values()]
  }

  async readEntry(id: string): Promise<WorkspaceEntry> {
    const entry = this.entries.get(id)
    if (!entry) throw new Error(`no entry ${id}`)
    return { ...entry, text: this.text.get(id) ?? '' }
  }

  async resolveFile(): Promise<Uint8Array | undefined> {
    return undefined
  }
}

class FakeEngine {
  readonly projections: { key: string; generation: string }[] = []
  readonly resolutions: DrawingResolutionRow[][] = []
  private readonly requests: DrawingProjectionRequest[]

  constructor(requests: DrawingProjectionRequest[]) {
    this.requests = requests
  }

  projectionRequests(): DrawingProjectionRequest[] {
    return this.requests
  }

  setProjection(key: string, generation: string): DrawingResult {
    this.projections.push({ key, generation })
    return { ok: true, created: [], touched: [] }
  }

  setResolutions(_source: string, _generation: string, rows: DrawingResolutionRow[]): DrawingResult {
    this.resolutions.push(rows)
    return { ok: true, created: [], touched: [] }
  }
}

function request(view: string): DrawingProjectionRequest {
  return {
    key: `key-${view}`,
    view,
    source: { doc_id: 'machine', kind: 'assembly' },
    frame: { origin: [0, 0, 0], dir: [0, 0, -1], x_dir: [1, 0, 0] },
    options: { hidden: true, smooth: true, algo: 'exact' },
    anchors: [],
  }
}

function solved(status: AssemblySolveStatus = OK): (docId: string, parts: { handle: string; doc_id: string }[]) => Promise<CompositeSolvePayload | null> {
  return async (docId, parts) => {
    if (docId !== 'machine') return null
    const transforms: Record<string, typeof IDENTITY> = {}
    const leaves: NonNullable<CompositeSolvePayload['leaves']> = {}
    for (const part of parts) {
      transforms[part.handle] = IDENTITY
      leaves[part.handle] = [{ doc_id: part.doc_id, transform: IDENTITY, visible: true }]
    }
    return { transforms, bodies: {}, localAnchors: {}, leaves, status }
  }
}

describe('assembly projection host', () => {
  it('re-projects a sub-assembly view when a deep part changes', async () => {
    const workspace = new FakeWorkspace()
    workspace.setDoc('sub-asm', 'Sub', 'assembly', {
      version: 7,
      kind: 'assembly',
      features: [{
        id: 'i1', kind: 'part_instance',
        instance: { handle: 'leaf', doc_id: 'part-a', doc_rev: 0, transform: IDENTITY, fixed: true },
      }],
    })
    workspace.setDoc('machine', 'Machine', 'assembly', {
      version: 7,
      kind: 'assembly',
      features: [{
        id: 'i1', kind: 'part_instance',
        instance: { handle: 'sub', doc_id: 'sub-asm', doc_rev: 0, transform: IDENTITY, fixed: true },
      }],
    })
    const engine = new FakeEngine([request('v1')])
    const jobs: ProjectionJob[] = []
    const host = createProjectionHost({
      engine,
      workspace,
      assemblySolve: async (docId, parts) => {
        if (docId === 'sub-asm') {
          return {
            transforms: { leaf: IDENTITY },
            bodies: {},
            localAnchors: {},
            leaves: { leaf: [{ doc_id: 'part-a', transform: IDENTITY, visible: true }] },
            status: OK,
          }
        }
        if (docId !== 'machine') return null
        const handle = parts[0]?.handle ?? 'sub'
        return {
          transforms: { [handle]: IDENTITY },
          bodies: {},
          localAnchors: {},
          leaves: { [handle]: [{ doc_id: 'part-a', transform: IDENTITY, visible: true, path: 'leaf' }] },
          status: OK,
        }
      },
      projector: async (job) => {
        jobs.push(job)
        return { projections: job.frames.map(() => Uint8Array.from([1])), resolutions: [], notes: [] }
      },
      fingerprint: 'assembly-host-1',
      occPinTag: 'pin',
      partRefsOf: async docId => [{ docId, partId: 'body_1', name: 'part 1', index: 0 }],
    })
    await host.refresh()
    expect(jobs).toHaveLength(1)
    expect(jobs[0].source?.parts.map(part => part.path)).toEqual(['sub/leaf'])
    // The kernel names a body by the instance's label in its notes.
    expect(jobs[0].source?.parts[0].label).toBe('Bracket')
    const generation = engine.projections[0].generation

    workspace.setText('part-a', 'Bracket', 'part', partText('two'))
    await host.refresh()
    expect(jobs).toHaveLength(2)
    expect(engine.projections[1].generation).not.toBe(generation)
    expect(jobs[1].source?.parts.map(part => part.path)).toEqual(['sub/leaf'])
  })

  it('re-runs exactly one assembly job after a deep part edit, not one per view', async () => {
    const workspace = new FakeWorkspace()
    const engine = new FakeEngine([request('v1'), request('v2')])
    const jobs: ProjectionJob[] = []
    const host = createProjectionHost({
      engine,
      workspace,
      assemblySolve: solved(),
      projector: async (job) => {
        jobs.push(job)
        return {
          projections: job.frames.map(() => Uint8Array.from([1])),
          resolutions: [],
          notes: [],
        }
      },
      fingerprint: 'assembly-host-1',
      occPinTag: 'pin',
      partRefsOf: async docId => [{ docId, partId: 'body_1', name: 'part 1', index: 0 }],
    })
    await host.refresh()
    expect(jobs).toHaveLength(1)
    expect(jobs[0].source?.kind).toBe('assembly')
    expect(jobs[0].frames).toHaveLength(2)
    const generation = engine.projections[0].generation

    workspace.setText('part-a', 'Bracket', 'part', partText('two'))
    await host.refresh()
    expect(jobs).toHaveLength(2)
    expect(engine.projections[2].generation).not.toBe(generation)
    expect(engine.projections.filter(call => call.key === 'key-v1')).toHaveLength(2)
    expect(engine.projections.filter(call => call.key === 'key-v2')).toHaveLength(2)
  })

  it('projects at the last solved poses with the verdict as a note', async () => {
    const workspace = new FakeWorkspace()
    const engine = new FakeEngine([request('v1')])
    const host = createProjectionHost({
      engine,
      workspace,
      assemblySolve: solved({
        ...OK,
        verdict: 'overconstrained',
        error: 'the mate set is overconstrained',
      }),
      projector: async (job) => ({
        projections: job.frames.map(() => Uint8Array.from([1])),
        resolutions: [],
        notes: [],
      }),
      fingerprint: 'assembly-host-1',
      occPinTag: 'pin',
      partRefsOf: async docId => [{ docId, partId: 'body_1', name: 'part 1', index: 0 }],
    })
    await host.refresh()
    expect(host.state().errors.size).toBe(0)
    const note = host.state().notes.get('v1')
    expect(note?.code).toBe('assembly-unsolved')
    expect(note?.message).toContain('poses are the last solved')
    expect(engine.projections).toHaveLength(1)
  })
})
