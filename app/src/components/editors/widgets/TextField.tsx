import { useRef, useState } from 'react'
import type { Mutation } from '@/types/cad'
import { commitFieldWrites } from './commitFieldWrites'
import type { TextFieldWidgetProps } from './fieldTypes'
import { InlineFieldHint } from './InlineFieldHint'
import { refusalText } from '@/utils/core/statusMark'

interface DraftState {
  text: string
  // The external text the draft was seeded from. A refused draft is stale once
  // the document moves underneath it.
  seed: string
}

/** Without a draft the field mirrors the external `value` directly, so an
 *  external change (e.g. undo/redo) is picked up whenever no draft is held. A
 *  draft is the user's own text: a refused draft survives blur until it commits,
 *  Escape reverts it, or the external value changes underneath it, while a valid
 *  draft survives an external change.
 *
 *  A draft the field refuses (`parse` gives null, or `validate` names a reason)
 *  turns the box red only; the reason is the hover title (falling back to the
 *  field's own title) and accessible description, so typing does not reflow the
 *  card. */
export function TextFieldWidget({
  field, value, data, features, fid, onMutation, onMutationBatch, mutationType, writeContext = { lengthUnit: 'mm' },
}: TextFieldWidgetProps) {
  const dv = field.default ?? ''
  // null = mirror external value; a held draft keeps the user's text.
  const [draft, setDraft] = useState<DraftState | null>(null)
  // Escape clears the draft and blurs in the same gesture; the blur handler
  // still closes over the old draft until the state update flushes, so it is
  // told to skip the commit instead.
  const skipBlurCommit = useRef(false)
  // A field whose stored value is not text (the pattern's skip list) formats it
  // back to the spelling the author types, so the idle field never shows JSON.
  const external = field.format !== undefined
    ? field.format(value ?? field.default)
    : typeof value === 'string' ? value : value === undefined ? dv : String(value)
  const raw = draft?.text ?? external

  const draftText = draft?.text ?? ''
  const parsed = draft === null ? null : field.parse ? field.parse(draftText) : draftText
  const reason = draft === null ? null
    : parsed == null ? field.parseReason?.(draftText) ?? 'cannot be read'
    : field.validate ? field.validate(parsed) : null
  const hint = field.hint?.(data ?? {}, { features }) ?? null
  const refusal = refusalText('Value', reason)

  // A refused draft is dropped when the document's value changes (undo/redo,
  // an MCP or handle edit); a valid draft keeps the user's text and takes the
  // new value as its seed so a later refusal compares against the document now.
  if (draft !== null && draft.seed !== external) {
    if (reason !== null) setDraft(null)
    else setDraft({ ...draft, seed: external })
  }

  const commit = () => {
    if (skipBlurCommit.current) {
      skipBlurCommit.current = false
      return
    }
    if (draft === null) return
    const empty = draft.text.trim() === ''
    if (parsed == null || reason !== null) {
      // A refused non-empty draft survives blur. An empty refused box is
      // unfinished input, so it reverts instead of holding a blank red box.
      if (empty) setDraft(null)
      return
    }
    // A field whose rule accepts empty (Skip Instances, Sheet start) commits it.
    if (field.getMutation) {
      commitFieldWrites(
        field.getMutation(parsed as string, data ?? {}, writeContext),
        mutationType,
        { fid, onMutation, onMutationBatch },
      )
    } else {
      onMutation({ type: mutationType, featureId: fid, field: field.key, value: parsed } as Mutation)
    }
    setDraft(null)  // back to idle: mirror the (possibly updated) external value
  }

  return (
    <div className="feature-field-row feature-field-row--stacked">
      <div className="feature-field-row">
        <span className="feature-field-label">{field.label}</span>
        <input
          type="text"
          className={`feature-field-input${reason !== null ? ' feature-field-input--error' : ''}`}
          value={raw}
          placeholder={field.placeholder}
          title={refusal ?? field.title}
          aria-invalid={reason !== null}
          aria-description={refusal ?? undefined}
          onClick={(e) => e.stopPropagation()}
          onFocus={() => {
            skipBlurCommit.current = false
            setDraft(d => d ?? { text: external, seed: external })
          }}
          onChange={(e) => {
            skipBlurCommit.current = false
            setDraft(d => ({ text: e.target.value, seed: d?.seed ?? external }))
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            else if (e.key === 'Escape') {
              skipBlurCommit.current = true
              setDraft(null)
              e.currentTarget.blur()
            }
            e.stopPropagation()
          }}
        />
      </div>
      {hint !== null && hint !== '' && <InlineFieldHint text={hint} />}
    </div>
  )
}
