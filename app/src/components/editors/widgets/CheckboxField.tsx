import type { Mutation } from '@/types/cad'
import { Switch } from '@/components/shared/Switch'
import type { CheckboxFieldWidgetProps } from './fieldTypes'

// A schema `checkbox` field is a binary property that takes effect straight
// away in the preview, so it draws as the shared switch.
export function CheckboxFieldWidget({
  field, data, fid, onMutation, mutationType,
}: CheckboxFieldWidgetProps) {
  const checked = field.isChecked ? field.isChecked(data) : (data[field.key] ?? field.default ?? false)

  return (
    <div className="feature-field-row">
      <span className="feature-field-label">{field.label}</span>
      <Switch
        label={field.label}
        checked={checked as boolean}
        onChange={(next) => {
          if (field.getMutation) {
            const m = field.getMutation(next, data)
            onMutation({ type: mutationType, featureId: fid, ...m } as Mutation)
          } else {
            onMutation({ type: mutationType, featureId: fid, field: field.key, value: next } as Mutation)
          }
        }}
      />
    </div>
  )
}
