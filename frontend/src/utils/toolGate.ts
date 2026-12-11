// The part editor's tool-availability rule. A command spec already answers
// `enabled` with `true | reason`; this module gives a toolbar button the same
// verdict shape, so a greyed button and its command cannot word a lock
// differently. `toolButtonState` turns a verdict into what a button renders.

/** True when a tool can run; otherwise the reason it cannot, the same shape a
 *  command spec's `enabled` returns. */
export type ToolGate = true | string

/** A verdict from a condition and the reason it fails. */
export function gate(available: boolean, reason: string): ToolGate {
  return available ? true : reason
}

/** The disabled flag and tooltip for a toolbar button. An enabled tool keeps
 *  its action title; a locked one appends the reason, so the button says why it
 *  is greyed out when the browser shows its tooltip. */
export function toolButtonState(title: string, verdict: ToolGate): { title: string; disabled: boolean } {
  return verdict === true
    ? { title, disabled: false }
    : { title: `${title}: ${verdict}`, disabled: true }
}
