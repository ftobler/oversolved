// @vitest-environment jsdom
// A sketch area held by an open feature editor highlights through the derived
// edit-reference set while no chip is armed, in the pick hue.

import { describe, it, expect, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import type { PartFeature, Topology } from '@/types/cad'
import { TopologySurfaces } from '@/components/Geometry3D/Surfaces'
import { COLOR_SELECTED_EDITING } from '@/components/Geometry3D/constants'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'

const AREA_QUERY = '?3;@sk1/l1@sk1/l2'

const topo: Topology = {
  vertices: {},
  intersection_points: {},
  edges: [],
  surfaces: [{
    query: AREA_QUERY,
    boundary: [
      { kind: 'line', start: [0, 0], end: [2, 0], start_vertex: 'v0', end_vertex: 'v1' },
      { kind: 'line', start: [2, 0], end: [1, 2], start_vertex: 'v1', end_vertex: 'v2' },
      { kind: 'line', start: [1, 2], end: [0, 0], start_vertex: 'v2', end_vertex: 'v0' },
    ],
  }],
}

const sk1: PartFeature = { id: 'sk1', kind: 'sketch' }
const ex1: PartFeature = {
  id: 'ex1', kind: 'extrude',
  extrude: { sketch: [AREA_QUERY], distance: 10, direction: 'normal' },
}

function materialProps(container: HTMLElement): Record<string, unknown> {
  const element = container.querySelector('meshbasicmaterial')
  if (!element) throw new Error('no area material rendered')
  const key = Object.getOwnPropertyNames(element).find(name => name.startsWith('__reactProps'))
  if (!key) throw new Error('material carries no React props')
  return (element as unknown as Record<string, Record<string, unknown>>)[key]
}

beforeEach(() => {
  usePartEditorStore.setState({ features: [sk1, ex1], parts: {} })
  useEditorState.setState({
    editingFeatureId: 'ex1',
    activeSketchFeatureId: null,
    normalSelection: new Set(),
    activePickField: null,
  })
})

describe('TopologySurfaces edit references', () => {
  it('paints a held profile area with the pick hue while no chip is armed', () => {
    const { container } = render(<TopologySurfaces topology={topo} isEditing={false} />)
    const props = materialProps(container)
    expect(props.color).toBe(COLOR_SELECTED_EDITING)
    expect(props.opacity).toBe(0.30)
  })

  it('returns to the plain area fill when the editor closes', () => {
    useEditorState.setState({ editingFeatureId: null })
    const { container } = render(<TopologySurfaces topology={topo} isEditing={false} />)
    expect(materialProps(container).color).toBe('white')
  })
})
