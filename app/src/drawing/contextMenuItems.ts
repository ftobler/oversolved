import type { DrawingDoc } from '@/types/generated/drawing'
import type { ContextMenuItem } from '@/utils/contextMenuItem'
import { featureById, featureLabel } from '@/drawing/viewModel'
import contextEditIcon from '@/assets/icons/context-edit.svg'
import iconRenameIcon from '@/assets/icons/rename.svg'
import contextDeleteIcon from '@/assets/icons/context-delete.svg'
import iconEyeIcon from '@/assets/icons/icon-eye.svg'
import iconEyeOffIcon from '@/assets/icons/icon-eye-off.svg'

/** The commands a drawing feature's menu runs. The tree and the sheet pass the
 *  same page handlers, so an entry runs one command from either surface. */
export interface DrawingMenuHandlers {
  onEdit: (id: string) => void
  onRename: (id: string, currentName: string) => void
  onToggleVisible: (id: string, visible: boolean) => void
  onDelete: (id: string) => void
}

/**
 * The one context menu of a drawing feature, shared by the tree row and the
 * sheet's right click so the two cannot drift. Every feature has an edit card,
 * so Edit leads. A dimension or centre mark is an annotation of its view with
 * no rename or hide UI anywhere, so it gets Edit and Delete only; a sheet has
 * no visibility.
 */
export function drawingContextMenuItems(
  doc: DrawingDoc,
  id: string,
  handlers: DrawingMenuHandlers,
): ContextMenuItem[] {
  const feature = featureById(doc, id)
  if (!feature) return []
  const edit: ContextMenuItem = {
    label: 'Edit',
    icon: contextEditIcon,
    onClick: () => handlers.onEdit(feature.id),
  }
  const remove: ContextMenuItem = {
    label: 'Delete',
    icon: contextDeleteIcon,
    danger: true,
    onClick: () => handlers.onDelete(feature.id),
  }
  if (feature.kind === 'dimension' || feature.kind === 'centre_mark') return [edit, remove]
  const label = featureLabel(doc, feature)
  const items: ContextMenuItem[] = [
    edit,
    {
      label: 'Rename',
      icon: iconRenameIcon,
      onClick: () => handlers.onRename(feature.id, label),
    },
  ]
  if (feature.kind !== 'sheet') {
    const hidden = feature.visible === false
    items.push({
      label: hidden ? 'Show' : 'Hide',
      icon: hidden ? iconEyeIcon : iconEyeOffIcon,
      onClick: () => handlers.onToggleVisible(feature.id, hidden),
    })
  }
  items.push(remove)
  return items
}
