// A feature-subject mirror's Source Features chip consumes a viewport bore face
// the way it consumes a feature tree row: the click names the feature that made
// the face and lands as the mirror source chip.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, fireEvent, act } from '@testing-library/react'
import { FeatureEditor } from '@/components/editors/FeatureEditor'
import { MIRROR_SCHEMA } from '@/components/editors/featureEditorSchemas'
import { ToastProvider } from '@/contexts/ToastContext'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { makeAncestryQuery } from '@/kernel/query'
import type { PartFeature, PartResult } from '@/types/cad'

const BORE = makeAncestryQuery(['@u|f_bore', '@ex3', '@body_ex3'], 'cylinderface')

const EXTRUDE_3: PartFeature = {
  id: 'ex3', kind: 'extrude', label: 'Extrude 3', extrude: { sketch: [], distance: 10 },
}
const MIRROR_1: PartFeature = {
  id: 'mi1', kind: 'mirror', label: 'Mirror',
  mirror: { subject: 'feature', source_features: [], plane: '@builtin_plane_right' },
} as unknown as PartFeature

const FEATURES: PartFeature[] = [EXTRUDE_3, MIRROR_1]

const PARTS: Record<string, PartResult> = {
  body_ex3: {
    id: 'body_ex3', created_by: 'ex3', modified_by: [],
    mesh: { face_queries: [BORE], face_created_by: ['ex3'] },
  } as unknown as PartResult,
}

beforeEach(() => {
  useEditorState.setState({
    normalSelection: new Set(),
    chipOwnedSelection: new Set(),
    activePickField: null,
    modeStack: [],
    editingFeatureId: null,
  })
  usePartEditorStore.setState({ features: FEATURES, parts: PARTS, pickParts: PARTS })
})

describe('mirror source features from geometry', () => {
  it('picks a bore face of extrude 3 as the extrude 3 chip', () => {
    const onMutation = vi.fn()
    const { rerender } = render(
      <ToastProvider>
        <FeatureEditor
          feature={MIRROR_1}
          onMutation={onMutation}
          features={FEATURES}
          schema={MIRROR_SCHEMA}
        />
      </ToastProvider>,
    )
    const row = [...document.querySelectorAll('.feature-field-row')]
      .find(el => el.querySelector('.feature-field-label')?.textContent === 'Source Features')!
    fireEvent.click(row.querySelector('.feature-pick-chip')!)

    act(() => { useSketchEditorStore.getState().toggleNormalSelection(BORE) })

    expect(onMutation).toHaveBeenCalledWith({
      type: 'add_mirror_source', featureId: 'mi1', sourceFeature: '@ex3',
    })

    const withSource = {
      ...MIRROR_1,
      mirror: { subject: 'feature', source_features: ['@ex3'], plane: '@builtin_plane_right' },
    } as unknown as PartFeature
    rerender(
      <ToastProvider>
        <FeatureEditor
          feature={withSource}
          onMutation={onMutation}
          features={FEATURES}
          schema={MIRROR_SCHEMA}
        />
      </ToastProvider>,
    )
    const chip = [...document.querySelectorAll('.feature-pick-chip-item-text')]
      .find(el => el.textContent === 'Extrude 3')
    expect(chip).toBeDefined()
  })
})
