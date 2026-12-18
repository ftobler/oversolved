// The edit-card field budgets pinned by the schema and rendered-editor tests:
// one line for a label fixture, one chip line for an empty pick placeholder,
// and one line for any static schema hint that remains.
export const FIELD_LABEL_BUDGET = 15
// The chip takes about 260px at 12px; the wrap target's rule line is 45 chars.
export const FIELD_EMPTY_TEXT_BUDGET = 48
export const STATIC_HINT_BUDGET = 60

export function fieldLabelOffenders(root: ParentNode): string[] {
  return [...root.querySelectorAll('.feature-field-label')]
    .map((node) => node.textContent ?? '')
    .filter((text) => text.length > FIELD_LABEL_BUDGET)
    .map((text) => `"${text}" (${text.length})`)
}

export function emptyTextOffenders(root: ParentNode): string[] {
  return [...root.querySelectorAll('.feature-pick-chip-empty-text, .mate-ref-arm')]
    .map((node) => node.textContent ?? '')
    .filter((text) => text.length > FIELD_EMPTY_TEXT_BUDGET)
    .map((text) => `"${text}" (${text.length})`)
}
