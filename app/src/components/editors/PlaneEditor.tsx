import type { LengthUnit, PartFeature, PlaneFeature, PlaneDef, Mutation } from '@/types/cad'
import type { Quantity } from '@/utils/fieldUnit'
import { PickChip } from '@/components/sketch/PickChip'
import { usePickField } from '@/hooks/usePickField'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { emitAbsoluteSelectionQuery } from '@/utils/query/selectionId'
import { ExpressionInput } from './widgets/ExpressionInput'
import { SelectMenu } from '@/components/shared/SelectMenu'

interface PlaneEditorProps {
  feature: PartFeature
  featureDef?: PlaneFeature
  onMutation: (m: Mutation) => void
  features: PartFeature[]
  partLabels: Record<string, string>
  // The document's unit, for the offset row.
  lengthUnit?: LengthUnit
  // The variables defined before this plane, for its number fields.
  variables?: Record<string, number>
  // The variables defined after it, so a forward reference is named as such.
  laterVariables?: Record<string, number>
}

// The short noun phrase each plane pick row shows while its chip is empty.
const PLANE_PICK_PLACEHOLDERS: Record<string, string> = {
  plane: '(pick plane)',
  plane2: '(pick second plane)',
  point: '(pick point)',
  p1: '(pick point)',
  p2: '(pick point)',
  p3: '(pick point)',
  line: '(pick line)',
  edge: '(pick line)',
  face: '(pick face)',
  origin: '(pick origin)',
}

export function PlaneEditor({
  feature, featureDef, onMutation, features, partLabels, lengthUnit = 'mm',
  variables, laterVariables,
}: PlaneEditorProps) {
  const def: PlaneDef = featureDef?.definition ?? { mode: 'offset' }
  const mode = def.mode ?? 'offset'
  const fid = feature.id
  const activePickField = useSketchEditorStore(s => s.activePickField)
  const setActivePickField = useSketchEditorStore(s => s.setActivePickField)
  // This feature renders a variable set of pick chips depending on `mode`, so a
  // single observer is keyed on the central field and dispatches to whichever
  // plane-definition field is active (one hook call, stable across renders).
  const pickingField = activePickField?.featureId === fid ? activePickField.field : null

  usePickField(fid, pickingField ?? '', (selectionId) => {
    const value = emitAbsoluteSelectionQuery(selectionId)
    onMutation({ type: 'set_plane_definition_field', featureId: fid, field: pickingField!, value })
  }, {
    features,
    // A re-click toggles the picked value out of the selection; clearing the
    // field is the matching mutation. `pickingField` is non-null whenever the
    // hook is picking, which is the only state it calls this from.
    onUnpick: () => onMutation({ type: 'set_plane_definition_field', featureId: fid, field: pickingField!, value: '' }),
  })

  const pickChip = (field: string, _kind: 'plane' | 'point' | 'line', value: string | undefined) => {
    const isPicking = pickingField === field
    return (
      <PickChip
        values={value && value !== 'None' ? [value] : []}
        isPicking={isPicking}
        onActivate={() => setActivePickField(isPicking ? null : { featureId: fid, field })}
        onRemove={() => onMutation({ type: 'set_plane_definition_field', featureId: fid, field, value: '' })}
        emptyText={PLANE_PICK_PLACEHOLDERS[field]}
        features={features}
        partLabels={partLabels}
      />
    )
  }
  const numField = (field: 'offset' | 'angle' | 'rotation' | 'rotation_angle', label: string, quantity: Quantity, defaultVal: number) => (
    <div className="feature-field-row">
      <span className="feature-field-label">{label}</span>
      <ExpressionInput
        value={def[field] ?? defaultVal}
        ariaLabel={label}
        quantity={quantity}
        lengthUnit={lengthUnit}
        context={variables}
        laterVariables={laterVariables}
        onChange={(v) => {
          if (v !== null) onMutation({ type: 'set_plane_definition_field', featureId: fid, field, value: v })
        }}
      />
    </div>
  )

  return (
    <div className="plane-editor">
      <div className="feature-field-row">
        <span className="feature-field-label">Type</span>
        <SelectMenu
          label="Type"
          value={mode}
          options={[
            { value: 'offset', label: 'Offset from plane' },
            { value: 'mid_plane', label: 'Mid plane' },
            { value: 'plane_point', label: 'Plane through point' },
            { value: 'three_point', label: 'Three-point plane' },
            { value: 'line_angle', label: 'Rotate on line' },
            { value: 'edge_point', label: 'Line and point' },
            { value: 'on_face', label: 'On face' },
            { value: 'origin_rotation', label: 'Origin and rotation' },
          ]}
          onChange={(value) => onMutation({ type: 'set_plane_definition_field', featureId: fid, field: 'mode', value })}
        />
      </div>
      {mode === 'offset' && (
        <>
          <div className="feature-field-row feature-field-row--stacked">
            <span className="feature-field-label">Plane</span>
            {pickChip('plane', 'plane', def.plane)}
          </div>
          {numField('offset', 'Offset', 'length', 0)}
        </>
      )}
      {mode === 'mid_plane' && (
        <>
          {/* The two refs are interchangeable in meaning, so the rows are the
              only place that says which chip answers which field. */}
          <div className="feature-field-row feature-field-row--stacked">
            <span className="feature-field-label">Plane</span>
            {pickChip('plane', 'plane', def.plane)}
          </div>
          <div className="feature-field-row feature-field-row--stacked">
            <span className="feature-field-label">Second plane</span>
            {pickChip('plane2', 'plane', def.plane2)}
          </div>
        </>
      )}
      {mode === 'plane_point' && (
        <>
          <div className="feature-field-row feature-field-row--stacked">
            <span className="feature-field-label">Plane</span>
            {pickChip('plane', 'plane', def.plane)}
          </div>
          <div className="feature-field-row feature-field-row--stacked">
            <span className="feature-field-label">Point</span>
            {pickChip('point', 'point', def.point)}
          </div>
        </>
      )}
      {mode === 'three_point' && (['p1', 'p2', 'p3'] as const).map((field, i) => (
        <div key={field} className="feature-field-row feature-field-row--stacked">
          <span className="feature-field-label">P{i + 1}</span>
          {pickChip(field, 'point', def[field])}
        </div>
      ))}
      {mode === 'line_angle' && (
        <>
          <div className="feature-field-row feature-field-row--stacked">
            <span className="feature-field-label">Line</span>
            {pickChip('line', 'line', def.line)}
          </div>
          {numField('angle', 'Angle', 'angle', 0)}
        </>
      )}
      {mode === 'edge_point' && (
        <>
          <div className="feature-field-row feature-field-row--stacked">
            <span className="feature-field-label">Line</span>
            {pickChip('edge', 'line', def.edge)}
          </div>
          <div className="feature-field-row feature-field-row--stacked">
            <span className="feature-field-label">Point</span>
            {pickChip('point', 'point', def.point)}
          </div>
        </>
      )}
      {mode === 'on_face' && (
        <div className="feature-field-row feature-field-row--stacked">
          <span className="feature-field-label">Face</span>
          {pickChip('face', 'plane', def.face)}
        </div>
      )}
      {mode === 'origin_rotation' && (
        <>
          <div className="feature-field-row feature-field-row--stacked">
            <span className="feature-field-label">Origin</span>
            {/* The chip edits the ref spelling; a vector origin authored through
                drive has no chip to show. */}
            {pickChip('origin', 'point', typeof def.origin === 'string' ? def.origin : undefined)}
          </div>
          {/* The setter is scalar-only, so the UI offers the three axis letters;
              a vector axis authored through drive stays untouched. An unset (or
              vector) axis shows the empty placeholder rather than a letter the
              document does not hold, so picking any letter is a real change. */}
          <div className="feature-field-row">
            <span className="feature-field-label">Axis</span>
            <SelectMenu
              label="Axis"
              value={['x', 'y', 'z'].includes(String(def.rotation_axis ?? '')) ? String(def.rotation_axis) : ''}
              options={[
                { value: '', label: Array.isArray(def.rotation_axis) ? 'vector' : 'axis', disabled: true },
                { value: 'x', label: 'X' },
                { value: 'y', label: 'Y' },
                { value: 'z', label: 'Z' },
              ]}
              onChange={(value) => onMutation({ type: 'set_plane_definition_field', featureId: fid, field: 'rotation_axis', value })}
            />
          </div>
          {numField('rotation_angle', 'Angle', 'angle', 0)}
        </>
      )}
      {numField('rotation', 'Rotation', 'angle', 0)}
    </div>
  )
}
