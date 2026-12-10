// Under the reference-only visibility rule a body-producing row has no eye: the
// body is shown from the Parts card and the row is build history. This mounts
// the real Part page with the Viewport mocked out, reads the tree rows, and
// clicks the plane eye to prove reference geometry still writes
// set_feature_visibility through the document.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Part from '@/pages/Part'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { Wrapper, partDocStoreMock } from '@/__tests__/test-utils'
import { useEditorState } from '@/hooks/useEditorState'

vi.mock('@/kernel/worker/solverClient', () => ({
  solveViaWorker: vi.fn().mockResolvedValue({ result: {}, bodies: {}, pick_bodies: {}, _build_state: null }),
}))

vi.mock('../../components/Viewport', async () =>
  (await import('@/__tests__/test-utils')).viewportMockModule())

const shown = (id: string) => usePartEditorStore.getState().visibleFeatures.has(id)

const referencePart = `version: 1
kind: part
features:
  - id: sk1
    kind: sketch
    label: Base sketch
  - id: ex1
    kind: extrude
    label: Base extrude
    extrude: { sketch: '@sk1', distance: 10 }
  - id: hx1
    kind: helix
    label: Path helix
    helix: {}
  - id: sw1
    kind: sweep
    label: Swept body
    sweep: { sketch: '@sk1', path: '@hx1' }
  - id: pl1
    kind: plane
    label: Offset plane
    definition: { mode: offset, plane: '@builtin_plane_front', offset: 10 }
`

const referencePartWithHiddenExtrude = referencePart.replace(
  "    extrude: { sketch: '@sk1', distance: 10 }",
  "    extrude: { sketch: '@sk1', distance: 10 }\n    visible: false",
)

function rowOf(id: string): HTMLElement {
  const el = document.querySelector(`[data-oversolved-handle="tree:feature:${id}"]`)
  if (el === null) throw new Error(`no feature row for ${id}`)
  return el as HTMLElement
}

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

describe('Part - feature body visibility', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useEditorState.setState({
      normalSelection: new Set(),
      chipOwnedSelection: new Set(),
      activePickField: null,
      modeStack: [],
      editingFeatureId: null,
      pickBoundary: null,
      rollbackPosition: null,
    })
  })

  it('leaves the extrude and sweep rows no eye, and gives a sketch and plane one', async () => {
    renderPart(referencePart)
    await screen.findByTitle('Feature mode')

    for (const id of ['ex1', 'sw1']) {
      expect(rowOf(id).querySelector('.feature-visibility-btn'), id).toBeNull()
      expect(rowOf(id).querySelector('.feature-visibility-placeholder'), id).not.toBeNull()
    }
    for (const id of ['sk1', 'pl1']) {
      expect(rowOf(id).querySelector('.feature-visibility-btn'), id).not.toBeNull()
    }
  })

  it('still hides a plane through its eye, writing the document flag and dimming the row', async () => {
    renderPart(referencePart)
    await screen.findByTitle('Feature mode')
    await waitFor(() => expect(shown('pl1')).toBe(true))

    const row = rowOf('pl1')
    const eye = row.querySelector('.feature-visibility-btn')
    expect(eye).not.toBeNull()

    await act(async () => { fireEvent.click(eye!) })

    await waitFor(() => expect(shown('pl1')).toBe(false))
    const plane = usePartEditorStore.getState().doc?.features?.find(feature => feature.id === 'pl1')
    expect(plane?.visible).toBe(false)
    expect(row.classList.contains('invisible')).toBe(true)
  })

  it('treats a legacy hidden flag on a solid as inert', async () => {
    renderPart(referencePartWithHiddenExtrude)
    await screen.findByTitle('Feature mode')
    await waitFor(() => expect(shown('ex1')).toBe(true))

    const row = rowOf('ex1')
    expect(row.classList.contains('invisible')).toBe(false)
    expect(row.querySelector('.feature-visibility-btn')).toBeNull()
  })
})
