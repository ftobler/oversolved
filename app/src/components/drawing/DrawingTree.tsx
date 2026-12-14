import { Fragment, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import type { DrawingDoc, DrawingFeature } from '@/types/generated/drawing'
import type { DrawingViewStatus } from '@/drawing/status'
import type { DrawingSelection } from '@/drawing/selection'
import { statusOfView, statusMark } from '@/drawing/status'
import { RowIcon } from '@/components/layout/RowIcon'
import {
  bareRef,
  featureById,
  featureLabel,
  dimensionView,
  dimensionsOf,
  isView,
  noteTarget,
  notesOf,
  sheetFeatures,
  viewFeatures,
  viewParent,
} from '@/drawing/viewModel'
import { useRowReorderGesture } from '@/components/layout/useRowReorderGesture'
import { useListRangeSelect } from '@/components/layout/useRangeSelect'
import TileMenu from '@/components/dialogs/TileMenu'
import type { ContextMenuItem } from '@/utils/contextMenuItem'
import iconRenameIcon from '@/assets/icons/rename.svg'
import contextDeleteIcon from '@/assets/icons/context-delete.svg'
import drawingSheetIcon from '@/assets/icons/drawing-sheet.svg'
import drawingBaseViewIcon from '@/assets/icons/drawing-base-view.svg'
import drawingProjectedViewIcon from '@/assets/icons/drawing-projected-view.svg'
import drawingNoteIcon from '@/assets/icons/drawing-note.svg'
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
  onRename: (id: string, currentName: string) => void
  onToggleVisible: (id: string, visible: boolean) => void
  onDelete: (id: string) => void
  onReorderSheet: (id: string, fromIndex: number, slot: number) => void
  onCommitEdit: () => void
  onCancelEdit: () => void
}

function iconFor(feature: DrawingFeature): string {
  switch (feature.kind) {
    case 'sheet': return drawingSheetIcon
    case 'base_view': return drawingBaseViewIcon
    case 'projected_view': return drawingProjectedViewIcon
    case 'section_view': return drawingProjectedViewIcon
    case 'detail_view': return drawingProjectedViewIcon
    case 'note': return drawingNoteIcon
    // The dimension icon is the note icon: a dimension is a text annotation
    // whose own glyph set is a later icon family.
    case 'dimension': return drawingNoteIcon
  }
}

/**
 * The drawing's document tree: sheets over the views they hold and the notes
 * attached to each. It mirrors the part and assembly trees' row markup and
 * gesture (drag a sheet row to reorder it), and every mutation goes back
 * through the page where it becomes one engine `execute`.
 */
export function DrawingTree({
  doc,
  statuses,
  selection,
  editingId,
  onSelect,
  onSelectRange,
  onEdit,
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
  const notes = useMemo(() => notesOf(doc), [doc])
  const dimensions = useMemo(() => dimensionsOf(doc), [doc])
  const selectedSet = useMemo(() => new Set(selection), [selection])
  const relatedIds = useMemo(() => {
    const related = new Set<string>()
    for (const id of selection) {
      const feature = featureById(doc, id)
      if (!feature || !isView(feature)) continue
      for (const dimension of dimensions) {
        if (dimensionView(dimension) === feature.id) related.add(dimension.id)
      }
      for (const note of notes) {
        if (bareRef(noteTarget(note)) === feature.id) related.add(note.id)
      }
    }
    for (const id of selection) related.delete(id)
    return related
  }, [doc, selection, dimensions, notes])

  const reorder = useRowReorderGesture({
    listRef,
    rowSelector: '.drawing-sheet-row',
    onDrop: ({ id, fromIndex, slot }) => onReorderSheet(id, fromIndex, slot),
  })

  const sheetOfView = (viewId: string): string | null => {
    const feature = featureById(doc, viewId)
    if (!feature) return null
    if (feature.kind === 'base_view') return bareRef(feature.base_view.sheet)
    if (feature.kind === 'detail_view') return bareRef(feature.detail_view.sheet)
    const parent = viewParent(feature)
    return parent === null ? null : sheetOfView(bareRef(parent))
  }

  const viewsOfSheet = (sheetId: string) => views.filter(view => sheetOfView(view.id) === sheetId)
  const notesOfTarget = (target: string) => notes.filter(note => bareRef(noteTarget(note)) === bareRef(target))
  const dimensionsOfView = (viewId: string) =>
    dimensions.filter(dimension => dimensionView(dimension) === bareRef(viewId))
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
          ...views.filter(view => view.kind === 'base_view' && sheetOfView(view.id) === feature.id),
          ...notes.filter(note => bareRef(noteTarget(note)) === feature.id),
        ]
      }
      if (feature.kind === 'note' || feature.kind === 'dimension') return []
      return [
        ...notes.filter(note => bareRef(noteTarget(note)) === feature.id),
        ...dimensions.filter(dimension => dimensionView(dimension) === feature.id),
        ...childViews(feature.id),
      ]
    }
    const visit = (feature: DrawingFeature) => {
      order.push(feature.id)
      for (const child of childrenOf(feature)) visit(child)
    }
    for (const sheet of sheets) visit(sheet)
    for (const note of notes) {
      if (featureById(doc, noteTarget(note)) === undefined) visit(note)
    }
    return order
    // The view helpers read the same doc-derived arrays above; the row order
    // only moves when the document's features do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, sheets, views, notes, dimensions])

  const rangeTarget = useMemo(() => ({
    selection: () => selectedSet,
    selectRange: (ids: readonly string[], replaceRange: readonly string[]) => {
      onSelectRange(ids, replaceRange)
    },
  }), [selectedSet, onSelectRange])
  const rowRange = useListRangeSelect(rowOrder, rangeTarget)

  const openMenu = (event: ReactMouseEvent, id: string) => {
    event.stopPropagation()
    setMenu({ position: [event.clientX, event.clientY], id })
  }

  const menuItems = (id: string): ContextMenuItem[] => {
    const feature = featureById(doc, id)
    if (!feature) return []
    const label = featureLabel(doc, feature)
    const canHide = feature.kind !== 'sheet'
    return [
      {
        label: 'Rename',
        icon: iconRenameIcon,
        onClick: () => { setMenu(null); onRename(id, label) },
      },
      ...(canHide ? [{
        label: feature.visible === false ? 'Show' : 'Hide',
        icon: feature.visible === false ? iconEyeIcon : iconEyeOffIcon,
        onClick: () => { setMenu(null); onToggleVisible(id, feature.visible === false) },
      }] : []),
      {
        label: 'Delete',
        icon: contextDeleteIcon,
        danger: true,
        onClick: () => { setMenu(null); onDelete(id) },
      },
    ]
  }

  const row = (
    feature: DrawingFeature,
    depth: number,
    opts: { sheetRow?: boolean; index?: number } = {},
  ) => {
    const id = feature.id
    const label = featureLabel(doc, feature)
    const selected = selectedSet.has(id)
    const related = relatedIds.has(id)
    const editing = editingId === id
    const status = statusOfView(statuses, id)
    const mark = statusMark(status)
    const hidden = feature.kind !== 'sheet' && feature.visible === false
    const isSheet = feature.kind === 'sheet'
    return (
      <li
        key={id}
        className={`feature-item drawing-row${isSheet ? ' drawing-sheet-row' : ''}${selected ? ' selected' : ''}${related ? ' related' : ''}${editing ? ' editing' : ''}${hidden ? ' invisible' : ''}${reorder.draggedId === id ? ' dragging' : ''}${isSheet && !editing ? ' draggable' : ''}`}
        role="option"
        tabIndex={0}
        aria-selected={selected}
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
  // and its own notes; a note has no children.
  const renderFeature = (feature: DrawingFeature, depth: number, index?: number): React.ReactNode => {
    const children: DrawingFeature[] = []
    if (feature.kind === 'sheet') {
      children.push(...viewsOfSheet(feature.id).filter(view => view.kind === 'base_view'))
      children.push(...notesOfTarget(feature.id))
    } else if (feature.kind !== 'note' && feature.kind !== 'dimension') {
      children.push(...notesOfTarget(feature.id))
      children.push(...dimensionsOfView(feature.id))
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
          {/* A note whose attachment vanished is still shown so it can be deleted. */}
          {notes.filter(note => featureById(doc, noteTarget(note)) === undefined).map(note =>
            renderFeature(note, 1))}
        </ul>
        {views.length === 0 && notes.length === 0 && (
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
