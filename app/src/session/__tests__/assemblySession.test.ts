// The TypeScript adapter over one Rust assembly session: document snapshots,
// one-shot/fold/preview entry points, undo/redo, the no-op guard and the id
// source. The hooks and the mirror are tested above; this file pins the adapter
// itself against the real engine.

import { describe, expect, it, vi } from 'vitest'
import { AssemblySession } from '@/session/assemblySession'
import { docHashOf } from '@/drive/docHash'
import { seededIdSource } from '@/drive/seededIds'
import type { AssemblyDoc } from '@/types/cad'
import type { AssemblyMutationWire } from '@/utils/assemblyMutationWire'

const EMPTY: AssemblyDoc = { version: 10, kind: 'assembly', features: [] }
const TRANSFORM = { tx: 0, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 }

function addPart(handle: string): AssemblyMutationWire {
  return { type: 'add_part', docId: `d-${handle}`, docRev: 1, handle, featureId: handle }
}

function setPosition(handle: string, tx: number): AssemblyMutationWire {
  return { type: 'set_part_position', handle, pos: { tx, ty: 0, tz: 0 } }
}

function open(seed = 0, cap = 50): AssemblySession {
  const session = new AssemblySession()
  const opened = session.open(EMPTY, { seed, cap })
  expect(opened.ok).toBe(true)
  return session
}

describe('AssemblySession', () => {
  it('turns a refused open into a typed failure, not the wire report', () => {
    const session = new AssemblySession()
    const doc = { version: 10, kind: 'assembly', features: [], bogus: 1 } as AssemblyDoc
    const opened = session.open(doc)
    expect(opened.ok).toBe(false)
    if (!opened.ok) {
      expect(opened.stage).toBe('validate')
      expect(opened.message).toContain('bogus')
    }
  })

  it('opens a document whose kind is missing and stamps it', () => {
    // The gate treats the stamp as optional and the session's typed read
    // requires it, so the gate repairs the document on the way in.
    const session = new AssemblySession()
    const opened = session.open({ version: 10, features: [] } as unknown as AssemblyDoc)
    expect(opened.ok).toBe(true)
    expect(session.doc()).toEqual(EMPTY)
  })

  it('opens a document and reports its content and authored hashes', () => {
    const session = open()
    expect(session.ready()).toBe(true)
    expect(session.doc()).toEqual(EMPTY)
    expect(session.version()).toBe(0)
    expect(session.docHash()).toBe(docHashOf(EMPTY))
    expect(session.authoredHash()).toBe(docHashOf(EMPTY))
    expect(session.undoEntries()).toEqual([])
    expect(session.redoEntries()).toEqual([])
  })

  it('a one-shot is one labelled entry and undo/redo move the snapshot', () => {
    const session = open()
    expect(session.oneShot(addPart('a'))).toBe(true)
    expect(session.undoLabels()).toEqual(['Add part'])
    expect(session.undoEntries()[0].doc).toEqual(EMPTY)
    expect(session.doc()!.features).toHaveLength(1)

    expect(session.undo()).toBe(true)
    expect(session.doc()).toEqual(EMPTY)
    expect(session.redoLabels()).toEqual(['Add part'])
    expect(session.redo()).toBe(true)
    expect(session.doc()!.features).toHaveLength(1)
  })

  it('a group is one labelled entry and one undo reverts every member', () => {
    const session = open()
    session.oneShot(addPart('a'))
    session.oneShot(addPart('b'))
    expect(session.undoLabels()).toEqual(['Add part', 'Add part'])

    const hidden = (handle: string) => {
      const feature = session.doc()!.features!.find(row => row.instance?.handle === handle)
      return feature?.instance?.visible === false
    }
    expect(session.oneShotGroup([
      { type: 'set_part_visible', handle: 'a', visible: false },
      { type: 'set_part_visible', handle: 'b', visible: false },
    ])).toBe(true)
    expect(session.undoLabels()).toHaveLength(3)
    expect(session.undoLabels()[2]).toBe('Toggle visibility')
    expect(hidden('a')).toBe(true)
    expect(hidden('b')).toBe(true)

    expect(session.undo()).toBe(true)
    expect(hidden('a')).toBe(false)
    expect(hidden('b')).toBe(false)
    expect(session.undoLabels()).toHaveLength(2)
  })

  it('an empty or all-no-op group records nothing', () => {
    const session = open()
    session.oneShot(addPart('a'))
    expect(session.oneShotGroup([])).toBe(false)
    expect(session.oneShotGroup([{ type: 'set_part_visible', handle: 'a', visible: true }])).toBe(false)
    expect(session.undoLabels()).toEqual(['Add part'])
  })

  it('a bake-only difference records nothing and does not bump the version', () => {
    const session = new AssemblySession()
    const start: AssemblyDoc = {
      version: 10,
      kind: 'assembly',
      features: [
        { id: 'f1', kind: 'part_instance', instance: {
          handle: 'p1', doc_id: 'd-p1', doc_rev: 1, transform: { ...TRANSFORM, tx: 1 }, visible: true,
        } },
        { id: 'f2', kind: 'part_instance', instance: {
          handle: 'p2', doc_id: 'd-p2', doc_rev: 1, transform: { ...TRANSFORM, tx: 2 }, visible: true,
        } },
      ],
    }
    expect(session.open(start).ok).toBe(true)
    const version = session.version()
    const hash = session.docHash()
    expect(session.oneShot({
      type: 'set_part_position',
      handle: 'p1',
      pos: { tx: 1, ty: 0, tz: 0 },
      transforms: { p2: { ...TRANSFORM, tx: 9 } },
      moved: ['p2'],
    })).toBe(false)
    expect(session.version()).toBe(version)
    expect(session.docHash()).toBe(hash)
    expect(session.undoEntries()).toEqual([])
  })

  it('a value no-op records nothing and does not bump the version', () => {
    const session = open()
    expect(session.oneShot(addPart('a'))).toBe(true)
    const version = session.version()
    expect(session.oneShot({ type: 'set_part_visible', handle: 'a', visible: true })).toBe(false)
    expect(session.version()).toBe(version)
    expect(session.undoLength()).toBe(1)
  })

  it('a fold opens the edit transaction lazily and commits one aggregate', () => {
    const session = open()
    expect(session.fold('Set position', setPosition('missing', 4))).toBe(false)
    // A no-op fold still opened the transaction; the caller's preflight avoids
    // that in production, and commit/clear must cope with an empty session.
    expect(session.hasOpenEdit()).toBe(true)
    expect(session.commitEdit().pushed).toBe(false)
    expect(session.undoLength()).toBe(0)

    expect(session.oneShot(addPart('a'))).toBe(true)
    expect(session.beginEdit('Set position')).not.toBeNull()
    expect(session.fold('Set position', setPosition('a', 1))).toBe(true)
    expect(session.fold('Set position', setPosition('a', 2))).toBe(true)
    expect(session.undoLength()).toBe(1)
    expect(session.commitEdit().pushed).toBe(true)
    expect(session.undoLength()).toBe(2)
    expect(session.undoLabels()).toEqual(['Add part', 'Set position'])
  })

  it('cancel rewinds the edit transaction and pushes nothing', () => {
    const session = open()
    expect(session.oneShot(addPart('a'))).toBe(true)
    const afterAdd = session.doc()!
    expect(session.beginEdit('Set position')).not.toBeNull()
    expect(session.fold('Set position', setPosition('a', 5))).toBe(true)
    expect(session.cancelEdit()).toEqual(afterAdd)
    expect(session.undoLength()).toBe(1)
    expect(session.doc()).toEqual(afterAdd)
  })

  it('a preview is one atomic step: commit banks it, cancel drops it', () => {
    const session = open()
    expect(session.beginPreview()).toBe(true)
    expect(session.previewApply(addPart('a'))).toBe(true)
    expect(session.previewApply(addPart('b'))).toBe(true)
    expect(session.undoLength()).toBe(0)
    expect(session.commitPreview('Add part pattern')).toBe(true)
    expect(session.undoLength()).toBe(1)
    expect(session.undoLabels()).toEqual(['Add part pattern'])

    expect(session.beginPreview()).toBe(true)
    expect(session.previewApply(addPart('c'))).toBe(true)
    expect(session.cancelPreview()).toBe(true)
    expect(session.doc()!.features).toHaveLength(2)
    expect(session.undoLength()).toBe(1)
  })

  it('clear keeps the id stream past the ids already in the document', () => {
    const session = open()
    expect(session.oneShot({ type: 'add_part', docId: 'd', docRev: 1 })).toBe(true)
    const first = session.doc()!.features![0].id
    const cursor = session.idCursor()
    session.clear()
    expect(session.undoLength()).toBe(0)
    expect(session.oneShot({ type: 'add_part', docId: 'd', docRev: 1 })).toBe(true)
    expect(session.doc()!.features![1].id).not.toBe(first)
    expect(session.idCursor()).toBeGreaterThan(cursor)
  })

  it('clear empties both stacks without touching the document', () => {
    const session = open()
    expect(session.oneShot(addPart('a'))).toBe(true)
    session.clear()
    expect(session.undoLength()).toBe(0)
    expect(session.redoLength()).toBe(0)
    expect(session.doc()!.features).toHaveLength(1)
  })

  it('mints the same sequence the drive id source does', () => {
    const session = open(0x1234_5678)
    expect(session.oneShot({ type: 'add_part', docId: 'd', docRev: 1 })).toBe(true)
    const instance = session.doc()!.features![0].instance!
    const source = seededIdSource(0x1234_5678)
    expect(instance.handle).toBe(source(8))
    expect(session.doc()!.features![0].id).toBe(source(18))
    expect(session.idCursor()).toBe(26)
  })

  it('reseed makes two sessions mint the same ids', () => {
    const first = open(7)
    const second = open(7)
    expect(first.oneShot({ type: 'add_part', docId: 'd', docRev: 1 })).toBe(true)
    expect(second.oneShot({ type: 'add_part', docId: 'd', docRev: 1 })).toBe(true)
    expect(first.doc()).toEqual(second.doc())
    expect(first.idCursor()).toBe(second.idCursor())
    expect(first.idCursor()).toBe(26)

    first.reseed(11)
    second.reseed(11)
    expect(first.oneShot({ type: 'add_part', docId: 'd', docRev: 1 })).toBe(true)
    expect(second.oneShot({ type: 'add_part', docId: 'd', docRev: 1 })).toBe(true)
    expect(first.doc()).toEqual(second.doc())
  })

  it('republishes onChange after every entry point', () => {
    const onChange = vi.fn()
    const session = new AssemblySession(onChange)
    expect(session.open(EMPTY).ok).toBe(true)
    expect(onChange.mock.calls.length).toBeGreaterThanOrEqual(1)
    session.oneShot(addPart('a'))
    session.undo()
    session.redo()
    expect(onChange.mock.calls.length).toBeGreaterThanOrEqual(4)
  })

  it('a refused mutation throws and leaves the document alone', () => {
    const session = open()
    expect(() => session.oneShot({
      type: 'set_builtin_visible', id: 'AssemblyOrigin', visible: false,
    })).toThrow('The assembly origin is always shown')
    expect(session.doc()).toEqual(EMPTY)
    expect(session.undoLength()).toBe(0)
  })
})
