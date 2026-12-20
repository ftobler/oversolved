// The Bend form without the viewport: the schema renders Line, Angle, the
// Direction, Fixed side and Line is tracks, and the deduced Radius placeholder
// comes from the last solve.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { FeatureEditor } from '@/components/editors/FeatureEditor'
import { SHEET_BEND_SCHEMA, EDITOR_SCHEMAS } from '@/components/editors/featureEditorSchemas'
import type { PartFeature, SheetBendFeature } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { initializeTools } from '@/tools'
import { toolRegistry } from '@/registry/toolRegistry'

beforeEach(() => {
  toolRegistry.reset()
  initializeTools()
  useEditorState.setState({
    normalSelection: new Set(),
    activePickField: null,
    modeStack: [],
    chipOwnedSelection: new Set(),
  })
  usePartEditorStore.setState({ solveResults: {} })
})

const FEATURE: SheetBendFeature = {
  id: 'sb1',
  kind: 'sheet_bend',
  label: 'Bend',
  sheet_bend: {
    line: '@skline/line1', angle: 90, direction: 'up', fixed_side: 'left', line_position: 'middle',
  },
}

describe('the Bend form', () => {
  it('is the editor schema the tree wires for the kind', () => {
    expect(EDITOR_SCHEMAS.sheet_bend).toBe(SHEET_BEND_SCHEMA)
  })

  it('renders Line, Angle, Direction, Radius, Fixed side and Line is', () => {
    render(<FeatureEditor feature={FEATURE} onMutation={vi.fn()} schema={SHEET_BEND_SCHEMA} />)
    expect(screen.getByText('Line')).toBeInTheDocument()
    expect(screen.getByLabelText(/^Angle/)).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Direction' })).toBeInTheDocument()
    expect(screen.getByLabelText(/^Radius/)).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Fixed side' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Line is' })).toBeInTheDocument()
    for (const label of ['Up', 'Down', 'Left', 'Right', 'Start', 'Middle', 'End']) {
      expect(screen.getByRole('button', { name: label }), label).toBeInTheDocument()
    }
  })

  it('shows the deduced radius placeholder and the last solve value beside it', () => {
    render(
      <FeatureEditor
        feature={FEATURE}
        onMutation={vi.fn()}
        schema={SHEET_BEND_SCHEMA}
        solved={{ bend_radius: 2 }}
      />,
    )
    const radius = screen.getByLabelText(/^Radius/)
    expect(radius).toHaveAttribute('placeholder', 'deduced')
    expect(screen.getByText('= 2')).toBeInTheDocument()
  })

  it('clears a radius override back to deduced on blur', () => {
    const onMutation = vi.fn()
    const feature: SheetBendFeature = {
      ...FEATURE,
      sheet_bend: { ...FEATURE.sheet_bend, radius: 3 },
    }
    render(
      <FeatureEditor
        feature={feature}
        onMutation={onMutation}
        schema={SHEET_BEND_SCHEMA}
        solved={{ bend_radius: 2 }}
      />,
    )
    const radius = screen.getByLabelText(/^Radius/)
    fireEvent.change(radius, { target: { value: '' } })
    fireEvent.blur(radius)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_sheet_bend_field', featureId: 'sb1', field: 'radius', value: null,
    })
  })

  it('writes the three segmented tracks through the nested field setter', () => {
    const onMutation = vi.fn()
    render(<FeatureEditor feature={FEATURE} onMutation={onMutation} schema={SHEET_BEND_SCHEMA} />)
    fireEvent.click(screen.getByRole('button', { name: 'Down' }))
    expect(onMutation).toHaveBeenLastCalledWith({
      type: 'set_sheet_bend_field', featureId: 'sb1', field: 'direction', value: 'down',
    })
    fireEvent.click(screen.getByRole('button', { name: 'Right' }))
    expect(onMutation).toHaveBeenLastCalledWith({
      type: 'set_sheet_bend_field', featureId: 'sb1', field: 'fixed_side', value: 'right',
    })
    fireEvent.click(screen.getByRole('button', { name: 'End' }))
    expect(onMutation).toHaveBeenLastCalledWith({
      type: 'set_sheet_bend_field', featureId: 'sb1', field: 'line_position', value: 'end',
    })
  })

  it('refuses an arc pick at the chip by name', () => {
    const field = SHEET_BEND_SCHEMA.fields.find((entry) => entry.key === 'line')
    expect(field?.type).toBe('pick')
    if (field?.type !== 'pick' || field.validatePick === undefined) return
    const features = [{
      id: 'skline', kind: 'sketch',
      entities: [{ id: 'arc1', kind: 'arc' }],
    }] as unknown as PartFeature[]
    expect(field.validatePick('entity:skline:arc1', features)).toContain('straight line')
    expect(field.validatePick('entity:skline:arc1', features)).toContain('arc')
  })
})
