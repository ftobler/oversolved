import { StrictMode } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { FeatureEditor, type FeatureEditorSchema } from '@/components/editors/FeatureEditor'
import { EDITOR_SCHEMAS } from '@/components/editors/featureEditorSchemas'
import { useEditorState } from '@/hooks/useEditorState'
import type { PartFeature } from '@/types/cad'

type SchemaData = Record<string, unknown>

interface HiddenPickCase {
  name: string
  kind: string
  field: string
  label: string
  visible: SchemaData
  hidden: SchemaData
}

const PATTERN_KINDS = ['linear_pattern', 'circular_pattern', 'curve_pattern', 'instance_pattern'] as const

const PATTERN_SOURCE_CASES: HiddenPickCase[] = PATTERN_KINDS.flatMap(kind => [
  {
    name: `${kind} source_body`,
    kind, field: 'source_body', label: 'Part',
    visible: { subject: 'body', operation: 'add' },
    hidden: { subject: 'feature', operation: 'add' },
  },
  {
    name: `${kind} feature source_features`,
    kind, field: 'source_features', label: 'Source Features',
    visible: { subject: 'feature' },
    hidden: { subject: 'body' },
  },
  {
    name: `${kind} feature target_body`,
    kind, field: 'target_body', label: 'Target part',
    visible: { subject: 'feature' },
    hidden: { subject: 'body' },
  },
  {
    name: `${kind} merge target_body`,
    kind, field: 'target_body', label: 'Merge target',
    visible: { subject: 'body', operation: 'add' },
    hidden: { subject: 'body', operation: 'new' },
  },
])

const INSTANCE_CUT_TARGET_CASE: HiddenPickCase = {
  name: 'instance_pattern cut target_body',
  kind: 'instance_pattern', field: 'target_body', label: 'Target part',
  visible: { subject: 'body', operation: 'cut' },
  hidden: { subject: 'body', operation: 'new' },
}

const CASES: HiddenPickCase[] = [
  {
    name: 'extrude up_to',
    kind: 'extrude', field: 'up_to', label: 'Up to',
    visible: { termination: 'up_to' },
    hidden: { termination: 'blind' },
  },
  {
    name: 'extrude merge_target',
    kind: 'extrude', field: 'merge_target', label: 'Merge Target',
    visible: { operation: 'add' },
    hidden: { operation: 'new' },
  },
  {
    name: 'revolve merge_target',
    kind: 'revolve', field: 'merge_target', label: 'Merge Target',
    visible: { operation: 'add' },
    hidden: { operation: 'new' },
  },
  {
    name: 'sweep merge_target',
    kind: 'sweep', field: 'merge_target', label: 'Merge Target',
    visible: { operation: 'add' },
    hidden: { operation: 'new' },
  },
  {
    name: 'wrap merge_target',
    kind: 'wrap', field: 'merge_target', label: 'Merge Target',
    visible: { operation: 'add' },
    hidden: { operation: 'new' },
  },
  {
    name: 'shell source_body',
    kind: 'shell', field: 'source_body', label: 'Part',
    visible: { faces: [] },
    hidden: { faces: ['?f1'] },
  },
  {
    name: 'mirror body',
    kind: 'mirror', field: 'body', label: 'Part',
    visible: { subject: 'body' },
    hidden: { subject: 'feature' },
  },
  {
    name: 'mirror source_features',
    kind: 'mirror', field: 'source_features', label: 'Source Features',
    visible: { subject: 'feature' },
    hidden: { subject: 'body' },
  },
  {
    name: 'mirror target_body',
    kind: 'mirror', field: 'target_body', label: 'Target part',
    visible: { subject: 'feature' },
    hidden: { subject: 'body' },
  },
  {
    name: 'linear_pattern direction_query',
    kind: 'linear_pattern', field: 'direction_query', label: 'Direction',
    visible: { direction_mode: 'direction_distance' },
    hidden: { direction_mode: 'manual' },
  },
  {
    name: 'linear_pattern direction_2_query',
    kind: 'linear_pattern', field: 'direction_2_query', label: 'Direction 2',
    visible: { second_direction: true, direction_2_mode: 'direction_distance' },
    hidden: { second_direction: false },
  },
  {
    name: 'curve_pattern normal_ref',
    kind: 'curve_pattern', field: 'normal_ref', label: 'Normal to',
    visible: { orientation: 'normal_to' },
    hidden: { orientation: 'tangent' },
  },
  {
    name: 'transform translation_from',
    kind: 'transform', field: 'translation_from', label: 'Reference point',
    visible: { kind: 'target' },
    hidden: { kind: 'manual' },
  },
  {
    name: 'transform translation_to',
    kind: 'transform', field: 'translation_to', label: 'Target point',
    visible: { kind: 'target' },
    hidden: { kind: 'manual' },
  },
  {
    name: 'transform direction_query',
    kind: 'transform', field: 'direction_query', label: 'Direction',
    visible: { kind: 'direction_distance' },
    hidden: { kind: 'target' },
  },
  ...PATTERN_SOURCE_CASES,
  INSTANCE_CUT_TARGET_CASE,
]

function schemaFor(kind: string): FeatureEditorSchema {
  const schema = EDITOR_SCHEMAS[kind]
  if (!schema) throw new Error(`no schema for ${kind}`)
  return schema
}

function makeFeature(kind: string, data: SchemaData): PartFeature {
  const schema = schemaFor(kind)
  return {
    id: 'f1',
    kind,
    [schema.subKey]: { ...schema.defaults, ...data },
  } as PartFeature
}

function visibleChip(label: string): HTMLElement {
  const labels = [...document.querySelectorAll('.feature-field-label')]
    .filter(element => element.textContent === label)
  expect(labels, label).toHaveLength(1)
  const row = labels[0].closest('.feature-field-row')
  const chip = row?.querySelector('.feature-pick-chip')
  if (!chip) throw new Error(`no pick chip under ${label}`)
  return chip as HTMLElement
}

beforeEach(() => {
  useEditorState.setState({
    normalSelection: new Set(),
    selectedPicks: new Map(),
    chipOwnedSelection: new Set(),
    activePickField: null,
    modeStack: [],
    drag: null,
    dragPending: null,
    dragStartClient: null,
    dragSnap: null,
    dragCommitted: false,
    alignmentSnapPoint: null,
    alignmentSnapKind: null,
    isPointerDown: false,
    isRotating: false,
  })
})

describe('hidden pick fields disarm', () => {
  it.each(CASES.map(entry => [entry.name, entry] as const))(
    '%s clears the armed field and ignores later viewport clicks',
    (_name, entry) => {
      const schema = schemaFor(entry.kind)
      const onMutation = vi.fn()
      const view = render(
        <FeatureEditor
          feature={makeFeature(entry.kind, entry.visible)}
          onMutation={onMutation}
          schema={schema}
          features={[]}
          partLabels={{}}
        />,
      )
      const chip = visibleChip(entry.label)
      fireEvent.click(chip)
      expect(useEditorState.getState().activePickField).toMatchObject({
        featureId: 'f1', field: entry.field,
      })
      expect(useEditorState.getState().modeStack).toEqual(['pick'])

      act(() => {
        useEditorState.setState({
          drag: { type: 'feature_handle', featureId: 'f1', field: 'distance' } as never,
          dragPending: { type: 'feature_handle', featureId: 'f1', field: 'distance' } as never,
          dragStartClient: [1, 1],
          isPointerDown: true,
        })
      })

      view.rerender(
        <FeatureEditor
          feature={makeFeature(entry.kind, entry.hidden)}
          onMutation={onMutation}
          schema={schema}
          features={[]}
          partLabels={{}}
        />,
      )
      const state = useEditorState.getState()
      expect(state.activePickField).toBeNull()
      expect(state.modeStack).toEqual([])
      expect(state.normalSelection.size).toBe(0)
      expect(state.chipOwnedSelection.size).toBe(0)
      expect(state.drag).toBeNull()
      expect(state.dragPending).toBeNull()
      expect(state.dragStartClient).toBeNull()
      expect(state.isPointerDown).toBe(false)

      act(() => {
        const store = useEditorState.getState()
        store.toggleNormalSelection('@body_ex1')
      })
      expect(onMutation).not.toHaveBeenCalled()
      expect(useEditorState.getState().activePickField).toBeNull()

      view.rerender(
        <FeatureEditor
          feature={makeFeature(entry.kind, entry.visible)}
          onMutation={onMutation}
          schema={schema}
          features={[]}
          partLabels={{}}
        />,
      )
      expect(useEditorState.getState().activePickField).toBeNull()
      expect(visibleChip(entry.label).classList.contains('picking')).toBe(false)
    },
    30_000,
  )

  it('covers every pick field in the schema table that has showWhen', () => {
    const expected = new Set(
      Object.entries(EDITOR_SCHEMAS).flatMap(([kind, schema]) =>
        schema.fields
          .filter(field => field.type === 'pick' && field.showWhen !== undefined)
          .map(field => `${kind}|${field.key}|${field.label}`),
      ),
    )
    const covered = new Set(CASES.map(entry => `${entry.kind}|${entry.field}|${entry.label}`))
    expect([...expected].filter(key => !covered.has(key))).toEqual([])
    expect([...covered].filter(key => !expected.has(key))).toEqual([])
  })

  it('disarms a pick that belonged to the previous feature when the editor changes feature', () => {
    const schema = schemaFor('extrude')
    const onMutation = vi.fn()
    const first: PartFeature = {
      id: 'f1', kind: 'extrude',
      extrude: { sketch: [], distance: 10, direction: 'normal', operation: 'add' },
    } as PartFeature
    const view = render(
      <FeatureEditor
        feature={first}
        onMutation={onMutation}
        schema={schema}
        features={[]}
        partLabels={{}}
      />,
    )
    fireEvent.click(visibleChip('Merge Target'))
    expect(useEditorState.getState().activePickField).toMatchObject({ featureId: 'f1', field: 'merge_target' })

    const second: PartFeature = {
      id: 'f2', kind: 'extrude',
      extrude: { sketch: [], distance: 10, direction: 'normal', operation: 'add' },
    } as PartFeature
    view.rerender(
      <FeatureEditor
        feature={second}
        onMutation={onMutation}
        schema={schema}
        features={[]}
        partLabels={{}}
      />,
    )
    expect(useEditorState.getState().activePickField).toBeNull()
    expect(useEditorState.getState().modeStack).toEqual([])
  })

  it('keeps a pre-armed visible field through a StrictMode mount, then disarms on real unmount', async () => {
    const schema = schemaFor('extrude')
    const feature = makeFeature('extrude', { operation: 'add' })
    act(() => {
      useEditorState.getState().setActivePickField({ featureId: feature.id, field: 'merge_target' })
    })
    const view = render(
      <StrictMode>
        <FeatureEditor
          feature={feature}
          onMutation={vi.fn()}
          schema={schema}
          features={[]}
          partLabels={{}}
        />
      </StrictMode>,
    )
    await Promise.resolve()
    expect(useEditorState.getState().activePickField).toMatchObject({
      featureId: feature.id, field: 'merge_target',
    })
    view.unmount()
    await Promise.resolve()
    expect(useEditorState.getState().activePickField).toBeNull()
  })

  it('never validates a hidden field and still lets visible fields commit', () => {
    const hiddenNumberValidate = vi.fn(() => null)
    const hiddenPickValidate = vi.fn(() => null)
    const schema: FeatureEditorSchema = {
      mutationPrefix: 'set_test',
      subKey: 'test',
      defaults: { mode: 'shown' },
      fields: [
        { type: 'select', key: 'mode', label: 'Mode',
          options: [{ value: 'shown', label: 'Shown' }, { value: 'hidden', label: 'Hidden' }] },
        { type: 'number', key: 'hidden_number', label: 'Hidden number', quantity: 'none',
          showWhen: d => d.mode === 'hidden', validate: hiddenNumberValidate },
        { type: 'pick', key: 'hidden_pick', label: 'Hidden pick',
          showWhen: d => d.mode === 'hidden', validatePick: hiddenPickValidate },
        { type: 'number', key: 'shown_number', label: 'Shown number', quantity: 'none' },
      ],
    }
    const onMutation = vi.fn()
    render(
      <FeatureEditor
        feature={{ id: 'f1', kind: 'test', test: { mode: 'shown', hidden_number: -5, shown_number: 2 } } as unknown as PartFeature}
        onMutation={onMutation}
        schema={schema}
      />,
    )
    expect(screen.queryByText('Hidden number')).toBeNull()
    expect(screen.queryByText('Hidden pick')).toBeNull()
    expect(hiddenNumberValidate).not.toHaveBeenCalled()
    expect(hiddenPickValidate).not.toHaveBeenCalled()

    const input = screen.getByLabelText('Shown number')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '4' } })
    fireEvent.blur(input)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_test_field', featureId: 'f1', field: 'shown_number', value: 4,
    })
    expect(hiddenNumberValidate).not.toHaveBeenCalled()
    expect(hiddenPickValidate).not.toHaveBeenCalled()
  })
})
