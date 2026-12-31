import { useEffect, useMemo, useRef } from 'react'
import type { LengthUnit, PartFeature, Mutation } from '@/types/cad'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import type {
  SchemaData,
  EditorFieldDef,
  NumberFieldDef,
  SelectFieldDef,
  CheckboxFieldDef,
  PickFieldDef,
  TextFieldDef,
  ReadonlyFieldDef,
} from './widgets/fieldTypes'
import { NumberFieldWidget } from './widgets/NumberField'
import { SelectFieldWidget } from './widgets/SelectField'
import { TabsField } from './widgets/TabsField'
import { CheckboxFieldWidget } from './widgets/CheckboxField'
import { PickFieldWidget } from './widgets/PickField'
import { SourceFieldWidget } from './widgets/SourceField'
import { RipsFieldWidget } from './widgets/RipsField'
import { TextFieldWidget } from './widgets/TextField'
import { UnitLabel } from './widgets/UnitLabel'
import { schemaBagOf } from './schemaBag'
import { isFieldVisible } from './fieldVisibility'

// ─── types ───

export type { SchemaData } from './widgets/fieldTypes'

export interface FeatureEditorSchema {
  mutationPrefix: string
  subKey: string
  defaults: SchemaData
  normalize?: (raw: SchemaData) => SchemaData
  fields: EditorFieldDef[]
  // A pick list filled from empty can propose a document write from the next
  // solve (the surface mark proposes the size of its first face). The write
  // lands once per empty-to-filled transition, never when an existing feature
  // opens or on every later solve.
  proposeOnFirstPick?: {
    pickKey: string
    mutation: (fid: string, data: SchemaData, solved: unknown) => Mutation | null
  }
}

interface FeatureEditorProps {
  feature: PartFeature
  onMutation: (m: Mutation) => void
  // The page's group seam, so one gesture that writes several mutations (a
  // whole arriving lasso, a thread and its tap drill) is one undo step.
  onMutationBatch?: (mutations: Mutation[]) => void
  features?: PartFeature[]
  partLabels?: Record<string, string>
  schema: FeatureEditorSchema
  // The document's unit, for a field whose quantity is `length`.
  lengthUnit?: LengthUnit
  // The feature's last solve result, for a schema row that shows a solved value
  // (the linear pattern's directive-length spacing) instead of an authored one.
  solved?: unknown
  // The variables defined before this feature, the scope every number field
  // resolves an expression against.
  variables?: Record<string, number>
  // The variables defined after it, so a forward reference is named as such.
  laterVariables?: Record<string, number>
}

// ─── main component ───

export function FeatureEditor({
  feature, onMutation, onMutationBatch, features, partLabels, schema, lengthUnit = 'mm', solved,
  variables, laterVariables,
}: FeatureEditorProps) {
  const fid = feature.id
  const raw = schemaBagOf(feature)[schema.subKey] ?? schema.defaults
  const data: SchemaData = schema.normalize ? schema.normalize(raw) : raw
  const mutationType = `${schema.mutationPrefix}_field`
  const writeContext = { lengthUnit, variables }
  const visiblePickKey = schema.fields.flatMap((field, index) =>
    field.type === 'pick' && isFieldVisible(field, data) ? [`${index}\u0001${field.key}`] : [],
  ).join('\u0000')
  const visiblePickRows = useMemo(() => {
    if (visiblePickKey === '') return []
    return visiblePickKey.split('\u0000').map(slot => ({
      slot,
      key: slot.slice(slot.indexOf('\u0001') + 1),
    }))
  }, [visiblePickKey])
  const renderedPickOwnerRef = useRef<{ fid: string; rows: { key: string; slot: string }[] } | null>(null)
  // A hidden `showWhen` row unmounts its widget, so its hook cleanup is too
  // late to stop the viewport from feeding a chip that is no longer drawn. The
  // editor owns the visible pick rows it rendered last commit and disarms the
  // armed one the moment it stops rendering that row (including a feature
  // change or a sibling row that takes over a repeated field key).
  useEffect(() => {
    const previous = renderedPickOwnerRef.current
    renderedPickOwnerRef.current = { fid, rows: visiblePickRows }
    const store = useSketchEditorStore.getState()
    const active = store.activePickField
    if (active === null) return
    const rowsBefore = previous !== null && previous.fid === active.featureId
      ? previous.rows.filter(row => row.key === active.field)
      : []
    const rowsNow = active.featureId === fid
      ? visiblePickRows.filter(row => row.key === active.field)
      : []
    if (rowsNow.length > 0) {
      const sameRows = rowsBefore.length === rowsNow.length
        && rowsBefore.every((row, index) => row.slot === rowsNow[index].slot)
      if (rowsBefore.length > 0 && !sameRows) {
        store.disarmPickField(active.featureId, active.field)
      }
      return
    }
    if (rowsBefore.length > 0 || active.featureId === fid) {
      store.disarmPickField(active.featureId, active.field)
    }
  }, [fid, visiblePickRows])

  const proposalRule = schema.proposeOnFirstPick
  const proposalKey = proposalRule?.pickKey
  const proposalCount = proposalKey !== undefined && Array.isArray(data[proposalKey])
    ? (data[proposalKey] as unknown[]).length
    : 0
  const proposalRef = useRef<{ id: string; count: number; pending: boolean }>({ id: '', count: 0, pending: false })
  useEffect(() => {
    if (proposalRule === undefined) return
    const state = proposalRef.current
    if (state.id !== fid) {
      proposalRef.current = { id: fid, count: proposalCount, pending: false }
      return
    }
    if (proposalCount === 0) {
      proposalRef.current = { id: fid, count: 0, pending: false }
      return
    }
    if (state.count === 0) {
      state.count = proposalCount
      state.pending = true
    } else {
      state.count = proposalCount
    }
    if (!state.pending) return
    const write = proposalRule.mutation(fid, data, solved)
    if (write === null) return
    state.pending = false
    if (Array.isArray(write)) {
      if (onMutationBatch) onMutationBatch(write)
      else for (const mutation of write) onMutation(mutation)
    } else {
      onMutation(write)
    }
  }, [fid, proposalCount, proposalRule, data, solved, onMutation, onMutationBatch])

  const arrayFieldData: Record<string, (string | number)[]> = {}
  for (const f of schema.fields) {
    if (f.type === 'number' && f.arrayField != null && f.arrayIndex != null) {
      const arr: (string | number)[] = Array.isArray(data[f.arrayField])
        ? [...data[f.arrayField]] as (string | number)[]
        : []
      // Widgets splice their slot and persist the whole array, so a short or
      // missing source array must be padded to dense length first: splicing a
      // hole serializes as null and NaN-poisons downstream transform math.
      while (arr.length <= f.arrayIndex) arr.push(f.default ?? 0)
      arrayFieldData[f.arrayField] = arr
    }
  }

  return (
    <div className="plane-editor">
      {/* Keyed by `key:index`, not `key` alone: a schema may legitimately repeat
          a field key across rows (transform's translation X/Y/Z all write
          `translation`), and React then treated the three inputs as one. The
          field list is a static schema array, so the index is stable. */}
      {schema.fields.map((field, i) => {
        if (!isFieldVisible(field, data)) return null

        switch (field.type) {
          case 'number': {
            const nf = field as NumberFieldDef
            const rawVal = nf.arrayField != null && nf.arrayIndex != null
              ? data[nf.arrayField]?.[nf.arrayIndex]
              : data[field.key]
            return <NumberFieldWidget
              key={`${field.key}:${i}`}
              field={nf}
              value={rawVal as string | number | undefined}
              data={data}
              arrayData={nf.arrayField != null ? arrayFieldData[nf.arrayField] : undefined}
              fid={fid}
              onMutation={onMutation}
              onMutationBatch={onMutationBatch}
              mutationType={mutationType}
              lengthUnit={lengthUnit}
              variables={variables}
              laterVariables={laterVariables}
              unitHint={nf.unitHint?.(data)}
              deduced={nf.deduced?.(solved)}
            />
          }
          case 'select': {
            const sf = field as SelectFieldDef
            // A top-level field (the Convert View) is stored beside the kind's
            // params, so the form reads the feature itself rather than its
            // nested data bag.
            const selectValue = sf.valueFromFeature
              ? sf.valueFromFeature(feature)
              : data[field.key] as string | undefined
            if (sf.presentation === 'tabs' || sf.presentation === 'segmented') {
              return <TabsField
                key={`${field.key}:${i}`}
                field={sf}
                value={selectValue}
                data={data}
                fid={fid}
                onMutation={onMutation}
                onMutationBatch={onMutationBatch}
                mutationType={mutationType}
                writeContext={writeContext}
              />
            }
            return <SelectFieldWidget
              key={`${field.key}:${i}`}
              field={sf}
              value={selectValue}
              data={data}
              fid={fid}
              onMutation={onMutation}
              onMutationBatch={onMutationBatch}
              mutationType={mutationType}
              writeContext={writeContext}
            />
          }
          case 'checkbox':
            return <CheckboxFieldWidget
              key={`${field.key}:${i}`}
              field={field as CheckboxFieldDef}
              data={data}
              fid={fid}
              onMutation={onMutation}
              onMutationBatch={onMutationBatch}
              mutationType={mutationType}
              writeContext={writeContext}
            />
          case 'pick':
            return <PickFieldWidget
              key={`${field.key}:${i}`}
              field={field as PickFieldDef}
              data={data}
              fid={fid}
              onMutation={onMutation}
              onMutationBatch={onMutationBatch}
              mutationPrefix={schema.mutationPrefix}
              features={features}
              partLabels={partLabels}
            />
          case 'source':
            return <SourceFieldWidget
              key={`${field.key}:${i}`}
              field={field}
              data={data}
              fid={fid}
              onMutation={onMutation}
              featureLabel={typeof feature.label === 'string' ? feature.label : undefined}
            />
          case 'rips':
            return <RipsFieldWidget
              key={`${field.key}:${i}`}
              field={field}
              data={data}
              fid={fid}
              onMutation={onMutation}
              features={features}
              mutationPrefix={schema.mutationPrefix}
              mutationType={mutationType}
              variables={variables}
              laterVariables={laterVariables}
              lengthUnit={lengthUnit}
            />
          case 'text':
            return <TextFieldWidget
              key={`${field.key}:${i}`}
              field={field as TextFieldDef}
              value={data[field.key]}
              data={data}
              features={features}
              fid={fid}
              onMutation={onMutation}
              onMutationBatch={onMutationBatch}
              mutationType={mutationType}
              writeContext={writeContext}
            />
          case 'readonly': {
            const rf = field as ReadonlyFieldDef
            const shown = rf.value(solved)
            if (shown === null) return null
            return (
              <div className="feature-field-row" key={`${field.key}:${i}`}>
                <span className="feature-field-label">{rf.label}</span>
                <span className="feature-field-value">{shown}</span>
                {/* No input carries the unit here, so the read-out itself must
                    keep it for a screen reader: "Spacing 12.5 mm". */}
                <UnitLabel quantity={rf.quantity} lengthUnit={lengthUnit} hidden={false} />
              </div>
            )
          }
          default:
            return null
        }
      })}
    </div>
  )
}
