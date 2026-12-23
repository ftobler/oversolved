// PURE LOGIC -- no React, no store, no three.js.
//
// The assembly editor's context menus, one layout builder per row kind. The
// tree's tridot, a tree row's right-click and the viewport's right-click all
// ask these builders, so the three surfaces show the same items and cannot
// drift.
//
// A menu remembers its SUBJECT, not a prebuilt item list: the items are
// re-resolved on every render, so a Fix toggled from another surface while a
// menu is open reads Unfix instead of a stale label.

import type { MateFeature, PartInstance } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import type { ContextMenuItem } from '@/utils/contextMenuItem'
import { partFailure } from '@/utils/core/assemblyStatus'
import { DOCUMENT_KIND_ICONS, type DocumentKind } from '@/utils/documentKindIcons'
import { MATE_KIND_LABELS } from '@/utils/mateKinds'
import featurePartIcon from '@/assets/icons/feature-part.svg'
import contextDeleteIcon from '@/assets/icons/context-delete.svg'
import contextDuplicateIcon from '@/assets/icons/context-duplicate.svg'
import contextHideIcon from '@/assets/icons/context-hide.svg'
import contextShowIcon from '@/assets/icons/context-show.svg'
import iconEyeOffIcon from '@/assets/icons/icon-eye-off.svg'
import iconEyeIcon from '@/assets/icons/icon-eye.svg'
import iconRenameIcon from '@/assets/icons/rename.svg'
import constraintFixedIcon from '@/assets/icons/constraint-fixed.svg'

/** What a part row's menu reads off the row, beyond the instance itself. */
export interface PartMenuContext {
  visible: boolean
  // The last solve could not load the part's bundle: the row offers a repair.
  failed: boolean
  // Whether the solved bundle carries a flat pattern, and whether this view
  // currently shows it. A body with none never offers the toggle.
  flatAvailable?: boolean
  flat?: boolean
  // The visibility command's targets, resolved from the selection by the caller
  // (resolveAssemblyVisibilityTargets). Absent means the clicked instance alone,
  // which is what a direct caller gets.
  visibility?: AssemblyVisibilityTargets
  // Handles whose instance is hidden, for the Show all item's greying.
  hiddenHandles?: readonly string[]
  // The placed document's kind, for the icon of the item that opens it. Absent
  // while the workspace list has not landed, which reads as a part.
  docKind?: DocumentKind
}

/** What the visibility command names: the handles to write and the state the
 *  clicked instance already holds, which is the state the menu word shows. */
export interface AssemblyVisibilityTargets {
  handles: string[]
  clickedVisible: boolean
}

/**
 * The visibility targets for one menu open: the clicked instance plus the rest
 * of the selection when the click is part of it, otherwise the clicked instance
 * alone. Already-visible targets are dropped for Hide and already-hidden ones
 * for Show, so a mixed selection ends uniform and the label's count is the
 * number of writes.
 *
 * The caller passes the tree's row selection as `selectedHandles`: a right-click
 * on a row inside a range writes the range, and a row outside it writes itself.
 */
export function resolveAssemblyVisibilityTargets(
  instances: readonly PartInstance[],
  selectedHandles: readonly string[],
  clickedHandle: string,
): AssemblyVisibilityTargets {
  const clicked = instances.find(instance => instance.handle === clickedHandle)
  const clickedVisible = clicked?.visible !== false
  const wanted = !clickedVisible
  const candidates = selectedHandles.includes(clickedHandle) ? selectedHandles : [clickedHandle]
  const handles = candidates.filter((handle) => {
    const instance = instances.find(entry => entry.handle === handle)
    return instance !== undefined && (instance.visible !== false) !== wanted
  })
  return { handles, clickedVisible }
}

function hiddenInstanceHandles(instances: readonly PartInstance[]): string[] {
  return instances.filter(instance => instance.visible === false).map(instance => instance.handle)
}

export interface PartMenuCallbacks {
  // The failed row's repair opens the shared picker directly. An owner without
  // one falls back to the instance editor, which offers the same rebind field.
  onRebindInstance?: (handle: string) => void
  onEditInstance: (handle: string) => void
  onOpenPartNewTab: (handle: string, docId?: string) => void
  onDuplicateInstance: (handle: string) => void
  // The row's eye: one instance, a per-row toggle by design.
  onToggleVisible: (handle: string, visible: boolean) => void
  // The menu's Hide/Show and Show all: the resolved target list written as one
  // state in one undo step, never a flip per instance.
  onSetVisible: (handles: readonly string[], visible: boolean) => void
  onToggleFixed: (handle: string, fixed: boolean) => void
  onToggleFlat?: (handle: string) => void
  onDeleteInstance: (handle: string) => void
}

export interface MateMenuSubject {
  id: string
  // The name the row shows: the stored label, or the bare kind label for a
  // legacy mate that never had one.
  name: string
}

export interface MateMenuCallbacks {
  onRequestRenameMate: (id: string, name: string) => void
  onDeleteMate: (id: string) => void
}

export interface ChildMenuCallbacks {
  // `docId` is the child document, so the tab opens the leaf rather than the
  // top-level instance's own document.
  onOpenPartNewTab: (handle: string, docId?: string) => void
}

/**
 * A part instance's menu as two rows: the view row (Open, Hide/Show, Show all
 * parts, and Show flat/folded for a sheet part) over the change row (Duplicate,
 * Fix/Unfix, Delete, with Rebind first for a failed part). `fixed` is the
 * instance's authored pin, not a mate, and the toggle word follows it. The
 * visibility item writes every resolved target in one step; the Show all slot
 * rides the same callback and is greyed rather than dropped when nothing is
 * hidden. Delete always ends the change row.
 */
export function partMenuRows(
  inst: PartInstance,
  ctx: PartMenuContext,
  callbacks: PartMenuCallbacks,
): ContextMenuItem[][] {
  const visibility = ctx.visibility ?? { handles: [inst.handle], clickedVisible: ctx.visible }
  const count = visibility.handles.length
  const hidden = ctx.hiddenHandles ?? []
  const view: ContextMenuItem[] = [
    {
      label: 'Open in new tab',
      icon: DOCUMENT_KIND_ICONS[ctx.docKind ?? 'part'],
      onClick: () => callbacks.onOpenPartNewTab(inst.handle, inst.doc_id),
    },
    {
      label: `${visibility.clickedVisible ? 'Hide' : 'Show'}${count > 1 ? ` ${count} items` : ''}`,
      icon: visibility.clickedVisible ? iconEyeOffIcon : iconEyeIcon,
      disabled: count === 0,
      onClick: () => {
        if (count > 0) callbacks.onSetVisible(visibility.handles, !visibility.clickedVisible)
      },
    },
    {
      label: 'Show all parts',
      icon: contextShowIcon,
      disabled: hidden.length === 0,
      onClick: () => {
        if (hidden.length > 0) callbacks.onSetVisible(hidden, true)
      },
    },
    ...(ctx.flatAvailable
      ? [{
          label: ctx.flat ? 'Show folded' : 'Show flat',
          icon: ctx.flat ? contextHideIcon : featurePartIcon,
          onClick: () => callbacks.onToggleFlat?.(inst.handle),
        }]
      : []),
  ]
  const change: ContextMenuItem[] = [
    // A failed part is the one row with a repair action of its own: it opens the
    // shared picker directly, without asking the user to open an editor whose
    // other fields cannot fix the reference.
    ...(ctx.failed
      ? [{
          label: 'Rebind part',
          icon: featurePartIcon,
          onClick: () => {
            if (callbacks.onRebindInstance) callbacks.onRebindInstance(inst.handle)
            else callbacks.onEditInstance(inst.handle)
          },
        }]
      : []),
    {
      label: 'Duplicate',
      icon: contextDuplicateIcon,
      onClick: () => callbacks.onDuplicateInstance(inst.handle),
    },
    {
      label: inst.fixed ? 'Unfix' : 'Fix',
      icon: constraintFixedIcon,
      onClick: () => callbacks.onToggleFixed(inst.handle, !inst.fixed),
    },
    {
      label: 'Delete',
      icon: contextDeleteIcon,
      danger: true,
      onClick: () => callbacks.onDeleteInstance(inst.handle),
    },
  ]
  return [view, change]
}

/** A mate row's menu. Mates have no viewport glyph, so this is tree-only. */
export function mateMenuItems(mate: MateMenuSubject, callbacks: MateMenuCallbacks): ContextMenuItem[] {
  return [
    { label: 'Rename', icon: iconRenameIcon, onClick: () => callbacks.onRequestRenameMate(mate.id, mate.name) },
    { label: 'Delete', icon: contextDeleteIcon, danger: true, onClick: () => callbacks.onDeleteMate(mate.id) },
  ]
}

/**
 * A sub-assembly child row's menu. The child belongs to the child document: it
 * can be opened in a new tab, but it is not edited, deleted or fixed from here.
 */
export function childMenuItems(
  topHandle: string,
  child: { docId: string; docKind?: DocumentKind },
  callbacks: ChildMenuCallbacks,
): ContextMenuItem[] {
  return [{
    label: 'Open in new tab',
    icon: DOCUMENT_KIND_ICONS[child.docKind ?? 'part'],
    onClick: () => callbacks.onOpenPartNewTab(topHandle, child.docId),
  }]
}

/**
 * What an open menu names. Position lives with the owner; this is only the
 * subject, which re-resolves into items against the live document.
 */
export interface PartMenuSubject {
  kind: 'part'
  handle: string
}

export type AssemblyMenuSubject =
  | PartMenuSubject
  | { kind: 'mate'; id: string }
  | { kind: 'child'; topHandle: string; docId: string }
  // A right-click on empty viewport space: it names no instance, so the board
  // holds only the document-wide visibility command.
  | { kind: 'viewport' }

/** The live data an open menu resolves its subject against. */
export interface AssemblyMenuData {
  instances: readonly PartInstance[]
  mates: readonly MateFeature[]
  status?: AssemblySolveStatus | null
  // Handles whose bundle carries a flat, and the per-view flat toggle set.
  flatAvailable?: ReadonlySet<string>
  flatInstances?: ReadonlySet<string>
  // The instances the tree or viewport holds selected. The clicked instance's
  // visibility command acts on all of them when it is one of them.
  selectedHandles?: readonly string[]
  // What a placed document is, from the workspace list.
  docKindOf?: (docId: string) => DocumentKind | undefined
}

export interface AssemblyMenuCallbacks extends PartMenuCallbacks, MateMenuCallbacks, ChildMenuCallbacks {}

/**
 * The empty-viewport board: no instance is under the pointer, so the only
 * document-wide verb is Show all parts. It is a fixed slot, greyed rather than
 * dropped when nothing is hidden.
 */
export function viewportMenuItems(
  instances: readonly PartInstance[],
  callbacks: Pick<PartMenuCallbacks, 'onSetVisible'>,
): ContextMenuItem[] {
  const hidden = hiddenInstanceHandles(instances)
  return [{
    label: 'Show all parts',
    icon: contextShowIcon,
    disabled: hidden.length === 0,
    onClick: () => {
      if (hidden.length > 0) callbacks.onSetVisible(hidden, true)
    },
  }]
}

/**
 * The rows an open menu shows, or null when its subject no longer exists (an
 * undo or a delete removed it). Resolving here rather than storing the items is
 * what keeps a Fix/Unfix or a Hide/Show label honest behind an open menu. Only
 * the part menu owns a multi-row layout; the other boards are one row.
 */
export function assemblyMenuItems(
  subject: AssemblyMenuSubject,
  data: AssemblyMenuData,
  callbacks: AssemblyMenuCallbacks,
): ContextMenuItem[][] | null {
  if (subject.kind === 'viewport') return [viewportMenuItems(data.instances, callbacks)]
  if (subject.kind === 'child') {
    const child = { docId: subject.docId, docKind: data.docKindOf?.(subject.docId) }
    return [childMenuItems(subject.topHandle, child, callbacks)]
  }
  if (subject.kind === 'mate') {
    const found = data.mates.find(({ id }) => id === subject.id)
    if (!found) return null
    return [mateMenuItems(
      { id: found.id, name: found.mate.label || MATE_KIND_LABELS[found.mate.kind] },
      callbacks,
    )]
  }
  const inst = data.instances.find(({ handle }) => handle === subject.handle)
  if (!inst) return null
  return partMenuRows(inst, {
    visible: inst.visible !== false,
    failed: partFailure(inst.handle, data.status ?? null).failed,
    flatAvailable: data.flatAvailable?.has(inst.handle) === true,
    flat: data.flatInstances?.has(inst.handle) === true,
    visibility: resolveAssemblyVisibilityTargets(data.instances, data.selectedHandles ?? [], subject.handle),
    hiddenHandles: hiddenInstanceHandles(data.instances),
    docKind: data.docKindOf?.(inst.doc_id),
  }, callbacks)
}
