// @vitest-environment node
//
// Assembly pose labels and part references for a multi-part document: labels
// name the part and count only same-part copies, leaves carry partId, and a
// missing part fails before projection instead of falling back to a sibling.

import { describe, it, expect } from 'vitest'
import type { AssemblyDoc, PartDoc, Transform3D } from '@/types/cad'
import { MISSING_PART_ERROR } from '@/kernel/partBundle'
import { assemblyPoses, type AssemblyPoseSource } from '../assemblyPoses'
import type { CompositeSolvePayload } from '@/kernel/assemblyComposite'
import type { PartRef } from '@/utils/partRefs'
import { NO_PARTS_TO_PLACE } from '@/utils/partRefs'

const IDENTITY: Transform3D = { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }

function instance(handle: string, docId: string, partId?: string): AssemblyDoc['features'] extends infer F
  ? F extends Array<infer Row> ? Row : never : never {
  return {
    id: `inst_${handle}`,
    kind: 'part_instance',
    instance: {
      handle, doc_id: docId, ...(partId !== undefined && { part_id: partId }),
      doc_rev: 0, transform: IDENTITY,
    },
  } as never
}

function setup(refsFor: (docId: string) => PartRef[]) {
  const doc: AssemblyDoc = {
    version: 12,
    kind: 'assembly',
    features: [
      instance('a1', 'multi', 'body_a'),
      instance('a2', 'multi', 'body_a'),
      instance('b1', 'multi', 'body_b'),
    ],
  }
  const source: AssemblyPoseSource = {
    entry: (id) => id === 'asm'
      ? { kind: 'assembly', contentHash: 'a', trashed: false }
      : id === 'multi'
        ? { kind: 'part', contentHash: 'p', trashed: false }
        : null,
    spec: async (id) => id === 'asm'
      ? doc as unknown as Record<string, unknown>
      : id === 'multi' ? { kind: 'part', features: [] } : null,
    readAssembly: async () => null,
    partDoc: (id) => id === 'multi' ? { version: 12, kind: 'part', features: [] } as PartDoc : undefined,
    partRefsOf: async (id) => id === 'multi' ? refsFor(id) : undefined,
    nameOf: (id) => id === 'asm' ? 'Machine' : id === 'multi' ? 'Kit' : id,
  }
  const solve = async (
    _docId: string,
    parts: Array<{ handle: string; doc_id: string; part_id?: string; transform: Transform3D }>,
  ): Promise<CompositeSolvePayload> => ({
    transforms: Object.fromEntries(parts.map(part => [part.handle, part.transform])),
    bodies: {},
    localAnchors: {},
    leaves: Object.fromEntries(parts.map(part => [part.handle, [{
      doc_id: part.doc_id,
      ...(part.part_id !== undefined && { part_id: part.part_id }),
      transform: part.transform,
      visible: true,
    }]])),
    status: {
      verdict: 'fully_constrained', residualNorm: 0, rank: 0, dof: 0, iters: 0,
      mates: {}, parts: {},
    },
  })
  return { doc, source, solve }
}

describe('assemblyPoses part references', () => {
  it('labels each part by name and counts only copies of the same part', async () => {
    const refs: PartRef[] = [
      { docId: 'multi', partId: 'body_a', name: 'Bracket', index: 0 },
      { docId: 'multi', partId: 'body_b', name: 'Plate', index: 1 },
    ]
    const { doc, source, solve } = setup(() => refs)
    const result = await assemblyPoses('asm', doc, { source, solve })
    expect(result.leaves.map(leaf => leaf.label)).toEqual([
      'Kit: Bracket', 'Kit: Bracket (2)', 'Kit: Plate',
    ])
    expect(result.leaves.map(leaf => leaf.partId)).toEqual(['body_a', 'body_a', 'body_b'])
    expect(result.parts.map(part => part.partId)).toEqual(['body_a', 'body_a', 'body_b'])
  })

  it('fails a missing or zero-part reference by name before projection', async () => {
    const missing = setup(() => [
      { docId: 'multi', partId: 'body_a', name: 'Bracket', index: 0 },
    ])
    const missingDoc = { ...missing.doc, features: [instance('a1', 'multi', 'gone')] }
    await expect(assemblyPoses('asm', missingDoc, { source: missing.source, solve: missing.solve }))
      .rejects.toThrow(MISSING_PART_ERROR)

    const zero = setup(() => [])
    await expect(assemblyPoses('asm', zero.doc, { source: zero.source, solve: zero.solve }))
      .rejects.toThrow(NO_PARTS_TO_PLACE)
  })
})
