import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import type { PlaneTransform } from '@/types/cad'

/**
 * The sketch group's frame is not allowed to spring back to the world origin.
 * When the solve result is gone (the optimistic prune) the last frame the sketch
 * had still places it; when no frame is known at all the sketch is not drawn and
 * no draw/drag plane is mounted, because a gesture on it would write Front-local
 * points into a face sketch's document.
 */

const mounts = vi.hoisted(() => ({ drawPlane: 0, dragPlane: 0 }))

vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: {} }),
  useFrame: () => {},
}))
vi.mock('@react-three/drei', () => ({
  Html: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Line: () => null,
}))
vi.mock('@/components/Geometry3D/VertexDots', () => ({ VertexDot: () => null, VertexHighlight: () => null }))
vi.mock('@/components/Geometry3D/EntityLines', () => ({ EntityLines: () => null }))
vi.mock('@/components/Geometry3D/Surfaces', () => ({ TopologySurfaces: () => null }))
vi.mock('@/components/Geometry3D/Constraints', () => ({ ConstraintOverlays: () => null }))
vi.mock('@/components/Geometry3D/Dragging', () => ({
  DragPlane: () => { mounts.dragPlane++; return null },
  DragSnapIndicator: () => null,
}))
vi.mock('@/components/Geometry3D/InferredContactMarkers', () => ({ InferredContactMarkers: () => null }))
vi.mock('@/components/Geometry3D/Drawing', () => ({
  DrawPreview: () => null,
  DrawPlane: () => { mounts.drawPlane++; return null },
}))
vi.mock('@/components/Geometry3D/dimensions/Preview', () => ({ DimensionPreview: () => null }))
vi.mock('@/hooks/useWasmDragSolve', () => ({
  useWasmDragSolve: () => ({ sketch: null, engaged: false }),
}))
vi.mock('@/kernel/features/sketch', () => ({
  resolvedKindsOfSketch: () => ({}),
  setSketchTopology: () => {},
}))
vi.mock('@/picking', () => ({
  useSketchIdRegistration: () => {},
  useSketchSurfaceIdRegistration: () => {},
  publishProbeSketchPlane: () => {},
}))

import Geometry3D from '@/components/Geometry3D'
import { useSketchUiStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { planeRotationFromTransform } from '@/components/Geometry3D/utils'

const FEATURE = 'S1'
const FACE_QUERY = '?1;@sketch0abc:flatface'

// Rx(-90) with an offset origin: unmistakably not the identity frame.
const FACE: PlaneTransform = {
  rotation: [1, 0, 0, 0, 0, -1, 0, 1, 0],
  origin: [2, 4, 6],
}

function renderSketch(props: {
  plane?: string
  activeFeatureId?: string
  result?: { plane_transform?: PlaneTransform; originLocal?: [number, number] }
  rememberedFrame?: { plane_transform: PlaneTransform; originLocal?: [number, number]; plane?: string }
  editFrame?: PlaneTransform
  solveStatus?: string
}) {
  return render(
    <Geometry3D
      featureId={FEATURE}
      solved={{}}
      activeFeatureId={props.activeFeatureId}
      visible
      suppressed={false}
      {...props}
    />,
  )
}

beforeEach(() => {
  mounts.drawPlane = 0
  mounts.dragPlane = 0
  useSketchUiStore.setState({ showConstraintTiles: true })
  useEditorState.setState({ drag: null, dragCommitted: false, activeFeatureId: FEATURE })
})

describe('Geometry3D frame resolution', () => {
  it('places the group on the remembered frame when this solve has none', () => {
    const { container } = renderSketch({
      plane: FACE_QUERY,
      rememberedFrame: { plane_transform: FACE, originLocal: [1, 2], plane: FACE_QUERY },
    })
    const group = container.querySelector('group')
    expect(group).not.toBeNull()
    expect(group!.getAttribute('position')!.split(',').map(v => Number(v.trim())))
      .toEqual(FACE.origin)
    const rotation = group!.getAttribute('rotation')!.split(',').map(v => Number(v.trim()))
    const expected = planeRotationFromTransform(FACE)
    expect(rotation).toHaveLength(3)
    rotation.forEach((angle, i) => expect(angle).toBeCloseTo(expected[i], 6))
  })

  it('places a failed face sketch on its stored edit-time frame after a reload', () => {
    // A reloaded document has no session frame memory, and the broken pick
    // leaves the result an exception with no transform. The stored frame is the
    // only guide; the status itself stays the solve's error.
    const { container } = renderSketch({
      plane: FACE_QUERY,
      editFrame: FACE,
      solveStatus: 'exception',
    })
    const group = container.querySelector('group')
    expect(group).not.toBeNull()
    expect(group!.getAttribute('position')!.split(',').map(v => Number(v.trim())))
      .toEqual(FACE.origin)
    const rotation = group!.getAttribute('rotation')!.split(',').map(v => Number(v.trim()))
    const expected = planeRotationFromTransform(FACE)
    rotation.forEach((angle, i) => expect(angle).toBeCloseTo(expected[i], 6))
  })

  it('renders nothing and mounts no draw plane when no frame is known', () => {
    const { container } = renderSketch({ plane: FACE_QUERY })
    expect(container.innerHTML).toBe('')
    expect(mounts.drawPlane).toBe(0)
    expect(mounts.dragPlane).toBe(0)
  })

  it('renders nothing and mounts no draw plane for an unplaced sketch, edit frame or not', () => {
    const { container } = renderSketch({ editFrame: FACE })
    expect(container.innerHTML).toBe('')
    expect(mounts.drawPlane).toBe(0)
    expect(mounts.dragPlane).toBe(0)
  })

  it('renders nothing for an open edit on a broken plane even with an edit frame', () => {
    const { container } = renderSketch({
      plane: FACE_QUERY,
      editFrame: FACE,
      activeFeatureId: FEATURE,
      solveStatus: 'exception',
    })
    expect(container.innerHTML).toBe('')
    expect(mounts.drawPlane).toBe(0)
    expect(mounts.dragPlane).toBe(0)
  })

  it('does not use a remembered frame that belongs to another plane', () => {
    // The user re-picked the plane; the old frame is a position known to be
    // wrong, so nothing is drawn until the new plane resolves.
    const { container } = renderSketch({
      plane: '?2;@sketch1def:flatface',
      rememberedFrame: { plane_transform: FACE, plane: FACE_QUERY },
    })
    expect(container.innerHTML).toBe('')
    expect(mounts.drawPlane).toBe(0)
    expect(mounts.dragPlane).toBe(0)
  })

  it('still draws a builtin sketch with no solve result', () => {
    const { container } = renderSketch({ plane: '@builtin_plane_top' })
    expect(container.querySelector('group')).not.toBeNull()
    expect(mounts.drawPlane).toBe(1)
  })
})
