// A sketch an extrude consumes is not drawn once the extrude exists. The page
// hands the viewport one id set (the store's visibleFeatures); these tests read
// it with the viewport mocked out, so the rule holds without a viewport.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { makeAncestryQuery } from '@/kernel/query'
import { useEditorState } from '@/hooks/useEditorState'

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn().mockResolvedValue({ result: {}, bodies: {}, pick_bodies: {}, _build_state: null }),
}))

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())

const area = (sk: string) => makeAncestryQuery([`@${sk}/c1`, 'surface:0', `@${sk}`], 'flatface')

const shown = (id: string) => usePartEditorStore.getState().visibleFeatures.has(id)

function renderPart(content: string) {
  partDocStoreMock({ content })
  return render(
    <MemoryRouter initialEntries={['/documents/doc-1']}>
      <Routes>
        <Route path="/documents/:uuid" element={<Part />} />
      </Routes>
    </MemoryRouter>,
    { wrapper: Wrapper },
  )
}

describe('Part - consumed sketch visibility', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useEditorState.setState({
    normalSelection: new Set(),
    chipOwnedSelection: new Set(),
    activePickField: null,
    modeStack: [],
  })
    useEditorState.setState({
    editingFeatureId: null,
    pickBoundary: null,
    rollbackPosition: null,
  })
  })

  it('does not draw a sketch a loaded extrude consumes, even with no visible flag', async () => {
    // A document saved while auto-hide was off carries no flag on the sketch,
    // and used to draw its profile sketch on top of the body forever.
    renderPart(`version: 1
kind: part
features:
  - id: sk1
    kind: sketch
  - id: sk2
    kind: sketch
  - id: ex1
    kind: extrude
    extrude: { sketch: ['${area('sk1')}'], distance: 10 }
`)
    await screen.findByTitle('Feature mode')
    await waitFor(() => expect(shown('sk2')).toBe(true))
    expect(shown('sk1')).toBe(false)
  })

  it('an inserted extrude shows its profile sketch while open and hides it on OK', async () => {
    renderPart(`version: 1
kind: part
features:
  - id: sk1
    kind: sketch
`)
    await screen.findByTitle('Feature mode')
    fireEvent.click(screen.getByTitle('Feature mode'))
    await waitFor(() => expect(shown('sk1')).toBe(true))

    await act(async () => { fireEvent.click(screen.getByTitle('Add Extrude (E)')) })
    await waitFor(() => expect(document.querySelector('.feature-item.editing .feature-ok-btn')!).toBeInTheDocument())
    const q = area('sk1')
    act(() => { useSketchEditorStore.getState().toggleNormalSelection(q, 'pick') })
    await waitFor(() => {
      const ex = usePartEditorStore.getState().features.find(f => f.kind === 'extrude')
      expect(ex?.extrude?.sketch).toEqual([q])
    })
    // The open editor keeps its own profile on screen as the selection.
    expect(shown('sk1')).toBe(true)

    await act(async () => { fireEvent.click(document.querySelector('.feature-item.editing .feature-ok-btn')!) })
    await waitFor(() => expect(useEditorState.getState().editingFeatureId).toBeNull())
    expect(shown('sk1')).toBe(false)
  })

  it('does not draw or offer a suppressed sketch to the open sketch', async () => {
    // The viewport draws and registers picks from this same id set, so absent
    // here means its entity ids are never registered and it cannot be picked.
    renderPart(`version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
    visible: true
    suppressed: true
  - id: sk2
    kind: sketch
    label: Sketch 2
`)
    await screen.findByTitle('Feature mode')
    await waitFor(() => expect(shown('sk2')).toBe(true))
    expect(shown('sk1')).toBe(false)

    const row = [...document.querySelectorAll('.feature-item')]
      .find(el => el.textContent?.includes('Sketch 2'))!
    fireEvent.doubleClick(row)
    await waitFor(() => expect(useEditorState.getState().editingFeatureId).toBe('sk2'))
    expect(usePartEditorStore.getState().otherSketches).not.toHaveProperty('sk1')
  })

  it('unsuppresses from the row and keeps the stored visibility', async () => {
    renderPart(`version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
    visible: true
    suppressed: true
`)
    await screen.findByTitle('Feature mode')
    const row = screen.getByText("sketch 'Sketch 1'").closest('.feature-item') as HTMLElement
    // A suppressed row trades its eye for unsuppress; the stored flag the eye
    // used to show is left alone, so the sketch comes back as the user set it.
    expect(within(row).queryByRole('button', { name: 'Hide' })).toBeNull()
    fireEvent.click(within(row).getByTitle('Unsuppress'))

    await waitFor(() => {
      const feature = usePartEditorStore.getState().features.find(f => f.id === 'sk1')
      expect(feature?.suppressed).not.toBe(true)
      expect(feature?.visible).toBe(true)
    })
  })

  it('keeps a consumed sketch hidden while its feature is selected', async () => {
    renderPart(`version: 1
kind: part
features:
  - id: sk1
    kind: sketch
  - id: ex1
    kind: extrude
    extrude: { sketch: ['${area('sk1')}'], distance: 10 }
`)
    await screen.findByTitle('Feature mode')
    await waitFor(() => expect(shown('ex1')).toBe(true))

    act(() => { useEditorState.setState({ normalSelection: new Set(['@ex1']) }) })
    await waitFor(() => expect(useEditorState.getState().normalSelection.has('@ex1')).toBe(true))

    expect(shown('ex1')).toBe(true)
    expect(shown('sk1')).toBe(false)
  })

  it('keeps the sketch hidden while a mirror source chip holds its source feature', async () => {
    renderPart(`version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Sketch 1
  - id: ex2
    kind: extrude
    label: Extrude 2
    extrude: { sketch: ['${area('sk1')}'], distance: 10 }
  - id: mi1
    kind: mirror
    label: Mirror 1
    mirror: { subject: feature, source_features: ['@ex2'], plane: '' }
`)
    await screen.findByTitle('Feature mode')
    await waitFor(() => expect(shown('ex2')).toBe(true))
    expect(shown('sk1')).toBe(false)

    const row = document.querySelector('[data-oversolved-handle="tree:feature:mi1"]') as HTMLElement
    fireEvent.click(row.querySelector('.feature-edit-btn')!)
    await waitFor(() => expect(useEditorState.getState().editingFeatureId).toBe('mi1'))

    const source = [...document.querySelectorAll('.feature-pick-chip-item-text')]
      .find(el => el.textContent === 'Extrude 2')
    expect(source).toBeDefined()
    await act(async () => { fireEvent.click(source!) })
    await waitFor(() => expect(useEditorState.getState().normalSelection.has('@ex2')).toBe(true))

    expect(shown('ex2')).toBe(true)
    expect(shown('sk1')).toBe(false)
  })

  it('an extrude inserted off a body face does not bring back the sketch behind that body', async () => {
    // The user-visible bug: every face of an extruded body carries its sketch's
    // edges in its query ancestry, so a second extrude picking such a face
    // counted the first body's (long hidden) sketch as its own profile and the
    // open editor drew it again.
    renderPart(`version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    visible: false
    auto_hidden: true
  - id: ex1
    kind: extrude
    extrude: { sketch: ['${area('sk1')}'], distance: 10 }
`)
    await screen.findByTitle('Feature mode')
    fireEvent.click(screen.getByTitle('Feature mode'))
    await waitFor(() => expect(shown('ex1')).toBe(true))
    expect(shown('sk1')).toBe(false)

    await act(async () => { fireEvent.click(screen.getByTitle('Add Extrude (E)')) })
    await waitFor(() => expect(document.querySelector('.feature-item.editing .feature-ok-btn')!).toBeInTheDocument())
    const face = makeAncestryQuery(['@u|u_0a3cb58fde38f980', '@ex1', '@body_ex1', '@sk1/left', '@cls_xn'], 'flatface')
    act(() => { useSketchEditorStore.getState().toggleNormalSelection(face, 'pick') })
    await waitFor(() => {
      const ex = usePartEditorStore.getState().features.find(f => f.kind === 'extrude' && f.id !== 'ex1')
      expect(ex?.kind === 'extrude' ? ex.extrude.sketch : undefined).toEqual([face])
    })
    expect(shown('sk1')).toBe(false)
  })
})
