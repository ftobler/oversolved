// The open mate editor's two refs must draw like picked geometry: reference A
// in the editing pink and reference B in COLOR_MATE_REF_B, in every mode, and
// never twice when the same entity is also the measurement selection or the
// hover target. This is the layer that stays up while a pick chip is armed (the
// viewport mounts this component regardless of aiming now); the component only
// has to agree with the precedence rules.
import { describe, it, expect, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import AssemblySelectionHighlight from '@/components/Viewport/assembly/AssemblySelectionHighlight'
import {
  COLOR_HOVER, COLOR_MATE_REF_B, COLOR_SELECTED_EDITING,
} from '@/components/Geometry3D/constants'
import { useAssemblyStore } from '@/stores/assemblyStore'
import type { AssemblyPickPart } from '@/utils/assemblyPick'

function part(): AssemblyPickPart {
  return {
    handle: 'B',
    partKey: 'B',
    faces: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      triangleToFace: new Uint32Array([0]),
      faceQueries: ['f0'],
    },
    edges: {
      segmentPositions: new Float32Array([0, 0, 0, 1, 1, 1]),
      segmentToEdge: new Uint32Array([0]),
      edgeQueries: ['e0'],
    },
    vertices: { vertices: [[9, 9, 9]], vertexQueries: ['v0'] },
    faceBoundaries: null,
  }
}

function colorOf(container: HTMLElement, tag: string): string | null {
  return container.querySelector(tag)?.getAttribute('color') ?? null
}

beforeEach(() => {
  // An open mate editor is the only place these refs draw: its selection hue
  // is the edit pink.
  useAssemblyStore.setState({ editingSubject: { kind: 'mate', id: 'm1' } })
})

describe('AssemblySelectionHighlight committed mate refs', () => {
  it('draws mateRefsA in the editing pink, not the hover colour', () => {
    const { container } = render(
      <AssemblySelectionHighlight
        pickParts={[part()]}
        selection={new Set()}
        hovered={null}
        mateRefsA={new Set(['f0'])}
      />
    )
    expect(container.querySelectorAll('mesh')).toHaveLength(1)
    expect(colorOf(container, 'meshbasicmaterial')).toBe(COLOR_SELECTED_EDITING)
    expect(colorOf(container, 'meshbasicmaterial')).not.toBe(COLOR_HOVER)
  })

  it('draws mateRefsB in the mate-reference violet-blue, not the editing pink', () => {
    const { container } = render(
      <AssemblySelectionHighlight
        pickParts={[part()]}
        selection={new Set()}
        hovered={null}
        mateRefsB={new Set(['f0'])}
      />
    )
    expect(container.querySelectorAll('mesh')).toHaveLength(1)
    expect(colorOf(container, 'meshbasicmaterial')).toBe(COLOR_MATE_REF_B)
  })

  it('lets A win when one entity is named by both mateRefsA and mateRefsB', () => {
    const { container } = render(
      <AssemblySelectionHighlight
        pickParts={[part()]}
        selection={new Set()}
        hovered={null}
        mateRefsA={new Set(['f0'])}
        mateRefsB={new Set(['f0'])}
      />
    )
    expect(container.querySelectorAll('mesh')).toHaveLength(1)
    expect(colorOf(container, 'meshbasicmaterial')).toBe(COLOR_SELECTED_EDITING)
  })

  it('draws a tree-selected mate highlight in the hover colour', () => {
    const { container } = render(
      <AssemblySelectionHighlight
        pickParts={[part()]}
        selection={new Set()}
        hovered={null}
        mateHighlighted={new Set(['f0'])}
      />
    )
    expect(colorOf(container, 'meshbasicmaterial')).toBe(COLOR_HOVER)
  })

  it('draws a key named by both mateRefsA and mateHighlighted once, selected', () => {
    const { container } = render(
      <AssemblySelectionHighlight
        pickParts={[part()]}
        selection={new Set()}
        hovered={null}
        mateHighlighted={new Set(['f0'])}
        mateRefsA={new Set(['f0'])}
      />
    )
    expect(container.querySelectorAll('mesh')).toHaveLength(1)
    expect(colorOf(container, 'meshbasicmaterial')).toBe(COLOR_SELECTED_EDITING)
  })

  it('draws a key named by both the measurement selection and mateRefsA once', () => {
    const { container } = render(
      <AssemblySelectionHighlight
        pickParts={[part()]}
        selection={new Set(['f0'])}
        hovered={null}
        mateRefsA={new Set(['f0'])}
      />
    )
    expect(container.querySelectorAll('mesh')).toHaveLength(1)
    expect(colorOf(container, 'meshbasicmaterial')).toBe(COLOR_SELECTED_EDITING)
  })

  it('keeps a hovered ref out of the hover buffers so it is not painted twice', () => {
    const { container } = render(
      <AssemblySelectionHighlight
        pickParts={[part()]}
        selection={new Set()}
        hovered="f0"
        mateRefsA={new Set(['f0'])}
      />
    )
    // One face mesh (the committed layer); the hover colour would need a second.
    expect(container.querySelectorAll('mesh')).toHaveLength(1)
    expect(colorOf(container, 'meshbasicmaterial')).toBe(COLOR_SELECTED_EDITING)
  })

  it('keeps a hovered B ref out of the hover buffers so it is not painted twice', () => {
    const { container } = render(
      <AssemblySelectionHighlight
        pickParts={[part()]}
        selection={new Set()}
        hovered="f0"
        mateRefsB={new Set(['f0'])}
      />
    )
    expect(container.querySelectorAll('mesh')).toHaveLength(1)
    expect(colorOf(container, 'meshbasicmaterial')).toBe(COLOR_MATE_REF_B)
  })

  it('adds no pointer handlers to the overlay meshes (display only)', () => {
    const { container } = render(
      <AssemblySelectionHighlight
        pickParts={[part()]}
        selection={new Set(['e0', 'v0'])}
        hovered={null}
        mateRefsA={new Set(['f0'])}
      />
    )
    for (const el of Array.from(container.querySelectorAll('*'))) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.toLowerCase()).not.toMatch(/^onclick$|^onpointer|^onmouse/)
      }
    }
  })
})
