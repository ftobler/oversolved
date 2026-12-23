import type { SelectFieldWidgetProps } from './fieldTypes'
import { commitFieldWrites } from './commitFieldWrites'
import { SelectMenu, type SelectMenuOption } from '@/components/shared/SelectMenu'

export function SelectFieldWidget({
  field, value, data, fid, onMutation, onMutationBatch, mutationType, writeContext = { lengthUnit: 'mm' },
}: SelectFieldWidgetProps) {
  const shown = field.valueFrom ? field.valueFrom(data) : (value ?? field.default ?? field.options[0].value)
  const options: SelectMenuOption[] = field.options
  return (
    <div className="feature-field-row">
      <span className="feature-field-label">{field.label}</span>
      <SelectMenu
        label={field.label}
        value={shown}
        options={options}
        disabled={field.disabled === true}
        hint={field.hint}
        onChange={(next) => {
          if (field.mutation) {
            onMutation(field.mutation(fid, next, data))
            return
          }
          const write = field.getMutation
            ? field.getMutation(next, data, writeContext)
            : { field: field.key, value: next }
          commitFieldWrites(write, mutationType, { fid, onMutation, onMutationBatch })
        }}
      />
    </div>
  )
}
