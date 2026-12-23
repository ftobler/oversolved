// The assembly editor's one context-menu builder. The tree's tridot, a tree
// row's right-click and the viewport's right-click must show the same items, so
// the layout is asserted here once instead of three times through the DOM; the
// tree test only proves the rows and the right-click reach this builder.

import { describe, it, expect, vi } from 'vitest'
import type { ContextMenuItem } from '@/utils/contextMenuItem'
import type { MateFeature, PartInstance } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import {
  assemblyMenuItems,
  childMenuItems,
  mateMenuItems,
  partMenuRows,
  resolveAssemblyVisibilityTargets,
  viewportMenuItems,
  type AssemblyMenuCallbacks,
} from '@/utils/assemblyContextMenu'
import { DOCUMENT_KIND_ICONS } from '@/utils/documentKindIcons'

function instance(handle: string, extra: Partial<PartInstance> = {}): PartInstance {
  return { handle, doc_id: `doc-${handle}`, doc_rev: 1, transform: { ...IDENTITY_TRANSFORM }, visible: true, ...extra }
}

function mate(id: string, extra: Partial<MateFeature['mate']> = {}): MateFeature {
  return {
    id,
    mate: {
      kind: 'fixed',
      ref_a: { part: 'h1', anchor: 'a1' },
      ref_b: { part: 'h2', anchor: 'a2' },
      ...extra,
    },
  }
}

function noopCallbacks(): AssemblyMenuCallbacks {
  return {
    onRebindInstance: vi.fn(),
    onEditInstance: vi.fn(),
    onOpenPartNewTab: vi.fn(),
    onDuplicateInstance: vi.fn(),
    onToggleVisible: vi.fn(),
    onSetVisible: vi.fn(),
    onToggleFixed: vi.fn(),
    onDeleteInstance: vi.fn(),
    onRequestRenameMate: vi.fn(),
    onDeleteMate: vi.fn(),
  }
}

function flatten(layout: ContextMenuItem[] | ContextMenuItem[][]): ContextMenuItem[] {
  if (layout.length === 0) return []
  return Array.isArray(layout[0]) ? (layout as ContextMenuItem[][]).flat() : layout as ContextMenuItem[]
}

function labels(layout: ContextMenuItem[] | ContextMenuItem[][]): string[] {
  return flatten(layout).map(item => item.label)
}

function rowLabels(rows: ContextMenuItem[][]): string[][] {
  return rows.map(row => row.map(item => item.label))
}

function item(layout: ContextMenuItem[] | ContextMenuItem[][], label: string): ContextMenuItem {
  const found = flatten(layout).find(entry => entry.label === label)
  if (!found) throw new Error(`menu item not found: ${label}`)
  return found
}

function failedPartStatus(handle: string): AssemblySolveStatus {
  return {
    verdict: 'none',
    residualNorm: 0,
    rank: 0,
    dof: 0,
    iters: 0,
    mates: {},
    parts: { [handle]: { failed: true, error: 'bundle missing' } },
  }
}

describe('partMenuRows', () => {
  it('lays a plain part out as two rows: view over change', () => {
    const rows = partMenuRows(instance('h1'), { visible: true, failed: false }, noopCallbacks())
    expect(rowLabels(rows)).toEqual([
      ['Open in new tab', 'Hide', 'Show all parts'],
      ['Duplicate', 'Fix', 'Delete'],
    ])
  })

  it('leads the change row with Rebind on a failed part', () => {
    const rows = partMenuRows(instance('h1'), { visible: true, failed: true }, noopCallbacks())
    expect(rowLabels(rows)).toEqual([
      ['Open in new tab', 'Hide', 'Show all parts'],
      ['Rebind part', 'Duplicate', 'Fix', 'Delete'],
    ])
  })

  it('puts Show flat at the end of the view row for a folded sheet part', () => {
    const rows = partMenuRows(
      instance('h1'),
      { visible: true, failed: false, flatAvailable: true, flat: false },
      noopCallbacks(),
    )
    expect(rowLabels(rows)).toEqual([
      ['Open in new tab', 'Hide', 'Show all parts', 'Show flat'],
      ['Duplicate', 'Fix', 'Delete'],
    ])
  })

  it('reads Show folded when the sheet part is shown flat', () => {
    const rows = partMenuRows(
      instance('h1'),
      { visible: true, failed: false, flatAvailable: true, flat: true },
      noopCallbacks(),
    )
    expect(rowLabels(rows)[0]).toEqual(['Open in new tab', 'Hide', 'Show all parts', 'Show folded'])
  })

  it('always ends the change row with Delete', () => {
    const variants = [
      { visible: true, failed: false },
      { visible: true, failed: true },
      { visible: true, failed: false, flatAvailable: true, flat: false },
      { visible: true, failed: true, flatAvailable: true, flat: true },
    ]
    for (const ctx of variants) {
      const rows = partMenuRows(instance('h1'), ctx, noopCallbacks())
      expect(rows[rows.length - 1][rows[rows.length - 1].length - 1].label).toBe('Delete')
    }
  })

  it('reads Unfix for a fixed instance and Show for a hidden one', () => {
    const rows = partMenuRows(
      instance('h1', { fixed: true, visible: false }),
      { visible: false, failed: false },
      noopCallbacks(),
    )
    expect(labels(rows)).toContain('Show')
    expect(labels(rows)).toContain('Unfix')
    expect(labels(rows)).not.toContain('Hide')
    expect(labels(rows)).not.toContain('Fix')
  })

  it('routes every item to its callback with the row handle', () => {
    const callbacks = noopCallbacks()
    const inst = instance('h1', { fixed: true })
    const rows = partMenuRows(inst, { visible: false, failed: false }, callbacks)

    item(rows, 'Open in new tab').onClick()
    expect(callbacks.onOpenPartNewTab).toHaveBeenCalledWith('h1', 'doc-h1')
    item(rows, 'Duplicate').onClick()
    expect(callbacks.onDuplicateInstance).toHaveBeenCalledWith('h1')
    item(rows, 'Show').onClick()
    expect(callbacks.onSetVisible).toHaveBeenCalledWith(['h1'], true)
    // The toggle asks for the opposite of what the instance holds, so one menu
    // item covers both directions.
    item(rows, 'Unfix').onClick()
    expect(callbacks.onToggleFixed).toHaveBeenCalledWith('h1', false)
    item(rows, 'Delete').onClick()
    expect(callbacks.onDeleteInstance).toHaveBeenCalledWith('h1')
  })

  it('sends Rebind to the picker, or to the editor when the owner has no picker', () => {
    const callbacks = noopCallbacks()
    item(partMenuRows(instance('h1'), { visible: true, failed: true }, callbacks), 'Rebind part').onClick()
    expect(callbacks.onRebindInstance).toHaveBeenCalledWith('h1')

    const withoutPicker = { ...noopCallbacks(), onRebindInstance: undefined }
    item(partMenuRows(instance('h1'), { visible: true, failed: true }, withoutPicker), 'Rebind part').onClick()
    expect(withoutPicker.onEditInstance).toHaveBeenCalledWith('h1')
  })
})

describe('mateMenuItems and childMenuItems', () => {
  it('lists Rename then Delete and names the mate', () => {
    const callbacks = noopCallbacks()
    const items = mateMenuItems({ id: 'm1', name: 'Fixed 1' }, callbacks)
    expect(labels(items)).toEqual(['Rename', 'Delete'])
    item(items, 'Rename').onClick()
    expect(callbacks.onRequestRenameMate).toHaveBeenCalledWith('m1', 'Fixed 1')
    item(items, 'Delete').onClick()
    expect(callbacks.onDeleteMate).toHaveBeenCalledWith('m1')
  })

  it('offers only Open in new tab for a sub-assembly child', () => {
    const callbacks = noopCallbacks()
    const items = childMenuItems('sub', { docId: 'part-bolt' }, callbacks)
    expect(labels(items)).toEqual(['Open in new tab'])
    item(items, 'Open in new tab').onClick()
    expect(callbacks.onOpenPartNewTab).toHaveBeenCalledWith('sub', 'part-bolt')
  })
})

describe('assemblyMenuItems', () => {
  const data = { instances: [instance('h1')], mates: [mate('m1')] }

  it('resolves a part subject against the live instance list', () => {
    const items = assemblyMenuItems({ kind: 'part', handle: 'h1' }, data, noopCallbacks())
    expect(items && labels(items)).toEqual([
      'Open in new tab', 'Hide', 'Show all parts', 'Duplicate', 'Fix', 'Delete',
    ])
  })

  it('opens a placed document with its kind\'s icon, on a top row and a child row', () => {
    const placed = instance('h1')
    for (const kind of ['part', 'assembly'] as const) {
      const withKind = { ...data, instances: [placed], docKindOf: () => kind }
      const top = assemblyMenuItems({ kind: 'part', handle: 'h1' }, withKind, noopCallbacks())
      const child = assemblyMenuItems({ kind: 'child', topHandle: 'h1', docId: 'd' }, withKind, noopCallbacks())
      expect(item(top!, 'Open in new tab').icon).toBe(DOCUMENT_KIND_ICONS[kind])
      expect(item(child!, 'Open in new tab').icon).toBe(DOCUMENT_KIND_ICONS[kind])
    }
  })

  it('re-reads the fixed flag, so an open menu cannot show a stale label', () => {
    // The same subject, resolved before and after a set_part_fixed write lands:
    // the items come from the instance each time rather than from a stored list.
    const before = assemblyMenuItems({ kind: 'part', handle: 'h1' }, data, noopCallbacks())
    expect(before && labels(before)).toContain('Fix')
    const after = assemblyMenuItems(
      { kind: 'part', handle: 'h1' },
      { ...data, instances: [instance('h1', { fixed: true })] },
      noopCallbacks(),
    )
    expect(after && labels(after)).toContain('Unfix')
  })

  it('marks a part failed from the solve status, not from a stored flag', () => {
    const items = assemblyMenuItems(
      { kind: 'part', handle: 'h1' },
      { ...data, status: failedPartStatus('h1') },
      noopCallbacks(),
    )
    expect(items && rowLabels(items)[1][0]).toBe('Rebind part')
  })

  it('falls back to the bare kind label for a legacy mate with no name', () => {
    const items = assemblyMenuItems({ kind: 'mate', id: 'm1' }, data, noopCallbacks())
    expect(items && labels(items)).toEqual(['Rename', 'Delete'])
  })

  it('returns null when the subject no longer exists', () => {
    expect(assemblyMenuItems({ kind: 'part', handle: 'gone' }, data, noopCallbacks())).toBeNull()
    expect(assemblyMenuItems({ kind: 'mate', id: 'gone' }, data, noopCallbacks())).toBeNull()
  })

  it('resolves the empty-viewport subject to the Show all board', () => {
    const items = assemblyMenuItems({ kind: 'viewport' }, data, noopCallbacks())
    expect(items && labels(items)).toEqual(['Show all parts'])
    expect(flatten(items!)[0].disabled).toBe(true)
  })

  it('resolves a child subject to the child document tab', () => {
    const callbacks = noopCallbacks()
    const items = assemblyMenuItems({ kind: 'child', topHandle: 'sub', docId: 'part-bolt' }, data, callbacks)
    expect(items && labels(items)).toEqual(['Open in new tab'])
    item(items as ContextMenuItem[][], 'Open in new tab').onClick()
    expect(callbacks.onOpenPartNewTab).toHaveBeenCalledWith('sub', 'part-bolt')
  })
})

// The visibility command follows the same rule as the part editor: a clicked
// instance inside the selection acts on the selection, one outside it acts on
// itself, and already-visible (or already-hidden) targets are dropped so the
// state is set rather than flipped.
describe('resolveAssemblyVisibilityTargets', () => {
  const three = [instance('h1'), instance('h2'), instance('h3')]

  it('acts on every selected instance when the clicked one is in the selection', () => {
    expect(resolveAssemblyVisibilityTargets(three, ['h1', 'h2', 'h3'], 'h2'))
      .toEqual({ handles: ['h1', 'h2', 'h3'], clickedVisible: true })
  })

  it('acts on the clicked instance alone when it is outside the selection', () => {
    expect(resolveAssemblyVisibilityTargets(three, ['h1', 'h2'], 'h3'))
      .toEqual({ handles: ['h3'], clickedVisible: true })
  })

  it('skips instances already in the state the clicked one asks for', () => {
    const mixed = [instance('h1'), instance('h2', { visible: false }), instance('h3')]

    const fromVisible = resolveAssemblyVisibilityTargets(mixed, ['h1', 'h2'], 'h1')
    expect(fromVisible.clickedVisible).toBe(true)
    expect(fromVisible.handles).toEqual(['h1'])

    const fromHidden = resolveAssemblyVisibilityTargets(mixed, ['h1', 'h2'], 'h2')
    expect(fromHidden.clickedVisible).toBe(false)
    expect(fromHidden.handles).toEqual(['h2'])
  })

  it('drops a handle the document no longer has', () => {
    expect(resolveAssemblyVisibilityTargets(three, ['h1', 'gone'], 'h1'))
      .toEqual({ handles: ['h1'], clickedVisible: true })
  })
})

describe('the instance menu visibility item', () => {
  it('names the count for several resolved targets', () => {
    const items = partMenuRows(instance('h1'), {
      visible: true,
      failed: false,
      visibility: { handles: ['h1', 'h2', 'h3'], clickedVisible: true },
    }, noopCallbacks())
    expect(labels(items)).toContain('Hide 3 items')
    expect(labels(items)).not.toContain('Hide')
  })

  it('is disabled when nothing resolves', () => {
    const items = partMenuRows(instance('h1'), {
      visible: true,
      failed: false,
      visibility: { handles: [], clickedVisible: true },
    }, noopCallbacks())
    expect(item(items, 'Hide').disabled).toBe(true)
  })

  it('writes the whole resolved list as one call', () => {
    const callbacks = noopCallbacks()
    const items = partMenuRows(instance('h1'), {
      visible: true,
      failed: false,
      visibility: { handles: ['h1', 'h2'], clickedVisible: true },
    }, callbacks)
    item(items, 'Hide 2 items').onClick()
    expect(callbacks.onSetVisible).toHaveBeenCalledTimes(1)
    expect(callbacks.onSetVisible).toHaveBeenCalledWith(['h1', 'h2'], false)
  })
})

describe('the Show all parts slot', () => {
  it('is greyed with no hidden instance and enabled once one is hidden', () => {
    const none = partMenuRows(instance('h1'), { visible: true, failed: false }, noopCallbacks())
    expect(item(none, 'Show all parts').disabled).toBe(true)

    const withHidden = partMenuRows(
      instance('h1'),
      { visible: true, failed: false, hiddenHandles: ['h2', 'h3'] },
      noopCallbacks(),
    )
    expect(item(withHidden, 'Show all parts').disabled).toBeFalsy()
  })

  it('shows every hidden instance through the same visibility callback', () => {
    const callbacks = noopCallbacks()
    const items = partMenuRows(
      instance('h1'),
      { visible: true, failed: false, hiddenHandles: ['h2', 'h3'] },
      callbacks,
    )
    item(items, 'Show all parts').onClick()
    expect(callbacks.onSetVisible).toHaveBeenCalledWith(['h2', 'h3'], true)
  })

  it('fills the empty-viewport board from the live instance list', () => {
    const callbacks = noopCallbacks()
    const items = viewportMenuItems([instance('h1'), instance('h2', { visible: false })], callbacks)
    expect(labels(items)).toEqual(['Show all parts'])
    item(items, 'Show all parts').onClick()
    expect(callbacks.onSetVisible).toHaveBeenCalledWith(['h2'], true)
  })

  it('is resolved from the data for an open part subject', () => {
    const callbacks = noopCallbacks()
    const items = assemblyMenuItems(
      { kind: 'part', handle: 'h1' },
      { instances: [instance('h1'), instance('h2', { visible: false })], mates: [] },
      callbacks,
    )
    item(items!, 'Show all parts').onClick()
    expect(callbacks.onSetVisible).toHaveBeenCalledWith(['h2'], true)
  })
})
