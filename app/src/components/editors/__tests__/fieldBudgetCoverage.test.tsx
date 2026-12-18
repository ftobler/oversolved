// The rendered editors outside the schema table keep the same one-line label
// and chip-placeholder budgets: the plane editor's modes, the sketch edit card
// and the assembly mate editor's reference rows.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { PlaneEditor } from '@/components/editors/PlaneEditor'
import { PlaneSelector } from '@/components/sketch/PlaneSelector'
import { MateEditor } from '@/components/layout/MateEditor'
import { MATE_KINDS } from '@/utils/mateKinds'
import { useEditorState } from '@/hooks/useEditorState'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import {
  FIELD_EMPTY_TEXT_BUDGET, emptyTextOffenders, fieldLabelOffenders,
} from '@/testing/fieldBudgets'
import type { PartFeature, PlaneDef, PlaneFeature, SketchFeature } from '@/types/cad'

const sketch: PartFeature = { id: 'sk1', kind: 'sketch', label: 'Sketch 1', plane: '' }
const plane: PlaneFeature = { id: 'pl1', kind: 'plane', label: 'plane 1' }

const PLANE_MODES: PlaneDef[] = [
  { mode: 'offset' },
  { mode: 'mid_plane' },
  { mode: 'plane_point' },
  { mode: 'three_point' },
  { mode: 'line_angle' },
  { mode: 'edge_point' },
  { mode: 'on_face' },
  { mode: 'origin_rotation' },
]

beforeEach(() => {
  useEditorState.setState({
    normalSelection: new Set(),
    selectedPicks: new Map(),
    chipOwnedSelection: new Set(),
    activePickField: null,
    activeTool: null,
    modeStack: [],
  })
  useSketchEditorStore.setState({ activePickField: null })
  cleanup()
})

describe('plane editor placeholders and labels', () => {
  it.each(PLANE_MODES)('keeps $mode labels and pick placeholders within budget', (definition) => {
    const { container } = render(
      <PlaneEditor
        feature={plane}
        featureDef={{ ...plane, definition }}
        onMutation={vi.fn()}
        features={[sketch, plane]}
        partLabels={{}}
      />,
    )
    expect(fieldLabelOffenders(container)).toEqual([])
    const placeholders = [...container.querySelectorAll('.feature-pick-chip-empty-text')]
      .map((node) => node.textContent ?? '')
    expect(placeholders.length).toBeGreaterThan(0)
    for (const placeholder of placeholders) {
      expect(placeholder.length).toBeLessThanOrEqual(FIELD_EMPTY_TEXT_BUDGET)
      expect(placeholder).toMatch(/^\(pick /)
    }
  })
})

describe('sketch edit card placeholders and labels', () => {
  it('keeps the sketch plane row within budget and offers (pick plane)', () => {
    const feature: SketchFeature = {
      id: 'sk1', kind: 'sketch', label: 'Sketch 1', plane: '',
      entities: [], initial: {},
    }
    const { container } = render(
      <PlaneSelector
        feature={feature}
        featureDef={feature}
        onMutation={vi.fn()}
        features={[feature]}
        partLabels={{}}
      />,
    )
    expect(fieldLabelOffenders(container)).toEqual([])
    const placeholder = container.querySelector('.feature-pick-chip-empty-text')
    expect(placeholder?.textContent).toBe('(pick plane)')
    expect(emptyTextOffenders(container)).toEqual([])
  })
})

describe('mate editor reference labels and placeholders', () => {
  it.each(MATE_KINDS)('keeps %s labels and empty reference prompts within budget', (kind) => {
    const { container } = render(
      <MateEditor
        featureId="m1"
        mate={{ kind, ref_a: { part: '', anchor: '' }, ref_b: { part: '', anchor: '' } }}
        activeField={null}
        onArmField={vi.fn()}
        onClearRef={vi.fn()}
        onUpdate={vi.fn()}
      />,
    )
    expect(fieldLabelOffenders(container)).toEqual([])
    const prompts = [...container.querySelectorAll('.mate-ref-arm')].map((node) => node.textContent ?? '')
    expect(prompts).toEqual(['Pick a reference', 'Pick a reference'])
    expect(emptyTextOffenders(container)).toEqual([])
  })
})
