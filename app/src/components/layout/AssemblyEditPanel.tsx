import type { ReactNode } from 'react'
import type { MateFeature, PartInstance } from '@/types/cad'
import type { AssemblySolveStatus } from '@/kernel/solveAssembly'
import { mateFailure, partFailure, type AssemblyMark } from '@/utils/core/assemblyStatus'
import type { EditingSubject } from '@/utils/assemblyEditingSubject'
import { DOCUMENT_KIND_ICONS, type DocumentKind } from '@/utils/documentKindIcons'
import { MATE_KIND_LABELS } from '@/utils/mateKinds'
import { MISSING_PART_LABEL } from '@/utils/instanceLabel'
import { CardHeader } from '@/components/shared/CardHeader'
import { Icon } from '@/components/shared/Icon'
import { StatusPanel } from '@/components/shared/StatusPanel'
import { QuickDocContent } from '@/components/shared/QuickDocTip'
import { quickDocFor } from '@/registry/featureQuickDocs'
import { MATE_KIND_ICONS } from '@/components/layout/mateKindIcons'
import '@/components/layout/Glass.css'
import okIcon from '@/assets/icons/dialog-ok.svg'
import cancelIcon from '@/assets/icons/dialog-cancel.svg'
import renameIcon from '@/assets/icons/rename.svg'

/**
 * The open assembly editor as a floating card on the right side of the stage,
 * the part editor's FeatureEditPanel in assembly terms: the subject's icon and
 * name over its Rename (mates only) / OK / Cancel row, then the same instance or
 * mate editor the tree row used to expand into. The row keeps its `editing`
 * highlight and swaps its pencil for its own OK / Cancel pair, so an edit can be
 * ended at either end; the form itself lives only here.
 *
 * Presentational: the subject, the doc data it resolves against and both editor
 * bodies arrive as props, so the panel (and its test) needs no viewport and no
 * store. The card reuses the part editor's `.feature-edit-panel` frame and the
 * shared `CardHeader` row, so the two editors' open cards read identically; the
 * subject's own status mark is a separate card after it in the same column,
 * exactly as a feature editor draws it.
 */
export interface AssemblyEditPanelProps {
  editing: EditingSubject
  instances: readonly PartInstance[]
  mates: readonly MateFeature[]
  // The whole solve verdict, so the open subject's failure reads here the same
  // way it marks its tree row.
  status?: AssemblySolveStatus | null
  // A part handle's display name (the part document's name).
  labelFor?: (handle: string) => string | undefined
  // What the placed document is, for the card's icon; absent reads as a part.
  docKindOf?: (docId: string) => DocumentKind | undefined
  onCommitInstance: () => void
  onCancelInstance: () => void
  onCommitMate: () => void
  onCancelMate: () => void
  // A mate is authored and can be renamed; an instance is named by its part
  // document. Only the mate branch hands this on, which is why the instance
  // card has no Rename button.
  onRenameMate?: (id: string, currentName: string) => void
  renderInstanceEditor: (instance: PartInstance) => ReactNode
  renderMateEditor: (mate: MateFeature) => ReactNode
}

interface EditCardProps {
  icon: string
  alt: string
  title: string
  // The quick-doc table key for this subject (a mate kind or part_instance).
  quickDocKind: string
  mark: AssemblyMark
  onCommit: () => void
  onCancel: () => void
  onRename?: () => void
  children: ReactNode
}

// The one card frame both subjects share. Splitting it out keeps the instance
// and mate branches below as plain data resolution, with no duplicated header.
function EditCard({ icon, alt, title, quickDocKind, mark, onCommit, onCancel, onRename, children }: EditCardProps) {
  const quickDoc = quickDocFor(quickDocKind)
  // Two siblings: the page mounts this inside the same right overlay stack the
  // part editor uses, so the status card follows the panel with that gap.
  return (
    <>
      <div className="glass-panel feature-edit-panel">
        <CardHeader
          icon={icon}
          iconAlt={alt}
          iconTip={quickDoc && <QuickDocContent doc={quickDoc} />}
          title={title}
          actions={(
            <>
              {onRename && (
                <button
                  type="button"
                  className="feature-rename-btn"
                  onClick={onRename}
                  title="Rename"
                  aria-label="Rename"
                >
                  <Icon src={renameIcon} />
                </button>
              )}
              <button className="feature-ok-btn" onClick={onCommit} title="OK">
                <Icon src={okIcon} label="OK" />
              </button>
              <button className="feature-cancel-btn" onClick={onCancel} title="Cancel">
                <Icon src={cancelIcon} label="Cancel" />
              </button>
            </>
          )}
        />
        <div className="feature-edit-panel-body">
          {children}
        </div>
      </div>
      <StatusPanel mark={mark} />
    </>
  )
}

export function AssemblyEditPanel({
  editing,
  instances,
  mates,
  status,
  labelFor,
  docKindOf,
  onCommitInstance,
  onCancelInstance,
  onCommitMate,
  onCancelMate,
  onRenameMate,
  renderInstanceEditor,
  renderMateEditor,
}: AssemblyEditPanelProps) {
  // A subject the doc no longer holds (an undo, a reload, a delete) leaves
  // nothing to edit; the page's store reset closes the card too, so this is a
  // frame that must not draw rather than a second close path.
  if (editing.kind === 'instance') {
    const instance = instances.find(i => i.handle === editing.handle)
    if (!instance) return null
    const docKind = docKindOf?.(instance.doc_id) ?? 'part'
    return (
      <EditCard
        icon={DOCUMENT_KIND_ICONS[docKind]}
        alt={docKind}
        title={labelFor?.(instance.handle) || MISSING_PART_LABEL}
        quickDocKind="part_instance"
        mark={partFailure(instance.handle, status ?? null)}
        onCommit={onCommitInstance}
        onCancel={onCancelInstance}
      >
        {renderInstanceEditor(instance)}
      </EditCard>
    )
  }

  if (editing.kind === 'mate') {
    const mate = mates.find(m => m.id === editing.id)
    if (!mate) return null
    // The title and the rename seed are the same expression, so the dialog
    // always opens on the name the card shows (an unlabeled mate reads by kind).
    const title = mate.mate.label || MATE_KIND_LABELS[mate.mate.kind]
    const nameFor = (id: string) => {
      const row = mates.find(m => m.id === id)
      return row ? row.mate.label || MATE_KIND_LABELS[row.mate.kind] : undefined
    }
    const mateFor = (id: string) => {
      const row = mates.find(m => m.id === id)
      return row ? { id: row.id, ...row.mate } : undefined
    }
    return (
      <EditCard
        icon={MATE_KIND_ICONS[mate.mate.kind]}
        alt={mate.mate.kind}
        title={title}
        quickDocKind={mate.mate.kind}
        mark={mateFailure(mate.id, status ?? null, mate.mate, { nameFor, mateFor })}
        onCommit={onCommitMate}
        onCancel={onCancelMate}
        onRename={onRenameMate && (() => onRenameMate(mate.id, title))}
      >
        {renderMateEditor(mate)}
      </EditCard>
    )
  }

  return null
}
