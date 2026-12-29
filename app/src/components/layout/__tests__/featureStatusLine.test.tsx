/**
 * The feature status model, end to end through the real part panels: one mark
 * per feature (featureFailure), drawn the same way in the tree row and in the
 * status card under the floating FeatureEditPanel, for every kind. These pin
 * the few states a user can observe so no editor grows its own failure display
 * again:
 *   - healthy: no badge, no line
 *   - error: red badge on the row's icon, red line, same words
 *   - warning (partial result or solver fallback): amber badge, amber line
 *   - per-pick verdicts of a partial result marked on the chips
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { PartDocumentPanel } from '@/components/layout/PartDocumentPanel'
import { FeatureEditPanel } from '@/components/layout/FeatureEditPanel'
import type { PartFeature, PartResult } from '@/types/cad'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { PartEditorProvider, type PartEditorCallbacks } from '@/contexts/PartEditorContext'
import { useEditorState } from '@/hooks/useEditorState'

function callbacks(): PartEditorCallbacks {
  return {
    onToggleSelect: vi.fn(), onEnterEditSketch: vi.fn(), onExitEditSketch: vi.fn(),
    onEnterEditFeature: vi.fn(), onExitEditFeature: vi.fn(), onEditCommit: vi.fn(),
    onEditCancel: vi.fn(), onToggleVisibility: vi.fn(), onRightClick: vi.fn(),
    onMutation: vi.fn(), onSetRollbackPosition: vi.fn(),
  }
}

/** Render the navigator and the floating edit panel with `feature` open, the
 *  way the part editor mounts them on either side of the viewport. */
function renderEditing(feature: PartFeature, solveResults: Record<string, unknown>, parts: Record<string, PartResult> = {}) {
  usePartEditorStore.setState({
    features: [feature], visibleFeatures: new Set([feature.id]), doc: { version: 1, kind: 'part', features: [feature] } as never,
    visibleParts: new Set(), partLabels: {}, solveResults, parts: parts, sheets: {}, isRebuilding: false, featureTimings: {},
  })
  useEditorState.setState({
    editingFeatureId: feature.id, rollbackPosition: null,
    normalSelection: new Set(), chipOwnedSelection: new Set(), activePickField: null, modeStack: [],
  })
  return render(
    <PartEditorProvider value={callbacks()}>
      <PartDocumentPanel />
      <FeatureEditPanel />
    </PartEditorProvider>,
  )
}

/** The row badge, the name's hover and the editor line must agree on level
 *  and words. */
function expectSameMark(level: 'error' | 'warning', message: string) {
  expect(document.querySelector(`.feature-item .row-badge--${level}`)).not.toBeNull()
  const name = document.querySelector('.feature-name')!
  expect(name.getAttribute('title')).toBe(message)
  const line = document.querySelector('.feature-status-panel .status-message')!
  expect(line).not.toBeNull()
  expect(line.classList.contains(`status-message--${level}`)).toBe(true)
  expect(line.textContent).toBe(message)
}

const EXTRUDE: PartFeature = { id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 10 } } as unknown as PartFeature

beforeEach(() => {
  useEditorState.setState({ editingFeatureId: null })
})

describe('feature status line', () => {
  it('a healthy feature shows no badge and no line', () => {
    renderEditing(EXTRUDE, { ex1: { status: 'ok', body_id: 'body_ex1' } })
    expect(document.querySelector('.row-badge')).toBeNull()
    expect(document.querySelector('.status-message')).toBeNull()
  })

  it('an error reads the same in the row and at the top of the editor', () => {
    renderEditing(EXTRUDE, { ex1: { status: 'exception', exception: 'sketch not found' } })
    expectSameMark('error', 'sketch not found')
  })

  it('a solver soft failure on a good solve is a warning in both places', () => {
    // Dropped before it reached the UI; now the one trace of the soft failure.
    renderEditing(EXTRUDE, { ex1: { status: 'ok', body_id: 'body_ex1', solver_warning: 'the up to target pick no longer resolves; nothing was built' } })
    expectSameMark('warning', 'the up to target pick no longer resolves; nothing was built')
  })

  it('a sketch card shows only the brief line while the name keeps the full warning', () => {
    // The 2026-12-12 report: the card printed the whole joined solver paragraph.
    // The card now shows the DOF head; the hover keeps every sentence.
    const warning = 'Underconstrained: 12 degrees of freedom. Free: line 1, line 2, line 3, line 4, line 5 and 7 more. '
      + 'entity 3OvlZl6JO05m7kmq is degenerate (line start (-28.786704, 16.552355) and end (0, 0) are 0 apart, '
      + 'inside TOL_TOPOLOGY_MERGE (0.00001), so it has no length); it is left out of profiles'
    const sketch = { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_top' } as unknown as PartFeature
    renderEditing(sketch, {
      sk1: {
        status: 'underconstrained',
        dof: 12,
        free_entities: ['e1', 'e2'],
        degenerate_entities: [{ id: '3OvlZl6JO05m7kmq', reason: 'line start ... are 0 apart' }],
        solver_warning: warning,
      },
    })
    // The row badge level is unchanged: free geometry is still a warning.
    expect(document.querySelector('.feature-item .row-badge--warning')).not.toBeNull()
    expect(document.querySelector('.feature-name')!.getAttribute('title')).toBe(warning)
    const line = document.querySelector('.feature-status-panel .status-message')!
    expect(line.classList.contains('status-message--warning')).toBe(true)
    expect(line.textContent).toBe('Underconstrained: 12 degrees of freedom.')
  })

  it('the line is drawn for kinds without a schema editor too', () => {
    // Sketch plane, plane and STEP import each have a bespoke editor body;
    // the line comes from the host, so none of them can miss it.
    for (const feature of [
      { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_top' },
      { id: 'pl1', kind: 'plane', definition: { mode: 'offset' } },
      { id: 'imp1', kind: 'import_step', file_id: 'f1' },
    ] as unknown as PartFeature[]) {
      const { unmount } = renderEditing(feature, { [feature.id]: { status: 'exception', exception: `${feature.kind} broke` } })
      expectSameMark('error', `${feature.kind} broke`)
      unmount()
    }
  })

  it('a partial result warns and marks the picks that did not apply on the chips', () => {
    const fillet = { id: 'fi1', kind: 'fillet', fillet: { edges: ['?1;a', '?2;b', '?3;c'], radius: 1 } } as unknown as PartFeature
    renderEditing(fillet, {
      fi1: {
        status: 'partial', body_id: 'body_ex1', exception: '2 edge(s) could not be applied',
        unresolved_edges: ['?1;a'], failed_edges: ['?2;b'],
      },
    })
    expectSameMark('warning', '2 edge(s) could not be applied')
    const items = [...document.querySelectorAll('.feature-pick-chip-item')]
    expect(items).toHaveLength(3)
    expect(items[0].classList.contains('unresolved')).toBe(true)
    expect(items[1].classList.contains('failed')).toBe(true)
    expect(items[2].className).not.toMatch(/unresolved|failed/)
  })

  it('a click on the status line stops before a surrounding row sees it', () => {
    // The line used to sit inside the tree row whose onClick toggles
    // `@<feature>` into the selection, which an armed pick field would consume
    // (and refuse) as a pick. It lives in the floating panel now, and its
    // stopPropagation is what keeps a mark a status line rather than a click
    // target for any host that frames it; the spy row stands in for such a
    // host, so the guard is observable instead of tautological.
    const rowClick = vi.fn()
    const cb = callbacks()
    usePartEditorStore.setState({
      features: [EXTRUDE], visibleFeatures: new Set(['ex1']), doc: null, visibleParts: new Set(), partLabels: {},
      solveResults: { ex1: { status: 'exception', exception: 'sketch not found' } }, parts: {}, sheets: {}, isRebuilding: false, featureTimings: {},
    })
    useEditorState.setState({ editingFeatureId: 'ex1', normalSelection: new Set(), activePickField: null, modeStack: [] })
    render(
      <PartEditorProvider value={cb}>
        <div onClick={rowClick}>
          <FeatureEditPanel />
        </div>
      </PartEditorProvider>,
    )
    fireEvent.click(document.querySelector('.status-message')!)
    expect(rowClick).not.toHaveBeenCalled()
  })

  it('a closed editor shows the mark only on the row', () => {
    renderEditing(EXTRUDE, { ex1: { status: 'exception', exception: 'sketch not found' } })
    expect(screen.getAllByText('sketch not found')).toHaveLength(1)
    act(() => { useEditorState.setState({ editingFeatureId: null }) })
    expect(document.querySelector('.status-message')).toBeNull()
    expect(document.querySelector('.feature-name')!.getAttribute('title')).toBe('sketch not found')
  })

  it('every row in a sheet fixture carries the same mark in the tree and the open editor', () => {
    const note = 'a countersink was machined after forming; the flat uses its through loop (face 9)'
    const minWeb = 'a web of 1 is thinner than the sheet, between a hole of diameter 6 and the outer edge'
    const refusal = 'the finished body is no longer a sheet'
    const features = [
      { id: 'sm1', kind: 'sheet_metal_start', label: 'Convert', sheet_metal_start: { fixed_face: '?f', k_factor: 0.44 } },
      { id: 'h1', kind: 'hole', label: 'Hole', hole: { sketch: '@skh', diameter: 4, depth_mode: 'through_all', direction: 'normal' } },
      { id: 'fl1', kind: 'sheet_edge_flange', label: 'Edge flange', sheet_edge_flange: { edges: ['?e1'], length: 20, length_ref: 'outer', angle: 90, direction: 'up' } },
      { id: 'fl2', kind: 'sheet_edge_flange', label: 'Edge flange 2', sheet_edge_flange: { edges: ['?e2'], length: 20, length_ref: 'outer', angle: 90, direction: 'up' } },
      { id: 'end1', kind: 'sheet_metal_end', label: 'End', sheet_metal_end: { start: '@sm1', result: 'bent' } },
    ] as unknown as PartFeature[]
    const solveResults = {
      sm1: { status: 'ok', body_id: 'body_ex1' },
      h1: { status: 'ok', body_id: 'body_ex1', sheet_note: note },
      fl1: { status: 'ok', body_id: 'body_ex1', sheet_note: note },
      fl2: { status: 'ok', body_id: 'body_ex1', sheet_note: minWeb },
      end1: { status: 'ok', body_id: 'body_ex1', sheet_note: refusal },
    }
    const expected = new Map<string, { level: 'warning' | null; message?: string }>([
      ['sm1', { level: null }],
      ['h1', { level: 'warning', message: note }],
      ['fl1', { level: 'warning', message: note }],
      ['fl2', { level: 'warning', message: minWeb }],
      ['end1', { level: 'warning', message: refusal }],
    ])
    for (const feature of features) {
      usePartEditorStore.setState({
        features, visibleFeatures: new Set(features.map(f => f.id)),
        doc: { version: 1, kind: 'part', features } as never,
        visibleParts: new Set(), partLabels: {}, solveResults, parts: {}, sheets: {},
        isRebuilding: false, featureTimings: {},
      })
      useEditorState.setState({
        editingFeatureId: feature.id, rollbackPosition: null,
        normalSelection: new Set(), chipOwnedSelection: new Set(), activePickField: null, modeStack: [],
      })
      const view = render(
        <PartEditorProvider value={callbacks()}>
          <PartDocumentPanel />
          <FeatureEditPanel />
        </PartEditorProvider>,
      )
      const row = document.querySelector('.feature-item.editing') as HTMLElement
      expect(row, feature.id).not.toBeNull()
      const badge = row.querySelector('.row-badge')
      const name = row.querySelector('.feature-name') as HTMLElement
      const card = document.querySelector('.feature-status-panel') as HTMLElement | null
      const want = expected.get(feature.id)!
      if (want.level === null) {
        expect(badge, feature.id).toBeNull()
        expect(name.getAttribute('title'), feature.id).toBeNull()
        expect(card, feature.id).toBeNull()
      } else {
        expect(badge?.getAttribute('aria-label'), feature.id).toBe('Warning')
        expect(name.getAttribute('title'), feature.id).toBe(want.message)
        expect(card, feature.id).not.toBeNull()
        expect(card!.classList.contains(`feature-status-panel--${want.level}`), feature.id).toBe(true)
        const line = card!.querySelector('.status-message') as HTMLElement
        expect(line.classList.contains(`status-message--${want.level}`), feature.id).toBe(true)
        expect(line.textContent, feature.id).toBe(want.message)
      }
      view.unmount()
    }
  })
})
