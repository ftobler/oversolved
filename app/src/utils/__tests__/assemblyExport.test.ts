import { describe, it, expect } from 'vitest'
import type { AssemblyDoc, PartInstance, Transform3D } from '@/types/cad'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import {
  buildExportParts,
  buildExportPartsFromLeaves,
  exportableInstances,
  flattenExportLeaves,
} from '@/utils/assemblyExport'

const MOVED: Transform3D = { tx: 10, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }

function instance(handle: string, doc_id: string, extra: Partial<PartInstance> = {}): PartInstance {
  return { handle, doc_id, doc_rev: 1, transform: IDENTITY_TRANSFORM, ...extra }
}

function doc(instances: PartInstance[]): AssemblyDoc {
  return {
    kind: 'assembly',
    features: instances.map(i => ({ id: `f_${i.handle}`, kind: 'part_instance' as const, instance: i })),
  }
}

describe('exportableInstances', () => {
  it('returns part instances in document order', () => {
    const d = doc([instance('h1', 'doc_a'), instance('h2', 'doc_b')])
    expect(exportableInstances(d).map(i => i.handle)).toEqual(['h1', 'h2'])
  })

  it('drops a hidden instance: the export mirrors the visible scene', () => {
    const d = doc([instance('h1', 'doc_a', { visible: false }), instance('h2', 'doc_b')])
    expect(exportableInstances(d).map(i => i.handle)).toEqual(['h2'])
  })

  it('keeps an instance whose visible flag was never written', () => {
    expect(exportableInstances(doc([instance('h1', 'doc_a')]))).toHaveLength(1)
  })

  it('ignores mate features and an empty document', () => {
    const d: AssemblyDoc = {
      kind: 'assembly',
      features: [{ id: 'm1', kind: 'mate', mate: undefined }],
    }
    expect(exportableInstances(d)).toEqual([])
    expect(exportableInstances({ kind: 'assembly', features: [] })).toEqual([])
  })
})

describe('buildExportParts', () => {
  const contents = {
    doc_a: { id: 'ignored', features: [{ id: 'Origin' }, { id: 'Top' }, { id: 'ex1' }] },
    doc_b: { features: [{ id: 'ex2' }] },
  }

  it('strips the built-in features and stamps the part doc id onto the spec', () => {
    const parts = buildExportParts([instance('h1', 'doc_a')], {}, contents)
    expect(parts).toHaveLength(1)
    expect(parts[0].spec.id).toBe('doc_a')
    expect(parts[0].spec.features).toEqual([{ id: 'ex1' }])
  })

  it('carries the solved transform, not the placed seed', () => {
    const parts = buildExportParts([instance('h1', 'doc_a')], { h1: MOVED }, contents)
    expect(parts[0].transform).toEqual(MOVED)
  })

  it('falls back to the seed transform when the solve produced none for a handle', () => {
    const parts = buildExportParts([instance('h1', 'doc_a', { transform: MOVED })], {}, contents)
    expect(parts[0].transform).toEqual(MOVED)
  })

  it('exports two instances of one part at their own transforms', () => {
    const parts = buildExportParts(
      [instance('h1', 'doc_a'), instance('h2', 'doc_a')],
      { h1: IDENTITY_TRANSFORM, h2: MOVED },
      contents,
    )
    expect(parts.map(p => p.transform)).toEqual([IDENTITY_TRANSFORM, MOVED])
  })

  it('skips an instance whose part document could not be loaded', () => {
    const parts = buildExportParts([instance('h1', 'missing'), instance('h2', 'doc_b')], {}, contents)
    expect(parts).toHaveLength(1)
    expect(parts[0].spec.id).toBe('doc_b')
  })

  it('treats a feature-less part document as having no features', () => {
    const parts = buildExportParts([instance('h1', 'doc_c')], {}, { doc_c: {} })
    expect(parts[0].spec.features).toEqual([])
  })
})

describe('flattenExportLeaves', () => {
  const childLeaves = (handle: string) => ({
    [handle]: [
      { doc_id: 'part_left', transform: { ...IDENTITY_TRANSFORM, tx: 100 }, visible: true, path: 'left' },
      { doc_id: 'part_right', transform: { ...IDENTITY_TRANSFORM, tx: 110 }, visible: true, path: 'right' },
    ],
  })

  it('replaces a sub-assembly instance with its leaves at composed world poses', () => {
    const leaves = flattenExportLeaves([instance('sub', 'asm-child')], childLeaves('sub'))
    expect(leaves).toEqual([
      { doc_id: 'part_left', transform: { ...IDENTITY_TRANSFORM, tx: 100 } },
      { doc_id: 'part_right', transform: { ...IDENTITY_TRANSFORM, tx: 110 } },
    ])
  })

  it('drops a hidden sub-assembly whole, and a leaf its own document hides', () => {
    expect(flattenExportLeaves([instance('sub', 'asm-child', { visible: false })], childLeaves('sub'))).toEqual([])

    const docHidden = childLeaves('sub')
    docHidden.sub[1] = { ...docHidden.sub[1], visible: false }
    expect(flattenExportLeaves([instance('sub', 'asm-child')], docHidden).map(l => l.doc_id))
      .toEqual(['part_left'])
  })

  it('falls back to the instance seed when no solve produced leaves', () => {
    const leaves = flattenExportLeaves([instance('h1', 'doc_a', { transform: MOVED })], {})
    expect(leaves).toEqual([{ doc_id: 'doc_a', transform: MOVED }])
  })

  it('preserves part_id on fallback and solved leaves and forwards it to export specs', () => {
    const seed = flattenExportLeaves(
      [instance('h1', 'doc_a', { transform: MOVED, part_id: 'body_a' })],
      {},
    )
    expect(seed).toEqual([{ doc_id: 'doc_a', part_id: 'body_a', transform: MOVED }])
    const solved = flattenExportLeaves(
      [instance('sub', 'asm-child')],
      { sub: [{ doc_id: 'doc_a', part_id: 'body_b', transform: MOVED, visible: true, path: 'c' }] },
    )
    expect(solved).toEqual([{ doc_id: 'doc_a', part_id: 'body_b', transform: MOVED }])
    const contents = { doc_a: { features: [{ id: 'ex1' }] } }
    expect(buildExportPartsFromLeaves(solved, contents)[0].partId).toBe('body_b')
    expect(buildExportParts(
      [instance('h1', 'doc_a', { part_id: 'body_a' })], {}, contents,
    )[0].partId).toBe('body_a')
  })

  it('emits one export spec per leaf, even for two leaves of the same document', () => {
    const contents = { part_left: { features: [{ id: 'Origin' }, { id: 'ex1' }] } }
    const parts = buildExportPartsFromLeaves(
      [
        { doc_id: 'part_left', transform: { ...IDENTITY_TRANSFORM, tx: 1 } },
        { doc_id: 'part_left', transform: { ...IDENTITY_TRANSFORM, tx: 2 } },
      ],
      contents,
    )
    expect(parts.map(part => part.transform.tx)).toEqual([1, 2])
    expect(parts[0].spec.features).toEqual([{ id: 'ex1' }])
  })
})
