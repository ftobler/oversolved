import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import type { PartRenderItem } from '@/components/Viewport/partUtils'
import type { EdgeCurve } from '@/kernel/partBundle'
import AssemblyPartMesh from '../AssemblyPartMesh'
import { COLOR_PART_DEFAULT, COLOR_PART_SELECTED } from '@/components/Geometry3D/constants'

/**
 * AssemblyPartMesh's only interaction logic is the grab guard: a non-primary
 * button, a ctrl-click, or any click while a mate reference is armed must not
 * grab (drag) the part. The last two are the same gesture the mate picker
 * consumes, so grabbing here would drag the part away from the anchor the user
 * was aiming at.
 */

vi.mock('@react-three/fiber', async () => (await import('@/testing/r3fMock')).r3fMockModule())

vi.mock('@/components/Geometry3D/partGeometry', () => ({
  buildBodyGeometry: () => ({
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }),
  // The item carries no real mesh; these tests only need the element to mount
  // and the geometry to be disposable.
  buildPartSurfaceGeometry: () => ({ dispose: () => {} }),
}))

vi.mock('@/utils/edgeSampling', () => ({
  // One segment, so the wireframe half of the shading/edges rows has an
  // element to find. The grab tests never look at it.
  buildCurveSegments: () => new Float32Array([0, 0, 0, 1, 0, 0]),
}))

function makeItem(color?: string): PartRenderItem {
  return {
    key: 'b1', featureId: 'F1', partId: 'b1',
    mesh: {} as PartRenderItem['mesh'],
    edges: [], visible: true,
    ...(color !== undefined && { color }),
  }
}

function renderPart(overrides: {
  aiming?: boolean; selected?: boolean; showFaces?: boolean; showEdges?: boolean; color?: string
} = {}) {
  const onGrab = vi.fn()
  const { container } = render(
    <AssemblyPartMesh
      item={makeItem(overrides.color)}
      curves={[] as EdgeCurve[]}
      selected={overrides.selected ?? false}
      aiming={overrides.aiming ?? false}
      onGrab={onGrab}
      showFaces={overrides.showFaces ?? true}
      showEdges={overrides.showEdges ?? true}
    />,
  )
  const mesh = container.querySelector('mesh')!
  return { container, mesh, onGrab }
}

describe('AssemblyPartMesh grab guard', () => {
  it('renders the body mesh', () => {
    const { mesh } = renderPart()
    expect(mesh).not.toBeNull()
  })

  it('ignores a non-primary button', () => {
    const { mesh, onGrab } = renderPart()
    fireEvent.pointerDown(mesh, { button: 2 })
    expect(onGrab).not.toHaveBeenCalled()
  })

  it('ignores a ctrl-click (it aims a mate reference instead)', () => {
    const { mesh, onGrab } = renderPart()
    fireEvent.pointerDown(mesh, { button: 0, ctrlKey: true })
    expect(onGrab).not.toHaveBeenCalled()
  })

  it('ignores a primary click while a mate slot is armed', () => {
    const { mesh, onGrab } = renderPart({ aiming: true })
    fireEvent.pointerDown(mesh, { button: 0 })
    expect(onGrab).not.toHaveBeenCalled()
  })
})

describe('AssemblyPartMesh body colour', () => {
  const faceColor = (container: HTMLElement): string | null =>
    container.querySelector('meshstandardmaterial')?.getAttribute('color') ?? null

  it('draws the instance in its part document\'s body colour', () => {
    expect(faceColor(renderPart({ color: '#808080' }).container)).toBe('#808080')
  })

  it('falls back to the assembly default without one', () => {
    expect(faceColor(renderPart().container)).toBe(COLOR_PART_DEFAULT)
  })

  it('lets the selection colour win over the body colour', () => {
    expect(faceColor(renderPart({ color: '#808080', selected: true }).container)).toBe(COLOR_PART_SELECTED)
  })
})

describe('AssemblyPartMesh viewer layers', () => {
  // The assembly spec registers its pick layers scene-wide, but the mesh is
  // also an R3F raycast target, so a "hidden" face must not be mounted at all:
  // an invisible-but-present mesh would still swallow the grab.
  it('draws both layers by default, which is today\'s look', () => {
    const { container } = renderPart()
    expect(container.querySelector('mesh')).not.toBeNull()
    expect(container.querySelector('linesegments')).not.toBeNull()
  })

  it('shading off removes the mesh, leaving the wireframe drawn', () => {
    const { container } = renderPart({ showFaces: false })
    expect(container.querySelector('mesh')).toBeNull()
    expect(container.querySelector('linesegments')).not.toBeNull()
  })

  it('edges off removes the wireframe, leaving the mesh drawn', () => {
    const { container } = renderPart({ showEdges: false })
    expect(container.querySelector('linesegments')).toBeNull()
    expect(container.querySelector('mesh')).not.toBeNull()
  })
})
