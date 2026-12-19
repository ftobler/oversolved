import { useRef, useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useSketchUiStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useWheelStep } from '@/components/editors/widgets/useWheelStep'
import { UnitBox } from '@/components/editors/widgets/UnitLabel'
import { fieldAccessibleName } from '@/utils/fieldUnit'
import { lengthUnitOf } from '@/utils/lengthUnit'
import { acquireModalEscape } from '@/utils/core/modalEscape'
import { clampMenuPosition } from '@/components/dialogs/menuPosition'
import okIcon from '@/assets/icons/dialog-ok.svg'
import cancelIcon from '@/assets/icons/dialog-cancel.svg'
import { Icon } from '@/components/shared/Icon'
import { Switch } from '@/components/shared/Switch'
import { StatusPanel } from '@/components/shared/StatusPanel'
import '@/components/layout/Glass.css'
import '@/components/dialogs/ContextMenuDialog.css'

export default function ContextMenuDialog() {
  const dialog = useSketchUiStore(s => s.pendingDialog)
  const closeDialog = useSketchUiStore(s => s.closeDialog)
  const editingFeatureId = useEditorState(s => s.editingFeatureId)
  // The dialog belongs to the edit that opened it. When the open edit changes
  // or closes, hide it in the same render and drop it from the store so a later
  // exit path cannot leave a confirmable dialog over the part.
  const owned = dialog !== null && (dialog.ownerFeatureId ?? null) === editingFeatureId
  // A sketch dimension and a feature handle are lengths in the part's own unit,
  // so the box follows the document without the callers having to thread it.
  const lengthUnit = lengthUnitOf(usePartEditorStore(s => s.doc)?.length_unit)
  const inputRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [nameError, setNameError] = useState<string | null>(null)
  const [seenDialog, setSeenDialog] = useState(dialog)
  const [toggleValue, setToggleValue] = useState(dialog?.toggle?.value ?? false)
  // Counts dialog openings, so each new dialog remounts its uncontrolled box.
  // Keying on the default text alone let a second label with the same number
  // keep the first box's typed draft, which the live preview then wrote.
  const [openCount, setOpenCount] = useState(0)
  // The dialog hangs from the label's point while it fits, and flips or pins to
  // the window margin when the wider glass row would push OK/Cancel off screen.
  const [pos, setPos] = useState<[number, number]>([0, 0])

  const readOnly = dialog?.readOnly === true || (dialog?.toggle !== undefined && toggleValue)

  // The live preview of a draft: a caller with `onPreview` sees every draft its
  // own `validate` accepts, as it is typed or stepped. A refused draft is
  // silent (the border stays a confirm-time verdict) and leaves the last
  // accepted preview applied. No debounce: the solve scheduler drops a
  // superseded result, so a burst costs at most the running solve and the
  // newest one.
  const previewDraft = (text: string) => {
    if (!dialog?.onPreview || readOnly) return
    // A preview writes a mutation, so it stands down like confirm does when an
    // edit exit has landed since this render.
    if (useEditorState.getState().editingFeatureId !== (dialog.ownerFeatureId ?? null)) return
    if ((dialog.validate?.(text) ?? null) !== null) return
    dialog.onPreview(text)
  }

  // Hover wheel stepping on the dimension entry. The box is uncontrolled, so the
  // wheel writes straight to the DOM value, then previews it like a keystroke.
  // The hook attaches to the existing `inputRef`.
  const wheelRef = useWheelStep({
    readText: () => inputRef.current?.value ?? '',
    inputRef,
    // A driven dimension measures: its box is read-only and a wheel notch must
    // not step a value the user cannot author anyway.
    enabled: !readOnly,
    onStep: (next) => {
      const text = String(next)
      if (inputRef.current) inputRef.current.value = text
      if (error) setError(null)
      previewDraft(text)
    },
  })

  // Reset the validation error when a different dialog opens (render-phase
  // adjustment on prop change, per the React docs), and hang the new one off
  // its own anchor before the layout pass measures it.
  if (dialog !== seenDialog) {
    setSeenDialog(dialog)
    setOpenCount(count => count + 1)
    setError(null)
    setNameError(null)
    setToggleValue(dialog?.toggle?.value ?? false)
    if (dialog) setPos([dialog.position[0] + 12, dialog.position[1] + 8])
  }

  // Measure the rendered stack (the row and its notice) and clamp it before
  // paint. jsdom reports a zero rect, where the anchors already fit, so the raw
  // anchor stands there.
  useLayoutEffect(() => {
    if (!dialog || !owned) return
    const element = rootRef.current
    if (!element) return
    const rect = element.getBoundingClientRect()
    const next = clampMenuPosition(
      [dialog.position[0] + 12, dialog.position[1] + 8],
      { width: rect.width, height: rect.height },
      { width: window.innerWidth, height: window.innerHeight },
    )
    setPos(previous => (previous[0] === next[0] && previous[1] === next[1] ? previous : next))
  }, [dialog, owned])

  useEffect(() => {
    if (dialog !== null && !owned) closeDialog()
  }, [dialog, owned, closeDialog])

  useEffect(() => {
    if (dialog && owned) {
      // Defer focus so the input is mounted and visible first
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      })
    }
  }, [dialog, owned])

  // Escape lives on the window rather than on the input: cancel_draw stands down
  // while this dialog is up (see commandEntries), so an input-only handler would
  // leave Escape completely inert once focus moved to one of the buttons.
  useEffect(() => {
    if (!dialog || !owned) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      // Re-check the live owner: an exit may have landed since this render, in
      // which case Escape drops the dialog without running a placement cancel.
      if (useEditorState.getState().editingFeatureId !== (dialog.ownerFeatureId ?? null)) {
        closeDialog()
        return
      }
      dialog.onCancel?.()
      closeDialog()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dialog, owned, closeDialog])

  // The claim is what stands the document-level commands down, not just Escape.
  // Focus rests on the number input, which dispatchKey already ignores, so the
  // hole only showed once Tab or a click moved it to a button: Ctrl+Z then ran
  // the document undo, which committed the pending work, tore the editor state
  // down and nulled this dialog, discarding the typed value with no message.
  useEffect(() => {
    if (!dialog || !owned) return
    return acquireModalEscape()
  }, [dialog, owned])

  if (!dialog || !owned) return null

  const handleConfirm = () => {
    // Re-check the live owner: a click that races an edit exit must not write a
    // mutation outside the closed edit session.
    if (useEditorState.getState().editingFeatureId !== (dialog.ownerFeatureId ?? null)) {
      closeDialog()
      return
    }
    const value = inputRef.current?.value ?? ''
    const nameValue = nameRef.current?.value ?? dialog.name?.defaultValue ?? ''
    // The name is independent of the driven switch: a reference dimension can
    // be named too. Reject an invalid name in place before writing anything.
    const nameErr = dialog.name?.validate?.(nameValue) ?? null
    if (nameErr !== null) {
      setNameError(nameErr)
      return
    }
    const confirm = (nextValue: string) => {
      if (dialog.name !== undefined) dialog.onConfirm(nextValue, nameValue)
      else dialog.onConfirm(nextValue)
    }
    // A read-only box shows a measurement, not an authored value: there is
    // nothing to validate, and a measured zero (an angle) is legal.
    if (readOnly) {
      // The box shows a measurement, never what the user typed before the switch
      // flipped. Confirmed against the exact default, an unchanged accept cannot
      // write a stale value onto the driven row.
      confirm(dialog.defaultValue ?? value)
      closeDialog()
      return
    }
    // Reject invalid input in place: keep the dialog open and turn the box red,
    // with the reason on hover and in its accessible description.
    const err = dialog.validate?.(value) ?? null
    if (err) {
      setError(err)
      return
    }
    confirm(value)
    closeDialog()
  }

  // Enter only: Escape is handled on the window above so it works from any focus.
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      handleConfirm()
    }
  }

  // The extra action skips validate/onConfirm but still stands down when the
  // edit that opened the dialog has ended since this render.
  const runExtraAction = () => {
    if (useEditorState.getState().editingFeatureId !== (dialog.ownerFeatureId ?? null)) {
      closeDialog()
      return
    }
    dialog.extraAction!.onClick()
    closeDialog()
  }

  // Portaled to the body: the Viewport that mounts this is an `isolation:
  // isolate` stacking context, so its z-index only ordered it inside the
  // Viewport and the floating edit cards (siblings at z-index 5) painted over
  // it. `position: fixed` does not escape a stacking context; a portal does.
  // The row and the toggle's notice are two cards in one positioned stack, so
  // the notice docks under the row the way the feature editor's StatusPanel
  // docks under the edit card, and both clamp and move as one.
  return createPortal(
    <div
      ref={rootRef}
      className="context-menu-dialog-stack"
      style={{ left: pos[0], top: pos[1] }}
      // Synthetic events still bubble through the React tree out of a portal,
      // so these stops are what keep a press on the dialog or its notice from
      // reaching the Viewport's pointer handlers and the canvas behind them.
      onPointerDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
    >
      <div className="context-menu-dialog glass-panel">
        {dialog.icon && <Icon className="feature-icon" src={dialog.icon} />}
        <span className="feature-field-label context-menu-label">{dialog.label}</span>
        {dialog.name && (
          <input
            key={`name-${openCount}`}
            ref={nameRef}
            type="text"
            defaultValue={dialog.name.defaultValue ?? ''}
            placeholder={dialog.name.placeholder ?? 'name'}
            onKeyDown={handleKeyDown}
            onChange={() => {
              if (nameError) setNameError(null)
            }}
            className={nameError
              ? 'feature-field-input context-menu-name-input feature-field-input--error'
              : 'feature-field-input context-menu-name-input'}
            aria-label="Name"
            aria-invalid={nameError !== null}
            aria-description={nameError ?? undefined}
            title={nameError ?? undefined}
          />
        )}
        <UnitBox quantity={dialog.quantity ?? 'none'} lengthUnit={lengthUnit} grow={false}>
          <input
            key={openCount}
            ref={wheelRef}
            type="text"
            inputMode="decimal"
            defaultValue={dialog.defaultValue ?? ''}
            onKeyDown={handleKeyDown}
            onChange={(e) => {
              if (error) setError(null)
              previewDraft(e.target.value)
            }}
            className={error
              ? 'feature-field-input context-menu-input feature-field-input--error'
              : 'feature-field-input context-menu-input'}
            aria-label={fieldAccessibleName(dialog.label, dialog.quantity ?? 'none', lengthUnit)}
            aria-invalid={error !== null}
            aria-description={error ?? undefined}
            title={error ?? undefined}
            readOnly={readOnly}
          />
        </UnitBox>
        {/* The extra action sits with the value it acts on (Flip side flips
            that dimension), so the verdict pair stays the row's last control. */}
        {dialog.extraAction && (dialog.extraAction.icon
          ? (
            <button
              type="button"
              className="feature-neutral-btn context-menu-btn-extra"
              onClick={runExtraAction}
              title={dialog.extraAction.label}
            ><Icon src={dialog.extraAction.icon} label={dialog.extraAction.label} /></button>
          )
          : (
            <button
              type="button"
              className="feature-neutral-btn feature-neutral-btn--text context-menu-btn-extra"
              onClick={runExtraAction}
            >
              {dialog.extraAction.label}
            </button>
          ))}
        {dialog.toggle && (
          <label className="context-menu-toggle" title={dialog.toggle.hint}>
            <span>{dialog.toggle.label}</span>
            <Switch
              label={dialog.toggle.label}
              checked={toggleValue}
              disabled={dialog.toggle.locked}
              onChange={(next) => {
                // The toggle writes a mutation (set_constraint_driven), so a
                // click racing an edit exit must stand down like confirm does.
                if (useEditorState.getState().editingFeatureId !== (dialog.ownerFeatureId ?? null)) {
                  closeDialog()
                  return
                }
                // A refused un-drive leaves the switch where it was: the value
                // box stays read-only and the user sees why through the hint.
                if (dialog.toggle!.onChange?.(next) === false) return
                if (next && inputRef.current && dialog.defaultValue !== undefined) {
                  // Turning on a reference discards a typed value: the box now
                  // shows the measurement again.
                  inputRef.current.value = dialog.defaultValue
                  if (error) setError(null)
                }
                setToggleValue(next)
              }}
            />
          </label>
        )}
        <button className="feature-ok-btn" onClick={handleConfirm} title="OK"><Icon src={okIcon} label="OK" /></button>
        <button
          className="feature-cancel-btn"
          onClick={() => {
            if (useEditorState.getState().editingFeatureId !== (dialog.ownerFeatureId ?? null)) {
              closeDialog()
              return
            }
            dialog.onCancel?.()
            closeDialog()
          }}
          title="Cancel"
        ><Icon src={cancelIcon} label="Cancel" /></button>
      </div>
      {/* The toggle's hint is why the switch cannot move (a locked driven
          dimension), so it reads as the row's error notice, docked below. */}
      {dialog.toggle?.hint && <StatusPanel mark={{ level: 'error', message: dialog.toggle.hint }} />}
    </div>,
    document.body,
  )
}
