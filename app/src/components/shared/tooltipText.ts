// What a toolbar button's `title` says, split into the label the layer draws and
// the shortcut its key cap shows. The layer is the only drawing side, so this
// stays a plain module: a component file may not export it beside its component.
export interface TipContent {
  label: string
  shortcut: string | null
}

// How long a hover must last before its tip opens. Shared with the view cube's
// Home corner: a pointer sweeping across a control on its way somewhere else
// must not flash a label.
export const TIP_SHOW_DELAY_MS = 300

// The quick doc waits longer than a label: it is a card to read, large enough
// to hide what is beside the panel, so only a deliberate rest opens it.
export const QUICK_DOC_SHOW_DELAY_MS = 500

// Gap between the anchor and the tip, and the margin kept to the window edge.
export const TIP_GAP = 6
export const TIP_EDGE = 8

/** Splits "Dimension (D)" into the label and its shortcut; no suffix, no chip. */
export function parseTip(text: string): TipContent {
  const m = /^(.*\S)\s+\(([^()]+)\)$/.exec(text)
  return m ? { label: m[1], shortcut: m[2] } : { label: text, shortcut: null }
}
