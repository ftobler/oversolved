import type { Mutation } from '@/types/cad'
import { ExpressionInput } from './ExpressionInput'
import { ReverseButton } from './ReverseButton'
import { commitFieldWrites } from './commitFieldWrites'
import type { NumberFieldWidgetProps } from './fieldTypes'
import { validateNumberFieldValue } from './numberFieldValidate'

export function NumberFieldWidget({
  field, value, data, arrayData, fid, onMutation, onMutationBatch, mutationType, lengthUnit = 'mm',
  variables, laterVariables, unitHint, deduced,
}: NumberFieldWidgetProps) {
  // A field whose value is deduced when unset shows an empty box with the
  // fixed `deduced` placeholder and the solve's value beside it, instead of a
  // zero the user never typed.
  const isDeduced = field.deduced !== undefined
  const showsPlaceholder = isDeduced || field.placeholder !== undefined
  const dv = showsPlaceholder ? '' : field.default ?? 0
  const emptyValue = deduced !== undefined && Number.isFinite(deduced) ? deduced : undefined
  const isArraySplice = field.arrayField != null && field.arrayIndex != null
  const write = (next: number | string | null): void => {
    if (field.getMutation && next !== null) {
      commitFieldWrites(
        field.getMutation(next, data ?? {}, { lengthUnit, variables }),
        mutationType,
        { fid, onMutation, onMutationBatch },
      )
      return
    }
    if (next === null) {
      onMutation({ type: mutationType, featureId: fid, field: field.key, value: null } as Mutation)
    } else if (isArraySplice && arrayData) {
      const arr = [...arrayData]
      arr[field.arrayIndex!] = next
      onMutation({ type: mutationType, featureId: fid, field: field.arrayField!, value: arr } as Mutation)
    } else {
      onMutation({ type: mutationType, featureId: fid, field: field.key, value: next } as Mutation)
    }
  }
  // A shortcut to the Direction row, not a second state. A symmetric length has
  // no direction to swap, so it offers no button.
  const direction = field.directionField ? data?.[field.directionField] ?? 'normal' : undefined
  const reversed = direction === 'reverse'
  const reverseAction = (reversed || direction === 'normal') && (
    <ReverseButton
      reversed={reversed}
      onClick={() => onMutation({
        type: mutationType, featureId: fid, field: field.directionField, value: reversed ? 'normal' : 'reverse',
      } as Mutation)}
    />
  )
  const listId = field.suggestions !== undefined ? `suggestions-${fid}-${field.key}` : undefined
  return (
    <div className="feature-field-row">
      <span className="feature-field-label">{field.label}</span>
      <ExpressionInput
        value={value ?? dv}
        ariaLabel={field.label}
        quantity={field.quantity}
        lengthUnit={lengthUnit}
        context={variables}
        laterVariables={laterVariables}
        unitHint={unitHint}
        placeholder={isDeduced ? 'deduced' : field.placeholder}
        emptyValue={emptyValue}
        deduced={isDeduced}
        action={reverseAction}
        listId={listId}
        validate={(v) => validateNumberFieldValue(field, v, data)}
        onChange={write}
      />
      {listId !== undefined && (
        <datalist id={listId}>
          {field.suggestions!.map(suggestion => <option key={suggestion} value={suggestion} />)}
        </datalist>
      )}
    </div>
  )
}
