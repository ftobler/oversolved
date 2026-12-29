import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import * as THREE from 'three'
import type { PartLook } from '@/types/cad'
import type { PartRenderItem } from '@/components/Viewport/partUtils'
import type { EdgeCurve } from '@/kernel/partBundle'
import AssemblyPartMesh from '../AssemblyPartMesh'
import { COLOR_PART_DEFAULT, COLOR_PART_SELECTED } from '@/components/Geometry3D/constants'

/**
 * AssemblyPartMesh's only interaction logic is the grab guard: a non-primary
 * button, or any click while a mate or section slot is armed, must not grab
 * (drag) the part. The armed click is the gesture the mate picker consumes, so
 * grabbing here would drag the part away from the anchor the user was aiming
 * at; Shift and Ctrl are ordinary click modifiers outside aiming.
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

function makeItem(look?: PartLook): PartRenderItem {
  return {
    key: 'b1', featureId: 'F1', partId: 'b1',
    mesh: {} as PartRenderItem['mesh'],
    edges: [], visible: true,
    ...(look !== undefined && { look }),
  }
}

function renderPart(overrides: {
  aiming?: boolean; selected?: boolean; showFaces?: boolean; showEdges?: boolean; look?: PartLook
} = {}) {
  const onGrab = vi.fn()
  const { container } = render(
    <AssemblyPartMesh
      item={makeItem(overrides.look)}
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

// React DOM does not add the R3F `point` field to a synthetic pointer event,
// so invoke the mesh's own handler with the event shape R3F hands it.
function pressMesh(
  mesh: Element,
  init: { button?: number; shiftKey?: boolean; ctrlKey?: boolean } = {},
) {
  const key = Object.keys(mesh).find(k => k.startsWith('__reactProps$'))!
  const props = (mesh as unknown as Record<string, Record<string, unknown>>)[key]
  const onPointerDown = props.onPointerDown as (e: unknown) => void
  onPointerDown({
    button: 0, shiftKey: false, ctrlKey: false,
    point: { x: 1, y: 2, z: 3 },
    stopPropagation: () => {},
    ...init,
  })
}

describe('AssemblyPartMesh grab guard', () => {
  it('renders the body mesh', () => {
    const { mesh } = renderPart()
    expect(mesh).not.toBeNull()
  })

  it('ignores a non-primary button', () => {
    const { mesh, onGrab } = renderPart()
    pressMesh(mesh, { button: 2 })
    expect(onGrab).not.toHaveBeenCalled()
  })

  it('still grabs on a shift-click and on a ctrl-click outside aiming', () => {
    const shift = renderPart()
    pressMesh(shift.mesh, { shiftKey: true })
    expect(shift.onGrab).toHaveBeenCalledTimes(1)
    expect(shift.onGrab.mock.calls[0][0]).toEqual([1, 2, 3])

    const ctrl = renderPart()
    pressMesh(ctrl.mesh, { ctrlKey: true })
    expect(ctrl.onGrab).toHaveBeenCalledTimes(1)
  })

  it('ignores a primary click while a mate slot is armed', () => {
    const { mesh, onGrab } = renderPart({ aiming: true })
    pressMesh(mesh)
    expect(onGrab).not.toHaveBeenCalled()
  })
})

describe('AssemblyPartMesh body colour', () => {
  const faceColor = (container: HTMLElement): string | null =>
    container.querySelector('meshphysicalmaterial')?.getAttribute('color') ?? null

  it('draws the instance in its part document\'s body colour', () => {
    expect(faceColor(renderPart({ look: { color: '#808080' } }).container)).toBe('#808080')
  })

  it('falls back to the assembly default without one', () => {
    expect(faceColor(renderPart().container)).toBe(COLOR_PART_DEFAULT)
  })

  it('lets the selection colour win over the body colour', () => {
    expect(faceColor(renderPart({ look: { color: '#808080' }, selected: true }).container)).toBe(COLOR_PART_SELECTED)
  })
})

describe('AssemblyPartMesh material', () => {
  // React keeps the props of a DOM element it rendered on the element itself.
  // Read there rather than from attributes, which drop a bare boolean and turn
  // every number into text.
  const material = (container: HTMLElement): Record<string, unknown> => {
    const element = container.querySelector('meshphysicalmaterial')!
    const key = Object.keys(element).find(k => k.startsWith('__reactProps$'))!
    const { ref: _ref, ...props } = (element as unknown as Record<string, Record<string, unknown>>)[key]
    return props
  }

  it('draws a metal part as metal', () => {
    const props = material(renderPart({ look: { metalness: 1, roughness: 0.2 } }).container)
    expect(props).toMatchObject({ metalness: 1, roughness: 0.2, transparent: false, depthWrite: true, opacity: 1 })
  })

  it('draws a half transparent part at half opacity, without writing depth', () => {
    const props = material(renderPart({ look: { transparency: 0.5 } }).container)
    expect(props).toMatchObject({ opacity: 0.5, transparent: true, depthWrite: false })
  })

  it('passes transmission on, so a glass part is glass', () => {
    expect(material(renderPart({ look: { transmission: 0.6 } }).container)).toMatchObject({ transmission: 0.6, transparent: true })
  })

  it('keeps the material of a selected part and changes only its colour', () => {
    const look = { color: '#808080', metalness: 1, roughness: 0.2, transparency: 0.5 }
    const plain = material(renderPart({ look }).container)
    expect(material(renderPart({ look, selected: true }).container)).toEqual({ ...plain, color: COLOR_PART_SELECTED })
    expect(plain).toMatchObject({ metalness: 1, opacity: 0.5 })
  })

  it('draws one side only while no section is on', () => {
    expect(material(renderPart({ look: { transparency: 0.5 } }).container).side).toBe(THREE.FrontSide)
  })

  it('recompiles a mounted part whose look turns from opaque to transparent', () => {
    // three bakes "opaque" into the program and does not look again when only
    // `transparent` moves, so without this the part would stay solid.
    const draw = (look: PartLook) => (
      <AssemblyPartMesh item={makeItem(look)} curves={[]} selected={false} aiming={false} onGrab={() => {}} />
    )
    const { container, rerender } = render(draw({ color: '#808080' }))
    const element = container.querySelector('meshphysicalmaterial') as unknown as { needsUpdate?: boolean }
    element.needsUpdate = false
    rerender(draw({ color: '#404040' }))
    expect(element.needsUpdate).toBe(false)
    rerender(draw({ color: '#404040', transparency: 0.5 }))
    expect(element.needsUpdate).toBe(true)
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
