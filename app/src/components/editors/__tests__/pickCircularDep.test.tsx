/**
 * A pick chip must not accept geometry from its own feature or from a later
 * one: the solver would need the result of the feature it is about to build.
 * The viewport renders the edited feature's preview body, so the click reaches
 * the chip -- usePickField is what rejects it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { FeatureEditor } from '@/components/editors/FeatureEditor'
import type { FeatureEditorSchema } from '@/components/editors/FeatureEditor'
import { MOVE_FACE_SCHEMA, FILLET_SCHEMA, HOLE_SCHEMA } from '@/components/editors/featureEditorSchemas'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { ToastProvider } from '@/contexts/ToastContext'
import { makeAncestryQuery } from '@/kernel/query'
import type { PartFeature } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'

const FEATURES: PartFeature[] = [
  { id: 'sk1', kind: 'sketch' },
  { id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
  { id: 'ex2', kind: 'extrude', extrude: { sketch: [], distance: 1 } },
]

const SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_test', subKey: 'test', defaults: { body: '' },
  fields: [{ type: 'pick', key: 'body', label: 'Body' }],
}

function renderEditorFor(fid: string, onMutation: () => void) {
  const feature = { id: fid, kind: 'test', test: { body: '' } } as unknown as PartFeature
  render(<FeatureEditor feature={feature} onMutation={onMutation} features={FEATURES} schema={SCHEMA} />)
  fireEvent.click(document.querySelector('.feature-pick-chip')!)  // activate the field
}

/** Simulate the viewport click path: every pick lands in normalSelection. */
function pick(selectionId: string) {
  act(() => { useSketchEditorStore.getState().toggleNormalSelection(selectionId) })
}

beforeEach(() => {
  useEditorState.setState({
    normalSelection: new Set(),
    chipOwnedSelection: new Set(),
    activePickField: null,
    modeStack: [],
  })
})

describe('pick chip circular-dependency guard', () => {
  it('accepts geometry from an earlier feature', () => {
    const onMutation = vi.fn()
    renderEditorFor('ex1', onMutation)
    pick('@sk1')
    expect(onMutation).toHaveBeenCalledWith({ type: 'set_test_field', featureId: 'ex1', field: 'body', value: '@sk1' })
  })

  it('rejects the host feature picking its own body', () => {
    const onMutation = vi.fn()
    renderEditorFor('ex1', onMutation)
    pick('@body_ex1')
    expect(onMutation).not.toHaveBeenCalled()
  })

  it('rejects the host feature picking its own face', () => {
    const onMutation = vi.fn()
    renderEditorFor('ex1', onMutation)
    pick('@ex1/face/3')
    expect(onMutation).not.toHaveBeenCalled()
  })

  it('rejects geometry from a later feature', () => {
    const onMutation = vi.fn()
    renderEditorFor('ex1', onMutation)
    pick('@body_ex2')
    expect(onMutation).not.toHaveBeenCalled()
  })

  it('drops the rejected selection but keeps the field open for a valid pick', () => {
    const onMutation = vi.fn()
    renderEditorFor('ex1', onMutation)

    pick('@body_ex1')
    expect(useSketchEditorStore.getState().normalSelection.size).toBe(0)
    expect(document.querySelector('.feature-pick-chip')!.classList.contains('picking')).toBe(true)

    pick('@sk1')
    expect(onMutation).toHaveBeenCalledTimes(1)
  })
})

/** Mount an editor inside a live ToastProvider and arm its first pick field.
 *  The provider is real so the transient refusal toast is exercised, and the
 *  dialog itself must never grow a refusal line. */
function renderArmed(feature: PartFeature, schema: FeatureEditorSchema, onMutation: () => void, features?: PartFeature[]) {
  render(
    <ToastProvider>
      <FeatureEditor feature={feature} onMutation={onMutation} features={features} schema={schema} />
    </ToastProvider>,
  )
  fireEvent.click(document.querySelector('.feature-pick-chip')!)
}

/** A refusal is one role="alert" toast outside the dialog; no field mark renders
 *  inside the refused field's row. */
function expectRefusalToast(text: string) {
  const alert = screen.getByRole('alert')
  expect(alert.textContent).toContain(text)
  expect(alert.closest('.feature-field-row')).toBeNull()
  expect(document.querySelector('.feature-field-row .status-message')).toBeNull()
  expect(screen.queryByRole('status')).toBeNull()
  expect(document.querySelector('.feature-pick-chip.picking')).not.toBeNull()
}

const FILLET = { id: 'fi1', kind: 'fillet', fillet: { edges: [], radius: 1 } } as unknown as PartFeature

// A hole after the sketch it drills, so the build-order guard lets the sketch
// pick through and the field's own circle rule is the one under test.
const HOLE_FEATURES: PartFeature[] = [
  {
    id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front',
    entities: [{ id: 'p1', kind: 'point' }, { id: 'c1', kind: 'circle' }],
  },
  { id: 'h1', kind: 'hole', hole: { sketch: '', diameter: 10, depth_mode: 'blind', depth: 20 } },
]
const HOLE = HOLE_FEATURES[1]

/** The field's own refusal, shown as a toast and not inside the dialog row. */
function refusalText(): string {
  const el = screen.getByRole('alert')
  expect(document.querySelector('.feature-field-row .status-message')).toBeNull()
  expect(el.closest('.feature-field-row')).toBeNull()
  expect(document.querySelector('.feature-pick-chip.picking')).not.toBeNull()
  return el.textContent ?? ''
}

describe('the hole sketch field refuses a circle before it is written', () => {
  it('refuses a curve pick naming a circle', () => {
    const onMutation = vi.fn()
    renderArmed(HOLE, HOLE_SCHEMA, onMutation, HOLE_FEATURES)

    pick('entity:sk1:c1')

    expect(onMutation).not.toHaveBeenCalled()
    expect(refusalText()).toContain('circle 1 of sketch 1 is not a drill site')
    expect(refusalText()).toContain('cut the circle with an extrude cut')
  })

  it('refuses an area pick naming a lone circle', () => {
    // The area form is the second way a viewport click names a circle; it used
    // to survive until the solve.
    const onMutation = vi.fn()
    renderArmed(HOLE, HOLE_SCHEMA, onMutation, HOLE_FEATURES)

    pick(makeAncestryQuery(['@sk1/c1', 'surface:0', '@sk1'], 'flatface'))

    expect(onMutation).not.toHaveBeenCalled()
    expect(refusalText()).toContain('circle 1 of sketch 1 is not a drill site')
  })

  it('refuses a sketch below the hole with the reorder wording', () => {
    const onMutation = vi.fn()
    const late = {
      id: 'sk2', kind: 'sketch', label: 'Late', plane: '@builtin_plane_front',
      entities: [{ id: 'l2', kind: 'line' }],
    } as PartFeature
    const hole = {
      id: 'h1', kind: 'hole',
      hole: { sketch: [], diameter: 10, depth_mode: 'blind', depth: 20, direction: 'reverse' },
    } as PartFeature
    renderArmed(hole, HOLE_SCHEMA, onMutation, [hole, late])

    pick('vertex:sk2:l2:start')

    expect(onMutation).not.toHaveBeenCalled()
    expect(refusalText()).toContain("sketch 'Late' is defined below this hole")
    expect(refusalText()).toContain('move it above this feature')
  })
})

describe('rejected-pick feedback', () => {
  it('a validatePick refusal shows the field reason and dispatches no mutation', () => {
    // The real fillet gate: only `?` queries carry a named query, so a
    // topo-fallback edge (@body_<id>/edge/N) is refused with that reason
    // instead of vanishing silently. No `features` prop: the build-order guard
    // would otherwise reject this very pick first.
    const onMutation = vi.fn()
    renderArmed(FILLET, FILLET_SCHEMA, onMutation)

    pick('@body_ex1/edge/0')

    expect(onMutation).not.toHaveBeenCalled()
    expectRefusalToast('Pick refused: this edge has no named query')
  })

  it('a misclicked plane in an edge field is refused as the wrong kind', () => {
    // Same gate, different refusal: the reason names what was picked, so a
    // plane click cannot be reported as an edge whose name is missing.
    const onMutation = vi.fn()
    renderArmed(FILLET, FILLET_SCHEMA, onMutation)

    pick('@builtin_plane_top')

    expect(onMutation).not.toHaveBeenCalled()
    expectRefusalToast('Pick refused: pick an edge')
  })

  it('a move-face pick of an unclassified face is refused with the analytic-kinds reason', () => {
    // The whole refusal reason comes from the field, so a gate whose rule is not
    // "no named query" cannot misreport one. This is the friction the field
    // reasons exist for: a perfectly named face query, refused only because
    // move-face cannot offset a freeform surface, used to be announced as "this
    // edge has no named query" (wrong kind, wrong element, wrong cause).
    const onMutation = vi.fn()
    const feature = { id: 'mf1', kind: 'move_face', move_face: { faces: [], distance: 5 } } as unknown as PartFeature
    renderArmed(feature, MOVE_FACE_SCHEMA, onMutation)

    pick('?15,19,1e,2a;@u|u_c1dea7bb6244c5c3@SY-uXCL_uS188WwBa7Hwywkv@body_SY-uXCL_uS188WwBa7Hwywkv@UgoC6zEmpmK7z5yqVQHdagP8/Wb0Rxrzw10E_-ag_:face')

    expect(onMutation).not.toHaveBeenCalled()
    expectRefusalToast('Pick refused: move face only moves analytic faces (plane, cylinder, cone, sphere, torus)')
  })

  it('a build-order rejection shows its reason as a toast and keeps the field open', () => {
    const onMutation = vi.fn()
    const feature = { id: 'ex1', kind: 'test', test: { body: '' } } as unknown as PartFeature
    renderArmed(feature, SCHEMA, onMutation, FEATURES)

    pick('@body_ex1')

    expect(onMutation).not.toHaveBeenCalled()
    expectRefusalToast('Pick refused: can only reference earlier features')
    expect(document.querySelector('.feature-pick-chip')!.classList.contains('picking')).toBe(true)
  })

  it('puts the refusal in a transient toast, not the dialog, and the next accepted pick still lands', () => {
    const onMutation = vi.fn()
    renderArmed(FILLET, FILLET_SCHEMA, onMutation)

    pick('@body_ex1/edge/0')
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(document.querySelector('.feature-field-row .status-message')).toBeNull()

    pick('?9;@body_ex1:lineedge')
    expect(onMutation).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.feature-field-row .status-message')).toBeNull()
    expect(document.querySelector('.feature-edit-panel, .feature-field-row')!.textContent)
      .not.toContain('Pick refused')
  })

  it('removing a chip value with its x leaves no refusal line in the dialog', () => {
    const onMutation = vi.fn()
    const withEdge = { id: 'fi1', kind: 'fillet', fillet: { edges: ['?1;a'], radius: 1 } } as unknown as PartFeature
    renderArmed(withEdge, FILLET_SCHEMA, onMutation)

    pick('@body_ex1/edge/0')
    expect(screen.getByRole('alert')).toBeInTheDocument()

    fireEvent.click(document.querySelector('.feature-pick-chip-item-remove')!)
    expect(onMutation).toHaveBeenCalledWith(expect.objectContaining({ type: 'remove_fillet_edge' }))
    expect(document.querySelector('.feature-field-row .status-message')).toBeNull()
  })

  it('a box whose every element lands dispatches all and renders no refusal line', () => {
    const onMutation = vi.fn()
    renderArmed(FILLET, FILLET_SCHEMA, onMutation)

    pick('@body_ex1/edge/0')
    expect(screen.getByRole('alert')).toBeInTheDocument()

    act(() => { useSketchEditorStore.getState().setNormalSelection(new Set(['?1;a', '?2;b'])) })
    expect(onMutation).toHaveBeenCalledTimes(2)
    expect(document.querySelector('.feature-field-row .status-message')).toBeNull()
  })

  it('disarming leaves no refusal line inside the dialog', () => {
    const onMutation = vi.fn()
    renderArmed(FILLET, FILLET_SCHEMA, onMutation)

    pick('@body_ex1/edge/0')
    expect(screen.getByRole('alert')).toBeInTheDocument()

    act(() => { useSketchEditorStore.getState().setActivePickField(null) })
    expect(document.querySelector('.feature-field-row .status-message')).toBeNull()
    expect(document.querySelector('.feature-edit-panel, .feature-field-row, .feature-form')!.textContent)
      .not.toContain('Pick refused')
  })
})
