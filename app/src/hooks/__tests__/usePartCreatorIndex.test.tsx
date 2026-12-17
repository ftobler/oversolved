// Every hint consumer shares one creator index function: a fresh function per
// hook instance would churn usePickField's creator-index dependency every render.
import { describe, it, expect, beforeEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { usePartCreatorIndex, usePartRelationHints } from '@/hooks/useRelationHint'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import type { PartFeature, PartResult } from '@/types/cad'

const features: PartFeature[] = [{ id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 } }]
const parts: Record<string, PartResult> = {
  body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [] },
}

beforeEach(() => {
  usePartEditorStore.setState({ features, parts, solveResults: {} })
  useEditorState.setState({
    normalSelection: new Set(),
    activePickField: null,
    rollbackPosition: null,
    editingFeatureId: null,
  })
})

describe('usePartCreatorIndex identity', () => {
  it('returns the same creator function across hook instances and re-renders', () => {
    const first = renderHook(() => usePartCreatorIndex())
    const second = renderHook(() => usePartCreatorIndex())
    expect(second.result.current).toBe(first.result.current)

    const stable = first.result.current
    act(() => { useEditorState.getState().toggleNormalSelection('?1;@ex1@body_ex1:flatface') })
    first.rerender()
    expect(first.result.current).toBe(stable)
  })

  it('stays stable while a sibling relation-hint consumer re-renders', () => {
    const view = renderHook(() => ({
      creators: usePartCreatorIndex(),
      hints: usePartRelationHints(),
    }))
    const stable = view.result.current.creators
    act(() => { useEditorState.getState().setNormalSelection(new Set(['@ex1'])) })
    view.rerender()
    expect(view.result.current.creators).toBe(stable)
  })
})
