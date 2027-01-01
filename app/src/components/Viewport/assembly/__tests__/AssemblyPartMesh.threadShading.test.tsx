// An assembly instance shades a tapped bore from the bundle's posed face list:
// the geometry gets the thread attributes and the material runs the thread
// program. A body without threads keeps both plain, and an analysis mode wins.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as THREE from 'three'
import { render } from '@testing-library/react'
import type { PartFinish } from '@/types/cad'
import type { PartRenderItem } from '@/components/Viewport/partUtils'
import type { AssemblyThreadFaces } from '@/utils/assemblyBodies'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import AssemblyPartMesh from '../AssemblyPartMesh'

const { invalidate } = vi.hoisted(() => ({ invalidate: vi.fn() }))

vi.mock('@react-three/fiber', async () => (await import('@/testing/r3fMock')).r3fMockModule({}, invalidate))

vi.mock('@/utils/edgeSampling', () => ({ buildCurveSegments: () => new Float32Array(0) }))

const { surfaces } = vi.hoisted(() => ({ surfaces: [] as THREE.BufferGeometry[] }))

vi.mock('@/components/Geometry3D/partGeometry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/Geometry3D/partGeometry')>()
  return {
    ...actual,
    buildPartSurfaceGeometry: (mesh: Parameters<typeof actual.buildPartSurfaceGeometry>[0]) => {
      const geometry = actual.buildPartSurfaceGeometry(mesh)
      surfaces.push(geometry)
      return geometry
    },
  }
})

// Face 0 is the bore triangle, face 1 a floor triangle.
const item: PartRenderItem = {
  key: 'p1:body_0', featureId: 'p1', partId: 'p1:body_0',
  mesh: {
    vertices: new Float32Array([2.5, -0.5, 10, 2.5, 0.5, 10, 2.5, 0, 7, 5, 5, 10, 6, 5, 10, 5, 6, 10]),
    faces: new Uint32Array([0, 1, 2, 3, 4, 5]),
  },
  edges: [], visible: true,
}

const threads: AssemblyThreadFaces = {
  threads: [{ face: 0, center: [0, 0, 10], axis: [0, 0, -1], length: 6, pitch: 1 }],
  faceIds: new Uint32Array([0, 1]),
}

beforeEach(() => {
  surfaces.length = 0
  useViewOptionsStore.setState({ shading: true, edges: true, zebra: false, curvature: false, curvature_range: null, curvatureAutoRange: null })
})

function renderMesh(withThreads: AssemblyThreadFaces | undefined) {
  return render(
    <AssemblyPartMesh
      item={item}
      curves={[]}
      selected={false}
      aiming={false}
      onGrab={() => {}}
      threads={withThreads}
    />,
  )
}

const programKey = (container: HTMLElement): string =>
  (container.querySelector('meshphysicalmaterial') as unknown as { customProgramCacheKey?: () => string })
    .customProgramCacheKey?.() ?? ''

describe('AssemblyPartMesh thread shading', () => {
  it('puts both thread attributes on a body with a tapped bore and runs the thread program', () => {
    const { container } = renderMesh(threads)
    const surface = surfaces.at(-1)!
    expect((surface.getAttribute('aThreadCoord') as THREE.BufferAttribute).itemSize).toBe(4)
    expect((surface.getAttribute('aThreadAxis') as THREE.BufferAttribute).itemSize).toBe(3)
    expect(programKey(container)).toBe('thread')
  })

  it('leaves a body without threads plain', () => {
    const { container } = renderMesh(undefined)
    expect(surfaces.at(-1)!.getAttribute('aThreadCoord')).toBeUndefined()
    expect(programKey(container)).toBe('')
  })

  it('lets the curvature program replace the thread patch', () => {
    useViewOptionsStore.setState({ curvature: true })
    const { container } = renderMesh(threads)
    expect(programKey(container)).toBe('curvature-plain')
  })

  it('runs the body finish from the bundle with millimetre scale 1', () => {
    const withFinish: PartRenderItem = { ...item, look: { finish: { kind: 'fdm', up: 'z' } } }
    const { container } = render(
      <AssemblyPartMesh item={withFinish} curves={[]} selected={false} aiming={false} onGrab={() => {}} />,
    )
    expect(programKey(container)).toBe('finish:fdm')
  })

  it('asks the Canvas for a frame when a knurl mark changes its pattern or pitch', () => {
    const withMark = (threads: AssemblyThreadFaces) => (
      <AssemblyPartMesh item={item} curves={[]} selected={false} aiming={false} onGrab={() => {}} threads={threads} />
    )
    const knurl = (pitch: number): AssemblyThreadFaces => ({
      threads: [{ face: 0, center: [0, 0, 10], axis: [0, 0, -1], length: 6, pitch, wall: 2.5, pattern: 'diamond' }],
      faceIds: new Uint32Array([0, 1]),
    })
    const { rerender } = render(withMark(knurl(0.8)))
    invalidate.mockClear()
    rerender(withMark(knurl(1.2)))
    expect(invalidate).toHaveBeenCalledTimes(1)
  })

  it('asks the Canvas for a frame when the FDM direction changes', () => {
    const part = (finish: PartFinish) => (
      <AssemblyPartMesh item={{ ...item, look: { finish } }} curves={[]} selected={false} aiming={false} onGrab={() => {}} />
    )
    const { rerender } = render(part({ kind: 'fdm', up: 'y' }))
    invalidate.mockClear()
    rerender(part({ kind: 'fdm', up: 'x' }))
    expect(invalidate).toHaveBeenCalledTimes(1)
  })

  it('keeps the FDM finish after shading off then on', () => {
    const withFinish: PartRenderItem = { ...item, look: { finish: { kind: 'fdm', up: 'y' } } }
    const part = (showFaces: boolean) => (
      <AssemblyPartMesh
        item={withFinish}
        curves={[]}
        selected={false}
        aiming={false}
        onGrab={() => {}}
        showFaces={showFaces}
      />
    )
    const { container, rerender } = render(part(true))
    expect(programKey(container)).toBe('finish:fdm')

    rerender(part(false))
    expect(container.querySelector('meshphysicalmaterial')).toBeNull()

    rerender(part(true))
    expect(programKey(container)).toBe('finish:fdm')
  })

  it('installs the FDM finish on a body mounted with shading off', () => {
    const withFinish: PartRenderItem = { ...item, look: { finish: { kind: 'fdm', up: 'y' } } }
    const part = (showFaces: boolean) => (
      <AssemblyPartMesh
        item={withFinish}
        curves={[]}
        selected={false}
        aiming={false}
        onGrab={() => {}}
        showFaces={showFaces}
      />
    )
    const { container, rerender } = render(part(false))
    expect(container.querySelector('meshphysicalmaterial')).toBeNull()

    rerender(part(true))
    expect(programKey(container)).toBe('finish:fdm')
  })

  it('keeps the thread program after shading off then on', () => {
    const part = (showFaces: boolean) => (
      <AssemblyPartMesh
        item={item}
        curves={[]}
        selected={false}
        aiming={false}
        onGrab={() => {}}
        threads={threads}
        showFaces={showFaces}
      />
    )
    const { container, rerender } = render(part(true))
    expect(programKey(container)).toBe('thread')

    rerender(part(false))
    expect(container.querySelector('meshphysicalmaterial')).toBeNull()

    rerender(part(true))
    expect(programKey(container)).toBe('thread')
  })

  it('installs the thread program on a body mounted with shading off', () => {
    const part = (showFaces: boolean) => (
      <AssemblyPartMesh
        item={item}
        curves={[]}
        selected={false}
        aiming={false}
        onGrab={() => {}}
        threads={threads}
        showFaces={showFaces}
      />
    )
    const { container, rerender } = render(part(false))
    expect(container.querySelector('meshphysicalmaterial')).toBeNull()

    rerender(part(true))
    expect(programKey(container)).toBe('thread')
  })
})
