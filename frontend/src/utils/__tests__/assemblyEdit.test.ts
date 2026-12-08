// The assembly undo funnel's decision, now the session's: a one-shot is a push,
// an open editor folds, and a value no-op records nothing. This file used to
// exercise a pure `applyAssemblyEdit`; the rules live in `AssemblySession` now,
// so the same assertions run against the real engine.

import { describe, it, expect } from 'vitest'
import { AssemblySession } from '@/session/assemblySession'
import type { AssemblyDoc } from '@/types/cad'
import type { AssemblyMutationWire } from '@/utils/assemblyMutationWire'

import { docHashOf } from '@/drive/docHash'

const IDENTITY = { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }

function docWith(ids: string[]): AssemblyDoc {
  return {
    version: 10,
    kind: 'assembly',
    features: ids.map(id => ({
      id,
      kind: 'part_instance' as const,
      instance: { handle: id, doc_id: `d-${id}`, doc_rev: 1, transform: { ...IDENTITY }, visible: true },
    })),
  }
}

function open(doc = docWith(['a'])): AssemblySession {
  const session = new AssemblySession()
  const opened = session.open(doc, { cap: 100 })
  expect(opened.ok).toBe(true)
  return session
}

function addPart(handle: string): AssemblyMutationWire {
  return { type: 'add_part', docId: `d-${handle}`, docRev: 1, handle, featureId: handle }
}

describe('the assembly undo decision', () => {
  it('pushes one entry for a real change', () => {
    const session = open()
    expect(session.oneShot(addPart('b'))).toBe(true)
    expect(session.undoLength()).toBe(1)
    expect(session.undoLabels()).toEqual(['Add part'])
    expect(session.undoEntries()[0].doc).toEqual(docWith(['a']))
  })

  it('does nothing for an equal document', () => {
    const session = open()
    expect(session.oneShot({ type: 'set_part_visible', handle: 'a', visible: true })).toBe(false)
    expect(session.undoLength()).toBe(0)
    expect(session.docHash()).toBe(docHashOf(docWith(['a'])))
  })

  it('folds into the open editor without pushing until the close', () => {
    const session = open()
    expect(session.beginEdit('Edit mate')).not.toBeNull()
    expect(session.fold('Edit mate', addPart('b'))).toBe(true)
    expect(session.undoLength()).toBe(0)
    expect(session.doc()!.features).toHaveLength(2)

    expect(session.commitEdit('Edit mate').pushed).toBe(true)
    expect(session.undoLabels()).toEqual(['Edit mate'])
    expect(session.undoEntries()[0].doc).toEqual(docWith(['a']))
  })

  it('drops an edit session that netted to zero', () => {
    const session = open()
    expect(session.beginEdit('Edit mate')).not.toBeNull()
    expect(session.fold('Edit mate', {
      type: 'set_part_visible', handle: 'a', visible: false,
    })).toBe(true)
    expect(session.fold('Edit mate', {
      type: 'set_part_visible', handle: 'a', visible: true,
    })).toBe(true)
    expect(session.commitEdit('Edit mate').pushed).toBe(false)
    expect(session.undoLength()).toBe(0)
  })

  it('a one-shot opened from a closed editor is its own step', () => {
    const session = open()
    expect(session.oneShot(addPart('b'))).toBe(true)
    expect(session.oneShot(addPart('c'))).toBe(true)
    expect(session.undoLength()).toBe(2)
    expect(session.undoEntries()[0].doc).toEqual(docWith(['a']))
    expect(session.undoEntries()[1].doc).toEqual(docWith(['a', 'b']))
  })
})
