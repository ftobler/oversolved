import { useEffect, useMemo } from 'react'
import type { MouseEvent, PointerEvent } from 'react'
import { beginEditExitSolve, endEditExitSolve } from '@/session/editExitSolve'

// The open editor spans two DOM regions: the floating card's body and the tree
// row that opened the edit. A field in either one belongs to the open edit.
const OPEN_EDITOR_SELECTOR = '.feature-edit-panel, .feature-item.editing'
// Any input or textarea in the open editor counts, whatever its type: the text
// entries commit their draft on blur, and a checkbox, radio or number input
// takes the same blur without a draft of its own. A field elsewhere on the page
// is never held, so the browser's normal focus move still commits it.
const FIELD_SELECTOR = 'input, textarea'

/**
 * The field a press would blur, when it belongs to the open editor. Only that
 * field is worth holding focus for: its draft has to commit inside the exit's
 * click so it joins the one undo entry the exit pushes. A field outside the
 * editor (a section offset, a tool field) must keep the ordinary blur commit.
 */
function focusedEditorField(): HTMLElement | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) return null
  if (!active.matches(FIELD_SELECTOR)) return null
  if (active.closest(OPEN_EDITOR_SELECTOR) === null) return null
  return active
}

function commitFocusedField(): void {
  focusedEditorField()?.blur()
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
 * the draft commit before the click, at the edit pin. While the open editor
 * holds a focused field, the press cancels that focus move and commits the
 * draft in the click instead, flagged as owned by the exit (see
 * `session/editExitSolve.ts`), so the exit re-solve is the one solve the press
 * costs. Anywhere else the focus move is left alone.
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
      if (stopPropagation) e.stopPropagation()
      // Only the open editor's own field is held: a blur commit elsewhere on the
      // page is exactly what the focus move is supposed to do.
      if (focusedEditorField() !== null) e.preventDefault()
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
