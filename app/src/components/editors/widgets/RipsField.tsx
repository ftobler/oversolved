/**
 * The Convert form's Rips section: the rip targets, their gap and the corner
 * relief. A rip target is a bend face a closed loop needs opened; the section
 * also offers the last closed-loop refusal's suggested targets as chips, so a
 * `ClosedLoop` error is one click from its fix. An edge along a bend is refused
 * by the leaf until edge rips land.
 *
 * The whole rips object is written as one field: the nested `rips` container is
 * the document's spelling, and one write keeps targets, gap and relief together.
 */

import { useMemo } from 'react'
import cancelIcon from '@/assets/icons/dialog-cancel.svg'
import { Icon } from '@/components/shared/Icon'
import type { LengthUnit, Mutation, SheetMetalRipDef } from '@/types/cad'
import { PickChip } from '@/components/sketch/PickChip'
import { usePickField } from '@/hooks/usePickField'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { refusalHintOf } from '@/kernel/errors'
import type { NumberFieldDef, RipsFieldDef, SchemaData, SelectFieldDef } from './fieldTypes'
import { InlineFieldHint } from './InlineFieldHint'
import { NumberFieldWidget } from './NumberField'
import { SelectFieldWidget } from './SelectField'

export function RipsFieldWidget({
  field, data, fid, onMutation, mutationPrefix, features, mutationType,
  variables, laterVariables, lengthUnit,
}: {
  field: RipsFieldDef
  data: SchemaData
  fid: string
  onMutation: (mutation: Mutation) => void
  mutationPrefix: string
  features?: import('@/types/cad').PartFeature[]
  mutationType: string
  variables?: Record<string, number>
  laterVariables?: Record<string, number>
  lengthUnit?: LengthUnit
}) {
  const rips = (data[field.key] ?? {}) as SheetMetalRipDef
  const targets = Array.isArray(rips.targets) ? rips.targets : []
  const write = (value: SheetMetalRipDef): void => {
    onMutation({ type: `${mutationPrefix}_field`, featureId: fid, field: field.key, value } as Mutation)
  }
  const batch = (add: readonly string[], remove: readonly number[]): void => {
    const next = [...targets]
    for (const index of [...remove].sort((a, b) => b - a)) next.splice(index, 1)
    for (const query of add) if (!next.includes(query)) next.push(query)
    write({ ...rips, targets: next })
  }

  const pickState = usePickField(fid, `${field.key}.targets`, () => {}, {
    multi: true,
    held: targets,
    onPickBatch: (intake) => batch(intake.add, intake.remove),
    features,
    data,
  })

  // A closed-loop refusal carries selector-ready rip targets. Offering them
  // here is what makes that refusal actionable without retyping a query or
  // re-picking the geometry; another refusal's hint names its own elements and
  // must not be offered as rip targets.
  const solved = usePartEditorStore(s => s.solveResults?.[fid])
  const suggestions = useMemo(() => {
    if (typeof solved !== 'object' || solved === null) return []
    const hint = refusalHintOf((solved as { hint?: unknown }).hint)
    return hint?.code === 'closed_loop' ? hint.queries : []
  }, [solved])
  const suggested = suggestions.filter((query) => !targets.includes(query))

  const gapField: NumberFieldDef = {
    type: 'number',
    key: 'gap',
    label: 'Rip gap',
    default: 0.2,
    quantity: 'length',
    validate: (value) => (value > 0 ? null : 'the gap must be greater than 0'),
  }
  const reliefField: SelectFieldDef = {
    type: 'select',
    key: 'relief',
    label: 'Corner relief',
    default: 'round',
    options: [{ value: 'round', label: 'Round' }, { value: 'square', label: 'Square' }],
  }

  // The rip targets are a stacked row; gap and relief follow as sibling rows so
  // they keep the editor's label column like every field above.
  return (
    <>
      <div className="feature-field-row feature-field-row--stacked">
        <div className="feature-field-label-row">
          <span className="feature-field-label">{field.label}</span>
          {targets.length >= 2 && (
            <button className="feature-pick-clear" onClick={() => batch([], targets.map((_, i) => i))} title="Clear all">
              <Icon src={cancelIcon} />
            </button>
          )}
        </div>
        <PickChip
          values={targets}
          isPicking={pickState.isPicking}
          onActivate={pickState.toggle}
          onRemove={(index) => {
            batch([], [index])
            pickState.activate()
          }}
          emptyText="(pick bend face)"
          features={features}
        />
        {suggested.length > 0 && (
          <InlineFieldHint
            className="feature-field-hint--actions"
            text={`Suggested by the closed loop: ${suggested.map((_, i) => `Rip target ${i + 1}`).join(', ')}`}
          >
            <span className="feature-field-hint-text">Suggested by the closed loop:</span>
            {suggested.map((query, i) => (
              <button
                key={query}
                className="feature-field-hint-action"
                title={query}
                onClick={() => batch([query], [])}
              >
                Rip target {i + 1}
              </button>
            ))}
          </InlineFieldHint>
        )}
      </div>
      <NumberFieldWidget
        field={gapField}
        value={rips.gap as string | number | undefined}
        data={rips}
        fid={fid}
        lengthUnit={lengthUnit}
        variables={variables}
        laterVariables={laterVariables}
        onMutation={(mutation) =>
          write({ ...rips, gap: (mutation as { value?: string | number }).value })}
        mutationType={mutationType}
      />
      <SelectFieldWidget
        field={reliefField}
        value={rips.relief as string | undefined}
        data={rips}
        fid={fid}
        onMutation={(mutation) => {
          const value = (mutation as { value?: string }).value
          write({ ...rips, relief: value === 'square' ? 'square' : 'round' })
        }}
        mutationType={mutationType}
      />
    </>
  )
}
