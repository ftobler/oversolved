// The edge flange form's offset rows: lengths after Length, placeholder 0 when
// unset, non-negative validation, and the offset field mutations.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { FeatureEditor } from '@/components/editors/FeatureEditor'
import { SHEET_EDGE_FLANGE_SCHEMA } from '@/components/editors/featureEditorSchemas'
import type { SheetEdgeFlangeFeature } from '@/types/cad'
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

const FEATURE: SheetEdgeFlangeFeature = {
  id: 'fl1',
  kind: 'sheet_edge_flange',
  label: 'Edge flange',
  sheet_edge_flange: {
    edges: ['?e1'],
    length: 10,
    length_ref: 'outer',
    angle: 90,
    direction: 'up',
    position: 'bend_outside',
  },
}

describe('the edge flange form offsets', () => {
  it('renders Start offset and End offset after Length with length units and placeholder 0', () => {
    render(<FeatureEditor feature={FEATURE} onMutation={vi.fn()} schema={SHEET_EDGE_FLANGE_SCHEMA} />)
    const labels = [...document.querySelectorAll('.feature-field-label')].map(node => node.textContent)
    expect(labels.indexOf('Start offset')).toBe(labels.indexOf('Length') + 1)
    expect(labels.indexOf('End offset')).toBe(labels.indexOf('Start offset') + 1)
    for (const label of ['Start offset', 'End offset']) {
      const input = screen.getByLabelText(new RegExp(`^${label}`))
      expect(input).toHaveAttribute('placeholder', '0')
    }
    expect(screen.getAllByText('mm').length).toBeGreaterThan(1)
  })

  it('writes start_offset and end_offset through the field mutation', () => {
    const onMutation = vi.fn()
    render(<FeatureEditor feature={FEATURE} onMutation={onMutation} schema={SHEET_EDGE_FLANGE_SCHEMA} />)
    const start = screen.getByLabelText(/^Start offset/)
    fireEvent.focus(start)
    fireEvent.change(start, { target: { value: '5' } })
    fireEvent.blur(start)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_sheet_edge_flange_field', featureId: 'fl1', field: 'start_offset', value: 5,
    })
    const end = screen.getByLabelText(/^End offset/)
    fireEvent.focus(end)
    fireEvent.change(end, { target: { value: '2+3' } })
    fireEvent.blur(end)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_sheet_edge_flange_field', featureId: 'fl1', field: 'end_offset', value: '2+3',
    })
  })

  it('refuses a negative offset and dispatches nothing', () => {
    const onMutation = vi.fn()
    render(<FeatureEditor feature={FEATURE} onMutation={onMutation} schema={SHEET_EDGE_FLANGE_SCHEMA} />)
    const start = screen.getByLabelText(/^Start offset/)
    fireEvent.focus(start)
    fireEvent.change(start, { target: { value: '-1' } })
    expect(start).toHaveAttribute('aria-invalid', 'true')
    fireEvent.blur(start)
    expect(onMutation).not.toHaveBeenCalled()
  })
})
