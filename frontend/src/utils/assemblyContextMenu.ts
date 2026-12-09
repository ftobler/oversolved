// PURE LOGIC -- no React, no store, no three.js.
//
// The assembly editor's context menus, one builder per row kind. The tree's
// tridot, a tree row's right-click and the viewport's right-click all ask these
// builders, so the three surfaces show the same items and cannot drift.
//
// A menu remembers its SUBJECT, not a prebuilt item list: the items are
// re-resolved on every render, so a Fix toggled from another surface while a
// menu is open reads Unfix instead of a stale label.

import type { MateFeature, PartInstance } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import type { ContextMenuItem } from '@/utils/contextMenuItem'
import { partFailure } from '@/utils/core/assemblyStatus'
import { MATE_KIND_LABELS } from '@/utils/mateKinds'
import featurePartIcon from '@/assets/icons/feature-part.svg'
import contextDeleteIcon from '@/assets/icons/context-delete.svg'
import contextDuplicateIcon from '@/assets/icons/context-duplicate.svg'
import contextHideIcon from '@/assets/icons/context-hide.svg'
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
}

export interface PartMenuCallbacks {
  // The failed row's repair opens the shared picker directly. An owner without
  // one falls back to the instance editor, which offers the same rebind field.
  onRebindInstance?: (handle: string) => void
  onEditInstance: (handle: string) => void
  onOpenPartNewTab: (handle: string, docId?: string) => void
  onDuplicateInstance: (handle: string) => void
  onToggleVisible: (handle: string, visible: boolean) => void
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
 * A part instance's menu: Rebind (failed rows only), Open, Duplicate,
 * Hide/Show, Fix/Unfix and Delete. `fixed` is the instance's authored pin, not
 * a mate, and the toggle word follows it.
 */
export function partMenuItems(
  inst: PartInstance,
  ctx: PartMenuContext,
  callbacks: PartMenuCallbacks,
): ContextMenuItem[] {
  return [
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
      label: 'Open in new tab',
      icon: featurePartIcon,
      onClick: () => callbacks.onOpenPartNewTab(inst.handle, inst.doc_id),
    },
    {
      label: 'Duplicate',
      icon: contextDuplicateIcon,
      onClick: () => callbacks.onDuplicateInstance(inst.handle),
    },
    {
      label: ctx.visible ? 'Hide' : 'Show',
      icon: ctx.visible ? iconEyeOffIcon : iconEyeIcon,
      onClick: () => callbacks.onToggleVisible(inst.handle, !ctx.visible),
    },
    ...(ctx.flatAvailable
      ? [{
          label: ctx.flat ? 'Show folded' : 'Show flat',
          icon: ctx.flat ? contextHideIcon : featurePartIcon,
          onClick: () => callbacks.onToggleFlat?.(inst.handle),
        }]
      : []),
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
  child: { docId: string },
  callbacks: ChildMenuCallbacks,
): ContextMenuItem[] {
  return [{
    label: 'Open in new tab',
    icon: featurePartIcon,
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

/** The live data an open menu resolves its subject against. */
export interface AssemblyMenuData {
  instances: readonly PartInstance[]
  mates: readonly MateFeature[]
  status?: AssemblySolveStatus | null
  // Handles whose bundle carries a flat, and the per-view flat toggle set.
  flatAvailable?: ReadonlySet<string>
  flatInstances?: ReadonlySet<string>
}

export interface AssemblyMenuCallbacks extends PartMenuCallbacks, MateMenuCallbacks, ChildMenuCallbacks {}

/**
 * The item list an open menu shows, or null when its subject no longer exists
 * (an undo or a delete removed it). Resolving here rather than storing the items
 * is what keeps a Fix/Unfix or a Hide/Show label honest behind an open menu.
 */
export function assemblyMenuItems(
  subject: AssemblyMenuSubject,
  data: AssemblyMenuData,
  callbacks: AssemblyMenuCallbacks,
): ContextMenuItem[] | null {
  if (subject.kind === 'child') return childMenuItems(subject.topHandle, subject, callbacks)
  if (subject.kind === 'mate') {
    const found = data.mates.find(({ id }) => id === subject.id)
    if (!found) return null
    return mateMenuItems(
      { id: found.id, name: found.mate.label || MATE_KIND_LABELS[found.mate.kind] },
      callbacks,
    )
  }
  const inst = data.instances.find(({ handle }) => handle === subject.handle)
  if (!inst) return null
  return partMenuItems(inst, {
    visible: inst.visible !== false,
    failed: partFailure(inst.handle, data.status ?? null).failed,
    flatAvailable: data.flatAvailable?.has(inst.handle) === true,
    flat: data.flatInstances?.has(inst.handle) === true,
  }, callbacks)
}
