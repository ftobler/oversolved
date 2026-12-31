// A viewport pick selects the part subject (so the triad and row follow) but
// must not tint the whole body; a tree-origin subject keeps the tint. These are
// the render-level halves of the subject-origin rule.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act } from '@testing-library/react'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import type { PartResult } from '@/types/cad'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children }: { children: unknown }) => <>{children as React.ReactNode}</>,
  useFrame: () => {},
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      camera: {},
      gl: { domElement: document.createElement('canvas') },
      scene: {},
      invalidate: () => {},
      size: { width: 0, height: 0 },
    }
    return selector ? selector(state) : state
  },
}))
vi.mock('@react-three/drei', () => ({ Environment: () => null }))
vi.mock('@/picking/IdPickingDriver', () => ({ default: () => null }))
vi.mock('@/components/Viewport/SceneController', () => ({ default: () => null }))
vi.mock('@/components/Viewport/EnvLight', () => ({ default: () => null, ENV_INTENSITY: 1 }))
vi.mock('@/components/Viewport/IdDebugOverlay', () => ({ default: () => null }))
vi.mock('@/components/misc/CubeGizmo', () => ({ CubeGizmoCanvas: () => null }))
vi.mock('@/components/Viewport/assembly/AnchorGizmos', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyBuiltin', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPickLayers', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblySelectionHighlight', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/RollGuideGizmo', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/TriadGizmo', () => ({
  default: () => <div data-testid="triad" />,
}))
vi.mock('@/components/Viewport/assembly/GizmoPickLayer', () => ({ default: () => null }))
vi.mock('@/components/Viewport/assembly/AssemblyPartMesh', () => ({
  default: ({ selected }: { selected: boolean }) => (
    <div data-testid="part-mesh" data-selected={String(selected)} />
  ),
}))

import AssemblyViewport from '../AssemblyViewport'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { seedSolvedAssemblyParts } from '@/testing/assemblySolve'

function partMesh(): PartResult {
  return {
    id: 'p1:body_0',
    created_by: 'p1',
    modified_by: [],
    mesh: {
      vertices: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
      faces: new Uint32Array([0, 1, 2]),
    },
  }
}

beforeEach(() => {
  const doc = {
    kind: 'assembly' as const,
    features: [{
      id: 'f1',
      kind: 'part_instance' as const,
      instance: {
        handle: 'p1', doc_id: 'doc-p1', doc_rev: 1, transform: { ...IDENTITY_TRANSFORM },
      },
    }],
  }
  useAssemblyStore.getState().setSnapshot({
    ...DEFAULT_ASSEMBLY_EDITOR_DATA,
    doc,
    instances: [doc.features[0].instance],
    transforms: { p1: { ...IDENTITY_TRANSFORM } },
    pickGeometryPose: { p1: { ...IDENTITY_TRANSFORM } },
  })
  seedSolvedAssemblyParts({ 'p1:body_0': partMesh() })
  useAssemblyStore.setState({
    subject: null,
    rowSelection: null,
    entitySelection: new Set(),
    hoveredEntity: null,
    manipulation: null,
    settlingOffsets: {},
    localAnchors: {},
    entityMateRefs: {},
    entityRevealRefs: {},
    anchorDescriptors: {},
    leaves: {},
  })
})

describe('AssemblyViewport subject origin', () => {
  it('draws the triad for a viewport subject without tinting the body', () => {
    act(() => { useAssemblyStore.getState().selectPart('p1', { from: 'viewport' }) })
    const { container } = render(<AssemblyViewport />)
    expect(container.querySelector('[data-testid="triad"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="part-mesh"]')?.getAttribute('data-selected')).toBe('false')
  })

  it('tints the body for a tree-origin subject and keeps the triad', () => {
    act(() => { useAssemblyStore.getState().selectPart('p1') })
    const { container } = render(<AssemblyViewport />)
    expect(container.querySelector('[data-testid="triad"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="part-mesh"]')?.getAttribute('data-selected')).toBe('true')
  })

  it('promotes a viewport subject to tree when the same row is clicked', () => {
    act(() => { useAssemblyStore.getState().selectPart('p1', { from: 'viewport' }) })
    const { container } = render(<AssemblyViewport />)
    expect(container.querySelector('[data-testid="part-mesh"]')?.getAttribute('data-selected')).toBe('false')
    act(() => { useAssemblyStore.getState().selectPart('p1') })
    expect(container.querySelector('[data-testid="part-mesh"]')?.getAttribute('data-selected')).toBe('true')
  })
})
