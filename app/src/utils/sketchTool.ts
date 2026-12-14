// The one "a sketch is the open edit" fact as two tool verdicts. Every sketch
// tool that needs an open sketch reads sketchToolGate, and every part-level
// Feature and Sheet tool reads its mirror, partFeatureToolGate, so a greyed
// toolbar button and its command's `enabled` predicate cannot word the lock
// differently. The fact itself stays sketchEditorStore's activeFeatureId; this
// module only turns it into the shared verdicts, it never stores another flag.
import { gate, type ToolGate } from '@/utils/toolGate'

/** The lock every sketch-only tool reports. It matches the wording the
 *  selection plans already use when they need an open sketch. */
export const NEEDS_OPEN_SKETCH = 'no active sketch'

/** True while a sketch is the open edit, otherwise the reason a sketch tool
 *  shows and its command reports. */
export function sketchToolGate(activeFeatureId: string | null): ToolGate {
  return gate(activeFeatureId !== null, NEEDS_OPEN_SKETCH)
}

/** The lock every part-level Feature and Sheet tool reports while a sketch owns
 *  the edit: an add would have to commit the half-authored sketch to exist, and
 *  the Sheet tab's flat view writes the persisted sheet view too, so the
 *  sketch's own OK or Cancel is the only way out of it. */
export const NEEDS_CLOSED_SKETCH = 'finish or cancel the sketch first'

/** The mirror of sketchToolGate: true while a part-level Feature or Sheet tool
 *  may run, otherwise the reason the toolbar shows and its command reports.
 *  While activeFeatureId names the open sketch no part-level tool may take the
 *  document. A non-sketch feature edit keeps its commit-then-add behaviour. */
export function partFeatureToolGate(activeFeatureId: string | null): ToolGate {
  return gate(activeFeatureId === null, NEEDS_CLOSED_SKETCH)
}
