import { Fragment, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import type { DrawingDoc, DrawingFeature } from '@/types/generated/drawing'
import type { DrawingViewStatus } from '@/drawing/status'
import type { DrawingSelection } from '@/drawing/selection'
import { annotationStatusRefs, rollUpViewStatus, statusMark } from '@/drawing/status'
import { RowIcon } from '@/components/layout/RowIcon'
import {
  bareRef,
  featureById,
  featureKindName,
  featureLabel,
  isView,
  localCutsOf,
  sheetFeatures,
  sheetOfView,
  textItemTarget,
  textItemsOf,
  viewFeatures,
  viewParent,
} from '@/drawing/viewModel'
import { useRowReorderGesture } from '@/components/layout/useRowReorderGesture'
import { useListRangeSelect } from '@/components/layout/useRangeSelect'
import { useRovingFocus } from '@/components/layout/useRovingFocus'
import TileMenu from '@/components/dialogs/TileMenu'
import { drawingContextMenuItems } from '@/drawing/contextMenuItems'
import contextEditIcon from '@/assets/icons/context-edit.svg'
import drawingIcon from '@/assets/icons/drawing.svg'
import drawingBaseViewIcon from '@/assets/icons/drawing-base-view.svg'
import drawingProjectedViewIcon from '@/assets/icons/drawing-projected-view.svg'
import drawingDetailViewIcon from '@/assets/icons/drawing-detail-view.svg'
import drawingSectionViewIcon from '@/assets/icons/drawing-section-view.svg'
import drawingLocalCutIcon from '@/assets/icons/drawing-local-cut.svg'
import drawingNoteIcon from '@/assets/icons/drawing-note.svg'
import drawingTextIcon from '@/assets/icons/drawing-text.svg'
import iconEyeIcon from '@/assets/icons/icon-eye.svg'
import iconEyeOffIcon from '@/assets/icons/icon-eye-off.svg'
import { Icon } from '@/components/shared/Icon'
import iconDotsIcon from '@/assets/icons/dots.svg'
import okIcon from '@/assets/icons/dialog-ok.svg'
import cancelIcon from '@/assets/icons/dialog-cancel.svg'

export interface DrawingTreeProps {
  doc: DrawingDoc
  statuses: readonly DrawingViewStatus[]
  selection: DrawingSelection
  editingId: string | null
  onSelect: (id: string, toggle: boolean) => void
  onSelectRange: (ids: readonly string[], replaceRange: readonly string[]) => void
  onEdit: (id: string) => void
  onOpenSourceNewTab: (docId: string) => void
  onReplaceSource: (baseViewId: string, currentDocId: string) => void
  onDuplicate: (id: string) => void
  onRename: (id: string, currentName: string) => void
  onToggleVisible: (id: string, visible: boolean) => void
  onDelete: (id: string) => void
  onReorderSheet: (id: string, fromIndex: number, slot: number) => void
  onCommitEdit: () => void
  onCancelEdit: () => void
}

// Dimensions and centre marks are annotations of a view, like a sketch's
// constraints: they live on the sheet, never as tree rows, so the tree's
// feature space excludes them.
type TreeFeature = Exclude<DrawingFeature, { kind: 'dimension' | 'centre_mark' }>

function iconFor(feature: TreeFeature): string {
  switch (feature.kind) {
    case 'sheet': return drawingIcon
    case 'base_view': return drawingBaseViewIcon
    case 'projected_view': return drawingProjectedViewIcon
    case 'section_view': return drawingSectionViewIcon
    case 'detail_view': return drawingDetailViewIcon
    case 'local_cut': return drawingLocalCutIcon
    case 'note': return drawingNoteIcon
    case 'text': return drawingTextIcon
  }
}

/**
 * The drawing's document tree: sheets over the views they hold, and the local
 * cuts, notes and texts of each. Dimensions are annotations edited on the sheet,
 * never tree rows; a view row's mark rolls up its dimensions' trouble. The tree mirrors
 * the part and assembly trees' row markup and gesture (drag a sheet row to
 * reorder it), and every mutation goes back through the page where it becomes
 * one engine `execute`.
 */
export function DrawingTree({
  doc,
  statuses,
  selection,
  editingId,
  onSelect,
  onSelectRange,
  onEdit,
  onOpenSourceNewTab,
  onReplaceSource,
  onDuplicate,
  onRename,
  onToggleVisible,
  onDelete,
  onReorderSheet,
  onCommitEdit,
  onCancelEdit,
}: DrawingTreeProps) {
  const listRef = useRef<HTMLUListElement>(null)
  const [menu, setMenu] = useState<{ position: [number, number]; id: string } | null>(null)
  const sheets = useMemo(() => sheetFeatures(doc), [doc])
  const views = useMemo(() => viewFeatures(doc), [doc])
  const textItems = useMemo(() => textItemsOf(doc), [doc])
  const localCuts = useMemo(() => localCutsOf(doc), [doc])
  const annotationRefs = useMemo(() => annotationStatusRefs(doc), [doc])
  const selectedSet = useMemo(() => new Set(selection), [selection])
  // A selected view marks its attached notes related; a selected dimension
  // (which has no tree row) marks the view it annotates, so the tree still
  // tells the user where that annotation belongs.
  const relatedIds = useMemo(() => {
    const related = new Set<string>()
    for (const id of selection) {
      const feature = featureById(doc, id)
      if (!feature || !isView(feature)) continue
      for (const item of textItems) {
        if (bareRef(textItemTarget(item)) === feature.id) related.add(item.id)
      }
    }
    for (const annotation of annotationRefs) {
      if (selectedSet.has(annotation.id)) related.add(annotation.view)
    }
    for (const id of selection) related.delete(id)
    return related
  }, [doc, selection, selectedSet, annotationRefs, textItems])

  const reorder = useRowReorderGesture({
    listRef,
    rowSelector: '.drawing-sheet-row',
    onDrop: ({ id, fromIndex, slot }) => onReorderSheet(id, fromIndex, slot),
  })

  const viewsOfSheet = (sheetId: string) => views.filter(view => sheetOfView(doc, view.id) === sheetId)
  const textItemsOfTarget = (target: string) => textItems.filter(item => bareRef(textItemTarget(item)) === bareRef(target))
  const localCutsOfView = (viewId: string) => localCuts.filter(cut => bareRef(cut.local_cut.view) === viewId)
  const childViews = (parentId: string) =>
    views.filter(view => {
      const parent = viewParent(view)
      return parent !== null && bareRef(parent) === bareRef(parentId)
    })

  const rowOrder = useMemo(() => {
    const order: string[] = []
    const childrenOf = (feature: DrawingFeature): DrawingFeature[] => {
      if (feature.kind === 'sheet') {
        return [
          ...views.filter(view => view.kind === 'base_view' && sheetOfView(doc, view.id) === feature.id),
          ...textItems.filter(item => bareRef(textItemTarget(item)) === feature.id),
        ]
      }
      if (!isView(feature)) return []
      return [
        ...localCutsOfView(feature.id),
        ...textItems.filter(item => bareRef(textItemTarget(item)) === feature.id),
        ...childViews(feature.id),
      ]
    }
    const visit = (feature: DrawingFeature) => {
      order.push(feature.id)
      for (const child of childrenOf(feature)) visit(child)
    }
    for (const sheet of sheets) visit(sheet)
    for (const item of textItems) {
      if (featureById(doc, textItemTarget(item)) === undefined) visit(item)
    }
    return order
    // The view helpers read the same doc-derived arrays above; the row order
    // only moves when the document's features do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, sheets, views, textItems, localCuts])

  const rangeTarget = useMemo(() => ({
    selection: () => selectedSet,
    selectRange: (ids: readonly string[], replaceRange: readonly string[]) => {
      onSelectRange(ids, replaceRange)
    },
  }), [selectedSet, onSelectRange])
  const rowRange = useListRangeSelect(rowOrder, rangeTarget)
  // Focus roves through the visible rows, separate from the selection, so a
  // Shift+Arrow range can leave focus on its end while the selection spans
  // from the anchor. The tab stop follows focus once the list is entered.
  const roving = useRovingFocus(rowOrder, selectedSet)

  const openMenu = (event: ReactMouseEvent, id: string) => {
    event.stopPropagation()
    setMenu({ position: [event.clientX, event.clientY], id })
  }

  // The sheet's right click builds from the same items, so the two menus
  // cannot drift; each entry closes this menu before running its command.
  const menuItems = (id: string) => drawingContextMenuItems(doc, id, {
    onEdit: target => { setMenu(null); onEdit(target) },
    onOpenSourceNewTab: docId => { setMenu(null); onOpenSourceNewTab(docId) },
    onReplaceSource: (baseViewId, docId) => { setMenu(null); onReplaceSource(baseViewId, docId) },
    onDuplicate: target => { setMenu(null); onDuplicate(target) },
    onRename: (target, name) => { setMenu(null); onRename(target, name) },
    onToggleVisible: (target, visible) => { setMenu(null); onToggleVisible(target, visible) },
    onDelete: target => { setMenu(null); onDelete(target) },
  })

  const row = (
    feature: TreeFeature,
    depth: number,
    opts: { sheetRow?: boolean; index?: number } = {},
  ) => {
    const id = feature.id
    const label = featureLabel(doc, feature)
    const selected = selectedSet.has(id)
    const related = relatedIds.has(id)
    const editing = editingId === id
    const status = rollUpViewStatus(statuses, id, annotationRefs)
    const mark = statusMark(status)
    const hidden = feature.kind !== 'sheet' && feature.visible === false
    const isSheet = feature.kind === 'sheet'
    return (
      <li
        key={id}
        ref={roving.rowRef(id)}
        className={`feature-item drawing-row${isSheet ? ' drawing-sheet-row' : ''}${selected ? ' selected' : ''}${related ? ' related' : ''}${editing ? ' editing' : ''}${hidden ? ' invisible' : ''}${reorder.draggedId === id ? ' dragging' : ''}${isSheet && !editing ? ' draggable' : ''}`}
        role="option"
        tabIndex={id === roving.tabStopId ? 0 : -1}
        aria-selected={selected}
        onFocus={event => {
          // A button inside the row taking focus must not move the tab stop:
          // only the row itself reports focus, like the key handling below.
          if (event.target !== event.currentTarget) return
          roving.handleRowFocus(id)
        }}
        style={{ paddingLeft: `${Math.min(depth, 4) * 14}px` }}
        onClick={event => {
          event.stopPropagation()
          if (reorder.suppressClick()) return
          if (event.shiftKey && rowRange.extendTo(id)) return
          rowRange.plainClick(id)
          onSelect(id, event.ctrlKey || event.metaKey)
        }}
        onDoubleClick={event => { event.stopPropagation(); onEdit(id) }}
        onContextMenu={event => {
          event.preventDefault()
          if (!selectedSet.has(id)) onSelect(id, false)
          openMenu(event, id)
        }}
        onKeyDown={event => {
          if (event.target !== event.currentTarget) return
          const index = rowOrder.indexOf(id)
          if (index === -1) return
          // A plain move names the target as the range anchor before the
          // single select, so a following Shift+Arrow spans from it.
          const plainSelect = (targetId: string) => {
            rowRange.plainClick(targetId)
            onSelect(targetId, false)
            roving.focusRow(targetId)
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const next = Math.min(Math.max(index + (event.key === 'ArrowDown' ? 1 : -1), 0), rowOrder.length - 1)
            const target = rowOrder[next]
            if (target === undefined || target === id) {
              roving.focusRow(id)
              return
            }
            if (event.shiftKey && rowRange.extendTo(target)) {
              roving.focusRow(target)
              return
            }
            plainSelect(target)
            return
          }
          // Home and End are plain moves to the first and last row; the
          // Ctrl-modified forms are not needed for a flat visible order.
          if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault()
            const target = event.key === 'Home' ? rowOrder[0] : rowOrder[rowOrder.length - 1]
            if (target !== undefined && target !== id) plainSelect(target)
            else if (target !== undefined) roving.focusRow(id)
            return
          }
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          rowRange.plainClick(id)
          onSelect(id, false)
        }}
        onPointerDown={event => {
          if (!isSheet || editing) return
          reorder.onRowPointerDown(event, { id, index: opts.index ?? 0 })
        }}
      >
        <div className="feature-item-title">
          <RowIcon level={mark.level}><Icon className="feature-icon" src={iconFor(feature)} /></RowIcon>
          <span className={`feature-name${status?.level === 'pending' ? ' feature-name-pending' : ''}`} title={mark.message || undefined}>
            {label}
          </span>
          <div className="feature-item-actions">
            {editing ? (
              <>
                <button type="button" className="feature-ok-btn" onClick={event => { event.stopPropagation(); onCommitEdit() }} title="OK">
                  <Icon src={okIcon} label="OK" />
                </button>
                <button type="button" className="feature-cancel-btn" onClick={event => { event.stopPropagation(); onCancelEdit() }} title="Cancel">
                  <Icon src={cancelIcon} label="Cancel" />
                </button>
              </>
            ) : (
              <>
                {/* Pencil, eye, tridot: the part tree's order. Every row kind
                    has a card, so every row carries the pencil; the press
                    starts no sheet reorder because the reorder gesture ignores
                    presses inside the actions cluster. */}
                <button
                  type="button"
                  className="feature-edit-btn"
                  onClick={event => { event.stopPropagation(); onEdit(id) }}
                  title={`Edit ${featureKindName(feature)}`}
                  aria-label={`Edit ${featureKindName(feature)}`}
                >
                  <Icon src={contextEditIcon} label="Edit" />
                </button>
                {/* The sheet has no eye; the empty slot keeps its tridot in
                    the column its view rows use. */}
                {isSheet && <span className="feature-visibility-placeholder" />}
                {!isSheet && (
                  <button
                    type="button"
                    className="feature-visibility-btn"
                    onClick={event => { event.stopPropagation(); onToggleVisible(id, hidden) }}
                    data-tip={hidden ? 'Show' : 'Hide'}
                    aria-label={hidden ? `Show ${label}` : `Hide ${label}`}
                  >
                    <Icon src={hidden ? iconEyeOffIcon : iconEyeIcon} />
                  </button>
                )}
                <button
                  type="button"
                  className="feature-context-btn"
                  onClick={event => openMenu(event, id)}
                  title="More options"
                  aria-label={`${label} options`}
                >
                  <Icon src={iconDotsIcon} />
                </button>
              </>
            )}
          </div>
        </div>
      </li>
    )
  }

  // A sheet renders its views and notes; a view renders its projected children
  // and its own local cuts, notes and texts, which have no children. Dimensions and centre
  // marks stay off the tree: they are annotations of a view and are edited on the sheet.
  const renderFeature = (feature: TreeFeature, depth: number, index?: number): React.ReactNode => {
    const children: TreeFeature[] = []
    if (feature.kind === 'sheet') {
      children.push(...viewsOfSheet(feature.id).filter(view => view.kind === 'base_view'))
      children.push(...textItemsOfTarget(feature.id))
    } else if (isView(feature)) {
      children.push(...localCutsOfView(feature.id))
      children.push(...textItemsOfTarget(feature.id))
      children.push(...childViews(feature.id))
    }
    return (
      <Fragment key={feature.id}>
        {row(feature, depth, feature.kind === 'sheet' ? { sheetRow: true, index } : {})}
        {children.map(child => renderFeature(child, depth + 1))}
      </Fragment>
    )
  }

  return (
    <>
      <div className="sidebar-top glass-panel drawing-tree-panel">
        <div className="sidebar-header"><span>Drawing</span></div>
        <ul
          className={`features-list${reorder.pressing ? ' features-list--dragging' : ''}`}
          ref={listRef}
          role="listbox"
          aria-label="Sheets and views"
        >
          {sheets.map((sheet, index) => renderFeature(sheet, 0, index))}
          {/* A note or text whose attachment vanished is still shown so it can be deleted. */}
          {textItems.filter(item => featureById(doc, textItemTarget(item)) === undefined).map(item =>
            renderFeature(item, 1))}
        </ul>
        {views.length === 0 && textItems.length === 0 && (
          <p className="drawing-tree-hint">Use Base View to place a projection of a part.</p>
        )}
      </div>
      {menu && (
        <TileMenu
          items={menuItems(menu.id)}
          position={menu.position}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  )
}
