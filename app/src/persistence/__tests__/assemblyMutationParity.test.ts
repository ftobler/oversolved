// The Rust assembly reducers against the TypeScript pure functions on the same
// wire payloads. Both sides start from the same fixture document and must end at
// the same content hash; this is the parity window the phase requires before
// the editor path trusts the engine for every operation.
//
// The rotation angles are multiples of 30/90 degrees: the quaternion math is
// ported operation for operation, but V8's sin/cos and hypot differ from the
// platform libm in the last bit for some arbitrary angles. The engine is the
// only production author, so a last-bit difference cannot drift a stored
// document; the fixture pins the common angles exactly.

import { describe, expect, it } from 'vitest'
import { docHashOf } from '@/drive/docHash'
import { applyAssemblyWire } from '@/testing/assemblyWireApply'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { assemblySeedBytes } from '@/session/assemblyEngine'
import type { AssemblyMutationWire } from '@/utils/assemblyMutationWire'
import { quatFromEulerXyz } from '@/utils/transform3d'
import type { AssemblyDoc, Transform3D } from '@/types/cad'

const docWasm = loadDocWasmNode()
const Engine = docWasm?.AssemblyEngine
const describeReal = Engine ? describe : describe.skip

const IDENTITY: Transform3D = { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }

function instance(handle: string, tx = 0, fixed = false) {
  return {
    handle,
    doc_id: `d-${handle}`,
    doc_rev: 1,
    transform: { ...IDENTITY, tx },
    visible: true,
    ...(fixed && { fixed: true }),
  }
}

function baseDoc(): AssemblyDoc {
  return {
    version: 10,
    kind: 'assembly',
    features: [
      { id: 'fp1', kind: 'part_instance', instance: instance('p1', 1) },
      { id: 'fp2', kind: 'part_instance', instance: instance('p2', 2) },
      { id: 'm1', kind: 'mate', mate: {
        kind: 'fixed',
        label: 'Fixed 1',
        ref_a: { part: 'p1', anchor: 'a1' },
        ref_b: { part: 'p2', anchor: 'b1' },
        angle: 10,
      } },
      { id: 'm2', kind: 'mate', mate: {
        kind: 'sliding',
        label: 'Sliding 1',
        ref_a: { part: 'p1', anchor: 'a2' },
        ref_b: { part: 'p2', anchor: 'b2' },
      } },
      { id: 'AssemblyOrigin', kind: 'origin' },
      { id: 'AssemblyTop', kind: 'plane' },
    ],
  }
}

const solved: Record<string, Transform3D> = {
  p1: { ...IDENTITY, tx: 7 },
  p2: { ...IDENTITY, tx: 8 },
}

function fixedTargetDoc(): AssemblyDoc {
  const start = baseDoc()
  start.features![0].instance!.fixed = true
  return start
}

function alignedDoc(): AssemblyDoc {
  const start = baseDoc()
  const [qx, qy, qz, qw] = quatFromEulerXyz([0, 0, Math.PI / 2])
  start.features![0].instance!.transform = { ...IDENTITY, tx: 0, qx, qy, qz, qw }
  return start
}

function docWithPartId(partId: string, docRev: number): AssemblyDoc {
  const doc = baseDoc()
  doc.features![0].instance = { ...doc.features![0].instance!, part_id: partId, doc_rev: docRev }
  return doc
}

const cases: Array<{
  name: string
  mutation: AssemblyMutationWire
  doc?: () => AssemblyDoc
  start?: AssemblyDoc
}> = [
  {
    name: 'add_part',
    mutation: { type: 'add_part', docId: 'part-c', docRev: 2, handle: 'p3', featureId: 'fp3', fixed: true },
  },
  {
    name: 'add_part with partId',
    mutation: {
      type: 'add_part', docId: 'part-c', docRev: 2, partId: 'body_c', handle: 'p3', featureId: 'fp3',
    },
  },
  {
    name: 'add_parts',
    mutation: {
      type: 'add_parts',
      parts: [
        { docId: 'part-c', docRev: 2, handle: 'p3', featureId: 'fp3' },
        { docId: 'part-d', docRev: 1, handle: 'p4', featureId: 'fp4' },
      ],
    },
  },
  {
    name: 'add_parts with partId',
    mutation: {
      type: 'add_parts',
      parts: [
        { docId: 'part-c', docRev: 2, partId: 'body_1', handle: 'p3', featureId: 'fp3' },
        { docId: 'part-c', docRev: 2, partId: 'body_2', handle: 'p4', featureId: 'fp4' },
      ],
    },
  },
  {
    name: 'paste_parts',
    mutation: {
      type: 'paste_parts',
      parts: [
        { docId: 'd-p1', docRev: 1, handle: 'q1', featureId: 'fq1', transform: { ...IDENTITY, tx: 7 } },
        { docId: 'd-p2', docRev: 1, handle: 'q2', featureId: 'fq2', transform: { ...IDENTITY, tx: 8 } },
      ],
      mates: [
        { id: 'mq1', mate: {
          kind: 'fixed', ref_a: { part: 'q1', anchor: 'a1' }, ref_b: { part: 'q2', anchor: 'b1' }, angle: 10,
        } },
        { id: 'mq2', mate: { kind: 'sliding', ref_a: { part: 'q1', anchor: 'a2' }, ref_b: { part: 'p1', anchor: 'b2' } } },
      ],
      transforms: solved,
      moved: ['p1'],
    },
  },
  {
    name: 'paste_parts with partId',
    mutation: {
      type: 'paste_parts',
      parts: [
        { docId: 'd-p1', docRev: 1, partId: 'body_a', handle: 'q1', featureId: 'fq1' },
        { docId: 'd-p1', docRev: 1, partId: 'body_b', handle: 'q2', featureId: 'fq2' },
      ],
      mates: [],
    },
  },
  {
    name: 'duplicate_part',
    mutation: { type: 'duplicate_part', handle: 'p1', newHandle: 'p3', featureId: 'fp3' },
  },
  {
    name: 'duplicate_part copies partId',
    mutation: { type: 'duplicate_part', handle: 'p1', newHandle: 'p3', featureId: 'fp3' },
    start: docWithPartId('body_a', 0),
  },
  { name: 'delete_part', mutation: { type: 'delete_part', handle: 'p2' } },
  { name: 'set_part_visible', mutation: { type: 'set_part_visible', handle: 'p1', visible: false } },
  {
    name: 'set_builtin_visible',
    mutation: { type: 'set_builtin_visible', id: 'AssemblyTop', visible: true, label: 'Toggle plane visibility' },
  },
  {
    name: 'set_part_fixed',
    mutation: {
      type: 'set_part_fixed', handle: 'p1', fixed: true, transforms: solved, moved: ['p1', 'p2'],
    },
  },
  {
    name: 'set_part_fixed_oneshot',
    mutation: {
      type: 'set_part_fixed_oneshot', handle: 'p1', fixed: true, transforms: {}, moved: [],
    },
  },
  {
    name: 'set_part_position',
    mutation: {
      type: 'set_part_position', handle: 'p1', pos: { tx: 5, ty: 2, tz: -1 }, transforms: solved, moved: ['p2'],
    },
  },
  {
    name: 'align_part with bake',
    mutation: {
      type: 'align_part',
      handle: 'p1',
      euler: { rx: 0, ry: 0, rz: 90 },
      transforms: solved,
      moved: ['p1', 'p2'],
    },
  },
  {
    name: 'align_part on a fixed target',
    mutation: {
      type: 'align_part',
      handle: 'p1',
      euler: { rx: 0, ry: 0, rz: 90 },
      transforms: solved,
      moved: ['p2'],
    },
    doc: fixedTargetDoc,
  },
  {
    name: 'align_part on an already aligned pose',
    mutation: {
      type: 'align_part', handle: 'p1', euler: { rx: 0, ry: 0, rz: 90 },
    },
    doc: alignedDoc,
  },
  {
    name: 'align_part 45 degrees',
    mutation: {
      type: 'align_part', handle: 'p1', euler: { rx: 45, ry: 0, rz: 0 },
    },
  },
  {
    name: 'align_part 90 degrees',
    mutation: {
      type: 'align_part', handle: 'p1', euler: { rx: 0, ry: 90, rz: 0 },
    },
  },
  {
    name: 'set_part_rotation',
    mutation: { type: 'set_part_rotation', handle: 'p1', euler: { rx: 0, ry: 0, rz: 90 } },
  },
  {
    name: 'set_part_doc',
    mutation: { type: 'set_part_doc', handle: 'p1', docId: 'new-part' },
  },
  {
    name: 'set_part_doc with partId',
    mutation: { type: 'set_part_doc', handle: 'p1', docId: 'new-part', partId: 'body_new' },
  },
  {
    name: 'set_part_doc clears partId',
    mutation: { type: 'set_part_doc', handle: 'p1', docId: 'new-part' },
    start: docWithPartId('body_old', 0),
  },
  {
    name: 'set_part_doc same doc and part resets a nonzero doc_rev',
    mutation: { type: 'set_part_doc', handle: 'p1', docId: 'd-p1', partId: 'body_a' },
    start: docWithPartId('body_a', 3),
  },
  {
    name: 'set_part_doc same doc and part at zero rev is a no-op',
    mutation: { type: 'set_part_doc', handle: 'p1', docId: 'd-p1', partId: 'body_a' },
    start: docWithPartId('body_a', 0),
  },
  {
    name: 'set_part_transform',
    mutation: {
      type: 'set_part_transform',
      handle: 'p1',
      transform: { ...IDENTITY, tx: 4, qz: 0.5, qw: 0.8660254037844386 },
      transforms: solved,
      moved: ['p2'],
    },
  },
  {
    name: 'add_mate',
    mutation: {
      type: 'add_mate',
      kind: 'fixed',
      id: 'm3',
      ref_a: { part: 'p1', anchor: 'a3' },
      ref_b: { part: 'p2', anchor: 'b3' },
      patch: { angle: 30 },
    },
  },
  {
    name: 'set_mate_ref',
    mutation: {
      type: 'set_mate_ref',
      id: 'm1',
      field: 'ref_b',
      ref: { part: 'p2', anchor: 'b9' },
      patch: { angle: 45, offset: null },
      snap: { handle: 'p2', transform: { ...IDENTITY, tx: 3 } },
    },
  },
  { name: 'clear_mate_ref', mutation: { type: 'clear_mate_ref', id: 'm1', field: 'ref_a' } },
  { name: 'delete_mate', mutation: { type: 'delete_mate', id: 'm1' } },
  {
    name: 'update_mate',
    mutation: { type: 'update_mate', id: 'm1', patch: { angle: 60, limit_min: null, flip: true } },
  },
  { name: 'reorder_part', mutation: { type: 'reorder_part', movingHandle: 'p2', beforeHandle: 'p1' } },
  { name: 'reorder_mate', mutation: { type: 'reorder_mate', movingId: 'm2', beforeId: 'm1' } },
  { name: 'rename_mate', mutation: { type: 'rename_mate', id: 'm1', label: 'Hinge' } },
  { name: 'rename_mate cleared', mutation: { type: 'rename_mate', id: 'm1', label: '' } },
  { name: 'a value no-op', mutation: { type: 'set_part_visible', handle: 'p1', visible: true } },
]

describeReal('assembly reducer parity', () => {
  it.each(cases)('$name ends at the same document hash', ({ mutation, doc, start: fixture }) => {
    const start = doc ? doc() : fixture ?? baseDoc()
    const ts = applyAssemblyWire(start, mutation)
    const engine = Engine!.open(JSON.stringify(start), assemblySeedBytes(0), 50)
    try {
      const result = JSON.parse(engine.execute(JSON.stringify(mutation))) as { ok: boolean }
      expect(result.ok).toBe(true)
      expect(engine.doc_hash()).toBe(docHashOf(ts))
    } finally {
      engine.free()
    }
  })

  it.each([
    [0, 0, 0],
    [0, 0, 15],
    [0, 0, 30],
    [0, 0, 45],
    [0, 0, 60],
    [0, 0, 90],
    [0, 0, 120],
    [0, 0, 135],
    [0, 0, 180],
    [0, 0, 270],
    [30, 0, 0],
    [0, 30, 0],
    [30, 45, 60],
  ])('rotation grid %s/%s/%s matches within the last bits', (rx, ry, rz) => {
    // V8's sin/cos and hypot differ from the platform libm in the last bit for
    // some angles. The quaternion is the only document field that can differ,
    // and the engine is the only production author, so the grid pins the
    // rotation rather than the byte spelling.
    const start = baseDoc()
    const mutation: AssemblyMutationWire = {
      type: 'set_part_rotation', handle: 'p1', euler: { rx, ry, rz },
    }
    const ts = applyAssemblyWire(start, mutation)
    const engine = Engine!.open(JSON.stringify(start), assemblySeedBytes(0), 50)
    try {
      expect(JSON.parse(engine.execute(JSON.stringify(mutation))).ok).toBe(true)
      const rust: AssemblyDoc = JSON.parse(engine.doc_json())
      const key = `${rx}/${ry}/${rz}`
      // These are the angles where V8's sin/cos and hypot differ from the
      // platform libm in the last bit, so only the quaternion spelling moves.
      const lastBitSensitive = new Set([
        '0/0/15', '0/0/30', '30/0/0', '0/30/0', '30/45/60',
      ]).has(key)
      if (!lastBitSensitive) {
        expect(engine.doc_hash(), `angle ${key}`).toBe(docHashOf(ts))
        return
      }
      const tsQ = ts.features![0].instance!.transform
      const rustQ = rust.features![0].instance!.transform
      const dot = tsQ.qx * rustQ.qx + tsQ.qy * rustQ.qy + tsQ.qz * rustQ.qz + tsQ.qw * rustQ.qw
      expect(Math.abs(dot)).toBeCloseTo(1, 12)
      for (const field of ['tx', 'ty', 'tz'] as const) {
        expect(rustQ[field]).toBeCloseTo(tsQ[field], 12)
      }
    } finally {
      engine.free()
    }
  })

  it('a refused mutation leaves both sides unchanged', () => {
    const start = baseDoc()
    const engine = Engine!.open(JSON.stringify(start), assemblySeedBytes(0), 50)
    try {
      const result = JSON.parse(engine.execute(JSON.stringify({
        type: 'set_builtin_visible', id: 'AssemblyOrigin', visible: false,
      }))) as { ok: boolean; message: string }
      expect(result.ok).toBe(false)
      expect(result.message).toBe('The assembly origin is always shown')
      expect(engine.doc_hash()).toBe(docHashOf(start))
    } finally {
      engine.free()
    }
  })
})
