// The open feature's held picks highlight through the one selection path even
// when no chip is armed, in the same colour an armed chip shows, and arming the
// chip changes nothing visible for its own values.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render } from '@testing-library/react'
import type { EdgeData, Mesh3D, PartFeature } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { paletteRGB } from '@/components/Geometry3D/useHighlightColors'
import { markColor } from '@/components/Viewport/markColor'
import {
  COLOR_HINT,
  COLOR_PART_EDGE_SEL,
  COLOR_PART_SELECTED,
  COLOR_SELECTED_EDITING,
} from '@/components/Geometry3D/constants'
import type { HighlightPalette } from '@/components/Geometry3D/highlightColorPainter'

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

interface PaintCall {
  selected?: readonly boolean[] | null
  hovered?: readonly boolean[] | null
  hinted?: readonly boolean[] | null
  palette?: HighlightPalette
}

const calls = vi.hoisted(() => [] as PaintCall[])

vi.mock('@/components/Geometry3D/useHighlightColors', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/Geometry3D/useHighlightColors')>()
  return {
    ...actual,
    useHighlightColors: (params: PaintCall) => {
      calls.push(params)
      return actual.useHighlightColors(params as never)
    },
  }
})

const edgeOne = '?1;@u|one@body_ex1:straightedge'
const edgeTwo = '?1;@u|two@body_ex1:straightedge'
const edgeGone = '?1;@u|gone@body_ex1:straightedge'

const mesh: Mesh3D = {
  vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  faces: new Uint32Array([0, 1, 2]),
  face_queries: ['face-ex1'],
  triangle_to_face: [0],
}

const edges: EdgeData[] = [
  { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] },
  { kind: 'line', start: [0, 0, 0], end: [0, 1, 0] },
]

const flange: PartFeature = {
  id: 'ef1', kind: 'sheet_edge_flange',
  sheet_edge_flange: { edges: [edgeOne, edgeTwo], length: 10, length_ref: 'outer', angle: 90, direction: 'up' },
}
const fillet: PartFeature = {
  id: 'fi1', kind: 'fillet',
  fillet: { edges: [edgeTwo], radius: 2 },
}

beforeEach(() => {
  calls.length = 0
  usePartEditorStore.setState({ features: [flange], parts: {}, pickParts: {} })
  useEditorState.setState({
    editingFeatureId: 'ef1',
    activeSketchFeatureId: null,
    normalSelection: new Set(),
    chipOwnedSelection: new Set(),
    selectedPicks: new Map(),
    hoveredSelectionId: null,
    hoveredPickKey: null,
    activePickField: null,
  })
})

async function renderPart() {
  const { default: Part3D } = await import('@/components/Geometry3D/Part3D')
  return render(
    <Part3D
      featureId="ex1"
      partId="body_ex1"
      mesh={mesh}
      edges={edges}
      edgeQueries={[edgeOne, edgeTwo]}
    />,
  )
}

const edgePaint = () => calls[calls.length - 1]
const facePaint = () => calls[calls.length - 2]

describe('Part3D highlights the open feature\'s references', () => {
  it('paints the held edge with the chip colour while no chip is armed', async () => {
    await renderPart()
    expect(edgePaint().selected).toEqual([true, true])
    expect(facePaint()?.selected?.some(Boolean)).toBe(false)
    // The edge mark is the editing selection pink, not the relation hint.
    expect(edgePaint().palette?.selected).toEqual(paletteRGB(markColor(COLOR_SELECTED_EDITING)))
    expect(edgePaint().palette?.selected).not.toEqual(paletteRGB(COLOR_HINT))
  })

  it('leaves the paint unchanged when the chip is armed and mirrors its values', async () => {
    const unarmed = await renderPart()
    const unarmedEdge = edgePaint().selected
    const unarmedPalette = edgePaint().palette
    unarmed.unmount()
    calls.length = 0

    useEditorState.setState({ activePickField: { featureId: 'ef1', field: 'edges', multi: true } })
    useSketchEditorStore.getState().syncChipSelection([edgeOne, edgeTwo])
    await renderPart()
    expect(edgePaint().selected).toEqual(unarmedEdge)
    expect(edgePaint().palette).toEqual(unarmedPalette)
  })

  it('draws nothing for a held query that no longer resolves', async () => {
    usePartEditorStore.setState({
      features: [{
        id: 'ef1', kind: 'sheet_edge_flange',
        sheet_edge_flange: { edges: [edgeOne, edgeGone], length: 10, length_ref: 'outer', angle: 90, direction: 'up' },
      } as PartFeature],
      parts: {},
    })
    await renderPart()
    expect(edgePaint().selected).toEqual([true, false])
  })

  it('clears the highlight when the editor closes', async () => {
    useEditorState.setState({ editingFeatureId: null })
    await renderPart()
    expect(edgePaint().selected?.some(Boolean)).toBe(false)
  })

  it('keeps normalSelection empty without an armed chip', async () => {
    useEditorState.setState({ activePickField: null })
    await renderPart()
    expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
  })

  it('switches the highlighted references when another feature editor opens', async () => {
    usePartEditorStore.setState({ features: [flange, fillet], parts: {}, pickParts: {} })
    await renderPart()
    expect(edgePaint().selected).toEqual([true, true])

    act(() => { useEditorState.setState({ editingFeatureId: 'fi1' }) })
    expect(edgePaint().selected).toEqual([false, true])
  })

  it('highlights a body named by a feature-level ref through the body store', async () => {
    const delPart: PartFeature = {
      id: 'db1', kind: 'delete_body',
      delete_body: { bodies: ['@ex1'] },
    }
    const part = { id: 'body_ex1', created_by: 'ex1', modified_by: [] }
    usePartEditorStore.setState({
      features: [delPart],
      parts: { body_ex1: part },
      pickParts: { body_ex1: part },
    })
    useEditorState.setState({ editingFeatureId: 'db1' })
    await renderPart()
    expect(facePaint().palette?.base).toEqual(paletteRGB(COLOR_PART_SELECTED))
    expect(edgePaint().palette?.base).toEqual(paletteRGB(COLOR_PART_EDGE_SEL))
  })

  it('highlights a held face with the chip palette while no chip is armed', async () => {
    const shell: PartFeature = {
      id: 'sh1', kind: 'shell',
      shell: { faces: ['face-ex1'], thickness: 2, direction: 'inward', join: 'sharp' },
    }
    usePartEditorStore.setState({ features: [shell], parts: {}, pickParts: {} })
    useEditorState.setState({ editingFeatureId: 'sh1' })
    await renderPart()
    expect(facePaint().selected).toEqual([true])
    expect(facePaint().palette?.selected).toEqual(paletteRGB(COLOR_SELECTED_EDITING))
  })

  it('leaves the face under an open sketch unpainted until it is selected', async () => {
    const sketch: PartFeature = { id: 'sk1', kind: 'sketch', plane: 'face-ex1' }
    usePartEditorStore.setState({ features: [sketch], parts: {}, pickParts: {} })
    useEditorState.setState({ editingFeatureId: 'sk1', activeSketchFeatureId: 'sk1' })
    await renderPart()
    expect(facePaint().selected?.some(Boolean)).toBe(false)

    act(() => { useEditorState.setState({ normalSelection: new Set(['face-ex1']) }) })
    expect(facePaint().selected).toEqual([true])
  })
})
