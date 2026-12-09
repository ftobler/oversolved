// What a toolbar button's `title` says, split into the label the layer draws and
// the shortcut its key cap shows. The layer is the only drawing side, so this
// stays a plain module: a component file may not export it beside its component.
export interface TipContent {
  label: string
  shortcut: string | null
}

/** Splits "Dimension (D)" into the label and its shortcut; no suffix, no chip. */
export function parseTip(text: string): TipContent {
  const m = /^(.*\S)\s+\(([^()]+)\)$/.exec(text)
  return m ? { label: m[1], shortcut: m[2] } : { label: text, shortcut: null }
}
