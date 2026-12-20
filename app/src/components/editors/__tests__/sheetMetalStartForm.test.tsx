// The Convert form without the viewport: the schema renders the fields, the
// deduced placeholders come from the last solve (the transaction writes
// thickness and bend_radius onto the start's result), the view toggle writes
// the top-level `sheet_view`, and the rip section offers a refusal's chips.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { FeatureEditor } from '@/components/editors/FeatureEditor'
import { SHEET_METAL_START_SCHEMA, SHEET_METAL_END_SCHEMA, EDITOR_SCHEMAS } from '@/components/editors/featureEditorSchemas'
import type { SheetMetalStartFeature, SheetMetalEndFeature } from '@/types/cad'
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

const FEATURE: SheetMetalStartFeature = {
  id: 'sm1',
  kind: 'sheet_metal_start',
  label: 'Convert',
  sheet_metal_start: { fixed_face: '?face;flatface', k_factor: 0.44 },
}

describe('the Convert form', () => {
  it('is the editor schema the tree wires for the kind', () => {
    expect(EDITOR_SCHEMAS.sheet_metal_start).toBe(SHEET_METAL_START_SCHEMA)
  })

  it('renders the fixed face, thickness, K-factor, radius and view fields', () => {
    render(<FeatureEditor feature={FEATURE} onMutation={vi.fn()} schema={SHEET_METAL_START_SCHEMA} />)
    expect(screen.getByText('Fixed face')).toBeInTheDocument()
    for (const label of ['Thickness', 'K-factor', 'Bend radius']) {
      expect(screen.getByLabelText(new RegExp(`^${label}`)), label).toBeInTheDocument()
    }
    // The view toggle names itself through the shared select's aria-label.
    expect(screen.getByRole('combobox', { name: 'View' })).toBeInTheDocument()
  })

  it('shows the deduced thickness and radius beside the empty boxes', () => {
    render(
      <FeatureEditor
        feature={FEATURE}
        onMutation={vi.fn()}
        schema={SHEET_METAL_START_SCHEMA}
        solved={{ thickness: 2, bend_radius: 3 }}
      />,
    )
    expect(screen.getByLabelText(/^Thickness/)).toHaveAttribute('placeholder', 'deduced')
    expect(screen.getByLabelText(/^Bend radius/)).toHaveAttribute('placeholder', 'deduced')
    expect(screen.getByText('= 2')).toBeInTheDocument()
    expect(screen.getByText('= 3')).toBeInTheDocument()
  })

  it('clears a deduced field through the nested setter', () => {
    const onMutation = vi.fn()
    render(
      <FeatureEditor
        feature={{
          ...FEATURE,
          sheet_metal_start: { ...FEATURE.sheet_metal_start, thickness: 1.5 },
        }}
        onMutation={onMutation}
        schema={SHEET_METAL_START_SCHEMA}
        solved={{ thickness: 2 }}
      />,
    )
    const input = screen.getByLabelText(/^Thickness/)
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)
    expect(onMutation).toHaveBeenCalledTimes(1)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_sheet_metal_start_field', featureId: 'sm1', field: 'thickness', value: null,
    })
  })

  it('writes the view toggle through set_sheet_view, not the nested field writer', () => {
    const onMutation = vi.fn()
    render(<FeatureEditor feature={FEATURE} onMutation={onMutation} schema={SHEET_METAL_START_SCHEMA} />)
    const view = screen.getByRole('combobox', { name: 'View' })
    expect(view).toBeEnabled()
    expect(view).toHaveTextContent('Folded')
    fireEvent.click(view)
    fireEvent.click(screen.getByRole('option', { name: 'Flat' }))
    expect(onMutation).toHaveBeenCalledWith({ type: 'set_sheet_view', featureId: 'sm1', view: 'flat' })
  })

  it('shows the stored top-level view', () => {
    render(
      <FeatureEditor
        feature={{ ...FEATURE, sheet_view: 'flat' }}
        onMutation={vi.fn()}
        schema={SHEET_METAL_START_SCHEMA}
      />,
    )
    expect(screen.getByRole('combobox', { name: 'View' })).toHaveTextContent('Flat')
  })

  it('offers the rip targets, gap and relief', () => {
    render(<FeatureEditor feature={FEATURE} onMutation={vi.fn()} schema={SHEET_METAL_START_SCHEMA} />)
    expect(screen.getByText('Rips')).toBeInTheDocument()
    expect(screen.getByLabelText(/^Rip gap/)).toBeInTheDocument()
    expect(screen.getByLabelText(/^Corner relief/)).toBeInTheDocument()
  })

  it('offers the last refusal\'s suggested targets as chips', () => {
    const onMutation = vi.fn()
    usePartEditorStore.setState({
      solveResults: {
        sm1: {
          hint: {
            code: 'closed_loop', queries: ['?f;@u|rip9'], faces: ['?f;@u|rip9'], edges: [],
          },
        },
      },
    })
    render(<FeatureEditor feature={FEATURE} onMutation={onMutation} schema={SHEET_METAL_START_SCHEMA} />)
    fireEvent.click(screen.getByRole('button', { name: 'Rip target 1' }))
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_sheet_metal_start_field',
      featureId: 'sm1',
      field: 'rips',
      value: { targets: ['?f;@u|rip9'] },
    })
  })

  it('does not offer another refusal\'s hint as rip targets', () => {
    usePartEditorStore.setState({
      solveResults: {
        sm1: {
          hint: {
            code: 'thickness_mismatch', queries: ['?f;@u|skin'], faces: ['?f;@u|skin'], edges: [],
          },
        },
      },
    })
    render(<FeatureEditor feature={FEATURE} onMutation={vi.fn()} schema={SHEET_METAL_START_SCHEMA} />)
    expect(screen.queryByText(/Suggested by the closed loop/)).toBeNull()
  })

  it('writes the gap and relief inside the rips bag', () => {
    const onMutation = vi.fn()
    render(<FeatureEditor feature={FEATURE} onMutation={onMutation} schema={SHEET_METAL_START_SCHEMA} />)
    fireEvent.click(screen.getByRole('combobox', { name: 'Corner relief' }))
    fireEvent.click(screen.getByRole('option', { name: 'Square' }))
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_sheet_metal_start_field',
      featureId: 'sm1',
      field: 'rips',
      value: { relief: 'square' },
    })
  })
})

describe('the End form', () => {
  const END: SheetMetalEndFeature = {
    id: 'end1',
    kind: 'sheet_metal_end',
    label: 'End',
    sheet_metal_end: { start: '@sm1', result: 'bent' },
  }

  it('offers Result as a segmented Bent / Flat track', () => {
    const onMutation = vi.fn()
    render(<FeatureEditor feature={END} onMutation={onMutation} schema={SHEET_METAL_END_SCHEMA} />)
    const group = screen.getByRole('group', { name: 'Result' })
    expect(group).toHaveTextContent('Bent')
    expect(group).toHaveTextContent('Flat')
    expect(screen.getByRole('button', { name: 'Bent' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Flat' }))
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_sheet_metal_end_field',
      featureId: 'end1',
      field: 'result',
      value: 'flat',
    })
  })
})
