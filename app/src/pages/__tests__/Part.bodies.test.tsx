import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PartDocumentPanel } from '@/components/layout/PartDocumentPanel'
import { getPartsToRender } from '@/components/Viewport/partUtils'
import type { PartFeature, PartResult, Mesh3D } from '@/types/cad'
import { usePartEditorStore } from '@/stores/partEditorStore'

import { PartEditorProvider } from '@/contexts/PartEditorContext'
import type { PartEditorCallbacks } from '@/contexts/PartEditorContext'
import { useEditorState } from '@/hooks/useEditorState'

const TEST_CUBE_MESH: Mesh3D = {
  vertices: [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]],
  faces: [[0,1,2],[0,2,3],[4,5,6],[4,6,7],[0,4,5],[0,5,1],[1,5,6],[1,6,2],[2,6,7],[2,7,3],[3,7,4],[3,4,0]],
}

const TEST_PARTS: Record<string, PartResult> = {
  body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [], mesh: TEST_CUBE_MESH },
}

const extrudeFeature: PartFeature = {
  id: 'ex1',
  kind: 'extrude',
  extrude: { sketch: '$sk1', distance: 10, direction: 'normal' },
}

function makeCallbacks(): PartEditorCallbacks {
  return {
    onToggleSelect: vi.fn(),
    onEnterEditSketch: vi.fn(),
    onExitEditSketch: vi.fn(),
    onEnterEditFeature: vi.fn(),
    onExitEditFeature: vi.fn(),
    onEditCommit: vi.fn(),
    onEditCancel: vi.fn(),
    onToggleVisibility: vi.fn(),
    onRightClick: vi.fn(),
    onMutation: vi.fn(),
    onSetRollbackPosition: vi.fn(),
  }
}

function renderSidebar(features: PartFeature[], solveResults?: Record<string, unknown>, parts?: Record<string, PartResult | undefined>) {
  usePartEditorStore.setState({
    features,
    visibleFeatures: new Set(features.map(f => f.id)),
    doc: null,
    visibleParts: new Set(),
    partLabels: {},
    solveResults: solveResults ?? {},
    parts: (parts ?? {}) as Record<string,
    PartResult>,
    isRebuilding: false,
    featureTimings: {},
  })
  useEditorState.setState({
    editingFeatureId: null,
    rollbackPosition: null,
  })
  useEditorState.setState({
    normalSelection: new Set(),
    activePickField: null,
    modeStack: [],
  })
  return render(
    <PartEditorProvider value={makeCallbacks()}>
      <PartDocumentPanel />
    </PartEditorProvider>
  )
}

beforeEach(() => {
  usePartEditorStore.setState({
    features: [],
    visibleFeatures: new Set(),
    doc: null,
    visibleParts: new Set(),
    partLabels: {},
    solveResults: {},
    parts: {},
    isRebuilding: false,
    featureTimings: {},
  })
  useEditorState.setState({
    rollbackPosition: null,
    editingFeatureId: null,
  })
  useEditorState.setState({
    normalSelection: new Set(),
    activePickField: null,
    modeStack: [],
  })
})

// The health badge on the icon of the row holding `el`: 'Error', 'Warning' or
// null. The label itself never carries the status.
function healthOf(el: Element | null): string | null {
  return el?.closest('.feature-item')?.querySelector('.row-icon > .row-badge')?.getAttribute('aria-label') ?? null
}

describe('extrude feature health badge', () => {
  it('shows no badge when status ok and mesh present', () => {
    renderSidebar(
      [extrudeFeature],
      { ex1: { status: 'ok', body_id: 'body_ex1' } },
      TEST_PARTS,
    )
    expect(healthOf(document.querySelector('.feature-name'))).toBeNull()
  })

  it('shows an error badge when status ok but no mesh (mesh_error)', () => {
    const partsWithError: Record<string, PartResult> = {
      body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [], mesh_error: 'no shape' },
    }
    renderSidebar(
      [extrudeFeature],
      { ex1: { status: 'ok', body_id: 'body_ex1' } },
      partsWithError,
    )
    const name = screen.getByTitle('no shape')
    expect(healthOf(name)).toBe('Error')
    expect(name.className).toBe('feature-name')
  })

  it('shows an error badge when feature has exception', () => {
    renderSidebar(
      [extrudeFeature],
      { ex1: { status: 'exception', body_id: 'body_ex1', exception: 'sketch not found' } },
      TEST_PARTS,
    )
    expect(healthOf(screen.getByTitle('sketch not found'))).toBe('Error')
  })

  it('shows a warning badge, not an error, when the feature solved partially', () => {
    // A partial fillet/chamfer built a valid solid; the row must warn rather
    // than fail like an exception.
    const filletFeature: PartFeature = { id: 'fil1', kind: 'fillet', fillet: { edges: ['?x'], radius: 1 } }
    renderSidebar(
      [filletFeature],
      { fil1: { status: 'partial', body_id: 'body_ex1', exception: '1 edge(s) could not be applied' } },
      TEST_PARTS,
    )
    const name = screen.getByTitle('1 edge(s) could not be applied')
    expect(healthOf(name)).toBe('Warning')
    expect(name.className).toBe('feature-name')
  })

  it('shows no badge when no solve result', () => {
    renderSidebar([extrudeFeature], undefined, undefined)
    expect(healthOf(document.querySelector('.feature-name'))).toBeNull()
  })

  it('does not fail a sketch for its constraint status', () => {
    // A sketch's status is its constraint level, never 'ok'. An
    // underconstrained sketch is the normal state of a new sketch: a warning
    // at most, never an error.
    const sketchFeature: PartFeature = { id: 'sk1', kind: 'sketch' }
    renderSidebar([sketchFeature], { sk1: { status: 'underconstrained' } }, {})
    expect(healthOf(document.querySelector('.feature-name'))).not.toBe('Error')
  })

  // The row used to consult the solve result only for a hardcoded list of
  // kinds, so a kind outside it failed in complete silence: the geometry did
  // not change and nothing said why.
  it.each([
    ['delete_body', { id: 'db1', kind: 'delete_body', delete_body: { bodies: ['@gone'] } }, 'part not found'],
    ['import_step', { id: 'imp1', kind: 'import_step' }, 'STEP parse failed'],
    ['mirror', { id: 'mir1', kind: 'mirror' }, 'no mirror plane'],
    ['plane', { id: 'pl1', kind: 'plane' }, 'reference face gone'],
    ['sketch', { id: 'sk1', kind: 'sketch' }, 'plane not found'],
  ])('shows an error badge when a %s feature throws', (_kind, feature, message) => {
    renderSidebar([feature as PartFeature], { [(feature as PartFeature).id]: { status: 'exception', exception: message } }, {})
    expect(healthOf(screen.getByTitle(message))).toBe('Error')
  })

  it('does not badge a suppressed feature', () => {
    // 'suppressed' is the user switching the feature off, and the row already
    // says so by striking the name through.
    renderSidebar([extrudeFeature], { ex1: { status: 'suppressed' } }, {})
    expect(healthOf(document.querySelector('.feature-name'))).toBeNull()
  })
})

describe('no filter-by-kind for bodies', () => {
  it('getBodiesToRender iterates Object.entries(bodies), not features.filter(kind)', () => {
    const src = getPartsToRender.toString()
    expect(src).toContain('Object.entries')
    expect(src).toContain('parts')
    expect(/bodies.*filter.*kind/.test(src)).toBe(false)
  })
})
