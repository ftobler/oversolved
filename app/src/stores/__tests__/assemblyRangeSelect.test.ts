// The store half of assembly range selection: the one primary subject is
// untouched by a Shift+click span, the row selection beside it takes the span,
// and a deleted row is pruned instead of staying a bulk-visibility target.
//
// Selection is store state, not document state, so these run with no React in
// the picture, the same contract the delete and manipulation suites keep.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { AssemblyDoc, MateFeatureDef, PartInstance } from '@/types/cad'
import {
  useAssemblyStore,
  setAssemblyCallbacks,
  DEFAULT_ASSEMBLY_EDITOR_DATA,
} from '@/stores/assemblyStore'
import { readRowSelection, readSelection } from '@/utils/assemblySelection'
import { EMPTY_MATE_REF } from '@/utils/mateKinds'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import { applyAssemblyWire } from '@/testing/assemblyWireApply'

function inst(handle: string): PartInstance {
  return { handle, doc_id: `d-${handle}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, visible: true }
}

function mate(refA: string, refB: string): MateFeatureDef {
  return {
    kind: 'fixed',
    ref_a: { ...EMPTY_MATE_REF, part: refA },
    ref_b: { ...EMPTY_MATE_REF, part: refB },
  }
}

function sampleDoc(): AssemblyDoc {
  return {
    kind: 'assembly',
    features: [
      { id: 'fp1', kind: 'part_instance', instance: inst('h1') },
      { id: 'fp2', kind: 'part_instance', instance: inst('h2') },
      { id: 'fp3', kind: 'part_instance', instance: inst('h3') },
      { id: 'fm1', kind: 'mate', mate: mate('h1', 'h2') },
      { id: 'fm2', kind: 'mate', mate: mate('h2', 'h3') },
    ],
  }
}

/** Stands in for the AssemblyEditor: owns the doc and applies the wires. */
function mountHost(initial: AssemblyDoc) {
  const requestSolve = vi.fn()
  const host = { doc: initial }
  setAssemblyCallbacks({
    mutateDoc: (_label, mutation) => { host.doc = applyAssemblyWire(host.doc, mutation); return true },
    mutateDocSession: (_label, mutation) => { host.doc = applyAssemblyWire(host.doc, mutation); return true },
    requestSolve,
  })
  useAssemblyStore.getState().setSnapshot({ ...DEFAULT_ASSEMBLY_EDITOR_DATA, doc: initial })
  return { host, requestSolve }
}

function partRows(): ReadonlySet<string> {
  return readRowSelection(useAssemblyStore.getState().rowSelection, 'part')
}

function mateRows(): ReadonlySet<string> {
  return readRowSelection(useAssemblyStore.getState().rowSelection, 'mate')
}

beforeEach(() => {
  // setSnapshot preserves store-owned fields (selection included), so the
  // selection has to be cleared directly or it leaks between tests.
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.setState({ subject: null, rowSelection: null })
  setAssemblyCallbacks(null)
})

describe('assemblyStore row selection', () => {
  it('a plain part click sets the primary and the one-row selection', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectPart('h2')

    expect(useAssemblyStore.getState().subject).toEqual({ kind: 'part', handle: 'h2', from: 'tree' })
    expect(partRows()).toEqual(new Set(['h2']))
  })

  it('a plain mate click sets the primary and the one mate row', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectMate('fm1')

    expect(useAssemblyStore.getState().subject).toEqual({ kind: 'mate', id: 'fm1' })
    expect(mateRows()).toEqual(new Set(['fm1']))
    expect(partRows().size).toBe(0)
  })

  // An explicit deselect is one gesture: the rows must not stay highlighted
  // behind it, or the next row menu would still resolve the old range.
  it('clearing the part subject clears the row selection too', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectPart('h1')
    useAssemblyStore.getState().selectPartRange(['h1', 'h2', 'h3'], [])

    useAssemblyStore.getState().selectPart(null)

    expect(useAssemblyStore.getState().subject).toBeNull()
    expect(useAssemblyStore.getState().rowSelection).toBeNull()
  })

  it('clearing the mate subject clears the row selection too', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectMateRange(['fm1', 'fm2'], [])

    useAssemblyStore.getState().selectMate(null)

    expect(useAssemblyStore.getState().subject).toBeNull()
    expect(useAssemblyStore.getState().rowSelection).toBeNull()
  })

  // The primary-only clear keeps the rest of a range alive: a live doc change
  // that retired the primary must not wipe the rows that are still there.
  it('clearSubject drops the primary and keeps the rows', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectPart('h2')
    useAssemblyStore.getState().selectPartRange(['h1', 'h2', 'h3'], [])

    useAssemblyStore.getState().clearSubject()

    expect(useAssemblyStore.getState().subject).toBeNull()
    expect(partRows()).toEqual(new Set(['h1', 'h2', 'h3']))
  })

  // The Shift+click's primary write: it must not reset the rows the span just
  // wrote, which is why it is a separate action.
  it('focus moves the primary without touching the rows', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectPartRange(['h1', 'h2'], [])

    useAssemblyStore.getState().focusPart('h2')
    expect(useAssemblyStore.getState().subject).toEqual({ kind: 'part', handle: 'h2', from: 'tree' })
    expect(partRows()).toEqual(new Set(['h1', 'h2']))

    useAssemblyStore.getState().selectMateRange(['fm1', 'fm2'], [])
    useAssemblyStore.getState().focusMate('fm2')
    expect(useAssemblyStore.getState().subject).toEqual({ kind: 'mate', id: 'fm2' })
    expect(mateRows()).toEqual(new Set(['fm1', 'fm2']))
  })

  it('a span adds to the rows and leaves the primary on the clicked row', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectPart('h1')
    useAssemblyStore.getState().selectPart('h3')  // the clicked row moves the primary
    useAssemblyStore.getState().selectPartRange(['h1', 'h2', 'h3'], [])

    expect(partRows()).toEqual(new Set(['h1', 'h2', 'h3']))
    // The single-target verbs still name one subject: the clicked row.
    expect(useAssemblyStore.getState().subject).toEqual({ kind: 'part', handle: 'h3', from: 'tree' })
    // And every existing reader still reads the primary, not the wider set.
    expect(readSelection(useAssemblyStore.getState().subject, new Set()).parts)
      .toEqual(new Set(['h3']))
  })

  it('a re-span replaces the previous span and keeps what was selected before it', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectPart('h1')
    useAssemblyStore.getState().selectPartRange(['h1', 'h2', 'h3'], [])
    // The caller hands back only what the last span added, so the anchor row
    // survives and the rows beyond the new span leave.
    useAssemblyStore.getState().selectPartRange(['h1', 'h2'], ['h3'])

    expect(partRows()).toEqual(new Set(['h1', 'h2']))
  })

  it('a mate span never coexists with part rows, and the reverse', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectPartRange(['h1', 'h2'], [])
    expect(partRows()).toEqual(new Set(['h1', 'h2']))

    useAssemblyStore.getState().selectMateRange(['fm1', 'fm2'], [])
    expect(mateRows()).toEqual(new Set(['fm1', 'fm2']))
    expect(partRows().size).toBe(0)

    // A part span replaces the mate range rather than merging into it.
    useAssemblyStore.getState().selectPartRange(['h2', 'h3'], [])
    expect(partRows()).toEqual(new Set(['h2', 'h3']))
    expect(mateRows().size).toBe(0)
  })

  it('does not notify when a span changes nothing', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectPartRange(['h1', 'h2'], [])
    const before = useAssemblyStore.getState().rowSelection
    let notifications = 0
    const unsubscribe = useAssemblyStore.subscribe(() => { notifications++ })
    try {
      useAssemblyStore.getState().selectPartRange(['h1', 'h2'], ['h1', 'h2'])
    } finally {
      unsubscribe()
    }
    expect(notifications).toBe(0)
    expect(useAssemblyStore.getState().rowSelection).toBe(before)
  })

  it('deleting one selected part prunes its row and leaves a valid primary', () => {
    const { host } = mountHost(sampleDoc())
    useAssemblyStore.getState().selectPart('h1')
    useAssemblyStore.getState().selectPartRange(['h1', 'h2', 'h3'], [])

    // A row delete names one subject: the primary stays on h1, the other rows
    // are untouched, and the deleted row leaves the set.
    useAssemblyStore.getState().deleteSubject({ kind: 'part', handle: 'h2', from: 'tree' })

    expect(host.doc.features!.filter(f => f.kind === 'part_instance')).toHaveLength(2)
    expect(useAssemblyStore.getState().subject).toEqual({ kind: 'part', handle: 'h1', from: 'tree' })
    expect(partRows()).toEqual(new Set(['h1', 'h3']))
  })

  it('deleting a mate prunes its row and disarms the field', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectMate('fm1')
    useAssemblyStore.getState().selectMateRange(['fm1', 'fm2'], [])
    useAssemblyStore.getState().setActiveMateField({ featureId: 'fm1', field: 'ref_a' })

    useAssemblyStore.getState().deleteSubject({ kind: 'mate', id: 'fm1' })

    expect(mateRows()).toEqual(new Set(['fm2']))
    expect(useAssemblyStore.getState().subject).toBeNull()
    expect(useAssemblyStore.getState().activeMateField).toBeNull()
  })

  it('deleting the only selected mate leaves no row selection behind', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectMate('fm1')

    useAssemblyStore.getState().deleteSubject({ kind: 'mate', id: 'fm1' })

    expect(useAssemblyStore.getState().subject).toBeNull()
    expect(useAssemblyStore.getState().rowSelection).toBeNull()
  })

  it('deleting the primary part clears both layers, not just its row', () => {
    mountHost(sampleDoc())
    useAssemblyStore.getState().selectPart('h2')

    useAssemblyStore.getState().deleteSubject({ kind: 'part', handle: 'h2', from: 'tree' })

    expect(useAssemblyStore.getState().subject).toBeNull()
    expect(useAssemblyStore.getState().rowSelection).toBeNull()
  })

  it('a document reload prunes rows the document no longer has', () => {
    const { host } = mountHost(sampleDoc())
    useAssemblyStore.getState().selectPartRange(['h1', 'h2', 'h3'], [])

    // The same doc minus h3: an undo, a reload or a row-menu delete all land
    // here, and the vanished row must not stay a bulk target.
    const withoutH3: AssemblyDoc = {
      ...host.doc,
      features: (host.doc.features ?? []).filter(f => f.id !== 'fp3'),
    }
    useAssemblyStore.getState().setSnapshot({ ...useAssemblyStore.getState(), doc: withoutH3 })

    expect(partRows()).toEqual(new Set(['h1', 'h2']))
  })

  it('a document swap with no rows left clears the selection instead of keeping a dead one', () => {
    const { host } = mountHost(sampleDoc())
    useAssemblyStore.getState().selectPartRange(['h1'], [])

    const empty: AssemblyDoc = { kind: 'assembly', features: [] }
    expect(host.doc.features).toBeTruthy()
    useAssemblyStore.getState().setSnapshot({ ...useAssemblyStore.getState(), doc: empty })

    expect(useAssemblyStore.getState().rowSelection).toBeNull()
  })
})
