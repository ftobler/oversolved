// @vitest-environment node
//
// The headless drive's open error names the field the gate refused, the way the
// editor's banner already does. Without the field a refused document reports a
// sentence with no place to look; a frame mate's first report read "must be a
// non-empty id string, got a string" and named nothing.

import { describe, it, expect } from 'vitest'
import type { AssemblyDoc, MateAnchorDescriptor } from '@/types/cad'
import { createHeadlessAssembly, emptyDriveAssemblyDoc } from '../headlessAssembly'

/** One instance and one mate whose ref carries the given stored descriptor. */
function docWithMate(descriptor: MateAnchorDescriptor): AssemblyDoc {
  const doc = emptyDriveAssemblyDoc()
  doc.features = [
    ...(doc.features ?? []),
    {
      id: 'inst_a', kind: 'part_instance',
      instance: {
        handle: 'a', doc_id: 'part-a', doc_rev: 0,
        transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
      },
    },
    {
      id: 'm1', kind: 'mate',
      mate: {
        kind: 'fixed',
        ref_a: { part: 'a', anchor: 'a_frame', anchor_descriptor: descriptor },
        ref_b: { part: 'a', anchor: 'a_frame', anchor_descriptor: descriptor },
      },
    },
  ]
  return doc
}

const FRAME: MateAnchorDescriptor = {
  geom_hash: 'part-frame/right', kind: 'plane', created_by: '', point: [0, 0, 0],
}

describe('the headless assembly open error', () => {
  it('names the refused field beside the gate sentence', () => {
    const doc = docWithMate({ ...FRAME, geom_hash: '' })
    const mateIndex = doc.features!.findIndex(feature => feature.id === 'm1')
    expect(() => createHeadlessAssembly({ doc, parts: new Map() })).toThrow(
      'the assembly session cannot be opened: '
      + `features[${mateIndex}].mate.ref_a.anchor_descriptor.geom_hash: `
      + 'must be a non-empty id string, got a string',
    )
  })
})
