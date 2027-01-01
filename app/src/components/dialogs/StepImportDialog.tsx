import { useState } from 'react'
import Dialog from '@/components/dialogs/Dialog'
import type { StepImportMode } from '@/workspace/stepImportMode'
import { Icon } from '@/components/shared/Icon'
import featurePartIcon from '@/assets/icons/feature-part.svg'
import importAssemblyIcon from '@/assets/icons/import-assembly.svg'
import importAssemblyPartsIcon from '@/assets/icons/import-assembly-parts.svg'
import '@/components/dialogs/StepImportDialog.css'

// Which STEP import the user asked for. Presentational only: the chosen mode is
// a pure value the workspace writer consumes, so every rule about what an
// import creates is testable without a DOM.
export type StepImportDialogVariant = 'workspace' | 'assembly'

export interface StepImportDialogProps {
  isOpen: boolean
  // The picked file, named in the title so a second import is not mistaken for
  // the first.
  fileName: string
  // 'assembly' is the assembly editor's gesture: the assembly already exists,
  // so B1 would be the same as A and is not offered; the wording names the add.
  variant?: StepImportDialogVariant
  onImport: (mode: StepImportMode) => void
  onCancel: () => void
}

interface ModeCard {
  mode: StepImportMode
  label: string
  hint: string
  // The bare part cube, or a part (or parts) sitting in the assembly holder.
  icon: string
}

// The solid count is only known after the parse, so all cards show for a STEP
// that holds one solid; B2 on such a file produces the B1 result and says
// nothing extra.
function modeCards(variant: StepImportDialogVariant): ModeCard[] {
  if (variant === 'assembly') {
    return [
      {
        mode: 'part',
        label: 'Add as one part',
        hint: 'One part document holding one body per solid, each added to this assembly as its own part.',
        icon: importAssemblyIcon,
      },
      {
        mode: 'assembly_split',
        label: 'Add a part per solid',
        hint: 'A separate part document per solid, all added to this assembly.',
        icon: importAssemblyPartsIcon,
      },
    ]
  }
  return [
    {
      mode: 'part',
      label: 'One part',
      hint: 'One part document holding one body per solid in the file.',
      icon: featurePartIcon,
    },
    {
      mode: 'assembly_one_part',
      label: 'Assembly with one part',
      hint: 'One part document holding all the parts in the file, each placed as its own part in a new assembly.',
      icon: importAssemblyIcon,
    },
    {
      mode: 'assembly_split',
      label: 'Assembly, a part per solid',
      hint: 'A new assembly with a separate part document per solid in the file.',
      icon: importAssemblyPartsIcon,
    },
  ]
}

export default function StepImportDialog({
  isOpen,
  fileName,
  variant = 'workspace',
  onImport,
  onCancel,
}: StepImportDialogProps) {
  const [mode, setMode] = useState<StepImportMode>('part')
  const [wasOpen, setWasOpen] = useState(isOpen)

  // The dialog stays mounted between imports, so the default returns on every
  // open (a mode picked for one file must not silently apply to the next) but
  // never while it is open. The same render-phase adjustment DxfLayerDialog uses.
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (isOpen) setMode('part')
  }

  const cards = modeCards(variant)

  return (
    <Dialog
      isOpen={isOpen}
      title={`Import ${fileName}`}
      icon="view_in_ar"
      onClose={onCancel}
      onConfirm={() => onImport(mode)}
      confirmLabel="Import"
      className="step-import-dialog"
    >
      <div className="step-import-dialog-modes" role="radiogroup" aria-label="STEP import mode">
        {cards.map(card => (
          // The label is the card: the radio stays a native one (arrow keys, one
          // tab stop) but is not drawn, and its aria-label is the card's name so
          // the hint never joins the announcement. A double-click skips the
          // confirm button, the part picker's insert habit.
          <label
            className="step-import-dialog-card"
            key={card.mode}
            onDoubleClick={() => onImport(card.mode)}
          >
            <input
              type="radio"
              className="step-import-dialog-input"
              name="step-import-mode"
              aria-label={card.label}
              checked={mode === card.mode}
              onChange={() => setMode(card.mode)}
            />
            <Icon className="step-import-dialog-icon" src={card.icon} />
            <span className="step-import-dialog-label">{card.label}</span>
            <span className="step-import-dialog-hint">{card.hint}</span>
          </label>
        ))}
      </div>
    </Dialog>
  )
}
