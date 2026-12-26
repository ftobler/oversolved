import type { DrawingDoc } from '@/types/generated/drawing'
import type { ContextMenuItem } from '@/utils/contextMenuItem'
import { featureById, featureLabel, isTextItem, sourceBaseView } from '@/drawing/viewModel'
import { DOCUMENT_KIND_ICONS } from '@/utils/documentKindIcons'
import { replaceDocumentItem } from '@/utils/replaceDocumentItem'
import contextEditIcon from '@/assets/icons/context-edit.svg'
import contextDuplicateIcon from '@/assets/icons/context-duplicate.svg'
import iconRenameIcon from '@/assets/icons/rename.svg'
import contextDeleteIcon from '@/assets/icons/context-delete.svg'
import iconEyeIcon from '@/assets/icons/icon-eye.svg'
import iconEyeOffIcon from '@/assets/icons/icon-eye-off.svg'

/** The commands a drawing feature's menu runs. The tree and the sheet pass the
 *  same page handlers, so an entry runs one command from either surface. */
export interface DrawingMenuHandlers {
  onEdit: (id: string) => void
  /** Opens the workspace entry a view draws, already resolved to its root
   *  base view's source document. */
  onOpenSourceNewTab: (docId: string) => void
  /** Asks for another document for the root base view a view draws from: the
   *  document lives there only, and every view derived from it follows. */
  onReplaceSource: (baseViewId: string, currentDocId: string) => void
  onDuplicate: (id: string) => void
  onRename: (id: string, currentName: string) => void
  onToggleVisible: (id: string, visible: boolean) => void
  onDelete: (id: string) => void
}

/**
 * The one context menu of a drawing feature, shared by the tree row and the
 * sheet's right click so the two cannot drift. The order is Edit, Open in new
 * tab, Replace part (or assembly), Duplicate, Rename, Show/Hide, Delete.
 *
 * Every feature has an edit card, so Edit leads. Every view and local cut opens
 * and replaces the document it draws, found through its root base view; a sheet
 * or an annotation has no source. Only a base view, a note or a text
 * duplicates: a projected view's side of its parent is unique, a
 * section or detail letter is one per cut, a local cut opens one place of its
 * view and is copied with it, a sheet would have to bring everything on it, and a second annotation on the same
 * anchors is noise. A dimension or centre mark is an annotation of its view
 * with no rename or hide UI anywhere, so it gets Edit and Delete only; a sheet
 * has no visibility.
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
  const items: ContextMenuItem[] = [edit]
  const root = sourceBaseView(doc, feature.id)
  if (root !== null) {
    const { source } = root.base_view
    items.push({
      label: 'Open in new tab',
      icon: DOCUMENT_KIND_ICONS[source.kind],
      onClick: () => handlers.onOpenSourceNewTab(source.doc_id),
    })
    items.push(replaceDocumentItem(source.kind, () => handlers.onReplaceSource(root.id, source.doc_id)))
  }
  if (feature.kind === 'base_view' || isTextItem(feature)) {
    items.push({
      label: 'Duplicate',
      icon: contextDuplicateIcon,
      onClick: () => handlers.onDuplicate(feature.id),
    })
  }
  const label = featureLabel(doc, feature)
  items.push({
    label: 'Rename',
    icon: iconRenameIcon,
    onClick: () => handlers.onRename(feature.id, label),
  })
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
