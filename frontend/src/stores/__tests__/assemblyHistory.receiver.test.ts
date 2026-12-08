// The assembly session's stacks live in the Rust engine now, so the old
// structuredClone receiver hazard is gone (nothing clones a document in
// JavaScript). This file keeps the round-trip coverage that test existed for:
// a mutation pushes one labelled entry, undo restores the pre-step document and
// redo restores the post-step one.
import { describe, expect, it } from 'vitest'
import { AssemblySession } from '@/session/assemblySession'
import type { AssemblyDoc } from '@/types/cad'

const docA: AssemblyDoc = { kind: 'assembly', features: [] }
const docB: AssemblyDoc = {
  kind: 'assembly',
  features: [{
    id: 'inst-1',
    kind: 'part_instance',
    instance: {
      handle: 'inst-1',
      doc_id: 'part-1',
      doc_rev: 1,
      transform: { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 },
      visible: true,
    },
  }],
}

describe('assembly session undo/redo', () => {
  it('pushes one labelled entry and round-trips the document', () => {
    const history = new AssemblySession()
    const opened = history.open(docA, { cap: 50 })
    expect(opened.ok).toBe(true)

    expect(history.oneShot({
      type: 'add_part', docId: 'part-1', docRev: 1, handle: 'inst-1', featureId: 'inst-1',
    })).toBe(true)
    expect(history.undoLabels()).toEqual(['Add part'])
    expect(history.undoEntries()[0].doc).toEqual(docA)
    expect(history.doc()).toEqual(docB)

    expect(history.undo()).toBe(true)
    expect(history.doc()).toEqual(docA)
    expect(history.redoLabels()).toEqual(['Add part'])
    expect(history.redo()).toBe(true)
    expect(history.doc()).toEqual(docB)
  })
})
