// @vitest-environment node
//
// A rigid sub-assembly's leaves enter the drawing at the composed world pose,
// named by the full `top/child` handle path the solve's `leaves` carries. The
// solve is a fake here (the assembly suite owns mate solving); the projection
// and identity are the real OCC kernel.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { assemblyPoses, type AssemblyPoseSource } from '@/drawing/assemblyPoses'
import { parseDocumentSpec } from '@/workspace/docRefs'
import { projectViews } from '../projectViews'
import { decodeDvp } from '../dvpCodec'
import { boxDoc, FRAMES, installProjectionKernel, oc, solveBytes } from './projectTestUtils'
import { composeTransforms, makeTransform } from '@/utils/transform3d'
import { sha256Hex } from '@/kernel/sha256'
import type { AssemblyDoc, AssemblyFeature, Transform3D } from '@/types/cad'
import type { CompositeSolvePayload } from '@/kernel/assemblyComposite'


const IDENTITY = makeTransform([0, 0, 0], [0, 0, 0, 1])
const SHIFT = makeTransform([30, 0, 0], [0, 0, 0, 1])

function instance(id: string, handle: string, docId: string, transform: Transform3D): AssemblyFeature {
  return { id, kind: 'part_instance', instance: { handle, doc_id: docId, transform } } as AssemblyFeature
}

const CHILD: AssemblyDoc = {
  version: 7,
  kind: 'assembly',
  features: [instance('ci', 'leaf', 'leaf-part', IDENTITY)],
}
const TOP: AssemblyDoc = {
  version: 7,
  kind: 'assembly',
  features: [instance('ti', 'rigid', 'child-asm', SHIFT)],
}
const LEAF_PART = { ...boxDoc(10, 10, 10) }

function hash(value: unknown): string {
  return sha256Hex(JSON.stringify(value))
}

function specOf(value: unknown): Record<string, unknown> {
  const parsed = parseDocumentSpec(JSON.stringify(value))
  if (parsed === null) throw new Error('test document is not a spec')
  return parsed
}

const SOURCE: AssemblyPoseSource = {
  entry: (docId) => {
    if (docId === 'top' || docId === 'child-asm') {
      return { kind: 'assembly', contentHash: hash(docId), trashed: false }
    }
    if (docId === 'leaf-part') {
      return { kind: 'part', contentHash: hash(LEAF_PART), trashed: false }
    }
    return null
  },
  spec: async (docId) => {
    if (docId === 'top') return specOf(TOP)
    if (docId === 'child-asm') return specOf(CHILD)
    if (docId === 'leaf-part') return specOf(LEAF_PART)
    return null
  },
  readAssembly: async (docId) => docId === 'child-asm' ? CHILD : null,
  partDoc: (docId) => docId === 'leaf-part' ? LEAF_PART as never : undefined,
  nameOf: (docId) => docId === 'leaf-part' ? 'Bracket' : docId,
}

function payload(transforms: Record<string, Transform3D>, leaves: CompositeSolvePayload['leaves']): CompositeSolvePayload {
  return { transforms, bodies: {}, localAnchors: {}, leaves }
}

describeReal('a rigid sub-assembly in a drawing (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    installProjectionKernel()
  })

  it('projects its leaf at the composed transform with the top/child path', async () => {
    const poses = await assemblyPoses('top', TOP, {
      source: SOURCE,
      solve: async (docId) => {
        if (docId === 'child-asm') {
          return payload({ leaf: IDENTITY }, {
            leaf: [{ doc_id: 'leaf-part', transform: IDENTITY, visible: true }],
          })
        }
        return payload({ rigid: SHIFT }, {
          rigid: [{
            doc_id: 'leaf-part',
            transform: composeTransforms(SHIFT, IDENTITY),
            visible: true,
            path: 'leaf',
          }],
        })
      },
    })
    expect(poses.leaves.map(leaf => leaf.path)).toEqual(['rigid/leaf'])
    expect(poses.parts.map(part => part.path)).toEqual(['rigid/leaf'])
    expect(poses.parts[0].transform.tx).toBeCloseTo(30, 9)

    const result = await projectViews({}, undefined, [FRAMES.front], [], 1, {
      kind: 'assembly',
      parts: poses.parts,
    })
    expect(result).not.toBeNull()
    const projection = decodeDvp(result!.projections[0]!)
    expect(projection.bodies.map(body => body.instancePath)).toEqual(['rigid/leaf'])
    const xs: number[] = []
    for (const segment of projection.segments) {
      if (segment.curve !== 0) continue
      const [x0, , x1] = segment.params
      xs.push(x0, x1)
    }
    expect(Math.min(...xs)).toBeCloseTo(30, 6)
    expect(Math.max(...xs)).toBeCloseTo(40, 6)
  }, 180_000)

  it('leaves a hidden child leaf out of the view', async () => {
    const poses = await assemblyPoses('top', TOP, {
      source: SOURCE,
      solve: async (docId) => docId === 'child-asm'
        ? payload({ leaf: IDENTITY }, {
          leaf: [{ doc_id: 'leaf-part', transform: IDENTITY, visible: true }],
        })
        : payload({ rigid: SHIFT }, {
          rigid: [{
            doc_id: 'leaf-part',
            transform: composeTransforms(SHIFT, IDENTITY),
            visible: false,
            path: 'leaf',
          }],
        }),
    })
    expect(poses.leaves).toEqual([])
    expect(poses.parts).toEqual([])
  }, 180_000)
})
