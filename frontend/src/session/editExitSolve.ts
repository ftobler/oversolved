// The feature edit's OK / Cancel press owns the field draft it commits. The
// press moves focus off the open editor's field, the field's onBlur dispatches
// its mutation, and the mutation funnel would request a solve built from the
// live editor state, which is the edit pin. That solve lands before the exit's
// own request and paints the stack truncated to the edited feature.
//
// While this flag is set, the funnel lands that one apply without its solve:
// the exit's re-solve at the restored bar is the single solve for the press.
//
// A module, not store or document state: the fact lives for the few
// synchronous statements of one click task and must never re-render anything.
let exitOwnsSolve = false

export function beginEditExitSolve(): void {
  exitOwnsSolve = true
}

export function endEditExitSolve(): void {
  exitOwnsSolve = false
}

export function editExitOwnsSolve(): boolean {
  return exitOwnsSolve
}
