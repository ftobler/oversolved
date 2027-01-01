// Pick one part (body) of a multi-part document when rebinding an assembly
// instance. Presentational: the page owns the manifest and the command.

import Dialog from '@/components/dialogs/Dialog'
import type { PartRef } from '@/utils/partRefs'
import '@/components/dialogs/PartChooserDialog.css'

export interface PartChooserDialogProps {
  isOpen: boolean
  docName: string
  parts: readonly PartRef[]
  currentPartId?: string
  onPick: (partId: string) => void
  onCancel: () => void
}

export default function PartChooserDialog({
  isOpen,
  docName,
  parts,
  currentPartId,
  onPick,
  onCancel,
}: PartChooserDialogProps) {
  return (
    <Dialog
      isOpen={isOpen}
      title={`Choose a part in ${docName}`}
      icon="library_add"
      onClose={onCancel}
      confirmLabel="Close"
      onConfirm={onCancel}
    >
      <div className="part-chooser" role="radiogroup" aria-label="Choose a part">
        {parts.map(part => (
          <button
            key={part.partId}
            type="button"
            role="radio"
            aria-checked={part.partId === currentPartId}
            className={`part-chooser-row${part.partId === currentPartId ? ' selected' : ''}`}
            onClick={() => onPick(part.partId)}
          >
            {part.name}
          </button>
        ))}
      </div>
    </Dialog>
  )
}
