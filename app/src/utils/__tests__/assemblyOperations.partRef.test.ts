import { describe, it, expect } from 'vitest'
import type { AssemblyDoc } from '@/types/cad'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import {
  buildAssemblyMutation, preflightAssemblyOperation, type AssemblyOperationContext,
} from '@/utils/assemblyOperations'
import { findInstance, setInstancePartDoc } from '@/utils/assemblyMutations'
import { planAssemblyOperation } from '@/testing/assemblyPlanOracle'
import { applyAssemblyWire } from '@/testing/assemblyWireApply'
import { ASSEMBLY_UNDO_LABELS } from '@/utils/core/assemblyUndoLabels'

function doc(): AssemblyDoc {
  return {
    kind: 'assembly',
    features: [{
      id: 'f1', kind: 'part_instance',
      instance: {
        handle: 'p1', doc_id: 'doc-x', part_id: 'body_a', doc_rev: 0,
        transform: { ...IDENTITY_TRANSFORM },
      },
    }],
  }
}

const ctx: AssemblyOperationContext = { doc: doc(), transforms: {} }

describe('assembly operation part references', () => {
  it('carries partId through the wire for add_part, add_parts, paste_parts and set_part_doc', () => {
    const bake = { transforms: {}, moved: new Set<string>() }
    expect(buildAssemblyMutation('add_part', {
      docId: 'doc-x', docRev: 1, partId: 'body_a',
    }, ASSEMBLY_UNDO_LABELS.addPart, bake)).toMatchObject({ type: 'add_part', partId: 'body_a' })
    expect(buildAssemblyMutation('add_parts', [
      { docId: 'doc-x', docRev: 1, partId: 'body_a' },
      { docId: 'doc-x', docRev: 1, partId: 'body_b' },
    ], ASSEMBLY_UNDO_LABELS.addPart, bake)).toMatchObject({
      type: 'add_parts',
      parts: [{ partId: 'body_a' }, { partId: 'body_b' }],
    })
    expect(buildAssemblyMutation('paste_parts', {
      parts: [{ docId: 'doc-x', docRev: 1, partId: 'body_a' }],
      mates: [],
    }, ASSEMBLY_UNDO_LABELS.pasteParts, bake)).toMatchObject({
      type: 'paste_parts', parts: [{ partId: 'body_a' }],
    })
    expect(buildAssemblyMutation('set_part_doc', {
      handle: 'p1', docId: 'doc-x', partId: 'body_b',
    }, ASSEMBLY_UNDO_LABELS.setPartDoc, bake)).toMatchObject({
      type: 'set_part_doc', partId: 'body_b',
    })
  })

  it('preflight refuses an empty partId and a partId on an assembly target', () => {
    expect(() => preflightAssemblyOperation('add_part', {
      docId: 'doc-x', docRev: 1, partId: '',
    }, ctx)).toThrow(/non-empty part id/)

    const withAssembly: AssemblyOperationContext = {
      ...ctx,
      knownPartIds: new Set(['doc-x']),
      knownAssemblyIds: new Set(['sub']),
    }
    expect(() => preflightAssemblyOperation('add_part', {
      docId: 'sub', docRev: 1, partId: 'body_a',
    }, withAssembly)).toThrow(/assembly instance cannot carry a part id/)
    expect(() => preflightAssemblyOperation('add_parts', [{
      docId: 'sub', docRev: 1, partId: 'body_a',
    }], withAssembly)).toThrow(/assembly instance cannot carry a part id/)
    expect(() => preflightAssemblyOperation('paste_parts', {
      parts: [{ docId: 'sub', docRev: 1, partId: 'body_a' }], mates: [],
    }, withAssembly)).toThrow(/assembly instance cannot carry a part id/)
    expect(() => preflightAssemblyOperation('set_part_doc', {
      handle: 'p1', docId: 'sub', partId: 'body_a',
    }, withAssembly)).toThrow(/assembly instance cannot carry a part id/)
    // Rebinding to an assembly without a partId is allowed and clears it.
    expect(preflightAssemblyOperation('set_part_doc', {
      handle: 'p1', docId: 'sub',
    }, withAssembly)).not.toBeNull()
  })

  it('plans a same-document part rebind as a real change and preserves partId in TS reducers', () => {
    const plan = planAssemblyOperation('set_part_doc', {
      handle: 'p1', docId: 'doc-x', partId: 'body_b',
    }, ctx)!
    expect(plan.changed).toBe(true)
    expect(findInstance(plan.doc, 'p1')!.part_id).toBe('body_b')

    const samePart = planAssemblyOperation('set_part_doc', {
      handle: 'p1', docId: 'doc-x', partId: 'body_a',
    }, { doc: setInstancePartDoc(doc(), 'p1', 'doc-x', 'body_a'), transforms: {} })!
    expect(samePart.changed).toBe(false)

    const clear = planAssemblyOperation('set_part_doc', {
      handle: 'p1', docId: 'asm',
    }, { doc: doc(), transforms: {}, knownAssemblyIds: new Set(['asm']) })!
    expect(findInstance(clear.doc, 'p1')!.part_id).toBeUndefined()
  })

  it('keeps partId through the test wire applier for duplicate and paste', () => {
    const duplicated = applyAssemblyWire(doc(), {
      type: 'duplicate_part', handle: 'p1', newHandle: 'p2', featureId: 'f2',
    })
    expect(findInstance(duplicated, 'p2')!.part_id).toBe('body_a')

    const pasted = applyAssemblyWire(doc(), {
      type: 'paste_parts',
      parts: [{ docId: 'doc-x', docRev: 1, partId: 'body_b', handle: 'q1', featureId: 'fq1' }],
      mates: [],
    })
    expect(findInstance(pasted, 'q1')!.part_id).toBe('body_b')
  })
})
