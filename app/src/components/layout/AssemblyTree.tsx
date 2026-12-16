import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import type { AssemblyDoc, PartInstance, MateFeature, MateFeatureDef } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import { mateFailure, partFailure, assemblyVerdict } from '@/utils/core/assemblyStatus'
import { RowIcon } from '@/components/layout/RowIcon'
import type { AssemblyBuiltinListItem } from '@/utils/assemblyRender'
import { readSelection, readRowSelection, primaryRowSelection, type AssemblyRowSelection, type AssemblySubject } from '@/utils/assemblySelection'
import {
  buildAssemblyTree,
  leafPathOf,
  partInstanceLabel,
  type AssemblyTreeNode,
} from '@/utils/assemblyTreeModel'
import { hintDrivers, relatedHints } from '@/picking/relationHint'
import { ASSEMBLY_RULES, buildAssemblyRelationCtx } from '@/registry/relationRuleRegistry'
import { MATE_KIND_LABELS } from '@/utils/mateKinds'
import { getFeatureIcon } from '@/components/layout/featureIcons'
import { previewOrder } from '@/components/layout/featureDropSlot'
import {
  DEFAULT_PRESS_IGNORE_SELECTOR,
  useRowReorderGesture,
} from '@/components/layout/useRowReorderGesture'
import { useListRangeSelect } from '@/components/layout/useRangeSelect'
import { useLongPress } from '@/hooks/useLongPress'
import { hasFeatureVisibilityToggle } from '@/components/layout/featureVisibilityKinds'
import TileMenu from '@/components/dialogs/TileMenu'
import { Icon } from '@/components/shared/Icon'
import {
  assemblyMenuItems,
  type AssemblyMenuCallbacks,
  type AssemblyMenuSubject,
} from '@/utils/assemblyContextMenu'
import { RebuildButton } from '@/components/rebuild/RebuildButton'
import { assemblyTimingRows } from '@/components/rebuild/timingRows'
import featurePartIcon from '@/assets/icons/feature-part.svg'
import contextEditIcon from '@/assets/icons/context-edit.svg'
import okIcon from '@/assets/icons/dialog-ok.svg'
import cancelIcon from '@/assets/icons/dialog-cancel.svg'
import iconEyeIcon from '@/assets/icons/icon-eye.svg'
import iconEyeOffIcon from '@/assets/icons/icon-eye-off.svg'
import iconDotsIcon from '@/assets/icons/dots.svg'
import constraintFixedIcon from '@/assets/icons/constraint-fixed.svg'
import mateIcon from '@/assets/icons/constraint-coincident.svg'

// The tree has no entity selection of its own; the accessor still wants the
// orthogonal set, and a shared empty instance keeps the read allocation-free.
const EMPTY_ENTITIES: ReadonlySet<string> = new Set()

export interface AssemblyTreeProps {
  instances: PartInstance[]
  // The assembly's own frame: the origin is always visible, the planes start hidden.
  builtins: AssemblyBuiltinListItem[]
  mates: MateFeature[]
  // The whole solve verdict. A failed part or mate badges its row's icon.
  status?: AssemblySolveStatus | null
  // Rebuild every part bundle from its current document and re-solve: the part
  // editor's Rebuild action in assembly terms. Absent when no solve hook is
  // wired, which is why the header renders no button then.
  onRebuild?: () => void
  // A full (non-live) assembly solve is running. The page mirrors the solver
  // store's flag, so the button spins and cannot start a second rebuild.
  isRebuilding?: boolean
  // Map from a part handle to a display label (the part document's name).
  labelFor?: (handle: string) => string | undefined
  // The workspace's assembly documents by doc id, loaded for the tree's child
  // rows. `null` is a document that could not be read (a failed row);
  // `undefined` is still loading.
  subassemblies?: Record<string, AssemblyDoc | null>
  // Whether a doc id names a part or an assembly. Absent means every instance is
  // a part, which keeps the pre-tree callers working.
  docKindOf?: (docId: string) => 'part' | 'assembly' | undefined
  // Doc id -> display name, for child rows whose handle is not a top-level one.
  docNames?: Record<string, string>
  // The child leaves hidden for viewing, keyed by the full handle path.
  hiddenLeafPaths?: ReadonlySet<string>
  onSetLeafVisible?: (key: string, visible: boolean) => void
  // The tree subject: at most one part handle or mate id. The union makes "both
  // a part and a mate selected" unrepresentable. The cross-highlight reads it;
  // the rows' `.selected` read comes from `rowSelection` below.
  subject?: AssemblySubject | null
  // The rows drawn as selected: the range set beside the subject. Absent falls
  // back to the subject's own row, so a caller that never widens reads exactly
  // as before the range gesture existed.
  rowSelection?: AssemblyRowSelection | null
  // The instance list's Shift+click span: adds the rows and takes back what the
  // previous span of the same chain added. The clicked row's own click sets the
  // subject, so the page reads the two layers apart.
  onSelectPartRange?: (ids: readonly string[], replaceRange: readonly string[]) => void
  // The mates list's span. A mate range is highlight only: Hide/Show and Delete
  // stay single-target.
  onSelectMateRange?: (ids: readonly string[], replaceRange: readonly string[]) => void
  // Move the primary without touching the rows. A Shift+click runs its span
  // first (the fallback anchor reads the selection) and then names the clicked
  // row as the primary, so the gizmo and the single-target verbs keep one target
  // without resetting the set the span just wrote.
  onFocusPart?: (handle: string) => void
  onFocusMate?: (id: string) => void
  // The mate whose editor is open. Opened from the row's edit action, not a
  // plain click, so a click can select without diving into the parameter form.
  editingMateId?: string | null
  // The instance whose editor is open.
  editingInstanceHandle?: string | null
  // A child row selects the top-level instance (what moves) plus its leaf path.
  onSelectPart?: (handle: string, leafPath?: string) => void
  // Drag-reorder callbacks. `beforeHandle`/`beforeId` name the row the dragged
  // item is dropped in front of, or null when dropped past the last row of its
  // list. The owner persists the new order in the document's feature array.
  onReorderInstance?: (movingHandle: string, beforeHandle: string | null) => void
  onReorderMate?: (movingId: string, beforeId: string | null) => void
  // `docId` is the child document for a sub-assembly row; absent means the
  // top-level instance's own doc_id, which the owner resolves from the handle.
  onOpenPartNewTab: (handle: string, docId?: string) => void
  onDuplicateInstance: (handle: string) => void
  onDeleteInstance: (handle: string) => void
  onToggleVisible: (handle: string, visible: boolean) => void
  // The menu's visibility command writes the resolved target list as one state
  // in one undo step; the row eye above stays the per-instance toggle.
  onSetVisible: (handles: readonly string[], visible: boolean) => void
  onToggleFixed: (handle: string, fixed: boolean) => void
  onToggleFlat?: (handle: string) => void
  // Handles whose bundle carries a flat, and the per-view flat toggle set.
  flatAvailable?: ReadonlySet<string>
  flatInstances?: ReadonlySet<string>
  onToggleBuiltinVisible: (id: string, visible: boolean) => void
  onEditInstance: (handle: string) => void
  // The failed row's repair goes straight to the picker instead of opening the
  // card first; a dangling part has no other useful edit.
  onRebindInstance?: (handle: string) => void
  onCommitInstance: () => void
  onCancelInstance: () => void
  onSelectMate?: (featureId: string) => void
  // Open the mate's editor (the row's pencil action).
  onEditMate?: (featureId: string) => void
  onCommitMate: () => void
  onCancelMate: () => void
  onDeleteMate: (featureId: string) => void
  // A rename gesture only names its subject; the owner collects the new label in
  // a dialog, the same split the part editor's context menu uses. The current
  // name is what the row shows: the mate's stored label, or the bare kind label
  // for a legacy mate that never had one.
  onRequestRenameMate: (featureId: string, currentName: string) => void
}

// The assembly's feature tree, styled to mirror the part editor: a Parts card
// of origin planes and part instances (the "Features" analog) over a Mates card
// (the "Parts" analog), both placed by AssemblyDocumentPanel as floating glass
// cards. An edited row keeps the pink `.editing` highlight and its own
// OK/Cancel pair, but grows no form: the editor body lives in the right card
// (AssemblyEditPanel.tsx). Row actions use the part editor's svg glyphs, and the
// tridot opens the same TileMenu. The two lists select like the part editor's:
// a plain click is one row, a Shift+click spans that list's drawn order from its
// own anchor. Presentational only; all mutations flow back through the callbacks
// so the logic stays viewport-free and testable.
export function AssemblyTree({
  instances,
  builtins,
  mates,
  status,
  onRebuild,
  isRebuilding,
  labelFor,
  subassemblies,
  docKindOf,
  docNames,
  hiddenLeafPaths,
  onSetLeafVisible,
  subject,
  rowSelection,
  onSelectPartRange,
  onSelectMateRange,
  onFocusPart,
  onFocusMate,
  editingMateId,
  editingInstanceHandle,
  onSelectPart,
  onReorderInstance,
  onReorderMate,
  onOpenPartNewTab,
  onDuplicateInstance,
  onDeleteInstance,
  onToggleVisible,
  onSetVisible,
  onToggleFixed,
  onToggleFlat = () => {},
  flatAvailable,
  flatInstances,
  onToggleBuiltinVisible,
  onEditInstance,
  onRebindInstance,
  onCommitInstance,
  onCancelInstance,
  onSelectMate,
  onEditMate,
  onCommitMate,
  onCancelMate,
  onDeleteMate,
  onRequestRenameMate,
}: AssemblyTreeProps) {
  const [menu, setMenu] = useState<{ position: [number, number]; subject: AssemblyMenuSubject } | null>(null)

  // Expanded sub-assembly rows are a view state keyed by the handle path, not a
  // document write and not an undo step. A new document starts folded.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const toggleExpanded = useCallback((key: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const tree = useMemo(() => buildAssemblyTree(instances, {
    docFor: docId => (subassemblies !== undefined && docId in subassemblies ? subassemblies[docId] : undefined),
    kindOf: docId => docKindOf?.(docId),
    nameOf: (handle, docId) => labelFor?.(handle) ?? docNames?.[docId] ?? docId,
  }), [instances, subassemblies, docKindOf, labelFor, docNames])

  // One opener for the tridot, the row's right-click and the row's hold: the
  // menu takes the subject and the point, never the event.
  const openMenuAt = (position: [number, number], subject: AssemblyMenuSubject) => {
    setMenu({ position, subject })
  }
  const openMenu = (e: ReactMouseEvent, subject: AssemblyMenuSubject) => {
    e.stopPropagation()
    openMenuAt([e.clientX, e.clientY], subject)
  }

  // The rebuild button's millisecond label and popover read the last solve's
  // phases, the same way the part editor's do. A status with no timing table
  // yields no rows, so the header stays bare on an old worker or a failed solve.
  const timingRows = useMemo(
    () => assemblyTimingRows(status, instances, labelFor),
    [status, instances, labelFor],
  )

  // The rows each list draws as selected. The page owns the range set; a caller
  // that hands none reads the subject's own row, which is the pre-range rule.
  // A range in one list never appears in the other: the accessor is tagged.
  // Declared before the row gestures, because a hold inside a range must keep it
  // rather than collapse it to the held row.
  const subjectRows = useMemo(() => primaryRowSelection(subject ?? null), [subject])
  const rowsIn = rowSelection === undefined ? subjectRows : rowSelection
  const selectedParts = useMemo(() => readRowSelection(rowsIn, 'part'), [rowsIn])
  const selectedMates = useMemo(() => readRowSelection(rowsIn, 'mate'), [rowsIn])

  // Parts and mates are two independent lists, so each one gets its own
  // gesture: a part can never land among mates, nor a mate among parts, and a
  // drop maps straight back to one handle or id. Only top-level instance rows
  // are slots (`.assembly-part-row`): a sub-assembly's child rows belong to the
  // child document. Neither list renders an insertion line: the held row moves
  // to its preview slot and everything else renders as it will after the drop.
  const partsListRef = useRef<HTMLUListElement>(null)
  // A press on a child row belongs to the child document; it must not grab the
  // top-level instance those rows are drawn under. The hold has the same rule.
  const partsPressIgnoreSelector = `${DEFAULT_PRESS_IGNORE_SELECTOR}, .subassembly-row, .subassembly-chevron`
  const partsReorder = useRowReorderGesture({
    listRef: partsListRef,
    rowSelector: '.assembly-part-row',
    pressIgnoreSelector: partsPressIgnoreSelector,
    canDrag: handle => handle !== editingInstanceHandle,
    onDrop: ({ id, slot }) => onReorderInstance?.(id, instances[slot]?.handle ?? null),
    // A touch or pen hold released in place opens the row's own menu, selecting
    // it first the way a right-click does. A hold on a row inside the range
    // keeps the range: the menu it opens is the batch's, exactly as a
    // right-click inside it is.
    onHold: ({ id, position }) => {
      if (!selectedParts.has(id)) onSelectPart?.(id)
      openMenuAt(position, { kind: 'part', handle: id })
    },
  })
  const matesListRef = useRef<HTMLUListElement>(null)
  const matesReorder = useRowReorderGesture({
    listRef: matesListRef,
    rowSelector: '.mate-item',
    canDrag: id => id !== editingMateId,
    onDrop: ({ id, slot }) => onReorderMate?.(id, mates[slot]?.id ?? null),
    onHold: ({ id, position }) => {
      if (!selectedMates.has(id)) onSelectMate?.(id)
      openMenuAt(position, { kind: 'mate', id })
    },
  })
  // Rows the reorder gestures refuse (the edited part, the edited mate) and the
  // sub-assembly children still have menus, so their hold is the shared long
  // press. One hook per row kind; each press names its own subject.
  const rowHold = useLongPress({ pressIgnoreSelector: partsPressIgnoreSelector })
  const childHold = useLongPress({
    pressIgnoreSelector: `${DEFAULT_PRESS_IGNORE_SELECTOR}, .subassembly-chevron`,
  })

  // Each list renders in its preview order while one of its own rows is held,
  // from the same slot the release reports: render and commit are two readings
  // of one value, so the drop cannot land anywhere but where the row is shown.
  // A part keeps its committed index so its sub-assembly children and row
  // lookups follow it.
  const { draggedId: draggedPart, slot: partSlot } = partsReorder
  const partHandles = useMemo(() => instances.map(inst => inst.handle), [instances])
  const orderedParts = useMemo(() => {
    const indexed = instances.map((inst, index) => ({ inst, index }))
    if (draggedPart === null || partSlot === null) return indexed
    const byHandle = new Map(indexed.map(row => [row.inst.handle, row]))
    return previewOrder(partHandles, draggedPart, partSlot)
      .map(handle => byHandle.get(handle))
      .filter((row): row is { inst: PartInstance; index: number } => row !== undefined)
  }, [instances, partHandles, draggedPart, partSlot])

  const { draggedId: draggedMate, slot: mateSlot } = matesReorder
  const mateIds = useMemo(() => mates.map(({ id }) => id), [mates])
  const orderedMates = useMemo(() => {
    if (draggedMate === null || mateSlot === null) return mates
    const byId = new Map(mates.map(row => [row.id, row]))
    return previewOrder(mateIds, draggedMate, mateSlot)
      .map(id => byId.get(id))
      .filter((row): row is MateFeature => row !== undefined)
  }, [mates, mateIds, draggedMate, mateSlot])

  // Each list spans its own drawn order and keeps its own anchor and span chain,
  // so a part range never reaches into the mates and the reverse. The order is
  // the drawn order, which is what the user sees while a preview reorders rows.
  const partRowIds = useMemo(() => orderedParts.map(row => row.inst.handle), [orderedParts])
  const partRangeTarget = useMemo(() => ({
    selection: () => selectedParts,
    selectRange: (ids: readonly string[], replaceRange: readonly string[]) => {
      onSelectPartRange?.(ids, replaceRange)
    },
  }), [selectedParts, onSelectPartRange])
  const partRange = useListRangeSelect(partRowIds, partRangeTarget)

  const mateRowIds = useMemo(() => orderedMates.map(row => row.id), [orderedMates])
  const mateRangeTarget = useMemo(() => ({
    selection: () => selectedMates,
    selectRange: (ids: readonly string[], replaceRange: readonly string[]) => {
      onSelectMateRange?.(ids, replaceRange)
    },
  }), [selectedMates, onSelectMateRange])
  const mateRange = useListRangeSelect(mateRowIds, mateRangeTarget)

  // The one item source for the dots button, the row right-click and (through
  // the store) the viewport: the menu keeps its subject and re-resolves the
  // items every render, so a Fix toggled elsewhere cannot leave a stale label.
  const menuCallbacks: AssemblyMenuCallbacks = {
    onRebindInstance,
    onEditInstance,
    onOpenPartNewTab,
    onDuplicateInstance,
    onToggleVisible,
    onSetVisible,
    onToggleFixed,
    onToggleFlat,
    onDeleteInstance,
    onRequestRenameMate,
    onDeleteMate,
  }
  // A null list means the subject vanished behind the open menu (an undo, a
  // delete from another surface); nothing is drawn then. The visibility command
  // resolves from the row-selection set, so a range's menu writes the range and
  // a menu on a row outside it writes that row alone.
  const menuItems = menu
    ? assemblyMenuItems(menu.subject, {
        instances, mates, status, flatAvailable, flatInstances,
        selectedHandles: [...selectedParts],
      }, menuCallbacks)
    : null

  // Enter/Space on a focused row selects it, mirroring the row's click. Only the
  // row itself reacts: a key event bubbling from a row action must not re-select
  // the subject the action belongs to.
  const rowKeyDown = (e: ReactKeyboardEvent<HTMLLIElement>, select: () => void) => {
    if (e.target !== e.currentTarget) return
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    e.stopPropagation()
    select()
  }

  // Cross-highlight: a selected part row lights up the mates that reference it,
  // and a selected mate row lights up the parts it mates. Every selected part
  // and the selected mate are drivers (the subject union keeps one of each at
  // most), so widening the subject to a multi-part set needs no change here.
  // Both panes read the same rule table and the same tree answer.
  const view = useMemo(() => readSelection(subject ?? null, EMPTY_ENTITIES), [subject])
  const drivers = useMemo(
    () => (view.mate === null ? [...view.parts] : [...view.parts, view.mate]),
    [view],
  )
  const relatedIds = useMemo(
    () => relatedHints(hintDrivers(drivers), ASSEMBLY_RULES, buildAssemblyRelationCtx(mates)).tree,
    [drivers, mates],
  )

  // The same display name each mate row shows (stored label, or the bare kind
  // label for a legacy mate), so the verdict banner names the mates the user
  // sees instead of their raw solve ids.
  const mateNames = useMemo(() => {
    const names = new Map<string, string>()
    for (const { id, mate } of mates) names.set(id, mate.label || MATE_KIND_LABELS[mate.kind])
    return names
  }, [mates])

  const mateSolveSubjects = useMemo(() => {
    const subjects = new Map<string, { id: string } & MateFeatureDef>()
    for (const { id, mate } of mates) subjects.set(id, { id, ...mate })
    return subjects
  }, [mates])

  // The whole-assembly verdict, shown on a root row: overconstrained is a hard
  // error, underconstrained a warning that the assembly is valid but still has
  // freedom. Fully constrained and trivial solves carry no mark.
  const verdictMark = assemblyVerdict(status ?? null, id => mateNames.get(id), id => mateSolveSubjects.get(id))

  // One sub-assembly's children, folded behind its chevron. A child is owned by
  // the child document: it can be selected, its view eye toggled and it can be
  // opened in a new tab, but it cannot be edited, deleted, reordered or
  // re-fixed here. Selecting it selects the top-level instance that moves.
  const renderDescendants = (node: AssemblyTreeNode, topHandle: string): ReactNode => {
    if (node.children.length === 0 || !expanded.has(node.key)) return null
    return (
      <ul className="features-list assembly-subtree" role="group" aria-label={`${node.label} contents`}>
        {node.children.map(child => {
          const hidden = hiddenLeafPaths?.has(child.key) ?? false
          const selected = view.parts.has(topHandle) && view.leafPath === leafPathOf(child)
          const expandable = child.children.length > 0
          const childSubject: AssemblyMenuSubject = { kind: 'child', topHandle, docId: child.docId }
          return (
            <li
              key={child.key}
              className={`feature-item subassembly-row${selected ? ' selected' : ''}${hidden ? ' invisible' : ''}${childHold.heldKey === child.key ? ' held' : ''}`}
              role="option"
              tabIndex={0}
              aria-selected={selected}
              title={child.failed ? `${child.label} could not be read` : undefined}
              onPointerDown={(e) => {
                // The parent part row's own gesture must not see this press: a
                // child belongs to the child document.
                e.stopPropagation()
                childHold.onPointerDown(e, position => {
                  onSelectPart?.(topHandle, leafPathOf(child))
                  openMenuAt(position, childSubject)
                }, child.key)
              }}
              onClick={(e) => {
                e.stopPropagation()
                if (childHold.suppressClick()) return  // the hold opened the menu
                onSelectPart?.(topHandle, leafPathOf(child))
              }}
              // The row right-click selects what it names, exactly like a left
              // click, and opens that row's own menu.
              onContextMenu={(e) => {
                e.preventDefault()
                onSelectPart?.(topHandle, leafPathOf(child))
                openMenu(e, childSubject)
              }}
              onKeyDown={(e) => {
                e.stopPropagation()
                rowKeyDown(e, () => onSelectPart?.(topHandle, leafPathOf(child)))
              }}
            >
              <div className="feature-item-title" style={{ paddingLeft: `${8 + Math.max(0, child.depth - 1) * 14}px` }}>
                {/* A child document that could not be read is the row's error. */}
                <RowIcon level={child.failed ? 'error' : null}>
                  {child.kind === 'assembly'
                    ? <span className="material-icons feature-icon subassembly-node-icon" aria-hidden="true">account_tree</span>
                    : <Icon className="feature-icon" src={featurePartIcon} />}
                </RowIcon>
                <span className="feature-name">{child.label}</span>
                {/* The disclosure follows the name so the icon column stays
                    fixed; the indent lives in the title's padding. */}
                {expandable && (
                  <button
                    type="button"
                    className="subassembly-chevron"
                    onClick={(e) => { e.stopPropagation(); toggleExpanded(child.key) }}
                    aria-label={`${expanded.has(child.key) ? 'Collapse' : 'Expand'} ${child.label}`}
                    aria-expanded={expanded.has(child.key)}
                    data-tip={expanded.has(child.key) ? 'Collapse' : 'Expand'}
                  >
                    <span className="material-icons">{expanded.has(child.key) ? 'expand_more' : 'chevron_right'}</span>
                  </button>
                )}
                <div className="feature-item-actions">
                  <button
                    type="button"
                    className="feature-visibility-btn"
                    onClick={(e) => { e.stopPropagation(); onSetLeafVisible?.(child.key, hidden) }}
                    data-tip={hidden ? 'Show' : 'Hide'}
                    aria-label={hidden ? `Show ${child.label}` : `Hide ${child.label}`}
                  >
                    <Icon src={hidden ? iconEyeOffIcon : iconEyeIcon} label={hidden ? 'Hidden' : 'Visible'} />
                  </button>
                  <button
                    type="button"
                    className="feature-context-btn"
                    onClick={(e) => openMenu(e, childSubject)}
                    title="More options"
                    aria-label={`${child.label} options`}
                  >
                    <Icon src={iconDotsIcon} label="Options" />
                  </button>
                </div>
              </div>
              {renderDescendants(child, topHandle)}
            </li>
          )
        })}
      </ul>
    )
  }

  return (
    <>
      <div className="sidebar-top glass-panel assembly-panel">
        <div className="sidebar-header">
          <span>Parts</span>
          {onRebuild && (
            <RebuildButton
              timings={timingRows}
              onClick={onRebuild}
              isLoading={isRebuilding}
              hint="click to rebuild every part, clears cache"
            />
          )}
        </div>
        {verdictMark.level && (
          <div
            className={`assembly-verdict assembly-verdict-${verdictMark.level}`}
            role="status"
            title={verdictMark.message}
            data-verdict={verdictMark.verdict}
          >
            <span className="assembly-verdict-name">Assembly</span>
            <span className="assembly-verdict-message">{verdictMark.message}</span>
          </div>
        )}
        <ul
          className={`features-list${partsReorder.pressing ? ' features-list--dragging' : ''}`}
          ref={partsListRef}
          role="listbox"
          aria-label="Parts"
        >
          {builtins.map(b => (
            <li key={b.id} role="presentation" className={`feature-item builtin${b.visible ? '' : ' invisible'}`}>
              <div className="feature-item-title">
                <RowIcon><Icon className="feature-icon" src={getFeatureIcon(b.kind)} /></RowIcon>
                <span className="feature-name">{b.label}</span>
                {/* The origin is the always-drawn datum; the part editor's table
                    already records why its kind has no eye, so both trees share it. */}
                {hasFeatureVisibilityToggle(b.kind) && (
                  <div className="feature-item-actions">
                    <button
                      type="button"
                      className="feature-visibility-btn"
                      onClick={(e) => { e.stopPropagation(); onToggleBuiltinVisible(b.id, !b.visible) }}
                      data-tip={b.visible ? 'Hide' : 'Show'}
                      aria-label={b.visible ? `Hide ${b.label}` : `Show ${b.label}`}
                    >
                      <Icon src={b.visible ? iconEyeIcon : iconEyeOffIcon} label={b.visible ? 'Visible' : 'Hidden'} />
                    </button>
                  </div>
                )}
              </div>
            </li>
          ))}

          {orderedParts.map(({ inst, index }) => {
            const node = tree[index]
            const isAssembly = node?.kind === 'assembly'
            const visible = inst.visible !== false
            const label = partInstanceLabel(inst, labelFor)
            const selected = selectedParts.has(inst.handle)
            const related = relatedIds.has(inst.handle)
            const editing = editingInstanceHandle === inst.handle
            const failMark = partFailure(inst.handle, status ?? null)
            // The tridot and the row's right-click open the same subject; the
            // item list is built from it where the menu renders.
            const menuSubject: AssemblyMenuSubject = { kind: 'part', handle: inst.handle }
            return (
              <li
                key={inst.handle}
                className={`feature-item assembly-part-row${selected ? ' selected' : ''}${related ? ' related' : ''}${editing ? ' editing' : ''}${visible ? '' : ' invisible'}${editing ? '' : ' draggable'}${rowHold.heldKey === `part:${inst.handle}` ? ' held' : ''}${partsReorder.draggedId === inst.handle ? ' dragging' : ''}`}
                role="option"
                tabIndex={0}
                aria-selected={selected}
                onClick={(e) => {
                  if (partsReorder.suppressClick()) return  // the drag's release, not a select
                  if (rowHold.suppressClick()) return  // the hold opened the row's menu
                  // Shift widens the row selection from the anchor. The span runs
                  // first, because its fallback anchor reads the selection this
                  // press extends; the primary then follows the clicked row
                  // without resetting it, because the gizmo and the single-target
                  // verbs still name exactly one. Nothing to span from falls
                  // through to a plain click.
                  if (e.shiftKey && partRange.extendTo(inst.handle)) {
                    onFocusPart?.(inst.handle)
                    return
                  }
                  partRange.plainClick(inst.handle)
                  onSelectPart?.(inst.handle)
                }}
                onKeyDown={(e) => rowKeyDown(e, () => {
                  partRange.plainClick(inst.handle)
                  onSelectPart?.(inst.handle)
                })}
                // A right-click names the row it hit. When that row is already
                // part of the row selection the range and its primary stay, so
                // the menu's Hide/Show can write the batch; otherwise the click
                // selects the row alone, as a left click would.
                onContextMenu={(e) => {
                  e.preventDefault()
                  if (!selectedParts.has(inst.handle)) onSelectPart?.(inst.handle)
                  openMenu(e, menuSubject)
                }}
                // Not grabbable while its editor is open: a reorder mid-edit is
                // not a requested gesture, and the edited row is the anchor the
                // right card is describing. That row keeps its menu: the hold
                // there is the shared long press, not a grab.
                onPointerDown={(e) => {
                  // Shift is the range gesture, never a grab or a hold: arming
                  // either would swallow the click that extends the selection.
                  if (e.shiftKey) return
                  if (editing) {
                    rowHold.onPointerDown(e, position => {
                      // A hold inside the range keeps it, the same rule the
                      // right-click follows.
                      if (!selectedParts.has(inst.handle)) onSelectPart?.(inst.handle)
                      openMenuAt(position, menuSubject)
                    }, `part:${inst.handle}`)
                    return
                  }
                  partsReorder.onRowPointerDown(e, { id: inst.handle, index })
                }}
                onDragStart={(e) => {
                  // The icon is a draggable image by default; a native drag would
                  // cancel the pointer gesture before it starts.
                  e.preventDefault()
                }}
              >
                <div className="feature-item-title">
                  <RowIcon level={failMark.level}>
                    {isAssembly
                      ? <span className="material-icons feature-icon subassembly-node-icon" aria-hidden="true">account_tree</span>
                      : <Icon className="feature-icon" src={featurePartIcon} />}
                  </RowIcon>
                  <span
                    className="feature-name"
                    title={failMark.message || undefined}
                  >
                    {label}
                  </span>
                  {/* A fixed part carries the fixed-mate glyph, greyed, after its
                      name -- the mark of the static frame without stealing a row
                      action. Opening the part now lives in the tridot menu. */}
                  {inst.fixed && (
                    <Icon
                      className="feature-fixed-badge"
                      src={constraintFixedIcon}
                      label="Fixed"
                      title="Fixed"
                    />
                  )}
                  {/* The disclosure follows the name: a leaf row has no empty
                      slot, so its icon shares the builtin and mate left edge. */}
                  {!!node?.children.length && (
                    <button
                      type="button"
                      className="subassembly-chevron"
                      onClick={(e) => { e.stopPropagation(); toggleExpanded(node.key) }}
                      aria-label={`${expanded.has(node.key) ? 'Collapse' : 'Expand'} ${label}`}
                      aria-expanded={expanded.has(node.key)}
                      data-tip={expanded.has(node.key) ? 'Collapse' : 'Expand'}
                    >
                      <span className="material-icons">{expanded.has(node.key) ? 'expand_more' : 'chevron_right'}</span>
                    </button>
                  )}
                  {/* Row actions are not selections: without stopPropagation the
                      row's onClick would re-select the part these buttons just
                      hid, fixed, or opened a menu on. */}
                  <div className="feature-item-actions">
                    {editing ? (
                      <>
                        <button
                          type="button"
                          className="feature-ok-btn"
                          onClick={(e) => { e.stopPropagation(); onCommitInstance() }}
                          title="OK"
                        >
                          <Icon src={okIcon} label="OK" />
                        </button>
                        <button
                          type="button"
                          className="feature-cancel-btn"
                          onClick={(e) => { e.stopPropagation(); onCancelInstance() }}
                          title="Cancel"
                        >
                          <Icon src={cancelIcon} label="Cancel" />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="feature-edit-btn"
                          onClick={(e) => { e.stopPropagation(); onEditInstance(inst.handle) }}
                          title="Edit part instance"
                          aria-label="Edit part instance"
                        >
                          <Icon src={contextEditIcon} label="Edit" />
                        </button>
                        <button
                          type="button"
                          className="feature-visibility-btn"
                          onClick={(e) => { e.stopPropagation(); onToggleVisible(inst.handle, !visible) }}
                          data-tip={visible ? 'Hide' : 'Show'}
                          aria-label={visible ? 'Hide part' : 'Show part'}
                        >
                          <Icon src={visible ? iconEyeIcon : iconEyeOffIcon} label={visible ? 'Visible' : 'Hidden'} />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="feature-context-btn"
                      onClick={(e) => openMenu(e, menuSubject)}
                      title="More options"
                      aria-label="Part options"
                    >
                      <Icon src={iconDotsIcon} label="Options" />
                    </button>
                  </div>
                </div>
                {node && renderDescendants(node, inst.handle)}
              </li>
            )
          })}

          {builtins.length === 0 && instances.length === 0 && (
            <li className="empty" role="presentation">No parts yet.</li>
          )}
        </ul>
      </div>

      <div className="sidebar-bottom glass-panel assembly-panel">
        <div className="sidebar-header"><span>Mates</span></div>
        <ul
          className={`features-list${matesReorder.pressing ? ' features-list--dragging' : ''}`}
          ref={matesListRef}
          role="listbox"
          aria-label="Mates"
        >
          {orderedMates.map(({ id, mate }) => {
            // The label is stored on the mate at append time, so this fallback
            // only serves legacy docs that never had one; the tree deliberately
            // keeps no render ordinal, which is what used to renumber a mate
            // when an earlier sibling of the same kind was deleted.
            const name = mate.label || MATE_KIND_LABELS[mate.kind]
            // The mate's refs travel with the status: an unpicked slot is the
            // document's own "not finished yet", which the solve never sees.
            const mateMark = mateFailure(id, status ?? null, mate)
            const selected = selectedMates.has(id)
            const related = relatedIds.has(id)
            const editing = editingMateId === id
            const menuSubject: AssemblyMenuSubject = { kind: 'mate', id }
            return (
              <li
                key={id}
                className={`feature-item mate-item${selected ? ' selected' : ''}${related ? ' related' : ''}${editing ? ' editing' : ''}${editing ? '' : ' draggable'}${rowHold.heldKey === `mate:${id}` ? ' held' : ''}${matesReorder.draggedId === id ? ' dragging' : ''}`}
                role="option"
                tabIndex={0}
                aria-selected={selected}
                onClick={(e) => {
                  if (matesReorder.suppressClick()) return  // the drag's release, not a select
                  if (rowHold.suppressClick()) return  // the hold opened the row's menu
                  // As on the instance rows: the span runs first (its fallback
                  // anchor reads this list's selection), then the primary follows
                  // the clicked mate without resetting the rows.
                  if (e.shiftKey && mateRange.extendTo(id)) {
                    onFocusMate?.(id)
                    return
                  }
                  mateRange.plainClick(id)
                  onSelectMate?.(id)
                }}
                onKeyDown={(e) => rowKeyDown(e, () => {
                  mateRange.plainClick(id)
                  onSelectMate?.(id)
                })}
                // A right-click inside this list's range keeps it, so a mate
                // range survives opening a row's menu; outside it, the press
                // selects the clicked mate alone.
                onContextMenu={(e) => {
                  e.preventDefault()
                  if (!selectedMates.has(id)) onSelectMate?.(id)
                  openMenu(e, menuSubject)
                }}
                onPointerDown={(e) => {
                  // Shift is the range gesture here too: no grab, no hold.
                  if (e.shiftKey) return
                  if (editing) {
                    rowHold.onPointerDown(e, position => {
                      // A hold inside the range keeps it, the same rule the
                      // right-click follows.
                      if (!selectedMates.has(id)) onSelectMate?.(id)
                      openMenuAt(position, menuSubject)
                    }, `mate:${id}`)
                    return
                  }
                  // The committed index: a press never starts mid-preview, but
                  // the rendered position is the preview's, not the document's.
                  matesReorder.onRowPointerDown(e, { id, index: mateIds.indexOf(id) })
                }}
                onDragStart={(e) => {
                  // As on the part rows: stop the icon's native drag from
                  // cancelling the pointer gesture.
                  e.preventDefault()
                }}
              >
                <div className="feature-item-title">
                  <RowIcon level={mateMark.level}><Icon className="feature-icon" src={mateIcon} /></RowIcon>
                  <span
                    className="feature-name"
                    title={mateMark.message || undefined}
                  >
                    {name}
                  </span>
                  <div className="feature-item-actions">
                    {editing ? (
                      <>
                        <button
                          type="button"
                          className="feature-ok-btn"
                          onClick={(e) => { e.stopPropagation(); onCommitMate() }}
                          title="OK"
                        >
                          <Icon src={okIcon} label="OK" />
                        </button>
                        <button
                          type="button"
                          className="feature-cancel-btn"
                          onClick={(e) => { e.stopPropagation(); onCancelMate() }}
                          title="Cancel"
                        >
                          <Icon src={cancelIcon} label="Cancel" />
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="feature-edit-btn"
                        onClick={(e) => { e.stopPropagation(); onEditMate?.(id) }}
                        title="Edit mate"
                        aria-label="Edit mate"
                      >
                        <Icon src={contextEditIcon} label="Edit" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="feature-context-btn"
                      onClick={(e) => openMenu(e, menuSubject)}
                      title="More options"
                      aria-label="Mate options"
                    >
                      <Icon src={iconDotsIcon} label="Options" />
                    </button>
                  </div>
                </div>
              </li>
            )
          })}
          {mates.length === 0 && (
            <li className="empty" role="presentation">No mates yet.</li>
          )}
        </ul>
      </div>

      {menu && menuItems && (
        <TileMenu
          items={menuItems}
          position={menu.position}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  )
}
