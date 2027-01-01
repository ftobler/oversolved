// The value-dialog front ends for the part commands. They are UI only: the
// command bodies take the parsed number as data, so a headless caller never
// needs the dialog. They read the sketch UI store directly because opening a
// dialog is UI state, not a document mutation.
import { useSketchUiStore } from '@/stores/sketchEditorStore'
import { evalExpr } from '@/kernel/evalExpr'
import { refusalText } from '@/utils/core/statusMark'
import { expressionRefusal } from '@/utils/core/valueRules'
import type { CommandDialogKey } from '@/utils/core/commandSpec'
import { parsePatternInput } from '@/session/partCommandSpecs'

// Every default input lives here: the keyed adapters below and the toolbar
// both open dialogs through this one table rather than rebuilding payloads.
export const COMMAND_DIALOG_DEFAULTS: Readonly<Record<CommandDialogKey, string>> = {
  fillet: '5',
  pattern: '3 10',
  offset: '5',
}

function dialogPoint(): [number, number] {
  const cx = typeof window !== 'undefined' ? window.innerWidth / 2 : 200
  const cy = typeof window !== 'undefined' ? window.innerHeight / 2 : 200
  return [cx, cy]
}

// The value-dialog front end for fillet_corners. Programmatic callers pass the
// parsed radius straight to execute; the toolbar button takes this path.
export function openFilletDialog(onRadius: (radius: number) => void): void {
  const st = useSketchUiStore.getState()
  st.openDialog({
    position: dialogPoint(),
    label: 'Fillet radius',
    defaultValue: COMMAND_DIALOG_DEFAULTS.fillet,
    quantity: 'length',
    validate: (input) => refusalText('Value', expressionRefusal(input)),
    onConfirm: (input) => {
      onRadius(evalExpr(input))
      st.closeDialog()
    },
    onCancel: () => st.closeDialog(),
  })
}

// The value-dialog front end for pattern_entities, like openOffsetDialog.
export function openPatternDialog(onValues: (count: number, pitch: number) => void): void {
  const st = useSketchUiStore.getState()
  st.openDialog({
    position: dialogPoint(),
    label: 'Pattern count and pitch along X',
    defaultValue: COMMAND_DIALOG_DEFAULTS.pattern,
    validate: (input) => {
      const parsed = parsePatternInput(input)
      return refusalText('Value', 'reason' in parsed ? parsed.reason : null)
    },
    onConfirm: (input) => {
      const parsed = parsePatternInput(input)
      if ('reason' in parsed) return
      onValues(parsed.count, parsed.pitch)
      st.closeDialog()
    },
    onCancel: () => st.closeDialog(),
  })
}

// The value-dialog front end for apply_offset. Programmatic callers pass the
// parsed distance straight to execute; this is the path the toolbar button
// takes, so the user experience is unchanged.
export function openOffsetDialog(onDistance: (distance: number) => void): void {
  const st = useSketchUiStore.getState()
  st.openDialog({
    position: dialogPoint(),
    label: 'Offset distance',
    defaultValue: COMMAND_DIALOG_DEFAULTS.offset,
    quantity: 'length',
    validate: (input) => refusalText('Value', expressionRefusal(input)),
    onConfirm: (input) => {
      onDistance(evalExpr(input))
      st.closeDialog()
    },
    onCancel: () => st.closeDialog(),
  })
}

export interface CommandDialogParams {
  fillet: { radius: number }
  pattern: { count: number; pitch: number }
  offset: { distance: number }
}

export interface CommandDialogAdapter<P> {
  defaultValue: string
  open(onConfirm: (params: P) => void): void
}

// The keyed page adapters named by a spec's `dialog` field. The palette and
// toolbar pass the spec's dialog key and receive the parsed payload, so no
// caller builds a default input or a field name of its own.
export const COMMAND_DIALOGS: { [K in CommandDialogKey]: CommandDialogAdapter<CommandDialogParams[K]> } = {
  fillet: {
    defaultValue: COMMAND_DIALOG_DEFAULTS.fillet,
    open: onConfirm => openFilletDialog(radius => onConfirm({ radius })),
  },
  pattern: {
    defaultValue: COMMAND_DIALOG_DEFAULTS.pattern,
    open: onConfirm => openPatternDialog((count, pitch) => onConfirm({ count, pitch })),
  },
  offset: {
    defaultValue: COMMAND_DIALOG_DEFAULTS.offset,
    open: onConfirm => openOffsetDialog(distance => onConfirm({ distance })),
  },
}

export function openCommandDialog<K extends CommandDialogKey>(
  dialog: K,
  onConfirm: (params: CommandDialogParams[K]) => void,
): void {
  COMMAND_DIALOGS[dialog].open(onConfirm)
}
