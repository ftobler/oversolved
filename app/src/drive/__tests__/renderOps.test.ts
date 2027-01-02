// @vitest-environment node
//
// Focused renderOps checks: the empty-spline placeholder keeps its hiddenEdges
// slot without painting, the assembly mesh collector filters hidden nested
// leaves, and an unavailable kernel reports null instead of an empty render.

import { describe, it, expect, vi } from 'vitest'
import type { AssemblyDoc, EdgeData, PartDoc, Transform3D } from '@/types/cad'
import type { AssemblyBuildResponse, MeshPayload } from '@/kernel/solveAssembly'

vi.mock('@/kernel/solveLocally', async importOriginal => {
  const actual = await importOriginal<typeof import('@/kernel/solveLocally')>()
  return {
    ...actual,
    runEphemeralBuild: vi.fn(),
  }
})

const kernel = await import('@/kernel/solveLocally')
const { convertRenderEdges, assemblyRenderMeshes, renderAssemblyHeadless } = await import('../renderOps')
const { emptyDriveAssemblyDoc } = await import('../headlessAssembly')

const IDENTITY: Transform3D = { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }
const BACKGROUND = [22, 23, 29]

function isBackgroundPixel(rgba: Uint8ClampedArray, x: number, y: number, width: number): boolean {
  const o = (y * width + x) * 4
  return rgba[o] === BACKGROUND[0] && rgba[o + 1] === BACKGROUND[1] && rgba[o + 2] === BACKGROUND[2]
}

describe('renderOps edge conversion', () => {
  it('keeps an empty-spline placeholder slot aligned and paints no stray pixel', async () => {
    const { rasterizeMeshes } = await import('../renderPng')
    const blank: EdgeData = { kind: 'spline', points: [] }
    const line: EdgeData = { kind: 'line', start: [-1, 0, 0], end: [1, 0, 0] }
    const converted = convertRenderEdges([blank, line], ['e_blank', 'e_line'])
    expect(converted).toHaveLength(2)
    expect(converted[0]).toMatchObject({
      id: 'e_blank',
      kind: 'b-spline',
      points: [],
      endpoints: [[0, 0, 0], [0, 0, 0]],
    })
    expect(converted[1]).toMatchObject({ id: 'e_line', kind: 'line' })

    // The placeholder alone paints nothing: every pixel stays background.
    const placeholderOnly = rasterizeMeshes([{
      vertices: new Float32Array(0),
      indices: new Uint32Array(0),
      edges: converted.slice(0, 1),
    }], { width: 32, height: 32, view: 'front' })!
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        expect(isBackgroundPixel(placeholderOnly, x, y, 32), `pixel ${x},${y}`).toBe(true)
      }
    }

    // hiddenEdges [1] still names the line after the placeholder slot, and the
    // kept line proves the edge loop actually paints when visible.
    const hiddenLine = rasterizeMeshes([{
      vertices: new Float32Array(0),
      indices: new Uint32Array(0),
      edges: converted,
      hiddenEdges: [1],
    }], { width: 32, height: 32, view: 'front' })!
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        expect(isBackgroundPixel(hiddenLine, x, y, 32), `pixel ${x},${y}`).toBe(true)
      }
    }
    const visibleLine = rasterizeMeshes([{
      vertices: new Float32Array(0),
      indices: new Uint32Array(0),
      edges: converted.slice(1),
    }], { width: 32, height: 32, view: 'front' })!
    let painted = 0
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        if (!isBackgroundPixel(visibleLine, x, y, 32)) painted += 1
      }
    }
    expect(painted).toBeGreaterThan(0)
  })
})

describe('renderOps assembly mesh filtering', () => {
  const mesh = (leafPath?: string): MeshPayload => ({
    vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
    faceIdsPerTriangle: new Uint32Array([0]),
    edges: [],
    ...(leafPath !== undefined && { leafPath }),
  })

  it('skips a nested hidden leaf named by response.leaves[handle] and keeps visible ones', () => {
    const visibleLeaf = mesh('a')
    const hiddenLeaf = mesh('b')
    const direct = mesh()
    const response: Pick<AssemblyBuildResponse, 'bodies' | 'leaves'> = {
      bodies: { sub: [visibleLeaf, hiddenLeaf], direct: [direct] },
      leaves: {
        sub: [
          { doc_id: 'leaf_a', transform: IDENTITY, visible: true, path: 'a' },
          { doc_id: 'leaf_b', transform: IDENTITY, visible: false, path: 'b' },
        ],
      },
    }
    const meshes = assemblyRenderMeshes(emptyDriveAssemblyDoc(), response)
    expect(meshes).toHaveLength(2)
    expect(meshes[0].vertices).toBe(visibleLeaf.vertices)
    expect(meshes[0].indices).toBe(visibleLeaf.indices)
    expect(meshes[1].vertices).toBe(direct.vertices)
  })
})

describe('renderOps unavailable kernel', () => {
  it('returns null when the unavailable OCC build lands as a part outcome error', async () => {
    vi.mocked(kernel.runEphemeralBuild).mockReset()
    vi.mocked(kernel.runEphemeralBuild).mockResolvedValue(null)
    const part: PartDoc = { version: 1, kind: 'part', features: [] } as PartDoc
    const base = emptyDriveAssemblyDoc()
    const doc = {
      ...base,
      features: [
        ...(base.features ?? []),
        {
          id: 'inst_p',
          kind: 'part_instance',
          instance: { handle: 'p', doc_id: 'p', doc_rev: 0, transform: IDENTITY },
        },
      ],
    } as AssemblyDoc
    const result = await renderAssemblyHeadless(doc, new Map([['p', part]]), {
      view: 'home',
      width: 64,
      height: 64,
    })
    expect(result).toBeNull()
  })
})
