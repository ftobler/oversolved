// The instance pattern's Points picker: one multi pick after the source rows,
// no target-form select and no separate sketch field. A sketch row is a target
// that expands to its points, and a picked vertex joins the same list.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent, act, cleanup, screen } from '@testing-library/react'
import { ToastProvider } from '@/contexts/ToastContext'
import { makeAncestryQuery } from '@/kernel/query'
import { FeatureEditor } from '@/components/editors/FeatureEditor'
import {
  CIRCULAR_PATTERN_SCHEMA, CURVE_PATTERN_SCHEMA, INSTANCE_PATTERN_SCHEMA, LINEAR_PATTERN_SCHEMA,
  PATTERN_SOURCE_FIELDS,
} from '@/components/editors/featureEditorSchemas'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import type { PartFeature, PartResult } from '@/types/cad'
import type { PickFieldDef, SelectFieldDef } from '@/components/editors/widgets/fieldTypes'

const FEATURES: PartFeature[] = [
  { id: 'ex1', kind: 'extrude', label: 'Extrude 1', extrude: { sketch: [], distance: 1 } },
  {
    id: 'sk1', kind: 'sketch', label: 'Sketch 1',
    entities: [
      { id: 'p1', kind: 'point' },
      { id: 'l1', kind: 'line' },
      { id: 'c1', kind: 'circle' },
      { id: 'p2', kind: 'point' },
      { id: 'p3', kind: 'point', construction: true },
    ],
    initial: {},
  },
  { id: 'ip1', kind: 'instance_pattern', label: 'Instance Pattern', instance_pattern: {} },
] as unknown as PartFeature[]

function makeFeature(over: Record<string, unknown> = {}): PartFeature {
  return {
    id: 'ip1',
    kind: 'instance_pattern',
    label: 'Instance Pattern',
    instance_pattern: { subject: 'body', source_body: '@body_ex1', ...over },
  } as unknown as PartFeature
}

function renderEditor(feature: PartFeature, onMutation = vi.fn()) {
  render(
    <FeatureEditor
      feature={feature}
      onMutation={onMutation}
      features={FEATURES}
      schema={INSTANCE_PATTERN_SCHEMA}
    />,
  )
  return onMutation
}

const labelsNow = () => [...document.querySelectorAll('.feature-field-label')].map((n) => n.textContent)

function pointsChip(): HTMLElement {
  const row = [...document.querySelectorAll<HTMLElement>('.feature-field-row')]
    .find(r => r.querySelector('.feature-field-label')?.textContent === 'Points')
  if (row === undefined) throw new Error('no Points row')
  return row.querySelector<HTMLElement>('.feature-pick-chip') as HTMLElement
}

/** A tree row click lands in normalSelection; the armed field consumes it. */
function pick(selectionId: string): void {
  act(() => { useSketchEditorStore.setState({ normalSelection: new Set([selectionId]) }) })
}

beforeEach(() => {
  cleanup()
  useSketchEditorStore.setState({
    normalSelection: new Set(),
    chipOwnedSelection: new Set(),
    activePickField: null,
    modeStack: [],
  })
})

describe('INSTANCE_PATTERN_SCHEMA picks points', () => {
  it('offers one target pick after the source rows, with no form select and no sketch field', () => {
    const targetFields = INSTANCE_PATTERN_SCHEMA.fields.filter((f) => f.key === 'targets')
    expect(targetFields).toHaveLength(1)
    const points = targetFields[0] as PickFieldDef
    expect(points.type).toBe('pick')
    expect(points.label).toBe('Points')
    expect(points.multi).toBe(true)
    expect(points.addMutationType).toBe('add_instance_pattern_target')
    expect(points.addValueKey).toBe('targetQuery')
    expect(points.removeMutationType).toBe('remove_instance_pattern_target')
    expect(points.emptyText).toBe('(pick points)')
    const reference = INSTANCE_PATTERN_SCHEMA.fields.find((f) => f.key === 'reference') as PickFieldDef
    expect(reference.emptyText).toBe('(origin)')
    expect(reference.hint).toBeUndefined()
    // The retired form switch and its sketch row are gone.
    expect(INSTANCE_PATTERN_SCHEMA.fields.some((f) => f.key === 'sketch')).toBe(false)
    expect(INSTANCE_PATTERN_SCHEMA.fields.some((f) => f.type === 'select' && f.key === 'targets')).toBe(false)
    // Operation and the two body target rows sit between the shared source
    // rows and the points picker.
    expect(PATTERN_SOURCE_FIELDS.some((f) => f.key === 'operation')).toBe(false)
    expect(PATTERN_SOURCE_FIELDS.some((f) => f.key === 'target_body' && f.type === 'pick'
      && (f as PickFieldDef).label === 'Target part'
      && f.showWhen?.({ subject: 'feature' }) === true)).toBe(true)
    expect(INSTANCE_PATTERN_SCHEMA.fields[PATTERN_SOURCE_FIELDS.length]?.key).toBe('operation')
    expect(INSTANCE_PATTERN_SCHEMA.fields[PATTERN_SOURCE_FIELDS.length + 1]?.key).toBe('target_body')
    expect(INSTANCE_PATTERN_SCHEMA.fields[PATTERN_SOURCE_FIELDS.length + 2]?.key).toBe('target_body')
    expect(INSTANCE_PATTERN_SCHEMA.fields[PATTERN_SOURCE_FIELDS.length + 3]?.key).toBe('targets')
  })

  it('offers a segmented Add/Cut/New Operation on the instance pattern only', () => {
    const operation = INSTANCE_PATTERN_SCHEMA.fields.find((f) => f.key === 'operation') as SelectFieldDef
    expect(operation.type).toBe('select')
    expect(operation.presentation).toBe('segmented')
    expect(operation.default).toBe('add')
    expect(operation.options.map((o) => [o.value, o.label])).toEqual([
      ['add', 'Add'], ['cut', 'Cut'], ['new', 'New'],
    ])
    for (const schema of [LINEAR_PATTERN_SCHEMA, CIRCULAR_PATTERN_SCHEMA, CURVE_PATTERN_SCHEMA]) {
      const plain = schema.fields.find((f) => f.key === 'operation') as SelectFieldDef
      expect(plain.presentation).toBeUndefined()
      expect(plain.options.map((o) => o.value)).toEqual(['add', 'new'])
    }
  })

  it('shows the Cut Target part row only for a body cut, required-looking and picked into target_body', () => {
    const rowAt = (i: number) => INSTANCE_PATTERN_SCHEMA.fields[PATTERN_SOURCE_FIELDS.length + i] as PickFieldDef
    const cutRow = rowAt(2)
    expect(cutRow.type).toBe('pick')
    expect(cutRow.label).toBe('Target part')
    expect(cutRow.emptyText).toBe('(pick target part)')
    expect(cutRow.showWhen?.({ subject: 'body', operation: 'cut' })).toBe(true)
    expect(cutRow.showWhen?.({ subject: 'body', operation: 'add' })).toBe(false)
    expect(cutRow.showWhen?.({ subject: 'body', operation: 'new' })).toBe(false)
    expect(cutRow.showWhen?.({ subject: 'feature', operation: 'cut' })).toBe(false)

    renderEditor(makeFeature({ operation: 'cut' }))
    const labels = labelsNow()
    expect(labels).toContain('Target part')
    expect(labels).not.toContain('Merge target')
    cleanup()
    renderEditor(makeFeature({ operation: 'add' }))
    expect(labelsNow()).toContain('Merge target')
    expect(labelsNow()).not.toContain('Target part')
  })

  it('switches Add to Cut with a target present and the Target part row writes target_body', () => {
    const parts: Record<string, PartResult> = {
      body_tgt: { id: 'body_tgt', created_by: 'ex1', modified_by: [] },
    }
    usePartEditorStore.setState({ pickParts: parts, parts })
    const onMutation = vi.fn()
    const props = (feature: PartFeature, mutate = onMutation) => ({
      feature, onMutation: mutate, features: FEATURES, schema: INSTANCE_PATTERN_SCHEMA,
    })
    const view = render(<FeatureEditor
      {...props(makeFeature({ operation: 'add', target_body: '@body_tgt' }))}
    />)
    expect(labelsNow()).toContain('Merge target')
    fireEvent.click(screen.getByRole('button', { name: 'Cut' }))
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_instance_pattern_field', featureId: 'ip1', field: 'operation', value: 'cut',
    })

    const onCutMutation = vi.fn()
    view.rerender(<FeatureEditor
      {...props(makeFeature({ operation: 'cut', target_body: '@body_tgt' }), onCutMutation)}
    />)
    const labels = labelsNow()
    expect(labels).toContain('Target part')
    expect(labels).not.toContain('Merge target')
    const targetRow = [...document.querySelectorAll<HTMLElement>('.feature-field-row')]
      .find((row) => row.querySelector('.feature-field-label')?.textContent === 'Target part')!
    const chip = targetRow.querySelector<HTMLElement>('.feature-pick-chip')!
    fireEvent.click(chip.querySelector('.feature-pick-chip-item-remove')!)
    expect(onCutMutation).toHaveBeenCalledWith({
      type: 'set_instance_pattern_field', featureId: 'ip1', field: 'target_body', value: '',
    })

    // Clearing the chip armed its field; reset the transient pick state before
    // testing a fresh pick on the same row.
    act(() => {
      useSketchEditorStore.setState({
        normalSelection: new Set(), chipOwnedSelection: new Set(), activePickField: null, modeStack: [],
      })
    })
    const onPick = vi.fn()
    view.rerender(<FeatureEditor
      {...props(makeFeature({ operation: 'cut', target_body: '' }), onPick)}
    />)
    const pickRow = [...document.querySelectorAll<HTMLElement>('.feature-field-row')]
      .find((row) => row.querySelector('.feature-field-label')?.textContent === 'Target part')!
    fireEvent.click(pickRow.querySelector<HTMLElement>('.feature-pick-chip')!)
    act(() => { useSketchEditorStore.getState().setNormalSelection(new Set(['@body_tgt'])) })
    expect(onPick).toHaveBeenCalledWith({
      type: 'set_instance_pattern_field', featureId: 'ip1', field: 'target_body', value: '@body_tgt',
    })
    act(() => { usePartEditorStore.setState({ pickParts: {}, parts: {} }) })
  })

  it('shows Skip Instances with no hint under it', () => {
    const skip = INSTANCE_PATTERN_SCHEMA.fields.find((f) => f.key === 'skip')!
    expect('hint' in skip).toBe(false)
  })

  it('labels the one pick Points and drops the old Targets select from the form', () => {
    renderEditor(makeFeature())
    const labels = labelsNow()
    expect(labels).toContain('Points')
    expect(labels).not.toContain('Targets')
    expect(labels).not.toContain('Sketch')
    expect(labels).toContain('Flip normal')
    expect(labels).not.toContain('Reverse normal')
  })

  it('shows Delete original only for a body subject with operation new', () => {
    renderEditor(makeFeature({ operation: 'new' }))
    expect(labelsNow()).toContain('Delete original')
    cleanup()
    renderEditor(makeFeature({ operation: 'add' }))
    expect(labelsNow()).not.toContain('Delete original')
    cleanup()
    renderEditor(makeFeature({ operation: 'cut' }))
    expect(labelsNow()).not.toContain('Delete original')
    cleanup()
    renderEditor(makeFeature({ subject: 'feature', operation: 'new' }))
    expect(labelsNow()).not.toContain('Delete original')
  })

  it('dispatches the Delete original checkbox through the field setter', () => {
    const onMutation = renderEditor(makeFeature({ operation: 'new' }))
    const checkbox = screen.getByLabelText('Delete original') as HTMLInputElement
    fireEvent.click(checkbox)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_instance_pattern_field', featureId: 'ip1', field: 'delete_original', value: true,
    })
  })

  it('dispatches a sketch row as one target ref', () => {
    const onMutation = renderEditor(makeFeature())
    fireEvent.click(pointsChip())
    pick('@sk1')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'add_instance_pattern_target', featureId: 'ip1', targetQuery: '@sk1',
    })
  })

  it('dispatches a vertex pick to the same list, with no mode switch', () => {
    const onMutation = renderEditor(makeFeature())
    fireEvent.click(pointsChip())
    pick('?@body_ex1@u|v1:vertex')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'add_instance_pattern_target', featureId: 'ip1', targetQuery: '?@body_ex1@u|v1:vertex',
    })
  })

  it('shows a stored sketch row as its label and a sketch point as its entity', () => {
    renderEditor(makeFeature({ targets: ['@sk1', 'entity:sk1:p1'] }))
    const chip = pointsChip()
    const chips = [...chip.querySelectorAll('.feature-pick-chip-item-text')].map((n) => n.textContent)
    expect(chips).toEqual(['Sketch 1', 'Entity of Sketch 1'])
  })

  it('accepts the four point ref kinds and refuses non-points at the pick rule', () => {
    const points = INSTANCE_PATTERN_SCHEMA.fields.find((f) => f.key === 'targets') as PickFieldDef
    const reference = INSTANCE_PATTERN_SCHEMA.fields.find((f) => f.key === 'reference') as PickFieldDef
    expect(points.validatePick!('@sk1', FEATURES)).toBeNull()
    expect(points.validatePick!('@sk1/l1/end', FEATURES)).toBeNull()
    expect(points.validatePick!('vertex:sk1:p1:xy', FEATURES)).toBeNull()
    expect(points.validatePick!('@builtin_origin', FEATURES)).toBeNull()
    expect(points.validatePick!('?9,5;@body_ex1@u|v1:vertex', FEATURES)).toBeNull()
    expect(points.validatePick!('?9,5;@body_ex1@u|v1:flatface', FEATURES)).toBeNull()
    expect(points.validatePick!('@builtin_plane_top', FEATURES)).toContain('is a plane, not a point')
    expect(points.validatePick!('?9,5;@body_ex1@u|v1:face', FEATURES)).toContain('is a face, not a point')
    expect(points.validatePick!('entity:sk1:p1', FEATURES)).toContain('is not a point')
    expect(points.validatePick!('vertex:sk1:p3:xy', FEATURES)).toContain('construction geometry')
    expect(points.validatePick!('@sk1/p1', FEATURES)).toBeNull()
    expect(points.validatePick!('@sk1/l1', FEATURES)).toContain('is not a point')
    expect(points.validatePick!('$sk1', FEATURES)).toBeNull()
    expect(reference.validatePick!('$sk1', FEATURES)).toContain('is a whole sketch')
    expect(reference.validatePick!('@sk1', FEATURES)).toContain('is a whole sketch')
    expect(reference.validatePick!('@sk1', FEATURES)).toContain('pick one of its points')
    expect(reference.validatePick!('@builtin_origin', FEATURES)).toBeNull()
    expect(reference.validatePick!('@sk1/p1/xy', FEATURES)).toBeNull()
    expect(reference.validatePick!('vertex:sk1:p1:xy', FEATURES)).toBeNull()
    expect(reference.validatePick!('?9,5;@body_ex1@u|v1:vertex', FEATURES)).toBeNull()
    expect(reference.validatePick!('?9,5;@body_ex1@u|v1:flatface', FEATURES)).toBeNull()
    expect(reference.validatePick!('@builtin_plane_top', FEATURES)).toContain('is a plane, not a point')
    expect(reference.validatePick!('?9,5;@body_ex1@u|v1:face', FEATURES)).toContain('is a face, not a point')
  })

  it('sets the reference to the explicit origin pick', () => {
    const onMutation = renderEditor(makeFeature({ reference: '@sk1/p1/xy' }))
    const referenceChip = [...document.querySelectorAll<HTMLElement>('.feature-field-row')]
      .find(r => r.querySelector('.feature-field-label')?.textContent === 'Reference')
      ?.querySelector<HTMLElement>('.feature-pick-chip')
    expect(referenceChip).toBeDefined()
    fireEvent.click(referenceChip!)
    pick('@builtin_origin')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_instance_pattern_field', featureId: 'ip1', field: 'reference', value: '@builtin_origin',
    })
  })

  it('accepts a body query that carries sketch lineage ancestry tokens', () => {
    const points = INSTANCE_PATTERN_SCHEMA.fields.find((f) => f.key === 'targets') as PickFieldDef
    const query = makeAncestryQuery(
      ['@u|e_1', '@ex1', '@body_ex1', '@sk1/FTWh'],
      'straightedge',
    )
    expect(points.validatePick!(query, FEATURES)).toBeNull()
    const sketchArea = makeAncestryQuery(['@sk1'], 'flatface')
    expect(points.validatePick!(sketchArea, FEATURES)).toContain('is not a point')
  })

  it('toasts a non-point pick instead of storing it', () => {
    const onMutation = vi.fn()
    render(
      <ToastProvider>
        <FeatureEditor
          feature={makeFeature()}
          onMutation={onMutation}
          features={FEATURES}
          schema={INSTANCE_PATTERN_SCHEMA}
        />
      </ToastProvider>,
    )
    fireEvent.click(pointsChip())
    pick('@builtin_plane_top')
    expect(onMutation).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('is a plane, not a point')
  })
})

