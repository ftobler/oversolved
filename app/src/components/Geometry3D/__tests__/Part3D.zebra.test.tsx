// The zebra row is a viewer preference, so the body reads it from the store
// instead of taking another prop. What this render can observe is the material
// tag and the fact that toggling never grows the material count: the patch is
// installed on the one declarative material, so no per-toggle instance leaks.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import type { Mesh3D, PartFinish } from '@/types/cad'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'

const { invalidate } = vi.hoisted(() => ({ invalidate: vi.fn() }))

vi.mock('@react-three/fiber', async () => (await import('@/testing/r3fMock')).r3fMockModule({}, invalidate))

const mesh: Mesh3D = {
  vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  faces: new Uint32Array([0, 1, 2]),
  face_queries: ['f0'],
  triangle_to_face: [0],
}

const defaults = {
  shading: true,
  edges: true,
  zebra: false,
  curvature: false,
  zebra_stripes: 12,
  curvature_kind: 'mean' as const,
  curvature_range: null,
}

beforeEach(() => {
  useViewOptionsStore.setState({ ...defaults })
})

async function renderPart(props: Record<string, unknown> = {}) {
  const { default: Part3D } = await import('@/components/Geometry3D/Part3D')
  return render(<Part3D featureId="ex1" partId="body_ex1" mesh={mesh} {...props} />)
}

function materialName(container: HTMLElement): string | null {
  const material = container.querySelector('meshphysicalmaterial')
  return material ? (material.getAttribute('name') ?? (material as unknown as { name: string }).name ?? null) : null
}

function programKey(container: HTMLElement): string {
  const material = container.querySelector('meshphysicalmaterial') as unknown as
    { customProgramCacheKey?: () => string } | null
  return material?.customProgramCacheKey?.() ?? ''
}

describe('Part3D surface finish', () => {
  it('asks the Canvas for a frame when the FDM direction changes', async () => {
    const { default: Part3D } = await import('@/components/Geometry3D/Part3D')
    const part = (finish: PartFinish) => <Part3D featureId="ex1" partId="body_ex1" mesh={mesh} finish={finish} />
    const { rerender } = render(part({ kind: 'fdm', up: 'y' }))
    invalidate.mockClear()
    rerender(part({ kind: 'fdm', up: 'x' }))
    expect(invalidate).toHaveBeenCalledTimes(1)
  })

  it('keeps the FDM finish after shading off then on', async () => {
    const { default: Part3D } = await import('@/components/Geometry3D/Part3D')
    const part = (showFaces: boolean) => (
      <Part3D
        featureId="ex1"
        partId="body_ex1"
        mesh={mesh}
        finish={{ kind: 'fdm', up: 'y' }}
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

  it('installs the FDM finish on a body mounted with shading off', async () => {
    const { default: Part3D } = await import('@/components/Geometry3D/Part3D')
    const part = (showFaces: boolean) => (
      <Part3D
        featureId="ex1"
        partId="body_ex1"
        mesh={mesh}
        finish={{ kind: 'fdm', up: 'y' }}
        showFaces={showFaces}
      />
    )
    const { container, rerender } = render(part(false))
    expect(container.querySelector('meshphysicalmaterial')).toBeNull()

    rerender(part(true))
    expect(programKey(container)).toBe('finish:fdm')
  })
})

describe('Part3D zebra', () => {
  it('uses the plain body material while zebra is off', async () => {
    const { container } = await renderPart()
    expect(materialName(container)).toBe('body-material')
  })

  it('tags the material as the zebra program while zebra is on', async () => {
    useViewOptionsStore.setState({ zebra: true })
    const { container } = await renderPart()
    expect(materialName(container)).toBe('zebra-material')
  })

  it('does not accumulate material instances across toggles', async () => {
    useViewOptionsStore.setState({ zebra: true })
    const on = await renderPart()
    expect(on.container.querySelectorAll('meshphysicalmaterial')).toHaveLength(1)
    on.unmount()

    useViewOptionsStore.setState({ zebra: false })
    const off = await renderPart()
    expect(off.container.querySelectorAll('meshphysicalmaterial')).toHaveLength(1)
    expect(materialName(off.container)).toBe('body-material')
  })

  it('draws no zebra material while shading is off', async () => {
    useViewOptionsStore.setState({ zebra: true })
    const { container } = await renderPart({ showFaces: false })
    expect(container.querySelector('meshphysicalmaterial')).toBeNull()
  })
})
