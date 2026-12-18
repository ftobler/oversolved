/**
 * A single live line under a field control, aligned to the input column. Its
 * full text stays in the title when the line is clamped with an ellipsis; the
 * CSS placement reads the shared label-width and row-gap tokens, never a fixed
 * pixel offset.
 */
export function InlineFieldHint({ text }: { text: string }) {
  return (
    <span className="feature-field-hint feature-field-hint--input" title={text}>
      {text}
    </span>
  )
}
