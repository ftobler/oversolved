import { useEffect, useMemo } from 'react'
import type { MouseEvent, PointerEvent } from 'react'
import { beginEditExitSolve, endEditExitSolve } from '@/session/editExitSolve'

// The open editor spans two DOM regions: the floating card's body and the tree
// row that opened the edit. A field in either one belongs to the open edit.
const OPEN_EDITOR_SELECTOR = '.feature-edit-panel, .feature-item.editing'
// Only a text entry commits on blur; every other control in an editor body
// commits on change, so there is no draft for the press to hand over.
const FIELD_SELECTOR = 'input, textarea'

/**
 * Commit the draft the focused field is still holding, inside the press's own
 * click and while the edit session is still open, so the value joins the one
 * undo entry the exit pushes.
 */
function commitFocusedField(): void {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) return
  if (!active.matches(FIELD_SELECTOR)) return
  if (active.closest(OPEN_EDITOR_SELECTOR) === null) return
  active.blur()
}

export interface EditExitPressOptions {
  // A row button sits inside the row's own click target, which selects the
  // feature; the panel header has no such parent.
  stopPropagation?: boolean
}

export interface EditExitPressHandlers {
  onPointerDown: (e: PointerEvent<HTMLElement>) => void
  onMouseDown: (e: MouseEvent<HTMLElement>) => void
  onClick: (e: MouseEvent<HTMLElement>) => void
  onPointerCancel: () => void
}

/**
 * The press handlers both OK / Cancel pairs share: the floating panel header
 * (`FeatureEditPanel.tsx`) and the row pair (`FeatureItemActions.tsx`).
 *
 * A button takes focus on mousedown, which is what blurs the field and makes
 * the draft commit before the click, at the edit pin. The press cancels its own
 * focus move and commits the draft in the click instead, flagged as owned by
 * the exit (see `session/editExitSolve.ts`), so the exit re-solve is the one
 * solve the press costs.
 */
export function useEditExitPress(
  onExit: () => void,
  { stopPropagation = false }: EditExitPressOptions = {},
): EditExitPressHandlers {
  // A press that never reaches its click (a pointer cancel, a torn-down editor)
  // must not leave the flag armed for the next ordinary field commit.
  useEffect(() => endEditExitSolve, [])
  return useMemo(() => {
    const keepFocus = (e: PointerEvent | MouseEvent) => {
      e.preventDefault()
      if (stopPropagation) e.stopPropagation()
    }
    return {
      onPointerDown: keepFocus,
      onMouseDown: keepFocus,
      onClick: e => {
        if (stopPropagation) e.stopPropagation()
        beginEditExitSolve()
        try {
          commitFocusedField()
        } finally {
          endEditExitSolve()
        }
        onExit()
      },
      onPointerCancel: () => endEditExitSolve(),
    }
  }, [onExit, stopPropagation])
}
