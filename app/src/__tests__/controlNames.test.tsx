// Every control the app draws must answer to an accessible name, because that
// name is the only handle an agent driving the webview has: `controls` in
// oversolved/webview.py lists the names, and `role=button[name="..."]` selects
// by one. The styled tip layer (components/shared/TooltipLayer.tsx) strips a
// control's `title` while the pointer rests on it, so this guard removes every
// title first: a name that rests on the title alone is already gone at the
// moment someone tries to use it. `title` stays as tip text; it is never the
// only name.
import { computeAccessibleName } from 'dom-accessibility-api'
import { type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Part from '@/pages/Part'
import AssemblyToolbar from '@/pages/AssemblyToolbar'
import DrawingToolbar, { DrawingToolRow } from '@/pages/DrawingToolbar'
import { GizmoFrame } from '@/components/misc/GizmoCorner'
import ViewOptionsButton from '@/components/Viewport/ViewOptionsButton'
import { iconMaskSrc } from '@/components/shared/iconMask'
import { FeatureEditor } from '@/components/editors/FeatureEditor'
import { FILLET_SCHEMA } from '@/components/editors/featureEditorSchemas'
import type { PartFeature } from '@/types/cad'
import { CommandRegistryProvider } from '@/contexts/CommandRegistryContext'
import type { CommandTableView } from '@/utils/core/commandSpec'
import { useEditorState } from '@/hooks/useEditorState'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useBugReportStore } from '@/stores/bugReportStore'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { initializeTools } from '@/tools'

// The viewport needs WebGL; its mock renders the two HUD slots the real one
// does, so the page's own View options control is part of the guarded DOM.
// Everything else the page mounts is the real component: the header, the
// toolbars, the feature tree, the editor panel and the bug report card. The
// part-page harness mirrors pages/__tests__/Part.chromeLayout.test.tsx, except
// that the header and the sketch toolbar stay real here: their controls are
// what this guard exists to see.
vi.mock('@/components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())

const SKETCH_PART_DOC = `version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
`

const EXTRUDE_PART_DOC = `version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
  - id: ex1
    kind: extrude
    label: Extrude 1
    extrude: { sketch: '$sk1', distance: 10, direction: 'normal' }
`

// Every element a role selector can reach and an agent is expected to press.
const CONTROL_SELECTOR = 'button, [role="button"], [role="menuitem"], [role="switch"]'

/** Name the offending element so the fix is obvious from the failure alone. */
function describeControl(element: HTMLElement, titles: Map<Element, string>): string {
  const className = typeof element.className === 'string' && element.className.trim()
    ? `.${element.className.trim().split(/\s+/).join('.')}`
    : ''
  const image = element.querySelector<HTMLImageElement>('img')
  const src = iconMaskSrc(element.querySelector('.icon')) ?? image?.getAttribute('src') ?? ''
  const title = titles.get(element)
  // An inlined SVG is the icon's whole source; the class and the head of it are
  // enough to find the control in the tree.
  return `${element.tagName.toLowerCase()}${className}`
    + (src ? ` icon=${src.slice(0, 80)}` : '')
    + (title ? ` title="${title}"` : '')
}

/**
 * Assert every control under `root` is named with its titles stripped, the
 * state a hovered control is in. Titles are put back afterwards, so a test can
 * keep driving the page by them.
 */
function expectEveryControlNamed(root: ParentNode = document.body): void {
  const titles = new Map<Element, string>()
  const titled = [...root.querySelectorAll('[title]')]
  for (const element of titled) titles.set(element, element.getAttribute('title') ?? '')
  for (const element of titled) element.removeAttribute('title')
  const unnamed: string[] = []
  try {
    for (const element of root.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)) {
      if (computeAccessibleName(element).trim() === '') unnamed.push(describeControl(element, titles))
    }
  } finally {
    for (const [element, title] of titles) element.setAttribute('title', title)
  }
  expect(unnamed, `controls with no accessible name once title is stripped:\n${unnamed.join('\n')}`).toEqual([])
}

function renderPart(content: string) {
  partDocStoreMock({ content })
  render(
    <MemoryRouter initialEntries={['/documents/doc-1']}>
      <Routes>
        <Route path="/documents/:uuid" element={<Part />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  )
}

async function renderPartLoaded(content: string) {
  renderPart(content)
  await waitFor(() => expect(usePartEditorStore.getState().doc).not.toBeNull())
}

/** The tree row that holds the feature's label. */
function featureRow(label: string): HTMLElement {
  const node = screen.getByText(label).closest('.feature-item')
  expect(node).not.toBeNull()
  return node as HTMLElement
}

/** The verdicts and clicks of a toolbar render: no command needs to run here. */
const registry: CommandTableView = {
  has: () => true,
  enabled: () => true,
  execute: () => ({ ok: true, createdIds: [] }),
  specs: () => [],
  subscribe: () => () => {},
  revision: () => 0,
}

function toolbar(ui: ReactNode) {
  return render(
    <MemoryRouter initialEntries={['/documents/doc-1']}>
      <CommandRegistryProvider value={registry}>{ui}</CommandRegistryProvider>
    </MemoryRouter>,
    { wrapper: Wrapper },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  useEditorState.setState({ editingFeatureId: null, normalSelection: new Set(), activePickField: null })
})

afterEach(() => {
  act(() => { useBugReportStore.getState().discard() })
  cleanup()
})

describe('control names', () => {
  it('names every control on the part page with a sketch open', async () => {
    await renderPartLoaded(SKETCH_PART_DOC)
    fireEvent.click(within(featureRow("sketch 'Sketch 1'")).getByTitle('Edit sketch'))
    await waitFor(() => expect(useEditorState.getState().editingFeatureId).toBe('sk1'))
    // The sketch toolbar is the surface an agent reaches for while drawing.
    expect(document.querySelector('[data-oversolved-handle="toolbar:set_tool_line"]')).not.toBeNull()
    expectEveryControlNamed()
  })

  it('names the n-gon popover input and its button without the pieces suffix', async () => {
    initializeTools()
    await renderPartLoaded(SKETCH_PART_DOC)
    fireEvent.click(within(featureRow("sketch 'Sketch 1'")).getByTitle('Edit sketch'))
    await waitFor(() => expect(useEditorState.getState().editingFeatureId).toBe('sk1'))
    const button = screen.getByRole('button', { name: /^N-gon/ })
    fireEvent.click(button)

    const dialog = await screen.findByRole('dialog', { name: 'N-gon sides' })
    const input = within(dialog).getByRole('spinbutton')
    expect(computeAccessibleName(input)).toBe('Number of sides')
    expect(computeAccessibleName(button)).toBe('N-gon, 6 sides (regular polygon)')
    expect(button.hasAttribute('title')).toBe(false)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expectEveryControlNamed()
  })

  it('names every control on a row in edit and its editor card', async () => {
    await renderPartLoaded(EXTRUDE_PART_DOC)
    fireEvent.click(within(featureRow("extrude 'Extrude 1'")).getByTitle('Edit extrude'))
    await waitFor(() => expect(document.querySelector('.feature-edit-panel')).not.toBeNull())
    // The row keeps its own OK / Cancel pair while the card is open.
    expect(document.querySelector('.feature-item.editing .feature-ok-btn')).not.toBeNull()
    expectEveryControlNamed()
  })

  it('names every control in a multi-pick editor card', () => {
    // Two picked edges: each chip's remove button and the field's clear-all are
    // the controls an icon-only markup is easiest to leave unnamed.
    const feature = { id: 'fil1', kind: 'fillet', fillet: { edges: ['@edge_a', '@edge_b'], radius: 1 } } as PartFeature
    render(<FeatureEditor feature={feature} onMutation={vi.fn()} schema={FILLET_SCHEMA} />)
    expect(document.querySelector('.feature-pick-clear')).not.toBeNull()
    expect(document.querySelectorAll('.feature-pick-chip-item-remove')).toHaveLength(2)
    expectEveryControlNamed()
  })

  it('names every control in the view options card', async () => {
    await renderPartLoaded(SKETCH_PART_DOC)
    fireEvent.click(screen.getByRole('button', { name: 'View options' }))
    expect(screen.getByRole('menu', { name: 'View options' })).toBeInTheDocument()
    expectEveryControlNamed()
  })

  it('names every control on the bug report card', async () => {
    await renderPartLoaded(SKETCH_PART_DOC)
    act(() => { useBugReportStore.getState().openReport([]) })
    expect(document.querySelector('.bug-report-panel')).not.toBeNull()
    expectEveryControlNamed(document.querySelector('.bug-report-panel') as HTMLElement)
  })

  it('names every control on the assembly toolbar', () => {
    toolbar(
      <AssemblyToolbar
        docName="Assembly"
        onRename={async () => true}
        handleSave={() => true}
        handleClone={() => {}}
        onImport={() => {}}
        onExport={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: 'Export assembly' })).toBeInTheDocument()
    expectEveryControlNamed()
  })

  it('names every control on the drawing toolbar', () => {
    toolbar(
      <>
        <DrawingToolbar
          docName="Drawing"
          onRename={async () => true}
          handleSave={() => true}
          handleClone={() => {}}
        />
        <DrawingToolRow
          panelsOpen={false}
          onTogglePanels={() => {}}
          onAddSheet={() => {}}
          onBaseView={() => {}}
          onProjectedView={() => {}}
          onSectionView={() => {}}
          onDetailView={() => {}}
          onLocalCut={() => {}}
          onNote={() => {}}
          onText={() => {}}
          onDimension={() => {}}
          onCentreMark={() => {}}
          onExportSvg={() => {}}
          onFit={() => {}}
          canProject
          canSection
          canDetail
          canLocalCut
          canNote
          canDimension
          canCentreMark
        />
      </>,
    )
    expect(screen.getByRole('button', { name: 'Fit sheet' })).toBeInTheDocument()
    expectEveryControlNamed()
  })

  it('names every control in the gizmo corner', () => {
    render(
      <Wrapper>
        <GizmoFrame onHome={() => {}} viewOptions={<ViewOptionsButton />}>
          {null}
        </GizmoFrame>
      </Wrapper>,
    )
    expect(screen.getByRole('button', { name: 'Home' })).toBeInTheDocument()
    expectEveryControlNamed()
  })
})
