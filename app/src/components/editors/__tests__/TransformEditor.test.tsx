// The transform's body pick is a LIST: one transform moves every picked body
// equally. This covers the editor half of that -- the chip collects picks
// instead of replacing them, and it writes each ref verbatim, the same contract
// DeleteBodyEditor.test.tsx pins for the other plural body field.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent, act, screen, cleanup } from '@testing-library/react'
import { FeatureEditor } from '@/components/editors/FeatureEditor'
import { TRANSFORM_SCHEMA } from '@/components/editors/featureEditorSchemas'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import type { PartFeature } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'

const PICK_PARTS = {
  body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [] },
  body_ex2: { id: 'body_ex2', created_by: 'ex2', modified_by: [] },
}

function makeFeature(parts: string[] = []): PartFeature {
  return {
    id: 'tr1',
    kind: 'transform',
    label: 'Transform',
    transform: { bodies: parts, operation: 'new', translation: [0, 0, 0], rotation_angle: 0, scale: 1 },
  }
}

/** Simulate the viewport click path: every pick lands in normalSelection. */
function pick(selectionId: string) {
  act(() => { useSketchEditorStore.getState().toggleNormalSelection(selectionId) })
}

/** The bodies chip is the first pick chip in the transform editor. */
function partsChip(): Element {
  return document.querySelector('.feature-pick-chip')!
}

beforeEach(() => {
  useEditorState.setState({
    normalSelection: new Set(),
    chipOwnedSelection: new Set(),
    activePickField: null,
    modeStack: [],
  })
  // A body pick resolves against the pick layer, which is where a part field
  // learns which body the picked face belongs to.
  usePartEditorStore.setState({ pickParts: PICK_PARTS })
})

describe('TransformEditor (via FeatureEditor)', () => {
  it('renders one chip item per picked body', () => {
    render(<FeatureEditor feature={makeFeature(['@body_ex1', '@body_ex2'])} onMutation={vi.fn()} schema={TRANSFORM_SCHEMA} />)
    const chips = [...document.querySelectorAll('.feature-pick-chip-item-text')]
    expect(chips.map(c => c.textContent)).toEqual(['@body_ex1', '@body_ex2'])
  })

  it('picking a body emits add_transform_body and keeps the field armed', () => {
    const onMutation = vi.fn()
    render(<FeatureEditor feature={makeFeature()} onMutation={onMutation} schema={TRANSFORM_SCHEMA} />)
    fireEvent.click(partsChip())
    pick('@body_ex1')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'add_transform_body', featureId: 'tr1', bodyQuery: '@body_ex1',
    })
    // multi: the chip stays armed so the next body can be picked without re-arming.
    expect(useSketchEditorStore.getState().activePickField).toEqual({ featureId: 'tr1', field: 'bodies', multi: true, names: 'body' })
  })

  it('collects a second pick instead of replacing the first', () => {
    const onMutation = vi.fn()
    // The doc mutation is external to the editor, so re-render with the value the
    // first pick would have written and confirm the second pick still appends.
    const { rerender } = render(
      <FeatureEditor feature={makeFeature()} onMutation={onMutation} schema={TRANSFORM_SCHEMA} />,
    )
    fireEvent.click(partsChip())
    pick('@body_ex1')
    rerender(<FeatureEditor feature={makeFeature(['@body_ex1'])} onMutation={onMutation} schema={TRANSFORM_SCHEMA} />)
    pick('@body_ex2')
    expect(onMutation).toHaveBeenLastCalledWith({
      type: 'add_transform_body', featureId: 'tr1', bodyQuery: '@body_ex2',
    })
    expect(onMutation).toHaveBeenCalledTimes(2)
  })

  it('remove button emits remove_transform_body for that index', () => {
    const onMutation = vi.fn()
    render(<FeatureEditor feature={makeFeature(['@body_ex1', '@body_ex2'])} onMutation={onMutation} schema={TRANSFORM_SCHEMA} />)
    fireEvent.click(document.querySelectorAll('.feature-pick-chip-item-remove')[1])
    expect(onMutation).toHaveBeenCalledWith({ type: 'remove_transform_body', featureId: 'tr1', index: 1 })
  })

  it('re-picking an already-picked body removes it again', () => {
    const onMutation = vi.fn()
    render(<FeatureEditor feature={makeFeature(['@body_ex1'])} onMutation={onMutation} schema={TRANSFORM_SCHEMA} />)
    fireEvent.click(partsChip())
    // Arming syncs the chip's values into the selection; toggling one back off is
    // the viewport re-click.
    pick('@body_ex1')
    expect(onMutation).toHaveBeenCalledWith({ type: 'remove_transform_body', featureId: 'tr1', index: 0 })
  })

  it('renders a legacy singular-body feature and picking still emits add_transform_body', () => {
    // A pre-pluralization doc carries `transform: { body: ... }` with no
    // `bodies`. The chip renders empty (the missing list reads as []), the
    // editor renders without crashing, and a pick still arms + emits the add.
    const onMutation = vi.fn()
    const legacy = {
      id: 'tr1', kind: 'transform', label: 'Transform',
      transform: { body: '@body_ex1', operation: 'new', translation: [0, 0, 0], rotation_angle: 0, scale: 1 },
    } as unknown as PartFeature
    render(<FeatureEditor feature={legacy} onMutation={onMutation} schema={TRANSFORM_SCHEMA} />)
    const chips = [...document.querySelectorAll('.feature-pick-chip-item-text')]
    expect(chips).toHaveLength(0)

    fireEvent.click(partsChip())
    pick('@body_ex2')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'add_transform_body', featureId: 'tr1', bodyQuery: '@body_ex2',
    })
  })

  it('stores a picked ref verbatim, never narrowed to one body', () => {
    // Same reason DELETE_BODY_SCHEMA's field carries no transform: `@ex1` here
    // means EVERY body that feature made, and `resolvePartPickRef` would coerce
    // it to `@body_ex1`, moving the first split sibling and leaving the rest.
    const onMutation = vi.fn()
    for (const picked of ['@ex1', '@body_ex1/face/0', '?9;@body_ex1:face']) {
      onMutation.mockClear()
      const { unmount } = render(
        <FeatureEditor feature={makeFeature()} onMutation={onMutation} schema={TRANSFORM_SCHEMA} />,
      )
      fireEvent.click(partsChip())
      pick(picked)
      expect(onMutation, picked).toHaveBeenCalledWith({
        type: 'add_transform_body', featureId: 'tr1', bodyQuery: picked,
      })
      unmount()
      act(() => { useEditorState.setState({
    normalSelection: new Set(),
    chipOwnedSelection: new Set(),
    activePickField: null,
    modeStack: [],
  }) })
    }
  })

  // Commit a value into the number field whose accessible name is `name`: the
  // label plus the unit the box states.
  function editField(name: string, text: string) {
    const input = screen.getByLabelText(name)
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: text } })
    fireEvent.blur(input)
  }

  it('editing Z on a translation-less def persists a dense [0,0,vZ] triple', () => {
    // Hand-authored/legacy defs can lack the translation triple entirely;
    // splicing slot 2 into [] would persist [null,null,vZ] while the UI shows
    // 0 for the absent slots, and the kernel NaN-poisons on those nulls.
    const onMutation = vi.fn()
    const bare = {
      id: 'tr1', kind: 'transform', label: 'Transform',
      transform: { bodies: [], operation: 'new', rotation_angle: 0, scale: 1 },
    } as unknown as PartFeature
    render(<FeatureEditor feature={bare} onMutation={onMutation} schema={TRANSFORM_SCHEMA} />)
    editField('Z, millimetres', '5')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_transform_field', featureId: 'tr1', field: 'translation', value: [0, 0, 5],
    })
  })

  it('grows a short one-slot translation triple to dense length when editing Z', () => {
    // Same hazard mid-array: splicing index 2 into [7] would leave a hole at
    // slot 1; padding from the row default keeps the persisted triple dense.
    const onMutation = vi.fn()
    const short = {
      id: 'tr1', kind: 'transform', label: 'Transform',
      transform: { bodies: [], operation: 'new', translation: [7], rotation_angle: 0, scale: 1 },
    } as unknown as PartFeature
    render(<FeatureEditor feature={short} onMutation={onMutation} schema={TRANSFORM_SCHEMA} />)
    editField('Z, millimetres', '5')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_transform_field', featureId: 'tr1', field: 'translation', value: [7, 0, 5],
    })
  })

  it('editing Euler Y writes a dense rotation_euler triple', () => {
    const onMutation = vi.fn()
    render(<FeatureEditor feature={makeFeature()} onMutation={onMutation} schema={TRANSFORM_SCHEMA} />)
    editField('Euler Y, degrees', '20')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_transform_field', featureId: 'tr1', field: 'rotation_euler', value: [0, 20, 0],
    })
  })

  it('editing Euler Z keeps the existing angles', () => {
    const onMutation = vi.fn()
    const withEuler = {
      id: 'tr1', kind: 'transform', label: 'Transform',
      transform: { bodies: [], operation: 'new', rotation_euler: [10, 20, 300], scale: 1 },
    } as unknown as PartFeature
    render(<FeatureEditor feature={withEuler} onMutation={onMutation} schema={TRANSFORM_SCHEMA} />)
    editField('Euler Z, degrees', '45')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_transform_field', featureId: 'tr1', field: 'rotation_euler', value: [10, 20, 45],
    })
  })
})

describe('TransformEditor translation kinds', () => {
  const labels = () => [...document.querySelectorAll('.feature-field-label')].map(node => node.textContent)

  it('offers the four translation kinds, defaulting to manual', () => {
    render(<FeatureEditor feature={makeFeature()} onMutation={vi.fn()} schema={TRANSFORM_SCHEMA} />)
    const kind = TRANSFORM_SCHEMA.fields.find(field => field.key === 'kind')
    expect(kind?.type).toBe('select')
    if (kind?.type !== 'select') throw new Error('kind must be a select')
    expect(kind.options.map(option => option.value))
      .toEqual(['manual', 'target', 'direction_distance', 'directive_length'])
    expect(kind.default).toBe('manual')
    expect(screen.getByRole('combobox', { name: 'Translation' })).toHaveTextContent('Manual')
    expect(labels()).toContain('X')
    expect(labels()).not.toContain('Reference point')
    expect(labels()).not.toContain('Distance')
  })

  it('normalizes the legacy pair to target for display without writing it back', () => {
    const legacy = {
      bodies: [], operation: 'new', translation_from: '@a', translation_to: '@b',
    }
    expect(TRANSFORM_SCHEMA.normalize!(legacy).kind).toBe('target')
    expect(TRANSFORM_SCHEMA.normalize!(legacy)).not.toBe(legacy)
    expect('kind' in legacy).toBe(false)
    expect(TRANSFORM_SCHEMA.normalize!({ bodies: [], translation_from: '@a' }).kind).toBe('manual')
  })

  it('shows only the active kind rows while keeping rotation and scale', () => {
    const feature = (kind: string) => ({
      id: 'tr1', kind: 'transform', label: 'Transform',
      transform: { bodies: [], operation: 'new', kind },
    }) as unknown as PartFeature
    const { unmount } = render(<FeatureEditor feature={feature('target')} onMutation={vi.fn()} schema={TRANSFORM_SCHEMA} />)
    expect(labels()).toContain('Reference point')
    expect(labels()).toContain('Target point')
    expect(labels()).not.toContain('X')
    expect(labels()).not.toContain('Direction')
    expect(labels()).toContain('Angle')
    expect(labels()).toContain('Factor')
    unmount()

    const distanceView = render(
      <FeatureEditor feature={feature('direction_distance')} onMutation={vi.fn()} schema={TRANSFORM_SCHEMA} />,
    )
    expect(labels()).toContain('Direction')
    expect(labels()).toContain('Distance')
    expect(labels()).toContain('Invert')
    expect(labels()).not.toContain('Reference point')
    distanceView.unmount()

    render(<FeatureEditor feature={feature('directive_length')} onMutation={vi.fn()} schema={TRANSFORM_SCHEMA} />)
    expect(labels()).toContain('Direction')
    expect(labels()).toContain('Invert')
    expect(labels()).not.toContain('Distance')
    expect(labels()).not.toContain('X')
  })

  it('switching the kind writes set_transform_field kind', () => {
    const onMutation = vi.fn()
    render(<FeatureEditor feature={makeFeature()} onMutation={onMutation} schema={TRANSFORM_SCHEMA} />)
    fireEvent.click(screen.getByRole('combobox', { name: 'Translation' }))
    fireEvent.click(screen.getByRole('option', { name: 'Target' }))
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_transform_field', featureId: 'tr1', field: 'kind', value: 'target',
    })
  })

  it('picks the target reference point at its own field and refuses non-points', () => {
    const onMutation = vi.fn()
    const targetFeature = {
      id: 'tr1', kind: 'transform', label: 'Transform',
      transform: { bodies: [], operation: 'new', kind: 'target' },
    } as unknown as PartFeature
    const features: PartFeature[] = [
      { id: 'sk1', kind: 'sketch', label: 'Sketch 1', entities: [], initial: {} },
    ] as unknown as PartFeature[]
    render(
      <FeatureEditor feature={targetFeature} onMutation={onMutation} features={features} schema={TRANSFORM_SCHEMA} />,
    )
    const row = [...document.querySelectorAll<HTMLElement>('.feature-field-row')]
      .find(element => element.querySelector('.feature-field-label')?.textContent === 'Reference point')!
    fireEvent.click(row.querySelector<HTMLElement>('.feature-pick-chip')!)
    pick('@builtin_origin')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_transform_field', featureId: 'tr1', field: 'translation_from', value: '@builtin_origin',
    })

    const reference = TRANSFORM_SCHEMA.fields.find(field => field.key === 'translation_from')
    const target = TRANSFORM_SCHEMA.fields.find(field => field.key === 'translation_to')
    if (reference?.type !== 'pick' || target?.type !== 'pick') throw new Error('target fields must be picks')
    expect(reference.validatePick!('@builtin_origin', features)).toBeNull()
    expect(reference.validatePick!('@sk1', features)).toContain('is a whole sketch')
    expect(reference.validatePick!('@sk1', features)).toContain('pick one of its points')
    const planeRefusal = target.validatePick!('@builtin_plane_top', features)
    expect(planeRefusal).toContain('is a plane, not a point')
    expect(planeRefusal).not.toContain('whole sketch')
  })

  it('authors kind target beside a ref edit on an unkinded legacy pair and clears one end safely', () => {
    const legacyFeature = {
      id: 'tr1', kind: 'transform', label: 'Transform',
      transform: { bodies: ['body_ex1'], translation_from: '@a', translation_to: '@b' },
    } as unknown as PartFeature
    const onMutation = vi.fn()
    const onMutationBatch = vi.fn()
    render(
      <FeatureEditor
        feature={legacyFeature}
        onMutation={onMutation}
        onMutationBatch={onMutationBatch}
        schema={TRANSFORM_SCHEMA}
      />,
    )
    const targetRow = [...document.querySelectorAll<HTMLElement>('.feature-field-row')]
      .find(element => element.querySelector('.feature-field-label')?.textContent === 'Target point')!
    fireEvent.click(targetRow.querySelector<HTMLElement>('.feature-pick-chip')!)
    const pointSite = '?9,5;@body_ex1@u|v1:vertex'
    pick(pointSite)
    expect(onMutationBatch).toHaveBeenCalledWith([
      { type: 'set_transform_field', featureId: 'tr1', field: 'kind', value: 'target' },
      { type: 'set_transform_field', featureId: 'tr1', field: 'translation_to', value: pointSite },
    ])

    cleanup()
    onMutationBatch.mockClear()
    render(
      <FeatureEditor
        feature={legacyFeature}
        onMutation={onMutation}
        onMutationBatch={onMutationBatch}
        schema={TRANSFORM_SCHEMA}
      />,
    )
    const referenceRow = [...document.querySelectorAll<HTMLElement>('.feature-field-row')]
      .find(element => element.querySelector('.feature-field-label')?.textContent === 'Reference point')!
    fireEvent.click(referenceRow.querySelector<HTMLElement>('.feature-pick-chip-item-remove')!)
    expect(onMutationBatch).toHaveBeenCalledWith([
      { type: 'set_transform_field', featureId: 'tr1', field: 'kind', value: 'target' },
      { type: 'set_transform_field', featureId: 'tr1', field: 'translation_from', value: '' },
    ])
  })

  it('validates the direction pick by the kind', () => {
    const direction = TRANSFORM_SCHEMA.fields.find(field => field.key === 'direction_query')
    if (direction?.type !== 'pick') throw new Error('direction_query must be a pick')
    expect(direction.validatePick!('face:ex1:?4;@ex1:flatface', [], { kind: 'direction_distance' }))
      .toBeNull()
    expect(direction.validatePick!('face:ex1:?4;@ex1:flatface', [], { kind: 'directive_length' }))
      .toContain('needs a pick with a length')
    expect(direction.validatePick!('edge:ex1:?4;@ex1:straightedge', [], { kind: 'directive_length' }))
      .toBeNull()
    const distance = TRANSFORM_SCHEMA.fields.find(field => field.key === 'distance')
    if (distance?.type !== 'number') throw new Error('distance must be a number field')
    expect(distance.validate!(-1)).toContain('0 or more')
    expect(distance.validate!(0)).toBeNull()
  })
})
