// "Normal to" and "New Sketch" on a hovered face are only offered for a face the
// kernel classified as flat. The hover path runs dispatcher -> registry ->
// Part3D -> store -> buildContextMenu, and this drives that whole chain with a
// real Part3D so a curved face cannot slip through on a local normal.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { brepFaceAdapter, clearAllHover } from '@/components/Viewport/idDispatch/brepAdapters'
import { resetPartCallbacksForTest } from '@/picking/partDispatchCallbacks'
import { faceFrameFromSolve } from '@/viewport/faceFrameFromSolve'
import { partKeyFor } from '@/picking/pickKey'
import { buildContextMenu } from '@/pages/buildContextMenu'
import type { BuildContextMenuCallbacks } from '@/pages/buildContextMenu'
import type { Mesh3D } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

// Face 0 is a flat cap; face 1 is tagged as a cylinder. Its triangles are flat
// here on purpose, so only the B-rep surface type can tell the two apart.
const mesh: Mesh3D = {
  vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 3, 1, 0, 3, 0, 1, 3]),
  faces: new Uint32Array([0, 1, 2, 3, 4, 5]),
  triangle_to_face: [0, 1],
  face_queries: ['?flatQ', '?cylQ'],
  face_data: [
    { centroid: [0, 0, 0], normal: [0, 0, 1], surface_type: 'flatface' },
    { centroid: [0, 0, 3], normal: [1, 0, 0], surface_type: 'cylinderface' },
  ],
}

const noop = () => {}
const callbacks: BuildContextMenuCallbacks = {
  onRebuild: noop, onRemoveDanglingContent: noop, onToggleVisibility: noop,
  onToggleSuppression: noop, onExitSketch: noop,
  onDeleteFeature: noop, onRequestRename: noop, onAlignToFace: noop,
  onNormalToPlane: noop, onAlignCameraToSketchPlane: noop, onToggleConstraintTiles: noop,
  onSetPartColorPopover: noop, onExportPart: noop, onNewSketchOnPlane: noop,
  onFreezeProjection: noop,
  onSetVisibility: noop, onDeletePart: noop, onSetSuppression: noop, onDeleteTargets: noop,
}

// The menu keeps a fixed board now, so the surface commands are always present
// and only the enabled ones say whether the hover resolved to a sketch surface.
function viewportMenuEnabledLabels(): string[] {
  const s = useSketchEditorStore.getState()
  return buildContextMenu({
    pos: [0, 0],
    targetId: undefined,
    targetPartId: null,
    hoveredSelectionId: s.hoveredSelectionId,
    hoveredFaceNormal: s.hoveredFaceNormal,
    hoveredFaceCenter: s.hoveredFaceCenter,
    selectedNormalTarget: null,
    surface: 'viewport',
    features: [],
    visibleFeatures: new Set(),
    activeSketchFeatureId: undefined,
    showConstraintTiles: false,
    partLabels: {},
    builtInIds: new Set(),
    hasDanglingContent: () => false,
    projectedTargetIds: [],
    visibleParts: undefined,
    visibilityTargets: null,
    suppressionTargets: null,
    deleteTargets: null,
    colorTargets: null,
  }, callbacks).items.filter(i => !i.disabled).map(i => i.label)
}

const partKey = partKeyFor('ex1', 'body_ex1')

beforeEach(async () => {
  resetPartCallbacksForTest()
  clearAllHover()
  useEditorState.setState({
    normalSelection: new Set(),
    selectedPicks: new Map(),
  })
  const { default: Part3D } = await import('@/components/Geometry3D/Part3D')
  render(<Part3D featureId="ex1" partId="body_ex1" mesh={mesh} />)
})

afterEach(() => {
  cleanup()
  clearAllHover()
})

describe('Part3D hover feeds Normal to only for flat faces', () => {
  it('a hovered flat face gets New Sketch and Normal to', () => {
    brepFaceAdapter.onHover('?flatQ', `${partKey}#face#0`)
    expect(useSketchEditorStore.getState().hoveredFaceNormal).not.toBeNull()
    expect(viewportMenuEnabledLabels()).toEqual(['New Sketch', 'Normal to', 'Rebuild'])
  })

  it('a hovered curved face gets neither, despite a local normal', () => {
    brepFaceAdapter.onHover('?cylQ', `${partKey}#face#1`)
    expect(useSketchEditorStore.getState().hoveredFaceNormal).toBeNull()
    const labels = viewportMenuEnabledLabels()
    expect(labels).not.toContain('Normal to')
    expect(labels).not.toContain('New Sketch')
  })

  it('moving from a flat face onto a curved one drops the flat face frame', () => {
    brepFaceAdapter.onHover('?flatQ', `${partKey}#face#0`)
    brepFaceAdapter.onHover('?cylQ', `${partKey}#face#1`)
    expect(useSketchEditorStore.getState().hoveredFaceNormal).toBeNull()
    expect(viewportMenuEnabledLabels()).not.toContain('Normal to')
  })

  it('the selection path agrees with hover on the same mounted body', () => {
    const parts = { body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [], mesh } }
    expect(faceFrameFromSolve(parts, '?flatQ', `${partKey}#face#0`)).not.toBeNull()
    expect(faceFrameFromSolve(parts, '?cylQ', `${partKey}#face#1`)).toBeNull()
  })
})
