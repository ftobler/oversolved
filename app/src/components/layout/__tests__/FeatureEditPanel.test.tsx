/**
 * The open feature editor is a floating card on the right side of the viewport
 * (floating-panels phase 1). The tree row only marks the edited feature and
 * carries its own OK/Cancel pair; this panel is the one place the editor body
 * renders, and it also carries a pair for working at that end. The features
 * list no longer grows by a whole form when a feature opens.
 *
 * The panel reuses FeatureItemEditors unchanged, so these pin what the row used
 * to render inline: the schema fields, the plane editor, the sketch plane
 * selector and the STEP file row. The feature's solve mark is a separate card
 * under the panel, pinned here for its place outside the panel and its icon.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent } from '@testing-library/react'
import { FeatureEditPanel } from '@/components/layout/FeatureEditPanel'
import { FeatureTree } from '@/components/layout/FeatureTree'
import type { PartFeature } from '@/types/cad'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { PartEditorProvider } from '@/contexts/PartEditorContext'
import type { PartEditorCallbacks } from '@/contexts/PartEditorContext'
import { useEditorState } from '@/hooks/useEditorState'
import { ToastProvider } from '@/contexts/ToastContext'
import { EDITOR_SCHEMAS } from '@/components/editors/featureEditorSchemas'
import { QUICK_DOCS } from '@/registry/featureQuickDocs'
import { useQuickDocStore } from '@/stores/quickDocStore'
import renameIcon from '@/assets/icons/rename.svg'
import errorIcon from '@/assets/icons/status-error.svg'
import warningIcon from '@/assets/icons/status-warning.svg'
import { iconMaskSrc } from '@/components/shared/iconMask'

function makeCallbacks(overrides: Partial<PartEditorCallbacks> = {}): PartEditorCallbacks {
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
    ...overrides,
  }
}

function seedStores(features: PartFeature[], doc: unknown = null, activeSketchFeatureId: string | null = null) {
  usePartEditorStore.setState({
    features,
    visibleFeatures: new Set(features.map(f => f.id)),
    doc: doc as never,
    visibleParts: new Set(),
    partLabels: {},
    solveResults: {},
    parts: {},
    sheets: {},
    isRebuilding: false,
    featureTimings: {},
  })
  useEditorState.setState({
    rollbackPosition: null,
    editingFeatureId: null,
    activeSketchFeatureId,
    normalSelection: new Set(),
    activePickField: null,
    modeStack: [],
  })
}

function renderPanel(
  features: PartFeature[],
  editingFeatureId: string | null,
  callbacks: Partial<PartEditorCallbacks> = {},
  doc: unknown = null,
  activeSketchFeatureId: string | null = null,
) {
  seedStores(features, doc, activeSketchFeatureId)
  useEditorState.setState({ editingFeatureId })
  return render(
    <PartEditorProvider value={makeCallbacks(callbacks)}>
      <FeatureEditPanel />
    </PartEditorProvider>,
  )
}

const extrudeFeature: PartFeature = {
  id: 'ex1',
  kind: 'extrude',
  label: 'Extrude 1',
  extrude: { sketch: '$sk1', distance: 10, direction: 'normal' },
}

const startFeature: PartFeature = {
  id: 'sm1',
  kind: 'sheet_metal_start',
  label: 'Convert',
  sheet_metal_start: { fixed_face: '?face', k_factor: 0.44 },
}

const wrapFeature: PartFeature = {
  id: 'wr1',
  kind: 'wrap',
  label: 'Wrap 1',
  wrap: { sketch: '', height: 1 },
} as unknown as PartFeature

const mirrorFeature: PartFeature = {
  id: 'mi1',
  kind: 'mirror',
  label: 'Mirror 1',
  mirror: { subject: 'body', body: '', plane: '' },
} as unknown as PartFeature

const flangeFeature: PartFeature = {
  id: 'fl1',
  kind: 'sheet_edge_flange',
  label: 'Edge flange',
  sheet_edge_flange: { edges: ['?e1'], length: 10, length_ref: 'outer', angle: 90, direction: 'up' },
}

function sheetResult(): SheetResult {
  return {
    body: 'body_ex1', start: 'sm1', status: 'tracked',
    model: {
      thickness: 2, k_factor: 0.44, default_radius: 1, fixed_panel: 0,
      panels: [{}], bends: [{}, {}], rips: [], forms: [], tolerance: 1e-5,
    },
    flat: {
      outer: [], holes: [], bend_lines: [], forms: [], bend_table: [],
      fixed_frame: { rot: [1, 0, 0, 0, 1, 0, 0, 0, 1], trans: [0, 0, 0] },
      area: 0, bbox: [[0, 0], [0, 0]], min_web: 0,
    },
    roles: { face_roles: [], edge_roles: [] },
    notes: [], face_uuids: [], edge_uuids: [],
  } as unknown as SheetResult
}

beforeEach(() => {
  seedStores([])
  useQuickDocStore.setState({ open: false })
})

describe('FeatureEditPanel', () => {
  it('renders nothing when no feature is being edited', () => {
    renderPanel([extrudeFeature], null)
    expect(document.querySelector('.feature-edit-panel')).toBeNull()
    expect(screen.queryByTitle('OK')).toBeNull()
  })

  it('shows the feature name, its fields and the OK/Cancel pair while editing', () => {
    renderPanel([extrudeFeature], 'ex1')

    expect(screen.getByText("extrude 'Extrude 1'")).toBeInTheDocument()
    // The schema editor, not a stub: the extrude's Distance field renders.
    expect(screen.getByLabelText('Distance, millimetres')).toBeInTheDocument()
    expect(screen.getByTitle('OK')).toBeInTheDocument()
    expect(screen.getByTitle('Cancel')).toBeInTheDocument()
  })

  it('calls onEditCommit only from OK and onEditCancel only from Cancel', () => {
    const onEditCommit = vi.fn()
    const onEditCancel = vi.fn()

    const { unmount } = renderPanel([extrudeFeature], 'ex1', { onEditCommit, onEditCancel })
    fireEvent.click(screen.getByTitle('OK'))
    expect(onEditCommit).toHaveBeenCalledTimes(1)
    expect(onEditCancel).not.toHaveBeenCalled()
    unmount()

    renderPanel([extrudeFeature], 'ex1', { onEditCommit, onEditCancel })
    fireEvent.click(screen.getByTitle('Cancel'))
    expect(onEditCancel).toHaveBeenCalledTimes(1)
    expect(onEditCommit).toHaveBeenCalledTimes(1)
  })

  // The card's rename is the tree menu's rename: one dialog, one mutation path.
  // It sits left of the verdict pair, before the title runs out of room.
  it('puts Rename left of OK and Cancel with the rename icon and name', () => {
    renderPanel([extrudeFeature], 'ex1', { onRequestRename: vi.fn() })

    const header = document.querySelector('.card-header') as HTMLElement
    const titles = Array.from(header.querySelectorAll('button')).map(b => b.getAttribute('title'))
    expect(titles).toEqual(['Rename', 'Quick doc', 'OK', 'Cancel'])

    const rename = screen.getByRole('button', { name: 'Rename' })
    expect(rename.getAttribute('class')).toBe('feature-rename-btn')
    expect(iconMaskSrc(rename.querySelector('.icon'))).toBe(renameIcon)
  })

  it('requests a rename of the edited feature, named as the title shows it', () => {
    const onRequestRename = vi.fn()
    renderPanel([extrudeFeature], 'ex1', { onRequestRename })

    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    expect(onRequestRename).toHaveBeenCalledTimes(1)
    expect(onRequestRename).toHaveBeenCalledWith({ kind: 'feature', id: 'ex1', currentName: 'Extrude 1' })
  })

  it('falls back to the display name for an unlabeled feature', () => {
    const unlabeled: PartFeature = { ...extrudeFeature, label: undefined }
    const onRequestRename = vi.fn()
    renderPanel([unlabeled], 'ex1', { onRequestRename })

    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    expect(onRequestRename).toHaveBeenCalledWith({ kind: 'feature', id: 'ex1', currentName: 'extrude 1' })
  })

  it('draws no Rename button when the page offers no rename opener', () => {
    renderPanel([extrudeFeature], 'ex1')
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull()
  })

  // Rename no longer borrows the management gate: the sketch under edit is an
  // authored feature too, and its card carries the same button as every other.
  it('draws Rename on the sketch under edit', () => {
    const sketch: PartFeature = { id: 'sk1', kind: 'sketch', label: 'Sketch 1', plane: '@builtin_plane_top' }
    const onRequestRename = vi.fn()
    renderPanel([sketch], 'sk1', { onRequestRename }, { version: 1, kind: 'part', features: [sketch] }, 'sk1')

    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    expect(onRequestRename).toHaveBeenCalledWith({ kind: 'feature', id: 'sk1', currentName: 'Sketch 1' })
  })

  // Part.tsx derives activeSketchFeatureId one effect after editingFeatureId.
  // Rename no longer reads that lagging value, so the button is stable across
  // the frame before the derived id catches up.
  it('draws Rename on the sketch card before its derived id lands', () => {
    const sketch: PartFeature = { id: 'sk1', kind: 'sketch', label: 'Sketch 1', plane: '@builtin_plane_top' }
    const onRequestRename = vi.fn()
    renderPanel([sketch], 'sk1', { onRequestRename }, { version: 1, kind: 'part', features: [sketch] })

    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    expect(onRequestRename).toHaveBeenCalledWith({ kind: 'feature', id: 'sk1', currentName: 'Sketch 1' })
  })

  // A table over the editor table itself, so a kind added later inherits the
  // button without anyone remembering to extend this test.
  it('offers Rename on the card of every kind with an editor body', () => {
    const kinds = [...Object.keys(EDITOR_SCHEMAS), 'sketch', 'plane', 'import_step']
    for (const kind of kinds) {
      const feature = {
        id: 'f1', kind, label: 'Feature 1', plane: '@builtin_plane_top', file_id: '',
      } as PartFeature
      const onRequestRename = vi.fn()
      const view = renderPanel([feature], 'f1', { onRequestRename }, { version: 1, kind: 'part', features: [feature] })
      expect(document.querySelector('.feature-edit-panel')).not.toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
      expect(onRequestRename).toHaveBeenCalledWith({ kind: 'feature', id: 'f1', currentName: 'Feature 1' })
      view.unmount()
    }
  })

  it('draws the same solve mark the tree row carries', () => {
    seedStores([extrudeFeature])
    usePartEditorStore.setState({ solveResults: { ex1: { status: 'exception', exception: 'sketch not found' } } })
    useEditorState.setState({ editingFeatureId: 'ex1' })
    render(
      <PartEditorProvider value={makeCallbacks()}>
        <FeatureTree />
        <FeatureEditPanel />
      </PartEditorProvider>,
    )

    const rowTitle = document.querySelector('.feature-name')!.getAttribute('title')
    const line = document.querySelector('.feature-status-panel .status-message')!
    expect(rowTitle).toBe('sketch not found')
    expect(line.textContent).toBe('sketch not found')
    expect(line.classList.contains('status-message--error')).toBe(true)
  })

  it('hides the status card for needs_pick while open, keeping the yellow tree mark', () => {
    const warning = 'extrude: requires at least one profile reference'
    seedStores([extrudeFeature])
    usePartEditorStore.setState({
      solveResults: { ex1: { status: 'needs_pick', solver_warning: warning } },
    })
    useEditorState.setState({ editingFeatureId: 'ex1' })
    const view = render(
      <PartEditorProvider value={makeCallbacks()}>
        <FeatureTree />
        <FeatureEditPanel />
      </PartEditorProvider>,
    )
    // The armed empty chip is the hint while the editor is open.
    expect(document.querySelector('.feature-edit-panel')).not.toBeNull()
    expect(document.querySelector('.feature-status-panel')).toBeNull()
    // The tree row keeps its yellow incomplete mark and the message.
    const badge = document.querySelector('.row-icon > .row-badge')
    expect(badge?.getAttribute('aria-label')).toBe('Warning')
    expect(document.querySelector('.feature-name')?.getAttribute('title')).toBe(warning)

    // Closing the editor leaves the yellow tree mark alone.
    act(() => { useEditorState.setState({ editingFeatureId: null }) })
    expect(document.querySelector('.feature-edit-panel')).toBeNull()
    expect(document.querySelector('.row-icon > .row-badge')?.getAttribute('aria-label')).toBe('Warning')
    view.unmount()
  })

  it('draws the solve mark as its own glass card below the edit panel', () => {
    seedStores([extrudeFeature])
    usePartEditorStore.setState({
      solveResults: { ex1: { status: 'ok', body_id: 'body_ex1', solver_warning: 'the sketch is underconstrained' } },
    })
    useEditorState.setState({ editingFeatureId: 'ex1' })
    render(
      <PartEditorProvider value={makeCallbacks()}>
        <FeatureEditPanel />
      </PartEditorProvider>,
    )

    const panel = document.querySelector('.feature-edit-panel') as HTMLElement
    const status = document.querySelector('.feature-status-panel') as HTMLElement
    expect(status).not.toBeNull()
    expect(status.classList.contains('glass-panel')).toBe(true)
    // A sibling card, not a row inside the form.
    expect(panel.contains(status)).toBe(false)
    expect(status.previousElementSibling).toBe(panel)
    expect(status.querySelector('.status-message')!.textContent).toBe('the sketch is underconstrained')
  })

  it('sits between the edit panel and the card below it in the column flow', () => {
    seedStores([extrudeFeature])
    usePartEditorStore.setState({ solveResults: { ex1: { status: 'exception', exception: 'sketch not found' } } })
    useEditorState.setState({ editingFeatureId: 'ex1' })
    render(
      <PartEditorProvider value={makeCallbacks()}>
        <div className="right-overlay-stack">
          <FeatureEditPanel />
          <div className="bug-report-panel" />
        </div>
      </PartEditorProvider>,
    )

    const panel = document.querySelector('.feature-edit-panel') as HTMLElement
    const status = document.querySelector('.feature-status-panel') as HTMLElement
    const report = document.querySelector('.bug-report-panel') as HTMLElement
    // Ordinary flow siblings, in the order the page mounts them: the card
    // pushes the bug report down instead of covering it.
    expect(status.previousElementSibling).toBe(panel)
    expect(status.nextElementSibling).toBe(report)
  })

  it('leaves the edit panel itself identical whether or not a mark shows', () => {
    // jsdom does not lay out, so the panel's own box is pinned by its markup:
    // a mark that leaves this markup untouched cannot move or resize it. Its
    // in-flow placement after the panel is pinned in
    // pages/__tests__/editorStatusLayout.test.ts.
    seedStores([extrudeFeature])
    useEditorState.setState({ editingFeatureId: 'ex1' })
    const healthy = render(
      <PartEditorProvider value={makeCallbacks()}>
        <FeatureEditPanel />
      </PartEditorProvider>,
    )
    const healthyPanel = (document.querySelector('.feature-edit-panel') as HTMLElement).outerHTML
    expect(document.querySelector('.feature-status-panel')).toBeNull()
    healthy.unmount()

    seedStores([extrudeFeature])
    usePartEditorStore.setState({ solveResults: { ex1: { status: 'exception', exception: 'sketch not found' } } })
    useEditorState.setState({ editingFeatureId: 'ex1' })
    render(
      <PartEditorProvider value={makeCallbacks()}>
        <FeatureEditPanel />
      </PartEditorProvider>,
    )

    expect(document.querySelector('.feature-status-panel')).not.toBeNull()
    expect((document.querySelector('.feature-edit-panel') as HTMLElement).outerHTML).toBe(healthyPanel)
    expect((document.querySelector('.feature-edit-panel') as HTMLElement).className).toBe('glass-panel feature-edit-panel')
  })

  it('shows the error icon for an error and the warning icon for a warning', () => {
    const cases = [
      { result: { status: 'exception', exception: 'sketch not found' }, icon: errorIcon, level: 'error' },
      { result: { status: 'partial', body_id: 'body_ex1', exception: '2 edge(s) could not be applied' }, icon: warningIcon, level: 'warning' },
    ]
    for (const { result, icon, level } of cases) {
      seedStores([extrudeFeature])
      usePartEditorStore.setState({ solveResults: { ex1: result } })
      useEditorState.setState({ editingFeatureId: 'ex1' })
      const view = render(
        <PartEditorProvider value={makeCallbacks()}>
          <FeatureEditPanel />
        </PartEditorProvider>,
      )

      const status = document.querySelector('.feature-status-panel') as HTMLElement
      const mark = status.querySelector('.feature-status-icon')
      expect(iconMaskSrc(mark)).toBe(icon)
      // The drawing is single ink; the level's colour comes from its class.
      expect(mark!.classList.contains(`feature-status-icon--${level}`)).toBe(true)
      // The card wears the level's tint as well.
      expect(status.classList.contains(`feature-status-panel--${level}`)).toBe(true)
      view.unmount()
    }
  })

  it('renders the edge flange Direction as a segmented Up/Down row with no Position', () => {
    const flange: PartFeature = {
      id: 'fl1', kind: 'sheet_edge_flange', label: 'Edge flange',
      sheet_edge_flange: { edges: ['?e1'], length: 10, length_ref: 'outer', angle: 90, direction: 'up' },
    }
    const onMutation = vi.fn()
    renderPanel([flange], 'fl1', { onMutation })

    const up = screen.getByRole('button', { name: 'Up' })
    const down = screen.getByRole('button', { name: 'Down' })
    expect(up).toHaveAttribute('aria-pressed', 'true')
    expect(down).toHaveAttribute('aria-pressed', 'false')
    expect(up.closest('[role="group"]')).not.toBeNull()
    expect(screen.queryByText('Position')).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Direction' })).toBeNull()

    fireEvent.click(down)
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_sheet_edge_flange_field', featureId: 'fl1', field: 'direction', value: 'down',
    })
  })

  it('keeps the status card to the mark when an open sheet start has a warning', () => {
    renderPanel([startFeature], 'sm1')
    act(() => {
      usePartEditorStore.setState({
        solveResults: {
          sm1: {
            status: 'partial',
            body_id: 'body_ex1',
            exception: 'the minimum web is below the kerf or the thickness',
          },
        },
        sheets: { body_ex1: sheetResult() },
      })
    })

    const status = document.querySelector('.feature-status-panel') as HTMLElement
    expect(status).not.toBeNull()
    const message = status.querySelector('.status-message')!
    expect(message.textContent).toBe('the minimum web is below the kerf or the thickness')
    // The sheet's model facts live in the sheet card, never in the warning.
    expect(status.textContent).not.toContain('Panels')
    expect(status.textContent).not.toContain('Sheet')
    expect(status.querySelector('.feature-sheet-facts')).toBeNull()
  })

  it('draws no status card on a healthy sheet start', () => {
    renderPanel([startFeature], 'sm1')
    act(() => {
      usePartEditorStore.setState({
        solveResults: { sm1: { status: 'ok', body_id: 'body_ex1' } },
        sheets: { body_ex1: sheetResult() },
      })
    })

    expect(document.querySelector('.feature-status-panel')).toBeNull()
  })

  it('shows a sheet edge flange recognition note in the open status card', () => {
    const note = 'a countersink was machined after forming; the flat uses its through loop (face 9)'
    renderPanel([flangeFeature], 'fl1')
    act(() => {
      usePartEditorStore.setState({
        solveResults: {
          fl1: { status: 'ok', body_id: 'body_ex1', sheet_note: note },
        },
      })
    })

    const status = document.querySelector('.feature-status-panel') as HTMLElement
    expect(status).not.toBeNull()
    expect(status.classList.contains('feature-status-panel--warning')).toBe(true)
    const message = status.querySelector('.status-message') as HTMLElement
    expect(message.classList.contains('status-message--warning')).toBe(true)
    expect(message.textContent).toBe(note)
    const mark = status.querySelector('.feature-status-icon') as HTMLElement
    expect(iconMaskSrc(mark)).toBe(warningIcon)
  })

  it('renders the plane editor for a not-built-in plane', () => {
    const plane: PartFeature = { id: 'pl1', kind: 'plane', definition: { mode: 'offset' } }
    renderPanel([plane], 'pl1', {}, { version: 1, kind: 'part', features: [plane] })

    expect(screen.getByText('Type')).toBeInTheDocument()
    expect(screen.getByText('Offset')).toBeInTheDocument()
  })

  it('renders the sketch plane selector for a sketch', () => {
    const sketch: PartFeature = { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_top' }
    renderPanel([sketch], 'sk1', {}, { version: 1, kind: 'part', features: [sketch] })

    expect(document.querySelector('.feature-edit-panel .feature-pick-chip')).not.toBeNull()
  })

  it('renders the STEP file row for an import', () => {
    const imp: PartFeature = { id: 'IM1', kind: 'import_step', file_id: '' }
    renderPanel([imp], 'IM1')

    expect(screen.getByText('Missing file')).toBeInTheDocument()
  })

  it('renders no pick-refusal status node inside the panel; the refusal is a toast', () => {
    const ex3: PartFeature = {
      id: 'ex3', kind: 'extrude', label: 'Extrude 3', extrude: { sketch: [], distance: 1 },
    }
    const mirror: PartFeature = {
      id: 'mi1', kind: 'mirror', label: 'Mirror 1',
      mirror: { subject: 'feature', source_features: [], plane: '' },
    } as unknown as PartFeature
    seedStores([ex3, mirror], null)
    useEditorState.setState({ editingFeatureId: 'mi1' })
    render(
      <ToastProvider>
        <PartEditorProvider value={makeCallbacks()}>
          <FeatureEditPanel />
        </PartEditorProvider>
      </ToastProvider>,
    )
    const row = [...document.querySelectorAll('.feature-field-row')]
      .find(el => el.querySelector('.feature-field-label')?.textContent === 'Source Features')!
    fireEvent.click(row.querySelector('.feature-pick-chip')!)
    act(() => { useEditorState.getState().toggleNormalSelection('entity:sk1:l1') })

    expect(screen.getByRole('alert').textContent).toBe('Pick refused: pick a feature row or a face it made')
    const panel = document.querySelector('.feature-edit-panel')!
    expect(panel.querySelector('.status-message')).toBeNull()
    expect(panel.textContent).not.toContain('Pick refused')
    expect(screen.getByRole('alert').closest('.feature-edit-panel')).toBeNull()
  })

  it('stays closed for an edited feature that has no editor body', () => {
    // A built-in plane can never open an editor, but the panel must not draw a
    // frame with an empty body if one ever does.
    renderPanel([{ id: 'Top', kind: 'plane' }], 'Top')
    expect(document.querySelector('.feature-edit-panel')).toBeNull()
    // No card renders for a built-in id (both origin and the built-in planes
    // fail featureHasEditor), so the built-in refusal is pinned on the gate
    // itself in buildContextMenu.test.ts, not here.
  })
})

describe('FeatureEditPanel quick doc', () => {
  it('shows the info button only when the kind has a quick doc', () => {
    const wrapView = renderPanel([wrapFeature], 'wr1')
    expect(screen.getByRole('button', { name: 'Quick doc' })).toBeInTheDocument()
    wrapView.unmount()

    const importFeature: PartFeature = { id: 'IM1', kind: 'import_step', file_id: '' }
    renderPanel([importFeature], 'IM1')
    expect(screen.queryByRole('button', { name: 'Quick doc' })).toBeNull()
  })

  it('docks the About card on toggle and hides it again, writing no document change', () => {
    const onMutation = vi.fn()
    const onEditCommit = vi.fn()
    const onEditCancel = vi.fn()
    renderPanel([wrapFeature], 'wr1', { onMutation, onEditCommit, onEditCancel })
    const button = screen.getByRole('button', { name: 'Quick doc' })
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(document.querySelector('.feature-quick-doc-panel')).toBeNull()

    fireEvent.click(button)
    const doc = QUICK_DOCS.wrap
    const panel = document.querySelector('.feature-quick-doc-panel') as HTMLElement
    expect(panel).not.toBeNull()
    expect(panel.getAttribute('aria-label')).toBe('About wrap')
    expect(panel.textContent).toContain('About wrap')
    expect(panel.textContent).toContain(doc.summary)
    for (const step of doc.steps) expect(panel.textContent).toContain(step)
    expect(button.getAttribute('aria-pressed')).toBe('true')
    expect(onMutation).not.toHaveBeenCalled()
    expect(onEditCommit).not.toHaveBeenCalled()
    expect(onEditCancel).not.toHaveBeenCalled()

    fireEvent.click(button)
    expect(document.querySelector('.feature-quick-doc-panel')).toBeNull()
    expect(button.getAttribute('aria-pressed')).toBe('false')
  })

  it('stays open across feature edits and shows the new kind doc', () => {
    renderPanel([wrapFeature, mirrorFeature], 'wr1')
    fireEvent.click(screen.getByRole('button', { name: 'Quick doc' }))
    expect(document.querySelector('.feature-quick-doc-panel')?.getAttribute('aria-label')).toBe('About wrap')

    act(() => { useEditorState.setState({ editingFeatureId: 'mi1' }) })
    const panel = document.querySelector('.feature-quick-doc-panel') as HTMLElement
    expect(panel.getAttribute('aria-label')).toBe('About mirror')
    expect(panel.textContent).toContain(QUICK_DOCS.mirror.summary)
    expect(panel.textContent).toContain(QUICK_DOCS.mirror.steps[0])
  })

  it('offers the plane quick doc on an authored plane card', () => {
    const plane: PartFeature = { id: 'pl1', kind: 'plane', definition: { mode: 'offset' } }
    renderPanel([plane], 'pl1', {}, { version: 1, kind: 'part', features: [plane] })
    fireEvent.click(screen.getByRole('button', { name: 'Quick doc' }))
    const panel = document.querySelector('.feature-quick-doc-panel') as HTMLElement
    expect(panel.getAttribute('aria-label')).toBe('About plane')
    expect(panel.textContent).toContain(QUICK_DOCS.plane.summary)
  })

  it('offers the sketch quick doc on the sketch card', () => {
    const sketch: PartFeature = { id: 'sk1', kind: 'sketch', label: 'Sketch 1', plane: '@builtin_plane_top' }
    renderPanel([sketch], 'sk1', {}, { version: 1, kind: 'part', features: [sketch] })
    fireEvent.click(screen.getByRole('button', { name: 'Quick doc' }))
    const panel = document.querySelector('.feature-quick-doc-panel') as HTMLElement
    expect(panel.getAttribute('aria-label')).toBe('About sketch')
    expect(panel.textContent).toContain(QUICK_DOCS.sketch.summary)
  })

  it('docks after the status card when both show', () => {
    seedStores([wrapFeature])
    usePartEditorStore.setState({
      solveResults: { wr1: { status: 'exception', exception: 'wrap: requires a profile' } },
    })
    useEditorState.setState({ editingFeatureId: 'wr1' })
    render(
      <PartEditorProvider value={makeCallbacks()}>
        <FeatureEditPanel />
      </PartEditorProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Quick doc' }))
    const panel = document.querySelector('.feature-edit-panel') as HTMLElement
    const status = document.querySelector('.feature-status-panel') as HTMLElement
    const about = document.querySelector('.feature-quick-doc-panel') as HTMLElement
    expect(panel.nextElementSibling).toBe(status)
    expect(status.nextElementSibling).toBe(about)
    expect(about.classList.contains('glass-panel')).toBe(true)
    expect(about.querySelector('.feature-status-icon')).toBeNull()
  })
})
