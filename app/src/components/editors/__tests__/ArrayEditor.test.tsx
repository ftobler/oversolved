/**
 * The body subject's source body and direction are pickable. The solver
 * honours `pattern.source_body` and `pattern.direction_query` /
 * `direction_x_query` / `direction_y_query`; the editor exposes chips for each
 * so a multi-body document can be patterned on the intended body, along the
 * intended edge or face.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent, act, screen, within } from '@testing-library/react'
import { FeatureEditor } from '@/components/editors/FeatureEditor'
import { LINEAR_PATTERN_SCHEMA } from '@/components/editors/featureEditorSchemas'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import type { PartFeature } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'

const FEATURES: PartFeature[] = [
  { id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
  { id: 'pt1', kind: 'linear_pattern', linear_pattern: { subject: 'body' } },
]

function makeFeature(over: Record<string, unknown> = {}): PartFeature {
  return {
    id: 'pt1',
    kind: 'linear_pattern',
    label: 'Pattern',
    linear_pattern: {
      subject: 'body', count: 2, pitch: 20, direction: [1, 0, 0],
      operation: 'add', source_body: '', ...over,
    },
  } as unknown as PartFeature
}

function renderEditor(feature: PartFeature, onMutation: () => void) {
  render(<FeatureEditor feature={feature} onMutation={onMutation} features={FEATURES} schema={LINEAR_PATTERN_SCHEMA} />)
}

/** All pick chips in schema field order. Linear mode: Part, Merge target,
 *  Direction (and Direction 2 when the second direction is on). */
function chips(): NodeListOf<HTMLElement> {
  return document.querySelectorAll<HTMLElement>('.feature-pick-chip')
}
/** The chip under its own field label, so a new shared-schema row cannot
 *  renumber the one this suite is aiming at. */
const chipOf = (label: string): HTMLElement => {
  const rows = [...document.querySelectorAll('.feature-field-row')]
  const row = rows.find((entry) => entry.querySelector('.feature-field-label')?.textContent === label)
  if (row === undefined) throw new Error(`no field labelled '${label}'`)
  return row.querySelector('.feature-pick-chip') as HTMLElement
}
const partChip = () => chipOf('Part')
const dirChip = () => chipOf('Direction')

/** Simulate the viewport click path: every pick lands in normalSelection. */
function pick(selectionId: string) {
  act(() => { useSketchEditorStore.getState().toggleNormalSelection(selectionId) })
}

beforeEach(() => {
  useEditorState.setState({
    // modeStack rides with activePickField: clearing the field alone would leave
    // the previous test's 'pick' entry for the next one to stack onto.
    normalSelection: new Set(),
    chipOwnedSelection: new Set(),
    activePickField: null,
    modeStack: [],
  })
  // A body pick resolves against the pick layer, which is where a part field
  // learns which body the picked face belongs to.
  usePartEditorStore.setState({
    pickParts: { body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [] } },
  })
})

describe('body pattern source body pick (via FeatureEditor)', () => {
  it('renders an empty part chip asking for the part to copy', () => {
    renderEditor(makeFeature(), vi.fn())
    const chip = partChip()
    expect(chip.classList.contains('empty')).toBe(true)
    expect(chip.querySelector('.feature-pick-chip-empty-text')?.textContent).toBe('(pick the part to copy)')
  })

  it('renders the source_body ref when set', () => {
    renderEditor(makeFeature({ source_body: '@body_ex1' }), vi.fn())
    // The part field names the resolved body through the pick layer's part list.
    expect(partChip().querySelector('.feature-pick-chip-item-text')?.textContent).toBe('part 1')
  })

  it('picking a body normalizes to an @body_ ref', () => {
    const onMutation = vi.fn()
    renderEditor(makeFeature(), onMutation)
    fireEvent.click(partChip())
    pick('body:body_ex1')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_linear_pattern_field', featureId: 'pt1', field: 'source_body', value: '@body_ex1',
    })
  })

  it('picking a face of a body keeps the inner query for the solver to resolve', () => {
    const onMutation = vi.fn()
    renderEditor(makeFeature(), onMutation)
    fireEvent.click(partChip())
    pick('face:ex1:?9;@body_ex1:face')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_linear_pattern_field', featureId: 'pt1', field: 'source_body', value: '?9;@body_ex1:face',
    })
  })

  it('rejects picking the pattern\'s own body', () => {
    const onMutation = vi.fn()
    renderEditor(makeFeature(), onMutation)
    fireEvent.click(partChip())
    pick('@body_pt1')
    expect(onMutation).not.toHaveBeenCalled()
  })

  it('remove button clears source_body back to the empty pick', () => {
    const onMutation = vi.fn()
    renderEditor(makeFeature({ source_body: '@body_ex1' }), onMutation)
    fireEvent.click(partChip().querySelector('.feature-pick-chip-item-remove')!)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_linear_pattern_field', featureId: 'pt1', field: 'source_body', value: '',
    })
  })
})

describe('body pattern count fields honour parse: \'int\'', () => {
  // Type `text` into the field with this accessible name (label plus unit) and
  // blur, which is the commit path.
  function typeAndBlur(name: string, text: string) {
    const input = screen.getByRole('textbox', { name }) as HTMLInputElement
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: text } })
    fireEvent.blur(input)
    return input
  }

  it('rejects a fractional Count and keeps the refused draft on blur', () => {
    const onMutation = vi.fn()
    renderEditor(makeFeature(), onMutation)
    const input = typeAndBlur('Count, pieces', '2.5')
    expect(onMutation).not.toHaveBeenCalled()
    expect(input.value).toBe('2.5')
    expect(input.getAttribute('aria-invalid')).toBe('true')
  })

  it('rejects an expression evaluating to a fraction', () => {
    const onMutation = vi.fn()
    renderEditor(makeFeature(), onMutation)
    typeAndBlur('Count, pieces', '5/2')
    expect(onMutation).not.toHaveBeenCalled()
  })

  it('still commits a whole Count', () => {
    const onMutation = vi.fn()
    renderEditor(makeFeature(), onMutation)
    typeAndBlur('Count, pieces', '4')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_linear_pattern_field', featureId: 'pt1', field: 'count', value: 4,
    })
  })

  it('leaves the float Pitch field accepting fractions', () => {
    const onMutation = vi.fn()
    renderEditor(makeFeature(), onMutation)
    typeAndBlur('Pitch, millimetres', '12.5')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_linear_pattern_field', featureId: 'pt1', field: 'pitch', value: 12.5,
    })
  })
})

describe('body pattern direction pick (via FeatureEditor)', () => {
  it('renders an empty direction chip flagged as a required pick', () => {
    renderEditor(makeFeature(), vi.fn())
    const chip = dirChip()
    expect(chip.classList.contains('empty')).toBe(true)
    expect(chip.querySelector('.feature-pick-chip-empty-text')?.textContent).toBe('(pick edge, face or plane, required)')
  })

  it('picking an edge stores its inner query as direction_query', () => {
    const onMutation = vi.fn()
    renderEditor(makeFeature(), onMutation)
    fireEvent.click(dirChip())
    pick('edge:ex1:?4;@ex1:edge')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_linear_pattern_field', featureId: 'pt1', field: 'direction_query', value: '?4;@ex1:edge',
    })
  })

  it('toggling Invert dispatches an invert field mutation', () => {
    const onMutation = vi.fn()
    renderEditor(makeFeature(), onMutation)
    const rows = [...document.querySelectorAll<HTMLElement>('.feature-field-row')]
    const invertRow = rows.find((r) => r.querySelector('.feature-field-label')?.textContent === 'Invert')!
    fireEvent.click(within(invertRow).getByRole('switch'))
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_linear_pattern_field', featureId: 'pt1', field: 'invert', value: true,
    })
  })

  it('hides the Invert 2 toggle without a second direction', () => {
    renderEditor(makeFeature(), vi.fn())
    const labels = [...document.querySelectorAll('.feature-field-label')].map((n) => n.textContent)
    expect(labels).toContain('Invert')
    expect(labels).not.toContain('Invert 2')
  })

  it('hides the Direction 2 chip without a second direction', () => {
    renderEditor(makeFeature(), vi.fn())
    // One direction: Part, Merge target and Direction chips.
    expect(chips().length).toBe(3)
    expect(chips()[2].querySelector('.feature-pick-chip-empty-text')?.textContent).toBe('(pick edge, face or plane, required)')
  })

  it('shows and picks a Direction 2 chip with the second direction on', () => {
    const onMutation = vi.fn()
    renderEditor(makeFeature({ second_direction: true, count_2: 2, pitch_2: 20 }), onMutation)
    // Field order: Part, Merge target, Direction, Direction 2.
    const dir2 = chips()[3]
    expect(dir2.querySelector('.feature-pick-chip-empty-text')?.textContent).toBe('(pick edge, face or plane, required)')
    fireEvent.click(dir2)
    pick('edge:ex1:?7;@ex1:edge')
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_linear_pattern_field', featureId: 'pt1', field: 'direction_2_query', value: '?7;@ex1:edge',
    })
  })
})
