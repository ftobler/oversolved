// The part editor's tool-availability rule. A command spec already answers
// `enabled` with `true | reason`; this module gives a toolbar button the same
// verdict shape, so a greyed button and its command cannot disagree about
// whether a tool can run. `toolButtonState` turns a verdict into what a button
// renders. The verdict is a lock, never a label: the tip names the action in
// every state, and the reason only reaches a caller that tried to run the
// command anyway (the keyboard, a script, MCP).

/** True when a tool can run; otherwise the reason it cannot, the same shape a
 *  command spec's `enabled` returns. */
export type ToolGate = true | string

/** A verdict from a condition and the reason it fails. */
export function gate(available: boolean, reason: string): ToolGate {
  return available ? true : reason
}

/** The disabled flag for a toolbar button. The title passes through unchanged
 *  in both branches: a greyed button shows the same tip as an enabled one, so
 *  the tooltip never renames itself with the state. */
export function toolButtonState(title: string, verdict: ToolGate): { title: string; disabled: boolean } {
  return { title, disabled: verdict !== true }
}
