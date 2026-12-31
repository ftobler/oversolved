import type { EditorFieldDef, SchemaData } from './widgets/fieldTypes'

/**
 * The one `showWhen` evaluation: the editor render, the disarm effect and the
 * first-pick table all read it, so a hidden row is never rendered, armed or
 * validated as if it were on screen.
 */
export function isFieldVisible(field: EditorFieldDef, data: SchemaData): boolean {
  return field.showWhen ? field.showWhen(data) : true
}
