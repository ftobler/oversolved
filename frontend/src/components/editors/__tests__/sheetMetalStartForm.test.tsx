// The Convert form without the viewport: the schema renders the fields, the
// deduced placeholders come from the last solve (the transaction writes
// thickness and bend_radius onto the start's result), and the view toggle is
// present but disabled until the flat-view phase.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { FeatureEditor } from '@/components/editors/FeatureEditor'
import { SHEET_METAL_START_SCHEMA, EDITOR_SCHEMAS } from '@/components/editors/featureEditorSchemas'
import type { SheetMetalStartFeature } from '@/types/cad'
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
    for (const label of ['Thickness', 'K-factor', 'Default bend radius', 'View']) {
      expect(screen.getByLabelText(new RegExp(`^${label}`)), label).toBeInTheDocument()
    }
  })

  it('shows the deduced thickness and radius the last solve reported', () => {
    render(
      <FeatureEditor
        feature={FEATURE}
        onMutation={vi.fn()}
        schema={SHEET_METAL_START_SCHEMA}
        solved={{ thickness: 2, bend_radius: 3 }}
      />,
    )
    expect(screen.getByLabelText(/^Thickness/)).toHaveAttribute('placeholder', 'deduced: 2.00')
    expect(screen.getByLabelText(/^Default bend radius/)).toHaveAttribute('placeholder', 'deduced: 3.00')
  })

  it('writes the view toggle through set_sheet_view, not the nested field writer', () => {
    const onMutation = vi.fn()
    render(<FeatureEditor feature={FEATURE} onMutation={onMutation} schema={SHEET_METAL_START_SCHEMA} />)
    const view = screen.getByLabelText(/^View/)
    expect(view).toBeEnabled()
    expect(view).toHaveValue('folded')
    fireEvent.change(view, { target: { value: 'flat' } })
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
    expect(screen.getByLabelText(/^View/)).toHaveValue('flat')
  })

  it('does not offer a rips field before the rips phase', () => {
    render(<FeatureEditor feature={FEATURE} onMutation={vi.fn()} schema={SHEET_METAL_START_SCHEMA} />)
    expect(screen.queryByText(/rips/i)).toBeNull()
  })
})
