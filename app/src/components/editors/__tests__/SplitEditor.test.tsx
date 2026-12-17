// A new split opens with Keep set to Both, and the Keep menu lists Above,
// Below and Both with no "(normal side)" note.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { FeatureEditor } from '@/components/editors/FeatureEditor'
import { SPLIT_SCHEMA } from '@/components/editors/featureEditorSchemas'
import type { SplitFeature } from '@/types/cad'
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

const NEW_SPLIT: SplitFeature = {
  id: 'sp1',
  kind: 'split',
  label: 'Split',
  split: { bodies: [], plane: '' },
}

describe('the split editor', () => {
  it('shows Keep = Both on a new split and lists Above, Below, Both', () => {
    render(<FeatureEditor feature={NEW_SPLIT} onMutation={vi.fn()} schema={SPLIT_SCHEMA} />)
    const keep = screen.getByRole('combobox', { name: 'Keep' })
    expect(keep).toHaveTextContent('Both')
    fireEvent.click(keep)
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Above', 'Below', 'Both'])
    expect(screen.queryByText(/normal side/)).toBeNull()
  })
})
