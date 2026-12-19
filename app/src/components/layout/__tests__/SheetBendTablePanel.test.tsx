// The sheet card panel: visible for the sheet the open feature backs, or with
// no editor open the one selected tracked body, and it carries the flat refusal
// exactly once.
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { SheetBendTablePanel } from '@/components/layout/SheetBendTablePanel'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import type { SheetResult } from '@/kernel/sheet/sheetState'

function sheet(): SheetResult {
  return {
    body: 'body_ex1',
    start: 'sm1',
    status: 'tracked',
    seed: {
      fixed_face: null, k: 0.44, thickness: 2, default_radius: null,
      rips: [], bend_k: [], previous: { panels: [], bends: [] },
    },
    model: {
      thickness: 2, k_factor: 0.44, panels: [{}, {}], bends: [{}, {}],
      forms: [], default_radius: 1, fixed_panel: 0, rips: [], tolerance: 1e-5,
    },
    flat: {
      outer: [], holes: [], bend_lines: [], forms: [], bend_table: [],
      fixed_frame: { rot: [1, 0, 0, 0, 1, 0, 0, 0, 1], trans: [0, 0, 0] },
      area: 0, bbox: [[0, 0], [0, 0]], min_web: 0,
    },
    roles: { face_roles: [], edge_roles: [] },
    notes: [], face_uuids: [], edge_uuids: [],
  } as unknown as SheetResult
}

beforeEach(() => {
  usePartEditorStore.setState({
    sheets: { body_ex1: sheet() },
    parts: { body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [] } },
    doc: { length_unit: 'mm' } as never,
    flatRefusals: {},
  })
  useEditorState.setState({
    editingFeatureId: null,
    normalSelection: new Set(),
  })
})

describe('SheetBendTablePanel', () => {
  it('renders the one sheet card for the open sheet feature', () => {
    useEditorState.setState({ editingFeatureId: 'sm1' })
    usePartEditorStore.setState({ flatRefusals: { body_ex1: 'the body is not a sheet' } })
    render(<SheetBendTablePanel />)
    const card = screen.getByRole('region', { name: 'Sheet' })
    expect(within(card).getByText('Panels')).toBeInTheDocument()
    expect((card.textContent!.match(/Flat view/g) ?? []).length).toBe(1)
    expect(within(card).getByRole('status')).toHaveTextContent(
      'Flat view: the body is not a sheet',
    )
  })

  it('renders nothing when no sheet is targeted', () => {
    const { container } = render(<SheetBendTablePanel />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders the card for a selected tracked body with no editor open', () => {
    useEditorState.setState({ normalSelection: new Set(['@body_ex1']) })
    render(<SheetBendTablePanel />)
    expect(screen.getByRole('region', { name: 'Sheet' })).toBeInTheDocument()
  })

  it('renders nothing for an edge flange editor with its sheet edge chip-mirrored', () => {
    // An armed flange chip mirrors its held outline-edge query into the normal
    // selection; the edge's ancestry names the tracked sheet body. The card
    // must still stay closed under the edit card.
    const edgeQuery = '?1;@u|outline@body_ex1:straightedge'
    useEditorState.setState({
      editingFeatureId: 'ef1',
      activePickField: { featureId: 'ef1', field: 'edges', multi: true },
      normalSelection: new Set([edgeQuery]),
      chipOwnedSelection: new Set([edgeQuery]),
    })
    const { container } = render(<SheetBendTablePanel />)
    expect(container).toBeEmptyDOMElement()
  })
})
