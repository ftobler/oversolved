import type { LengthUnit, Mutation, PartFeature } from '@/types/cad'
import type { Quantity } from '@/utils/fieldUnit'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- editor schema values are a heterogeneous bag and are intentionally untyped
export type SchemaData = Record<string, any>

// ─── field-definition types (shared between FeatureEditor and widgets) ───

export interface BaseFieldDef {
  key: string
  label: string
  showWhen?: (data: SchemaData) => boolean
}

export interface NumberFieldDef extends BaseFieldDef {
  type: 'number'
  default?: number
  parse?: 'float' | 'int'
  // The number the field deduces when left empty (the Convert thickness and
  // bend radius, the edge flange radius), read from the feature's last solve.
  // Its presence makes the field deduced: the widget shows the fixed `deduced`
  // placeholder, puts the returned value in the eval slot while the box is
  // empty, and an empty box clears the stored override.
  deduced?: (solved: unknown) => number | undefined
  // Greyed-out hint in the empty box for a non-deduced field whose unset value
  // reads as a placeholder (the edge flange offsets default to 0).
  placeholder?: string
  // The field's own value rule, the same contract as `validatePick`: null
  // accepts, a string is the reason the value is refused and what the user
  // sees. Use the shared rules in numberFieldValidate.ts.
  validate?: (v: number) => string | null
  // Datalist entries offered beside a free number, such as the usual knurl
  // pitches. The value stays free typed input.
  suggestions?: readonly number[]
  // The same contract for a rule that reads the sibling fields (an array's
  // cells cap needs the other count); runs after `validate`.
  validateWith?: (v: number, data: SchemaData) => string | null
  // What the number measures. Required, so a new field cannot omit the choice:
  // the compiler is the guard. `length` follows the document's unit; the other
  // kinds are fixed words (utils/fieldUnit.ts). `none` is a true ratio.
  quantity: Quantity
  // A unit word the document already carries, shown in the box when the
  // quantity has none of its own (a variable's free-form "mm" display hint).
  unitHint?: (data: SchemaData) => string | undefined
  // The sibling Direction field this length runs along. The box then carries a
  // button that swaps that field between normal and reverse; the number itself
  // stays positive.
  directionField?: string
  arrayField?: string
  arrayIndex?: number
  min?: number
  max?: number
  // The mutation the value writes when it is not the plain
  // `{ field: key, value }` write (a nested spec field such as the surface
  // mark's thread numbers).
  getMutation?: (value: number | string, data: SchemaData, context: WriteContext) => FieldWrite | FieldWrite[]
}

/** One stored field a control writes. */
export interface FieldWrite {
  field: string
  value: unknown
}

/** What a control's write rule may read beside the form's own values. */
export interface WriteContext {
  // The document's unit, for a table value that is millimetres.
  lengthUnit: LengthUnit
  // The variables defined before this feature, for a field holding an expression.
  variables?: Record<string, number>
}

export interface SelectFieldDef extends BaseFieldDef {
  type: 'select'
  default?: string
  options: { value: string; label: string; title?: string }[]
  // A control the schema keeps visible but does not let the user write yet.
  // Rendered disabled with its `hint` as tooltip.
  disabled?: boolean
  hint?: string
  // How a top-level field reads its stored value from the feature itself (the
  // Convert View is `sheet_view`, beside the kind's params, not inside them).
  valueFromFeature?: (feature: PartFeature) => string | undefined
  // The whole mutation a selection writes, for a field that is not a nested
  // `<prefix>_field` write at all.
  mutation?: (fid: string, option: string, data: SchemaData) => Mutation
  // How the control is rendered: a dropdown by default. `tabs` is a tab strip
  // for a field whose choice decides what the feature does (Mirror/Pattern
  // subject, Boolean operation); `segmented` is the same strip as a labelled
  // property row, for a value among 2-3 options (extrude/revolve Operation and
  // Direction). Data path is unchanged; only the widget differs.
  presentation?: 'tabs' | 'segmented'
  // The option the control shows, when it is not the stored value itself (a
  // field holding an object has no string to display). Falls back to the stored
  // value, then the default.
  valueFrom?: (data: SchemaData) => string
  // The mutation a selection writes, when it is not the plain
  // `{ field: key, value: option }` write. A select over a table (the thread
  // size list) writes the looked-up spec under its own field, and may write a
  // second field with it (the tap drill) as one undo step.
  getMutation?: (option: string, data: SchemaData, context: WriteContext) => FieldWrite | FieldWrite[]
}

export interface CheckboxFieldDef extends BaseFieldDef {
  type: 'checkbox'
  default?: boolean
  isChecked?: (data: SchemaData) => boolean
  getMutation?: (checked: boolean, data: SchemaData, context: WriteContext) => FieldWrite | FieldWrite[]
}

export interface PickFieldDef extends BaseFieldDef {
  type: 'pick'
  multi?: boolean
  transform?: (selectionId: string) => string
  // What a chip value names: `'body'` means the field names a whole body (a
  // part), so the chip labels it through `bodyPickLabel` instead of treating
  // the stored query as an element pick. `'feature'` means the field names
  // feature rows, so an arriving viewport face or edge maps to its creator
  // feature before the field's rule and intake plan see it.
  names?: 'body' | 'feature'
  // The field's own pick rule: null accepts the element; a string is the reason
  // to refuse it, and the text the user sees. The reason travels with the rule,
  // so a refusal cannot misstate what the field accepts. The feature list is
  // the document's own rows, for a rule that must look an entity's kind up (the
  // hole's sketch pick refusing a circle); a caller without it gets a rule that
  // can only judge the id's shape. The form's data is the third argument, for a
  // rule that depends on another field (the linear pattern's pick accepting a
  // face only where the mode reads a direction, not a length). The options bag
  // carries rule switches (`sketchOnly`) and, for a feature field whose geometry
  // pick was mapped to its creator, the viewport primitive it came from.
  validatePick?: (
    selectionId: string,
    features?: readonly PartFeature[],
    data?: SchemaData,
    featureId?: string,
    options?: { origin?: 'face' | 'edge'; sketchOnly?: boolean },
  ) => string | null
  // Extra mutations that must land with any add or remove on this field, e.g.
  // authoring a legacy transform pair's kind beside its first ref edit.
  companionMutations?: (data: SchemaData, featureId: string) => Mutation[]
  addMutationType?: string
  addValueKey?: string
  removeMutationType?: string
  removeKey?: string
  removeValueIsIndex?: boolean
  removeValue?: unknown
  emptyText?: string
  // A one-line explanation under the chip for a field whose meaning is not
  // obvious from its label (the pattern's multi-source seed rule).
  hint?: string
  // The list a field shows when it is assembled from more than its own key.
  // The form's data comes along, because the parts live in sibling fields.
  normalize?: (value: unknown, data: SchemaData) => unknown
  // A word tagged onto the first chip, for a list whose first entry has a
  // different meaning from the rest.
  baseTag?: string
  // Whether the chips can be dragged into a new order. A list whose order has
  // no meaning turns this off; absent means sortable.
  reorder?: boolean
}

// A feature-to-feature reference chosen from the document's own rows is a plain
// `pick` field: the feature tree writes `@<id>` into normalSelection, the same
// pick path every other chip consumes.

export interface SourceFieldDef extends BaseFieldDef {
  type: 'source'
}

export interface TextFieldDef extends BaseFieldDef {
  type: 'text'
  default?: string
  // Parses the typed text into the stored value; null means the text cannot be
  // read. `parseReason` names why when the rule has its own sentence (the
  // pattern's skip parser does); without it the widget shows "cannot be read".
  parse?: (value: string) => unknown
  parseReason?: (value: string) => string | null
  // Same contract as the number and pick rules: null accepts, a string is
  // the refusal reason.
  validate?: (parsed: unknown) => string | null
  // How a stored value that is not a string is shown while idle (the pattern's
  // skip list is an array). Absent means the value is shown as text.
  format?: (value: unknown) => string
  // A one-line live explanation under the input, for a field whose meaning is
  // computed from the rest of the form. The document's own feature rows come
  // along for a hint that needs them beside the form's values.
  hint?: (data: SchemaData, context: HintContext) => string | null
  // Greyed-out example shown in the empty box, so a field that parses a small
  // grammar does not read as dead before the user types.
  placeholder?: string
  // One-line grammar/help shown as the input's tooltip, built next to the
  // parser so the wording cannot drift from the refusal messages.
  title?: string
  // The mutation the text writes when it is not the plain
  // `{ field: key, value }` write (the surface mark's own thread name).
  getMutation?: (value: string, data: SchemaData, context: WriteContext) => FieldWrite | FieldWrite[]
}

/** The document context a field hint may read beside the form's own values. */
export interface HintContext {
  features?: readonly import('@/types/cad').PartFeature[]
}

/** The Convert form's rips bag: a target list, the gap and the relief, written
 *  as one nested `rips` field (the document's own spelling). */
export interface RipsFieldDef extends BaseFieldDef {
  type: 'rips'
}

export type EditorFieldDef =
  | NumberFieldDef
  | SelectFieldDef
  | CheckboxFieldDef
  | PickFieldDef
  | SourceFieldDef
  | TextFieldDef
  | RipsFieldDef
  | ReadonlyFieldDef

/** A value the solve computed, shown but not edited (the linear pattern's
 *  resolved spacing). `value` reads the feature's last solve result; null hides
 *  the row, which is the state before the first solve. */
export interface ReadonlyFieldDef extends BaseFieldDef {
  type: 'readonly'
  quantity: Quantity
  value: (solved: unknown) => string | null
}

// ─── shared prop fragments ───

export interface WidgetBaseProps {
  fid: string
  onMutation: (m: Mutation) => void
  // The editor's one-undo-step seam: several mutations of one gesture (a
  // lasso's removes and adds, a thread and its tap drill) land as a single
  // group. Absent in a bare editor render, where the widget applies them one by
  // one.
  onMutationBatch?: (mutations: Mutation[]) => void
}

export interface NumberFieldWidgetProps extends WidgetBaseProps {
  field: NumberFieldDef
  value: string | number | undefined
  data?: SchemaData
  arrayData?: (string | number)[]
  mutationType: string
  // The document's unit, for a length field's label.
  lengthUnit?: LengthUnit
  // The variables defined before this feature, the scope every expression
  // field resolves against.
  variables?: Record<string, number>
  // The variables defined after it, so a forward reference says "below".
  laterVariables?: Record<string, number>
  // The group seam a multi-write field uses so one gesture is one undo step.
  onMutationBatch?: (mutations: Mutation[]) => void
  // A document-carried unit word shown beside a quantity that has no unit.
  unitHint?: string
  // The value the field deduces when left empty, from the feature's last
  // solve; absent until a solve reports one.
  deduced?: number
}

export interface SelectFieldWidgetProps extends WidgetBaseProps {
  field: SelectFieldDef
  value: string | undefined
  data: SchemaData
  mutationType: string
  // Only a form whose fields convert units passes it; absent means millimetres,
  // as an absent document unit does.
  writeContext?: WriteContext
}

export interface CheckboxFieldWidgetProps extends WidgetBaseProps {
  field: CheckboxFieldDef
  data: SchemaData
  mutationType: string
  writeContext?: WriteContext
}

export interface TextFieldWidgetProps extends WidgetBaseProps {
  field: TextFieldDef
  // The stored value, of whatever type the field parses: an array or a number
  // is shown through `field.format`.
  value: unknown
  data?: SchemaData
  features?: readonly import('@/types/cad').PartFeature[]
  mutationType: string
  writeContext?: WriteContext
  onMutationBatch?: (mutations: Mutation[]) => void
}

export interface SourceFieldWidgetProps extends WidgetBaseProps {
  field: SourceFieldDef
  data: SchemaData
  featureLabel?: string
}

export interface PickFieldWidgetProps extends WidgetBaseProps {
  field: PickFieldDef
  data: SchemaData
  mutationPrefix: string
  features?: import('@/types/cad').PartFeature[]
  partLabels?: Record<string, string>
  parts?: Record<string, import('@/types/cad').PartResult>
}
