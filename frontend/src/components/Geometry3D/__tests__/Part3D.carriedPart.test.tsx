// A carried body keeps every render input's identity, and the face ID
// registration keys its effect on `[featureId, partId, mesh]`. Rerendering with
// the same carried body must therefore leave the face layer alone: that
// registration copies the whole non-indexed triangle set, and redoing it for an
// untouched body is exactly the per-body cost the mesh identity carry removes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import type { Mesh3D } from '@/types/cad'

import { IdPipeline } from '@/picking/IdPipeline'
import { setLivePipeline } from '@/picking/IdPipelineContext'
import Part3D from '@/components/Geometry3D/Part3D'

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

const mesh: Mesh3D = {
  vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  faces: new Uint32Array([0, 1, 2]),
  triangle_to_face: [0],
  face_queries: ['?f0'],
}

let pipeline: IdPipeline

beforeEach(() => {
  pipeline = new IdPipeline({ width: 100, height: 100 })
  setLivePipeline(pipeline)
})

afterEach(() => {
  cleanup()
  setLivePipeline(null)
  pipeline.dispose()
})

describe('Part3D face registration across a carried body', () => {
  it('registers once for a body whose object survives the solve', async () => {
    const register = vi.spyOn(pipeline.faceLayer, 'registerPart')
    const carried = { mesh, edges: undefined }

    const { rerender } = render(
      <Part3D featureId="ex1" partId="body_ex1" mesh={carried.mesh} edges={carried.edges} />
    )
    expect(register).toHaveBeenCalledTimes(1)

    // The next solve hands Part3D the same carried body: no dependency moves.
    rerender(
      <Part3D featureId="ex1" partId="body_ex1" mesh={carried.mesh} edges={carried.edges} />
    )
    expect(register).toHaveBeenCalledTimes(1)
  })

  it('re-registers when the body\'s mesh is a new one', async () => {
    const register = vi.spyOn(pipeline.faceLayer, 'registerPart')

    const { rerender } = render(
      <Part3D featureId="ex1" partId="body_ex1" mesh={mesh} />
    )
    expect(register).toHaveBeenCalledTimes(1)

    // The control for the count above: a re-tessellated mesh does move the dep.
    const retessellated: Mesh3D = { ...mesh, vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) }
    rerender(<Part3D featureId="ex1" partId="body_ex1" mesh={retessellated} />)
    expect(register).toHaveBeenCalledTimes(2)
  })
})
