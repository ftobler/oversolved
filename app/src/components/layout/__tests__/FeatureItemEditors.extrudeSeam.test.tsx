import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { FeatureItemEditors } from '../FeatureItemEditors'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import type { Mutation, PartFeature } from '@/types/cad'

function extrudeFeature(extrude: Record<string, unknown>): PartFeature {
  return { id: 'ex1', kind: 'extrude', extrude } as PartFeature
}

function renderEditor(
  feature: PartFeature,
  onMutation: (m: Mutation) => void,
  onMutationBatch?: (ms: Mutation[]) => void,
) {
  const make = (current: PartFeature) => (
    <FeatureItemEditors
      feature={current}
      editingFeatureId={current.id}
      doc={{ features: [current] }}
      onMutation={onMutation}
      onMutationBatch={onMutationBatch}
      features={[current]}
      partLabels={{}}
    />
  )
  const view = render(make(feature))
  return { ...view, rerenderWith: (current: PartFeature) => view.rerender(make(current)) }
}

function chooseTermination(name: string): void {
  fireEvent.click(screen.getByRole('combobox', { name: 'Termination' }))
  fireEvent.click(screen.getByRole('option', { name }))
}

beforeEach(() => {
  useEditorState.setState({
    normalSelection: new Set(),
    activePickField: null,
    modeStack: [],
    chipOwnedSelection: new Set(),
  })
  usePartEditorStore.setState({ solveResults: {} })
})

describe('FeatureItemEditors extrude through-all seam', () => {
  it('restores operation before direction ahead of the leaving termination write in one batch', () => {
    const onMutation = vi.fn()
    const onMutationBatch = vi.fn()
    const initial = extrudeFeature({
      sketch: ['@sk1'], distance: 5, direction: 'normal', operation: 'new',
    })
    const view = renderEditor(initial, onMutation, onMutationBatch)

    chooseTermination('Through all')
    expect(onMutation).toHaveBeenCalledTimes(1)
    expect(onMutation).toHaveBeenLastCalledWith({
      type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: 'through_all',
    })
    expect(onMutationBatch).not.toHaveBeenCalled()

    view.rerenderWith(extrudeFeature({
      sketch: ['@sk1'], termination: 'through_all', operation: 'cut', direction: 'reverse',
    }))
    chooseTermination('Blind')

    expect(onMutation).toHaveBeenCalledTimes(1)
    expect(onMutationBatch).toHaveBeenCalledTimes(1)
    expect(onMutationBatch).toHaveBeenCalledWith([
      { type: 'set_extrude_field', featureId: 'ex1', field: 'operation', value: 'new' },
      { type: 'set_extrude_field', featureId: 'ex1', field: 'direction', value: 'normal' },
      { type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: 'blind' },
    ])
  }, 30_000)

  it('leaves an edited stored pair alone and only sends the termination write', () => {
    const onMutation = vi.fn()
    const onMutationBatch = vi.fn()
    const initial = extrudeFeature({
      sketch: ['@sk1'], distance: 5, direction: 'normal', operation: 'new',
    })
    const view = renderEditor(initial, onMutation, onMutationBatch)
    chooseTermination('Through all')
    view.rerenderWith(extrudeFeature({
      sketch: ['@sk1'], termination: 'through_all', operation: 'cut', direction: 'reverse',
    }))

    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(onMutation).toHaveBeenLastCalledWith({
      type: 'set_extrude_field', featureId: 'ex1', field: 'operation', value: 'add',
    })

    view.rerenderWith(extrudeFeature({
      sketch: ['@sk1'], termination: 'through_all', operation: 'add', direction: 'normal',
    }))
    chooseTermination('Blind')
    expect(onMutation).toHaveBeenLastCalledWith({
      type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: 'blind',
    })
    expect(onMutationBatch).not.toHaveBeenCalled()
  }, 30_000)

  it('drops the remembered pair when the editor closes and reopens', () => {
    const onMutation = vi.fn()
    const onMutationBatch = vi.fn()
    const initial = extrudeFeature({
      sketch: ['@sk1'], distance: 5, direction: 'normal', operation: 'new',
    })
    const closed = renderEditor(initial, onMutation, onMutationBatch)
    chooseTermination('Through all')
    closed.unmount()

    const reopened = renderEditor(extrudeFeature({
      sketch: ['@sk1'], termination: 'through_all', operation: 'cut', direction: 'reverse',
    }), onMutation, onMutationBatch)
    chooseTermination('Blind')
    expect(onMutation).toHaveBeenLastCalledWith({
      type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: 'blind',
    })
    expect(onMutationBatch).not.toHaveBeenCalled()
    reopened.unmount()
  }, 30_000)

  it('drops the remembered pair when the edited feature changes', () => {
    const onMutation = vi.fn()
    const onMutationBatch = vi.fn()
    const initial = extrudeFeature({
      sketch: ['@sk1'], distance: 5, direction: 'normal', operation: 'new',
    })
    const view = renderEditor(initial, onMutation, onMutationBatch)
    chooseTermination('Through all')
    view.rerenderWith({
      id: 'ex2', kind: 'extrude',
      extrude: { sketch: ['@sk2'], termination: 'through_all', operation: 'cut', direction: 'reverse' },
    } as PartFeature)
    expect(onMutationBatch).not.toHaveBeenCalled()
    // ex2's termination row is still through_all; leaving it has no memory of
    // a pre-through pair for ex2, so only the termination write is sent.
    chooseTermination('Blind')
    expect(onMutation).toHaveBeenLastCalledWith({
      type: 'set_extrude_field', featureId: 'ex2', field: 'termination', value: 'blind',
    })
    expect(onMutationBatch).not.toHaveBeenCalled()
  }, 30_000)

  it('falls back to ordered single mutations when no batch seam was supplied', () => {
    const mutations: Mutation[] = []
    const initial = extrudeFeature({
      sketch: ['@sk1'], distance: 5, direction: 'normal', operation: 'new',
    })
    const view = renderEditor(initial, m => mutations.push(m))
    chooseTermination('Through all')
    view.rerenderWith(extrudeFeature({
      sketch: ['@sk1'], termination: 'through_all', operation: 'cut', direction: 'reverse',
    }))
    chooseTermination('Blind')
    expect(mutations.slice(-3)).toEqual([
      { type: 'set_extrude_field', featureId: 'ex1', field: 'operation', value: 'new' },
      { type: 'set_extrude_field', featureId: 'ex1', field: 'direction', value: 'normal' },
      { type: 'set_extrude_field', featureId: 'ex1', field: 'termination', value: 'blind' },
    ])
  }, 30_000)
})
